import assert from "node:assert/strict";
import { fixtureModel as model, makeLoop, makeModels } from "../../scripts/acceptance/fixtures/agent-session.js";
import { installFakeIndexedDb } from "../../scripts/acceptance/fixtures/fake-indexed-db.js";
import { test } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createAssistantMessageEventStream, type AssistantMessage } from "@earendil-works/pi-ai";
import { MemoryStorage } from "@earendil-works/pi-durable";
import { readingHandoffContext } from "../../shared/reading.js";
import type { AgentLoop, ModelPort } from "./agent-loop.js";
import { createReadAttachmentTool, indexDocumentParts, partAtOffset } from "./attached-files.js";
import { PageTrail } from "./goal-facts.js";
import { PiSessionPersistence } from "./pi-session-persistence.js";
import { ToolRpc } from "./rpc.js";
import { SessionLog } from "./session-log.js";
import { siteHintFor } from "./site-hints.js";
import { typedValuesOf } from "./site-notes.js";
import { createBrowserTools } from "./tools.js";
import { loadBundled } from "../../scripts/checks/bundled.js";

const openLog = () => {
  let stored = SessionLog.header("conv-b1", 1000);
  const make = () => {
    const loaded = SessionLog.load(stored, async line => { stored += line; });
    return loaded.log;
  };
  return { open: make, text: () => stored };
};

const reopenableStorage = () => {
  const backing = new MemoryStorage();
  const storage = new Proxy(backing, {
    get(target, prop, receiver) {
      if (prop === "close") return async () => {};
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return { storage, close: () => backing.close(BACKGROUND_CONTEXT) };
};

test("B1: replaceHistory 裁剪 OPFS 历史并清空 SessionLog 旧消息分支且保留 custom 账本", async () => {
  const { DurableAgentLoop } = await loadBundled<typeof import("./durable-loop.js")>("agent/src/durable-loop.ts");
  const store = openLog();
  const opened = await PiSessionPersistence.open(store.open());
  await opened.persistence.appendCustomEntry("sideagent-task-results-v1", { marker: "keep-me" });
  const durable = reopenableStorage();
  const loop = await DurableAgentLoop.open({
    models: makeModels(),
    model,
    tools: [],
    systemPrompt: "sys",
    appendPrompt: () => [],
    cwd: "/",
    extensionFactories: [],
    persistence: opened.persistence,
    openStorage: async () => durable.storage,
  });
  await loop.replaceHistory([
    { role: "user", text: "保留的问题", timestamp: 1000 },
    { role: "assistant", text: "保留的回答", timestamp: 1001 },
    { role: "user", text: "应该删掉的秘密", timestamp: 2000 },
  ]);
  await opened.persistence.appendMessage({ role: "user", content: "直接落盘的旧消息", timestamp: 1999 });
  await loop.replaceHistory([
    { role: "user", text: "保留的问题", timestamp: 1000 },
    { role: "assistant", text: "保留的回答", timestamp: 1001 },
  ]);
  await loop.flushPersistence();
  loop.dispose();

  const reloaded = await PiSessionPersistence.open(store.open());
  const idbMessages = JSON.stringify(reloaded.messages);
  assert.equal(reloaded.messages.length, 0, `OPFS 承载消息时 IDB SessionLog 不应保留 message 行: ${idbMessages}`);
  assert.ok(!idbMessages.includes("应该删掉的秘密"), `IDB SessionLog 仍残留已删消息: ${idbMessages}`);
  assert.ok(!idbMessages.includes("直接落盘的旧消息"), `IDB SessionLog 仍残留直接落盘的旧消息: ${idbMessages}`);
  assert.ok(reloaded.persistence.getBranch().some(e => e.type === "custom" && e.customType === "sideagent-task-results-v1"));

  const reopenedLoop = await DurableAgentLoop.open({
    models: makeModels(),
    model,
    tools: [],
    systemPrompt: "sys",
    appendPrompt: () => [],
    cwd: "/",
    extensionFactories: [],
    persistence: reloaded.persistence,
    openStorage: async () => durable.storage,
  });
  const opfsText = JSON.stringify(reopenedLoop.agent.state.messages);
  assert.ok(opfsText.includes("保留的问题"), "OPFS 应保留未被删除的消息");
  assert.ok(opfsText.includes("保留的回答"), "OPFS 应保留未被删除的回答");
  assert.ok(!opfsText.includes("应该删掉的秘密"), `OPFS 仍残留已删消息: ${opfsText}`);
  assert.ok(!opfsText.includes("直接落盘的旧消息"), `OPFS 仍残留直接落盘的旧消息: ${opfsText}`);
  reopenedLoop.dispose();
  await durable.close();
});

test("P1: SessionLog.findEntriesOnBranch 不再整树 structuredClone 且防止外部篡改分支指针", async () => {
  const store = openLog();
  const log = store.open();
  await log.appendCustomEntry("sideagent-answer-sources-v1", [{ id: "s1", text: "原文内容", from: "https://example.com" }]);
  const first = await log.findEntriesOnBranch({ order: "oldestFirst" });
  const second = await log.findEntriesOnBranch({ order: "oldestFirst" });
  assert.equal(first.length, 1);
  assert.equal(first[0]!.data, second[0]!.data, "应复用内部载荷引用，避免重复 structuredClone");
  first[0]!.parentId = "corrupted-parent";
  const third = await log.findEntriesOnBranch({ order: "oldestFirst" });
  assert.equal(third[0]!.parentId, null, "外部修改浅拷贝壳字段不得污染 SessionLog 内部结构");
});

test("P1: OPFS 承载消息时停止向 IDB SessionLog 双写，goalLedger.restore 改读 OPFS 消息", async () => {
  const { dbs } = installFakeIndexedDb();
  const { openPiSession } = await loadBundled<{ openPiSession: (id: string) => Promise<SessionLog> }>(
    "extension/src/inproc/pi-session-idb.ts",
  );
  const { DurableAgentLoop } = await loadBundled<typeof import("./durable-loop.js")>("agent/src/durable-loop.ts");
  const { BrowserAgentSession } = await loadBundled<typeof import("./session.js")>("agent/src/session.js");

  const durable = reopenableStorage();
  const streamSimple = () => {
    const stream = createAssistantMessageEventStream();
    const reply: AssistantMessage = {
      role: "assistant",
      api: model.api,
      provider: model.provider,
      model: model.id,
      timestamp: 2000,
      stopReason: "stop",
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      content: [{ type: "text", text: "已核实唯一凭证代码 ALPHA9988" }],
    };
    queueMicrotask(() => {
      stream.push({ type: "start", partial: reply });
      stream.push({ type: "done", reason: "stop", message: reply });
      stream.end();
    });
    return stream;
  };

  const idbLog = await openPiSession("p1-no-double-write");
  const opened = await PiSessionPersistence.open(idbLog);
  const loop = await DurableAgentLoop.open({
    models: makeModels(model, streamSimple),
    model,
    tools: [],
    systemPrompt: "sys",
    appendPrompt: () => [],
    cwd: "/",
    extensionFactories: [],
    persistence: opened.persistence,
    openStorage: async () => durable.storage,
  });
  await loop.prompt("帮我核对 Alice Johnson 的唯一标识 TOKEN4455");
  await loop.sendCustomMessage({ customType: "reading-handoff", display: false, content: "阅读摘录 BETA7766" }, { triggerTurn: false });
  await opened.persistence.appendCustomEntry("sideagent-task-results-v1", { marker: "ledger-only" });
  await loop.flushPersistence();
  loop.dispose();

  const itemsStore = dbs.get("sideagent-session-data")!.get("items")!;
  const rawIdbDump = JSON.stringify([...itemsStore.entries()]);
  assert.ok(!rawIdbDump.includes("TOKEN4455"), "开启 OPFS 后不应再向 IDB 写入用户消息");
  assert.ok(!rawIdbDump.includes("ALPHA9988"), "开启 OPFS 后不应再向 IDB 写入助手消息");
  assert.ok(!rawIdbDump.includes("BETA7766"), "开启 OPFS 后不应再向 IDB 写入自定义消息");
  assert.ok(rawIdbDump.includes("ledger-only"), "IDB 仍应正常落盘 custom 账本");

  const reopenedLog = await openPiSession("p1-no-double-write");
  const session = await BrowserAgentSession.create({} as never, { emit() {}, setStatus() {} }, {
    conversationId: "p1-no-double-write",
    modelPattern: `${model.provider}/${model.id}`,
    customTools: [],
    loop: { cwd: "/", models: makeModels(model, streamSimple), session: reopenedLog, openStorage: async () => durable.storage },
  });
  const internal = session as unknown as {
    session: AgentLoop;
    goalLedger: { input: (run: unknown) => { readWords: { pairs: Set<string> } } };
  };
  assert.ok(JSON.stringify(internal.session.agent.state.messages).includes("TOKEN4455"), "重开会话应从 OPFS 完整恢复消息");
  const ledgerInput = internal.goalLedger.input({
    snapshot: null, goal: "核对", requestStartedAt: 0, copies: [], files: [], lastReply: "", tabId: null, page: null, userTookOver: false,
  });
  assert.equal(ledgerInput.readWords.pairs.has("alice johnson"), true, "goalLedger.restore 应从 OPFS 消息恢复已读人名词对索引");
  session.dispose();
  await durable.close();
});

test("P1: 旧版 OPFS+IDB 双写会话首次打开与 replaceHistory 物理清除 IDB 旧消息行并保留全部 custom 账本", async () => {
  const { dbs } = installFakeIndexedDb();
  const { openPiSession } = await loadBundled<{ openPiSession: (id: string) => Promise<SessionLog> }>(
    "extension/src/inproc/pi-session-idb.ts",
  );
  const { DurableAgentLoop } = await loadBundled<typeof import("./durable-loop.js")>("agent/src/durable-loop.ts");

  const durable = reopenableStorage();
  const seedLoop = await DurableAgentLoop.open({
    models: makeModels(),
    model,
    tools: [],
    systemPrompt: "sys",
    appendPrompt: () => [],
    cwd: "/",
    extensionFactories: [],
    openStorage: async () => durable.storage,
  });
  await seedLoop.replaceHistory([
    { role: "user", text: "OPFS 保留消息", timestamp: 1000 },
    { role: "assistant", text: "OPFS 保留回答", timestamp: 1001 },
  ]);
  seedLoop.dispose();

  const legacyLog = await openPiSession("p1-dual-legacy");
  await legacyLog.appendCustomEntry("sideagent-task-results-v1", { marker: "task-ledger" });
  await legacyLog.appendMessage({ role: "user", content: "旧版双写残留敏感消息 SECRET_OLD_1", timestamp: 900 });
  await legacyLog.appendCustomEntry("sideagent-answer-sources-v1", [{ id: "s1", text: "出处保留", from: "https://example.com" }]);

  const reopenedLog = await openPiSession("p1-dual-legacy");
  const opened = await PiSessionPersistence.open(reopenedLog);
  const loop = await DurableAgentLoop.open({
    models: makeModels(),
    model,
    tools: [],
    systemPrompt: "sys",
    appendPrompt: () => [],
    cwd: "/",
    extensionFactories: [],
    persistence: opened.persistence,
    openStorage: async () => durable.storage,
  });
  await loop.flushPersistence();

  const itemsStore = dbs.get("sideagent-session-data")!.get("items")!;
  const dumpAfterOpen = JSON.stringify([...itemsStore.entries()]);
  assert.ok(!dumpAfterOpen.includes("SECRET_OLD_1"), "首次打开已有 OPFS 会话时应物理清除 IDB 旧消息行");
  assert.ok(dumpAfterOpen.includes("task-ledger"), "清理 IDB 旧消息行时必须保留 task-results 账本");
  assert.ok(dumpAfterOpen.includes("出处保留"), "清理 IDB 旧消息行时必须保留 answer-sources 账本");
  assert.equal(loop.agent.state.messages.length, 2, "OPFS 原消息历史应完整保留");

  await opened.persistence.appendMessage({ role: "user", content: "意外残留消息 SECRET_DELETE_2", timestamp: 1500 });
  await loop.replaceHistory([{ role: "user", text: "只剩这条", timestamp: 2000 }]);
  await loop.flushPersistence();
  const dumpAfterDelete = JSON.stringify([...itemsStore.entries()]);
  assert.ok(!dumpAfterDelete.includes("SECRET_DELETE_2"), "replaceHistory 后 IDB 原始存储必须零残留");
  assert.ok(dumpAfterDelete.includes("task-ledger"), "replaceHistory 后仍须保留全部 custom 账本");
  loop.dispose();
  await durable.close();
});

test("P1: 极旧无 OPFS 会话首次打开将 IDB 消息无损迁移进 OPFS 并清理 IDB 副本，重开后可续聊", async () => {
  const { dbs } = installFakeIndexedDb();
  const { openPiSession } = await loadBundled<{ openPiSession: (id: string) => Promise<SessionLog> }>(
    "extension/src/inproc/pi-session-idb.ts",
  );
  const { DurableAgentLoop } = await loadBundled<typeof import("./durable-loop.js")>("agent/src/durable-loop.ts");

  const legacyLog = await openPiSession("p1-idb-only-legacy");
  await legacyLog.appendCustomEntry("sideagent-task-results-v1", { marker: "legacy-ledger" });
  await legacyLog.appendMessage({ role: "user", content: "极旧提问 LEGACY_Q1", timestamp: 100 });
  await legacyLog.appendMessage({
    role: "assistant",
    api: model.api,
    provider: model.provider,
    model: model.id,
    timestamp: 101,
    stopReason: "toolUse",
    usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    content: [{ type: "toolCall", id: "tc-1", name: "lookup", arguments: { q: "old" } }],
  });
  await legacyLog.appendMessage({
    role: "toolResult",
    toolCallId: "tc-1",
    toolName: "lookup",
    content: [{ type: "text", text: "工具结果 LEGACY_TOOL_RES" }],
    details: {},
    isError: false,
    timestamp: 102,
  });
  await legacyLog.appendMessage({
    role: "assistant",
    api: model.api,
    provider: model.provider,
    model: model.id,
    timestamp: 103,
    stopReason: "stop",
    usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    content: [{ type: "text", text: "极旧回答 LEGACY_A1" }],
  });
  await legacyLog.appendMessage({
    role: "custom",
    customType: "reading-handoff",
    display: false,
    content: "极旧阅读摘录 LEGACY_CUSTOM",
    timestamp: 104,
  });

  const durable = reopenableStorage();
  const seenContexts: unknown[] = [];
  const streamSimple = (_m: unknown, context: unknown) => {
    seenContexts.push(context);
    const stream = createAssistantMessageEventStream();
    const reply: AssistantMessage = {
      role: "assistant",
      api: model.api,
      provider: model.provider,
      model: model.id,
      timestamp: 200,
      stopReason: "stop",
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      content: [{ type: "text", text: "续聊回答 NEW_A2" }],
    };
    queueMicrotask(() => {
      stream.push({ type: "start", partial: reply });
      stream.push({ type: "done", reason: "stop", message: reply });
      stream.end();
    });
    return stream;
  };

  const firstOpened = await PiSessionPersistence.open(await openPiSession("p1-idb-only-legacy"));
  const firstLoop = await DurableAgentLoop.open({
    models: makeModels(model, streamSimple),
    model,
    tools: [],
    systemPrompt: "sys",
    appendPrompt: () => [],
    cwd: "/",
    extensionFactories: [],
    persistence: firstOpened.persistence,
    messages: firstOpened.messages,
    openStorage: async () => durable.storage,
  });
  await firstLoop.flushPersistence();

  assert.equal(firstLoop.agent.state.messages.length, 5, "迁移后应完整保留 5 条极旧历史消息");
  assert.equal(firstLoop.agent.state.messages[4]?.role, "custom");

  const itemsStore = dbs.get("sideagent-session-data")!.get("items")!;
  const rawIdbDump = JSON.stringify([...itemsStore.entries()]);
  assert.ok(!rawIdbDump.includes("LEGACY_Q1"), "迁移进 OPFS 后 IDB 应清理旧消息副本");
  assert.ok(!rawIdbDump.includes("LEGACY_CUSTOM"), "迁移进 OPFS 后 IDB 应清理旧自定义消息副本");
  assert.ok(rawIdbDump.includes("legacy-ledger"), "迁移后必须保留 IDB 中的 custom 账本");

  await firstLoop.prompt("接着聊 NEW_Q2");
  firstLoop.dispose();

  const sentContext = JSON.stringify(seenContexts[0]);
  assert.ok(sentContext.includes("LEGACY_Q1") && sentContext.includes("LEGACY_A1") && sentContext.includes("LEGACY_CUSTOM"), "迁移后首轮续聊必须把旧历史完整发给模型");

  const secondOpened = await PiSessionPersistence.open(await openPiSession("p1-idb-only-legacy"));
  assert.equal(secondOpened.messages.length, 0, "二次重开时 IDB 已无旧消息行");
  assert.ok(secondOpened.persistence.getBranch().some(e => e.type === "custom" && e.customType === "sideagent-task-results-v1"));
  const secondLoop = await DurableAgentLoop.open({
    models: makeModels(model, streamSimple),
    model,
    tools: [],
    systemPrompt: "sys",
    appendPrompt: () => [],
    cwd: "/",
    extensionFactories: [],
    persistence: secondOpened.persistence,
    openStorage: async () => durable.storage,
  });
  const reloadedText = JSON.stringify(secondLoop.agent.state.messages);
  assert.ok(reloadedText.includes("LEGACY_Q1") && reloadedText.includes("LEGACY_TOOL_RES") && reloadedText.includes("LEGACY_CUSTOM") && reloadedText.includes("NEW_A2"), "二次重开应从 OPFS 无损恢复迁移及新增历史");
  secondLoop.dispose();
  await durable.close();
});

test("P1: 旧会话迁移中途失败或中断时保留 IDB 原件，下次重开完整续迁且零重复", async () => {
  const { dbs } = installFakeIndexedDb();
  const { openPiSession } = await loadBundled<{ openPiSession: (id: string) => Promise<SessionLog> }>(
    "extension/src/inproc/pi-session-idb.ts",
  );
  const { DurableAgentLoop } = await loadBundled<typeof import("./durable-loop.js")>("agent/src/durable-loop.ts");

  const legacyLog = await openPiSession("p1-idb-partial-crash");
  await legacyLog.appendCustomEntry("sideagent-task-results-v1", { marker: "partial-ledger" });
  await legacyLog.appendMessage({ role: "user", content: "PARTIAL_Q1", timestamp: 100 });
  await legacyLog.appendMessage({ role: "custom", customType: "reading-handoff", display: false, content: "PARTIAL_CUSTOM", timestamp: 101 });
  await legacyLog.appendMessage({ role: "user", content: "PARTIAL_Q2", timestamp: 102 });

  const durable = reopenableStorage();
  let failCustomOnce = true;
  const flakyStorage = new Proxy(durable.storage, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (prop === "commit" && typeof value === "function") {
        return async (...args: unknown[]) => {
          if (failCustomOnce && JSON.stringify(args).includes("sideagent.custom")) {
            failCustomOnce = false;
            throw new Error("simulated crash mid-migration");
          }
          return (value as (...a: unknown[]) => Promise<unknown>).apply(target, args);
        };
      }
      return typeof value === "function" ? value.bind(target) : value;
    },
  });

  const firstOpened = await PiSessionPersistence.open(await openPiSession("p1-idb-partial-crash"));
  await assert.rejects(() => DurableAgentLoop.open({
    models: makeModels(),
    model,
    tools: [],
    systemPrompt: "sys",
    appendPrompt: () => [],
    cwd: "/",
    extensionFactories: [],
    persistence: firstOpened.persistence,
    messages: firstOpened.messages,
    openStorage: async () => flakyStorage,
  }), /simulated crash mid-migration/);

  const itemsStore = dbs.get("sideagent-session-data")!.get("items")!;
  const dumpAfterCrash = JSON.stringify([...itemsStore.entries()]);
  assert.ok(dumpAfterCrash.includes("PARTIAL_Q1") && dumpAfterCrash.includes("PARTIAL_CUSTOM") && dumpAfterCrash.includes("PARTIAL_Q2"), "迁移中断时绝不可删除 IDB 旧消息");

  const seenContexts: unknown[] = [];
  const streamSimple = (_m: unknown, context: unknown) => {
    seenContexts.push(context);
    const stream = createAssistantMessageEventStream();
    const reply: AssistantMessage = {
      role: "assistant", api: model.api, provider: model.provider, model: model.id, timestamp: 200, stopReason: "stop",
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      content: [{ type: "text", text: "RECOVERED_A3" }],
    };
    queueMicrotask(() => { stream.push({ type: "start", partial: reply }); stream.push({ type: "done", reason: "stop", message: reply }); stream.end(); });
    return stream;
  };

  const retryOpened = await PiSessionPersistence.open(await openPiSession("p1-idb-partial-crash"));
  assert.equal(retryOpened.messages.length, 3, "中断后重开 IDB 仍保留全部 3 条待迁消息");
  const recoveredLoop = await DurableAgentLoop.open({
    models: makeModels(model, streamSimple),
    model,
    tools: [],
    systemPrompt: "sys",
    appendPrompt: () => [],
    cwd: "/",
    extensionFactories: [],
    persistence: retryOpened.persistence,
    messages: retryOpened.messages,
    openStorage: async () => durable.storage,
  });
  await recoveredLoop.flushPersistence();

  assert.equal(recoveredLoop.agent.state.messages.length, 3, "续迁完成后应完整保留 3 条消息且无重复");
  const dumpAfterSuccess = JSON.stringify([...itemsStore.entries()]);
  assert.ok(!dumpAfterSuccess.includes("PARTIAL_Q1") && !dumpAfterSuccess.includes("PARTIAL_Q2"), "完整迁移并写入完成标记后应清理 IDB 旧消息");
  assert.ok(dumpAfterSuccess.includes("partial-ledger"), "清理后仍保留 IDB custom 账本");

  await recoveredLoop.prompt("FOLLOWUP_Q3");
  recoveredLoop.dispose();
  const sentStr = JSON.stringify(seenContexts[0]);
  assert.equal((sentStr.match(/PARTIAL_Q1/g) ?? []).length, 1, `PARTIAL_Q1 不应因上次半途写入而重复发给模型: ${sentStr}`);
  assert.ok(sentStr.includes("PARTIAL_CUSTOM") && sentStr.includes("PARTIAL_Q2"), "续迁后模型上下文必须包含全部旧消息");

  const thirdOpened = await PiSessionPersistence.open(await openPiSession("p1-idb-partial-crash"));
  const thirdLoop = await DurableAgentLoop.open({
    models: makeModels(model, streamSimple),
    model,
    tools: [],
    systemPrompt: "sys",
    appendPrompt: () => [],
    cwd: "/",
    extensionFactories: [],
    persistence: thirdOpened.persistence,
    openStorage: async () => durable.storage,
  });
  const thirdStr = JSON.stringify(thirdLoop.agent.state.messages);
  assert.equal((thirdStr.match(/PARTIAL_Q1/g) ?? []).length, 1, "再次重开不得重复加载上次中断的半途迁移条目");
  assert.ok(thirdStr.includes("PARTIAL_CUSTOM") && thirdStr.includes("PARTIAL_Q2") && thirdStr.includes("RECOVERED_A3"));
  thirdLoop.dispose();
  await durable.close();
});

test("B1: replaceHistory 优先按消息 timestamp 锚点定位，不误用 fromEnd 截错重复文本", async () => {
  const { DurableAgentLoop } = await loadBundled<typeof import("./durable-loop.js")>("agent/src/durable-loop.ts");
  const storage = new MemoryStorage();
  const loop = await DurableAgentLoop.open({
    models: makeModels(),
    model,
    tools: [],
    systemPrompt: "sys",
    appendPrompt: () => [],
    cwd: "/",
    extensionFactories: [],
    openStorage: async () => storage,
  });
  await loop.replaceHistory([
    { role: "user", text: "开头消息", timestamp: 500 },
    { role: "user", text: "好的", timestamp: 1000 },
    { role: "user", text: "中间消息", timestamp: 1500 },
    { role: "user", text: "好的", timestamp: 2000 },
    { role: "user", text: "好的", timestamp: 3000 },
  ]);
  const anchor = { role: "user" as const, text: "好的", fromEnd: 1, timestamp: 1000 };
  await loop.replaceHistory([{ role: "user", text: "新分支", timestamp: 4000 }], anchor);
  const texts = loop.agent.state.messages.map(m => "content" in m && typeof m.content === "string" ? m.content : "");
  loop.dispose();
  assert.deepEqual(texts, ["开头消息", "新分支"]);
});

test("B1: pi-session-idb 停止写入假 POSIX 目录记录，且仍能读取已有存档", async () => {
  const { dbs } = installFakeIndexedDb();
  const { openPiSession } = await loadBundled<{ openPiSession: (id: string) => Promise<SessionLog> }>(
    "extension/src/inproc/pi-session-idb.ts",
  );
  await openPiSession("new-conv-no-dirs");
  const store = dbs.get("sideagent-session-data")!.get("items")!;
  assert.equal(store.has("pi:/"), false, "不应再写入假目录 pi:/");
  assert.equal(store.has("pi:/sessions"), false, "不应再写入假目录 pi:/sessions");
  assert.equal(store.has("pi:/sessions/----"), false, "不应再写入假目录 pi:/sessions/----");

  const legacyKey = "pi:/sessions/----/2026-01-01T00-00-00-000Z_legacy-conv.jsonl";
  const legacyHeader = SessionLog.header("legacy-conv", 100);
  store.set("pi:/", { text: "", directory: true, modifiedAt: 100 });
  store.set("pi:/sessions", { text: "", directory: true, modifiedAt: 100 });
  store.set("pi:/sessions/----", { text: "", directory: true, modifiedAt: 100 });
  store.set(legacyKey, { text: legacyHeader, directory: false, modifiedAt: 100 });
  const legacyLog = await openPiSession("legacy-conv");
  await legacyLog.appendCustomEntry("legacy-ok", { v: 1 });
  const legacyEntries = await legacyLog.findEntriesOnBranch({ order: "oldestFirst" });
  assert.equal(legacyEntries.length, 1);
});

test("B1: PanelHistory.historyBoundary 携带首条保留轮次的 timestamp 锚点", async () => {
  const { PanelHistory } = await loadBundled<{
    PanelHistory: new () => {
      record: (item: unknown) => { seq: number; occurredAt: number };
      deleteEntries: (seqs: number[]) => number[];
      historyBoundary: () => { role: "user" | "assistant"; text: string; fromEnd: number; timestamp?: number } | undefined;
    };
  }>("extension/src/background/panel-history.ts");
  const history = new PanelHistory();
  const first = history.record({ kind: "user", text: "旧消息" });
  const second = history.record({ kind: "user", text: "好的" });
  history.record({ kind: "user", text: "好的" });
  history.deleteEntries([first.seq]);
  const boundary = history.historyBoundary();
  assert.ok(boundary);
  assert.equal(boundary.timestamp, second.occurredAt, "historyBoundary 应携带首条保留消息时间戳");
  assert.equal(boundary.fromEnd, 2);
});

test("B2: sendCustomMessage 经 DurableAgentLoop 落盘重启后保留 role=custom 与 customType 且不重复", async () => {
  const { DurableAgentLoop } = await loadBundled<typeof import("./durable-loop.js")>("agent/src/durable-loop.ts");
  const backing = new MemoryStorage();
  const storage = new Proxy(backing, {
    get(target, prop, receiver) {
      if (prop === "close") return async () => {};
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const openLoop = () => DurableAgentLoop.open({
    models: makeModels(),
    model,
    tools: [],
    systemPrompt: "sys",
    appendPrompt: () => [],
    cwd: "/",
    extensionFactories: [],
    openStorage: async () => storage,
  });
  const first = await openLoop();
  await first.sendCustomMessage({ customType: "reading-handoff", display: false, content: "阅读摘录甲" }, { triggerTurn: false });
  assert.equal(first.agent.state.messages.length, 1);
  first.dispose();

  for (let i = 0; i < 3; i++) {
    const reopened = await openLoop();
    const msgs = reopened.agent.state.messages;
    assert.equal(msgs.length, 1, `重启第 ${i + 1} 次后消息数量翻倍: ${JSON.stringify(msgs)}`);
    assert.equal(msgs[0]?.role, "custom");
    if (msgs[0]?.role === "custom") {
      assert.equal(msgs[0].customType, "reading-handoff");
      assert.equal(msgs[0].content, "阅读摘录甲");
      assert.equal(msgs[0].display, false);
    }
    reopened.dispose();
  }
  await backing.close(BACKGROUND_CONTEXT);
});

type SessionCtor = new (
  loop: AgentLoop,
  rpc: ToolRpc | null,
  callbacks: { emit: () => void; setStatus: () => void },
  models: ModelPort,
  handbackTimeoutMs: number,
) => {
  importReading: (transcript: import("../../shared/reading.js").ReadingTranscript) => Promise<void>;
  hasCorrectionWaiting: () => boolean;
};

test("B2: importReading 对旧版落盘为 role=user 的阅读记录也能双重去重", async () => {
  const { BrowserAgentSession } = await loadBundled<{ BrowserAgentSession: SessionCtor }>("agent/src/session.ts");
  const transcript = {
    threadId: "t1",
    source: {
      tabId: 1,
      url: "https://example.com/article",
      title: "测试文章",
      text: "正文",
      surrounding: "上下文",
      truncated: false,
    },
    turns: [{ question: "讲了什么", answer: "重点", state: "done" as const }],
  };
  const handoff = readingHandoffContext(transcript);
  let sent = 0;
  const fakeLoop = makeLoop({
    agent: { state: { messages: [{ role: "user", content: handoff, timestamp: 1 }], tools: [] }, continue: async () => {}, waitForIdle: async () => {} },
    sendCustomMessage: async () => { sent += 1; },
  });

  const session = new BrowserAgentSession(fakeLoop, null, { emit: () => {}, setStatus: () => {} }, makeModels(), 100);
  await session.importReading(transcript);
  assert.equal(sent, 0, "旧版 user 角色阅读记录不应重复追加");
});

test("B2: promptHandbackAfterStop 追加 @ 标签页文本后仍按锚点核销 pendingCorrections", async () => {
  const { BrowserAgentSession } = await loadBundled<{ BrowserAgentSession: SessionCtor }>("agent/src/session.ts");
  let listener: ((event: unknown) => void) | null = null;
  let prompted = "";
  const fakeLoop = makeLoop({
    subscribe: (fn: (event: unknown) => void) => { listener = fn; return () => { listener = null; }; },
    prompt: async (text: string) => {
      prompted = text;
      listener?.({ type: "message_start", message: { role: "user", content: `${text}\n[额外尾部注记]`, timestamp: Date.now() } });
    },
  });

  const session = new BrowserAgentSession(fakeLoop, null, { emit: () => {}, setStatus: () => {} }, makeModels(), 100);
  const internal = session as unknown as {
    subscribeEvents: () => void;
    pendingCorrections: Array<{ id: string; input: string | null; text: string }>;
    handbackDelivery: unknown;
    pendingHandback: unknown;
    controlEpoch: number;
    promptHandbackAfterStop: (epoch: number, text: string) => Promise<void>;
  };
  internal.subscribeEvents();
  internal.pendingCorrections.push({ id: "c1", input: "原始补充", text: "补充" });
  internal.handbackDelivery = { id: "hb-1", epoch: 1, anchor: "交还基础文本", ids: ["c1"] };
  internal.controlEpoch = 1;
  internal.pendingHandback = { epoch: 1, promise: Promise.resolve(true), resolve: () => {}, timer: null };
  await internal.promptHandbackAfterStop(1, "交还基础文本");
  assert.equal(prompted, "交还基础文本");
  assert.equal(session.hasCorrectionWaiting(), false, "追加尾部文本后 pendingCorrections 必须核销");
});

test("B3: js 只读本体统一（Excalidraw 提示词禁止 js 副作用写操作、js 不被写权限连坐且不计入写入）", async () => {
  const hint = siteHintFor("https://excalidraw.com/");
  assert.ok(hint);
  assert.equal(/__reactFiber|ClipboardEvent|async\s*\(\s*\)\s*=>/.test(hint.text), false);
  assert.ok(siteHintFor("https://app.excalidraw.com/"));
  assert.equal(siteHintFor("https://example.com/"), null);

  const rpc = new ToolRpc(frame => {
    if (frame.type === "tool_call") queueMicrotask(() => rpc.handleResult(frame.id, true, { value: 42 }, undefined, "executed"));
  });
  const tools = createBrowserTools(rpc, undefined, name => name === "js");
  const jsTool = tools.find(tool => tool.name === "js");
  assert.ok(jsTool);
  const res = await jsTool.execute("js-1", { code: "return 42" }, undefined, undefined, undefined as never);
  assert.match(JSON.stringify(res.content), /42/);

  const trail = new PageTrail();
  trail.begin({ tabId: 1, url: "https://example.com/" });
  trail.observe("js", { tabId: 1, code: 'btn.click(); el.value = "abc";' }, {});
  assert.equal(trail.writeActionCount(), 0);
  assert.deepEqual(typedValuesOf("js", { code: 'el.value = "secret"; const x = { value: "pw" };' }), []);
});

test("IV-4c: ToolRpc 穿插只读调用后 fill 仍命中 readTarget，并在出口一次性剥离 copyProof", async () => {
  const sent: Array<{ type: string; id: string; name?: string; params?: Record<string, unknown> }> = [];
  const proof = { tabId: 1, documentId: "doc-1", backendNodeId: 5, sha256: "a".repeat(64), chars: 4 };
  const rpc = new ToolRpc(frame => {
    sent.push(frame as typeof sent[number]);
    if (frame.type !== "tool_call") return;
    queueMicrotask(() => {
      if (frame.name === "read_element") {
        rpc.handleResult(frame.id, true, {
          tabId: frame.params.tabId,
          documentId: "doc-1",
          target: "@5",
          tagName: "input",
          value: "old",
          anchorSource: { type: "text", autocomplete: null },
          nodeIdentity: { kind: "ax", backendNodeId: 5 },
        }, undefined, "executed");
      } else if (frame.name === "fill") {
        rpc.handleResult(frame.id, true, { filled: true, copyProof: proof }, undefined, "executed");
      } else {
        rpc.handleResult(frame.id, true, { ok: true }, undefined, "executed");
      }
    });
  });

  await rpc.call("read_element", { tabId: 1, target: "@5" }, undefined, undefined, undefined, undefined, "re-1");
  await rpc.call("read_element", { tabId: 2, target: "@9" }, undefined, undefined, undefined, undefined, "re-2");
  await rpc.call("snapshot", { tabId: 1 });
  await rpc.call("read_elements", { tabId: 1, selector: "input" });
  await rpc.call("click", { tabId: 2, target: "@1" });

  rpc.prepareFillReadback("fill-1");
  const fillOut = await rpc.call("fill", { tabId: 1, target: "@5", value: "new" }, undefined, undefined, undefined, undefined, "fill-1");
  const fillFrame = sent.find(frame => frame.name === "fill");
  assert.equal(fillFrame?.params?.expectedDocumentId, "doc-1");
  assert.equal(fillFrame?.params?.expectedBackendNodeId, 5);
  assert.equal(fillOut && typeof fillOut === "object" && "copyProof" in fillOut, false, "RPC 出口必须剥离 copyProof");
  assert.deepEqual(rpc.getCopyProof("fill-1"), proof, "DispatchedCall 应保留 copyProof 供内部读取");

  await rpc.call("click", { tabId: 1, target: "@3" });
  rpc.prepareFillReadback("fill-2");
  await rpc.call("fill", { tabId: 1, target: "@5", value: "again" }, undefined, undefined, undefined, undefined, "fill-2");
  const fill2Frame = sent.filter(frame => frame.name === "fill")[1];
  assert.equal(fill2Frame?.params?.expectedDocumentId, undefined, "同页写操作后必须失效 readTarget");

  const recorded: unknown[] = [];
  const tools = createBrowserTools(rpc, undefined, undefined, {
    epoch: () => 0,
    canWrite: () => true,
    beforeCopy: async () => ({ record: value => { recorded.push(value); } }),
  });
  const fillTool = tools.find(tool => tool.name === "fill")!;
  const toolRes = await fillTool.execute("fill-3", { target: "@5", from: { target: "@8" } }, undefined, undefined, undefined as never);
  assert.equal("copyProof" in (toolRes.details as Record<string, unknown>), false);
  assert.deepEqual((recorded[0] as { copyProof?: unknown })?.copyProof, proof);

  let lateData: unknown, reply!: () => void;
  const lateRpc = new ToolRpc(frame => {
    if (frame.type !== "tool_call") return;
    reply = () => lateRpc.handleResult(frame.id, true, { filled: true, copyProof: proof }, undefined, "executed");
  });
  lateRpc.onLateResult = info => { lateData = info.data; };
  await assert.rejects(() => lateRpc.call("fill", { tabId: 1, target: "@5", value: "late" }, 0, undefined, undefined, undefined, "fill-late"));
  reply();
  assert.equal(lateData && typeof lateData === "object" && "copyProof" in lateData, false, "晚到 fill 结果也必须剥离 copyProof");
  assert.deepEqual(lateRpc.getCopyProof("fill-late"), proof);
});

test("III-4: read_attachment 分片偏移索引在 offset=0 命中首片且解耦 earlier: 缺失报错", async () => {
  const text = "[Page 1]\nalpha intro\n[Sheet: Revenue]\nbeta 100\n[Slide 3]\ngamma end";
  const tool = createReadAttachmentTool(
    () => [{
      type: "file",
      id: "f1",
      name: "deck.txt",
      format: "text",
      mimeType: "text/plain",
      size: text.length,
      sha256: "b".repeat(64),
      text,
      parts: { kind: "page", count: 3 },
    }],
    undefined,
    () => false,
    () => undefined,
  );
  const first = await tool.execute("r1", { name: "deck.txt", offset: 0 }, undefined, undefined, undefined as never);
  assert.match(JSON.stringify(first.content), /starting in Page 1/);
  const found = await tool.execute("r2", { name: "deck.txt", query: "gamma" }, undefined, undefined, undefined as never);
  assert.match(JSON.stringify(found.content), /Slide 3/);
  await assert.rejects(
    () => tool.execute("r3", { name: "earlier:missing-id" }, undefined, undefined, undefined as never),
    /历史记录/,
  );

  let seed = 4242;
  const nextRand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed;
  };
  const headers = ["Page", "Sheet: S", "Slide"];
  for (let trial = 0; trial < 20; trial += 1) {
    const count = 1 + (nextRand() % 12);
    const chunks = ["preamble\n"];
    for (let i = 1; i <= count; i += 1) {
      const kind = headers[nextRand() % 3]!;
      const label = kind === "Sheet: S" ? `[Sheet: S${i}]` : `[${kind} ${i}]`;
      chunks.push(`${label}\n${"body".repeat(1 + (nextRand() % 6))}\n`);
    }
    const doc = chunks.join("");
    const parts = indexDocumentParts(doc);
    for (let q = 0; q < 15; q += 1) {
      const offset = nextRand() % doc.length;
      const expected = parts.find(span => offset >= span.start && offset < span.end)?.label ?? null;
      assert.equal(partAtOffset(parts, offset), expected);
    }
    assert.equal(partAtOffset(parts, 0), null);
    assert.equal(partAtOffset(parts, doc.length), null);
  }
});

test("pi-durable 1.10: observeConversation 完整发出流式增量、工具参数与进度、多轮切换和中止标记", async () => {
  const { DurableAgentLoop } = await loadBundled<typeof import("./durable-loop.js")>("agent/src/durable-loop.ts");
  const { Type } = await import("typebox");
  let callIndex = 0;
  const seenContexts: unknown[] = [];
  let releaseAbortTool!: () => void;
  const abortToolStarted = new Promise<void>(resolve => { releaseAbortTool = resolve; });
  const makeUsage = () => ({ input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } });
  const baseAssistant = (stopReason: AssistantMessage["stopReason"], content: AssistantMessage["content"]): AssistantMessage => ({
    role: "assistant",
    content,
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: makeUsage(),
    stopReason,
    timestamp: 1000 + callIndex,
  });

  const streamSimple = (_m: unknown, context: unknown) => {
    const step = ++callIndex;
    seenContexts.push(context);
    const stream = createAssistantMessageEventStream();
    queueMicrotask(() => {
      if (step === 1) {
        const partial = baseAssistant("toolUse", [
          { type: "thinking", thinking: "先查一下" },
          { type: "text", text: "正在查询" },
          { type: "toolCall", id: "call-1", name: "lookup", arguments: { query: "abc" } },
        ]);
        stream.push({ type: "start", partial });
        stream.push({ type: "thinking_delta", contentIndex: 0, delta: "先查一下", partial });
        stream.push({ type: "text_delta", contentIndex: 1, delta: "正在查询", partial });
        stream.push({ type: "done", reason: "toolUse", message: partial });
      } else if (step === 2) {
        const partial = baseAssistant("stop", [{ type: "text", text: "查到了结果 42" }]);
        stream.push({ type: "start", partial });
        stream.push({ type: "text_delta", contentIndex: 0, delta: "查到了结果 42", partial });
        stream.push({ type: "done", reason: "stop", message: partial });
      } else {
        const partial = baseAssistant("toolUse", [
          { type: "toolCall", id: "call-abort", name: "hang", arguments: { wait: true } },
        ]);
        stream.push({ type: "start", partial });
        stream.push({ type: "done", reason: "toolUse", message: partial });
      }
      stream.end();
    });
    return stream;
  };

  const loop = await DurableAgentLoop.open({
    models: makeModels(model, streamSimple),
    model,
    tools: [
      {
        name: "lookup",
        label: "lookup",
        description: "lookup test",
        parameters: Type.Object({ query: Type.String() }),
        execute: async (_id, params, _signal, onUpdate) => {
          await onUpdate?.({ content: [], details: { stage: "halfway" } });
          return { content: [{ type: "text", text: `found:${(params as { query: string }).query}` }], details: { stage: "done" } };
        },
      },
      {
        name: "hang",
        label: "hang",
        description: "hang until aborted",
        parameters: Type.Object({ wait: Type.Boolean() }),
        execute: async (_id, _params, signal) => {
          releaseAbortTool();
          await new Promise<void>(resolve => {
            if (signal?.aborted) resolve();
            else signal?.addEventListener("abort", () => resolve(), { once: true });
          });
          return { content: [{ type: "text", text: "stopped" }], details: {} };
        },
      },
    ],
    systemPrompt: "sys",
    appendPrompt: () => [],
    cwd: "/",
    extensionFactories: [],
    openStorage: async () => new MemoryStorage(),
  });

  const events: Array<{ type: string; [key: string]: unknown }> = [];
  loop.subscribe(event => { events.push(event as unknown as { type: string; [key: string]: unknown }); });

  await loop.prompt("帮我查一下 abc");
  const types = events.map(event => event.type);
  assert.ok(types.includes("agent_start"), `缺少 agent_start: ${types.join(",")}`);
  assert.ok(types.includes("turn_start"), `缺少 turn_start: ${types.join(",")}`);
  assert.ok(types.includes("turn_end"), `缺少 turn_end: ${types.join(",")}`);
  assert.ok(types.includes("agent_end"), `缺少 agent_end: ${types.join(",")}`);
  const toolStart = events.find(event => event.type === "tool_execution_start");
  assert.equal(toolStart?.toolName, "lookup");
  assert.deepEqual(toolStart?.args, { query: "abc" }, "tool_execution_start 应保留模型传入的工具参数");
  const toolUpdate = events.find(event => event.type === "tool_execution_update");
  assert.deepEqual((toolUpdate?.partialResult as { details?: unknown })?.details, { stage: "halfway" }, "应收到工具进度更新");
  const toolEnd = events.find(event => event.type === "tool_execution_end");
  assert.equal(toolEnd?.toolName, "lookup");
  assert.equal(toolEnd?.isError, false);
  assert.match(JSON.stringify(toolEnd?.result), /found:abc/, "tool_execution_end 应带回工具输出内容");
  assert.match(JSON.stringify(seenContexts[1]), /found:abc/, "第二轮模型请求必须收到工具返回文本");
  const textDeltas = events
    .filter(event => event.type === "message_update" && (event.assistantMessageEvent as { type?: string })?.type === "text_delta")
    .map(event => (event.assistantMessageEvent as { delta?: string }).delta ?? "")
    .join("");
  assert.ok(textDeltas.includes("查到了结果 42"), `流式文本未完整送出: ${textDeltas}`);
  const settledOk = [...events].reverse().find(event => event.type === "agent_settled");
  assert.equal(settledOk?.aborted, false, "正常完成时 agent_settled.aborted 应为 false");

  events.length = 0;
  const abortedRun = loop.prompt("开始挂起任务").catch(() => {});
  await abortToolStarted;
  await loop.abort();
  await abortedRun;
  const settledAborted = [...events].reverse().find(event => event.type === "agent_settled");
  assert.equal(settledAborted?.aborted, true, "中止任务后 agent_settled.aborted 应为 true");
  loop.dispose();
});

test("一次回复里的几个动作：有改动网页的就按先后做，只是查看的一起做；中途停下，后面的不再做", async () => {
  const { DurableAgentLoop } = await loadBundled<typeof import("./durable-loop.js")>("agent/src/durable-loop.ts");
  const { Type } = await import("typebox");
  const log: string[] = [];
  let round: string[] = [], onStart = (_name: string): void => {}, readStarted = (): void => {};
  // WHY: 不靠“谁先睡醒”判断是不是同时做；机器忙时先后会颠倒。
  const besideRead = () => Promise.race([new Promise<void>(done => { readStarted = done; }), new Promise(done => setTimeout(done, 2_000))]);
  const streamSimple = () => {
    const stream = createAssistantMessageEventStream(), names = round;
    round = [];
    const message: AssistantMessage = {
      role: "assistant", api: model.api, provider: model.provider, model: model.id, timestamp: Date.now(), stopReason: names.length ? "toolUse" : "stop",
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      content: names.length ? names.map((name, i) => ({ type: "toolCall" as const, id: `${name}-${i}-${log.length}`, name, arguments: {} })) : [{ type: "text", text: "完成" }],
    };
    queueMicrotask(() => { stream.push({ type: "start", partial: message }); stream.push({ type: "done", reason: names.length ? "toolUse" : "stop", message }); stream.end(); });
    return stream;
  };
  const loop = await DurableAgentLoop.open({
    models: makeModels(model, streamSimple),
    model,
    tools: ["fill", "click", "read_element", "fetch"].map(name => ({
      name, label: name, description: name, parameters: Type.Object({}),
      execute: async () => { log.push(`+${name}`); onStart(name); if (name === "read_element") readStarted(); await (name === "fetch" ? besideRead() : Promise.resolve()); log.push(`-${name}`); return { content: [{ type: "text" as const, text: "ok" }], details: {} }; },
    })),
    systemPrompt: "sys", appendPrompt: () => [], cwd: "/", extensionFactories: [], openStorage: async () => new MemoryStorage(),
  });
  const run = async (names: string[]): Promise<string> => { log.length = 0; round = names; await loop.prompt("做").catch(() => {}); return log.join(" "); };

  assert.equal(await run(["fill", "click", "read_element"]), "+fill -fill +click -click +read_element -read_element");
  assert.match(await run(["fetch", "read_element"]), /^\+fetch \+read_element -/);
  onStart = name => { if (name === "fill") void loop.abort(); };
  assert.ok(!(await run(["fill", "click"])).includes("click"), "停下以后没有再点");
  loop.dispose();
});

test("onViewChange 增量尾部切片与 emitUnsent 非前缀改写重置行为一致", async () => {
  const { DurableAgentLoop } = await loadBundled<typeof import("./durable-loop.js")>("agent/src/durable-loop.ts");
  const streamSimple = () => {
    const stream = createAssistantMessageEventStream();
    const partial: AssistantMessage = {
      role: "assistant", api: model.api, provider: model.provider, model: model.id, timestamp: Date.now(), stopReason: "stop",
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      content: [{ type: "text", text: "草稿前缀" }],
    };
    queueMicrotask(() => {
      stream.push({ type: "start", partial });
      stream.push({ type: "text_delta", contentIndex: 0, delta: "草稿前缀", partial });
      const finalMsg: AssistantMessage = { ...partial, content: [{ type: "text", text: "完全改写后的终稿" }] };
      stream.push({ type: "done", reason: "stop", message: finalMsg });
      stream.end();
    });
    return stream;
  };
  const loop = await DurableAgentLoop.open({
    models: makeModels(model, streamSimple), model, tools: [],
    systemPrompt: "sys", appendPrompt: () => [], cwd: "/", extensionFactories: [],
    openStorage: async () => new MemoryStorage(),
  });
  const deltas: string[] = [];
  loop.subscribe(event => {
    if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") {
      deltas.push(event.assistantMessageEvent.delta);
    }
  });
  await loop.prompt("测试非前缀终稿替换");
  loop.dispose();
  assert.equal(deltas.at(-1), "完全改写后的终稿");
});
