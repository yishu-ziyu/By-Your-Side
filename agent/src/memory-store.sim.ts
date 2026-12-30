import assert from "node:assert/strict";
import { test } from "node:test";
import { InProcessLock, type DocumentPersistence } from "./document-persistence.js";
import { ExtensionHost, type HookMessage } from "./extension-host.js";
import { RUN_CONTEXT_HEADER } from "./context-fit.js";
import { extractHostMemoryRefs, hostMemorySources } from "./memory-injection.js";
import { MemoryRuntime, usePendingMemoryJudgments, usePausedMemory } from "./memory-runtime.js";
import { MemoryStore } from "./memory-store.js";
import { TaskHistoryStore } from "./task-history.js";
import { MEMORY_FORMAT_VERSION, type MemoryEntry } from "../../shared/memory.js";
import type { TaskHistoryEntry } from "../../shared/task-history.js";

function instrumentedDoc(initial: string | null = null) {
  let text = initial;
  const lock = new InProcessLock();
  let reads = 0;
  let writes = 0;
  let failNextWrite = false;
  const doc: DocumentPersistence = {
    async read() { reads += 1; return text; },
    exclusive: fn => lock.run(fn),
    async write(next, commitGuard) {
      if (commitGuard && !commitGuard()) throw new Error("Write unauthorized");
      if (failNextWrite) { failNextWrite = false; throw new Error("Simulated write failure"); }
      writes += 1;
      text = next;
    },
  };
  return {
    doc,
    get reads() { return reads; },
    get writes() { return writes; },
    get raw() { return text; },
    setRaw(next: string | null) { text = next; },
    failWriteOnce() { failNextWrite = true; },
  };
}

function makeMemory(id: string, text: string): MemoryEntry {
  const now = Date.now();
  return {
    id,
    factId: id,
    version: 1,
    text,
    scope: { kind: "all" },
    sourceConversationId: "seed",
    createdAt: now - 10_000,
    updatedAt: now - 5_000,
    kind: "profile",
    useCount: 0,
    status: "active",
    formatVersion: MEMORY_FORMAT_VERSION,
  };
}

function makeTask(id: string, goal: string): TaskHistoryEntry {
  const now = Date.now();
  return {
    id,
    conversationId: "seed",
    goal,
    revisions: [],
    hosts: ["shop.example"],
    outcome: "complete",
    summary: `Summary for ${id}`,
    done: `Done ${id}`,
    unfinished: [],
    startedAt: now - 5_000,
    endedAt: now,
    useCount: 0,
  };
}

test("MemoryStore 与 TaskHistoryStore 读缓存命中且隔离调用方原地改写，invalidateCache 强制重读", async () => {
  const memDoc = instrumentedDoc(JSON.stringify({
    format: MEMORY_FORMAT_VERSION,
    rev: 7,
    methodRev: 2,
    entries: [makeMemory("m1", "默认用简体中文"), makeMemory("m2", "表格列出对比指标")],
    forgottenExperiences: [],
  }) + "\n");
  const taskDoc = instrumentedDoc(JSON.stringify({
    format: 1,
    tasks: [makeTask("t1", "对比咖啡机价格"), makeTask("t2", "整理行程单")],
  }) + "\n");

  const store = new MemoryStore(memDoc.doc);
  const history = new TaskHistoryStore(taskDoc.doc);

  const firstList = await store.list();
  assert.equal(memDoc.reads, 1);
  firstList[0]!.text = "被外部篡改";
  assert.equal((await store.list())[0]!.text, "默认用简体中文", "list 返回副本，外部改动不得污染缓存");
  assert.equal(await store.currentRev(), 7);
  assert.equal(await store.methodRevision(), 2);
  assert.equal((await store.peekByIds(["m2"])).length, 1);
  assert.equal(memDoc.reads, 1, "缓存命中期间不得重复读底层文档");

  const firstTasks = await history.list();
  assert.equal(taskDoc.reads, 1);
  firstTasks[0]!.hosts.push("mutated.example");
  assert.deepEqual((await history.list())[0]!.hosts, ["shop.example"]);
  assert.equal((await history.peekByIds(["t1"])).length, 1);
  assert.equal(taskDoc.reads, 1);

  memDoc.setRaw(JSON.stringify({
    format: MEMORY_FORMAT_VERSION,
    rev: 9,
    methodRev: 2,
    entries: [makeMemory("m3", "新导入的记忆")],
    forgottenExperiences: [],
  }) + "\n");
  taskDoc.setRaw(JSON.stringify({ format: 1, tasks: [makeTask("t3", "新导入的任务")] }) + "\n");

  store.invalidateCache();
  history.invalidateCache();

  assert.deepEqual((await store.list()).map(e => e.id), ["m3"]);
  assert.equal(await store.currentRev(), 9);
  assert.equal(memDoc.reads, 2);
  assert.deepEqual((await history.list()).map(t => t.id), ["t3"]);
  assert.equal(taskDoc.reads, 2);
});

test("已存下的记忆关系对不上时照常能读，之后也能继续修改", async () => {
  const at = (id: string, factId: string, replacedBy?: string): MemoryEntry => ({ ...makeMemory(id, `内容 ${id}`), factId, ...(replacedBy ? { status: "replaced" as const, replacedBy } : {}) });
  const broken = [
    [at("a", "f"), at("b", "f")],
    [at("a", "f", "gone"), at("b", "g")],
    [at("a", "f", "b"), at("b", "g")],
    [at("a", "f", "c"), at("c", "f", "a"), at("b", "g")],
  ];

  for (const entries of broken) {
    const { doc } = instrumentedDoc(JSON.stringify({ format: MEMORY_FORMAT_VERSION, rev: 1, entries }));
    const store = new MemoryStore(doc);
    const read = await store.list();
    assert.deepEqual(read.map(entry => [entry.id, entry.factId, entry.text]).sort(), entries.map(entry => [entry.id, entry.factId, entry.text]).sort());
    const facts = read.filter(entry => entry.status === "active").map(entry => entry.factId);
    assert.equal(new Set(facts).size, facts.length, "一件事只留一个当前值");
    const active = read.find(entry => entry.status === "active")!;
    await store.setNotHere({ id: active.id, expectedVersion: active.version, hostname: "a.example", off: true });
    assert.deepEqual((await new MemoryStore(doc).list()).find(entry => entry.id === active.id)?.notOnHosts, ["a.example"]);
  }
});

test("记忆关系修好以后，忘掉一件事仍会删掉它的旧内容，别的事不受影响", async () => {
  const entries: MemoryEntry[] = [
    { ...makeMemory("a", "旧地址"), factId: "f", status: "replaced", replacedBy: "gone" },
    { ...makeMemory("b", "新地址"), factId: "f" },
    { ...makeMemory("x", "喜欢深色"), factId: "g", replacedBy: "y" },
    { ...makeMemory("y", "住北京"), factId: "h" },
  ];
  const { doc } = instrumentedDoc(JSON.stringify({ format: MEMORY_FORMAT_VERSION, rev: 1, entries }));
  const store = new MemoryStore(doc);
  const target = (await store.list()).find(entry => entry.id === "b")!;
  await store.forget({ id: target.id, expectedVersion: target.version });
  assert.deepEqual((await store.list()).map(entry => [entry.id, entry.status]), [["x", "active"], ["y", "active"]]);
});

test("markUsed 延迟合并写回且在 MEMORY_RESTORED 恢复前自动取消，防止旧计数覆盖新备份", async () => {
  const listeners: Array<(msg: unknown) => void> = [];
  const prevChrome = (globalThis as { chrome?: unknown }).chrome;
  Object.assign(globalThis, {
    chrome: {
      runtime: {
        onMessage: { addListener: (fn: (msg: unknown) => void) => { listeners.push(fn); } },
      },
    },
  });

  try {
    const memDoc = instrumentedDoc(JSON.stringify({
      format: MEMORY_FORMAT_VERSION,
      rev: 3,
      methodRev: 0,
      entries: [makeMemory("old-1", "旧记忆一")],
      forgottenExperiences: [],
    }) + "\n");
    const taskDoc = instrumentedDoc(JSON.stringify({
      format: 1,
      tasks: [makeTask("old-task", "旧任务")],
    }) + "\n");

    const store = new MemoryStore(memDoc.doc);
    const history = new TaskHistoryStore(taskDoc.doc);

    const used = await store.markUsed([{ id: "old-1", version: 1 }]);
    assert.equal(used.length, 1);
    assert.equal(used[0]!.useCount, 1);
    assert.equal(await store.currentRev(), 4);
    assert.equal(memDoc.writes, 0, "markUsed 延迟写回，不立即阻塞落盘");

    await history.markUsed(["old-task"], Date.now());
    assert.equal((await history.list())[0]!.useCount, 1);
    assert.equal(taskDoc.writes, 0);

    memDoc.setRaw(JSON.stringify({
      format: MEMORY_FORMAT_VERSION,
      rev: 20,
      methodRev: 1,
      entries: [makeMemory("restored-1", "备份恢复后的记忆")],
      forgottenExperiences: [],
    }) + "\n");
    taskDoc.setRaw(JSON.stringify({ format: 1, tasks: [makeTask("restored-task", "恢复后的任务")] }) + "\n");

    const vMemBefore = store.contentVersion();
    const vTaskBefore = history.contentVersion();
    for (const listener of listeners) listener({ type: "memory_backup_restored" });

    assert.notEqual(store.contentVersion(), vMemBefore);
    assert.notEqual(history.contentVersion(), vTaskBefore);

    await store.flushPendingUsage();
    await history.flushPendingUsage();
    assert.equal(memDoc.writes, 0, "备份恢复后不得将旧的延迟计数写回覆盖恢复结果");
    assert.equal(taskDoc.writes, 0);

    assert.deepEqual((await store.list()).map(e => e.id), ["restored-1"]);
    assert.deepEqual((await history.list()).map(t => t.id), ["restored-task"]);

    await store.markUsed([{ id: "restored-1", version: 1 }]);
    await store.flushPendingUsage();
    assert.equal(memDoc.writes, 1, "正常 flushPendingUsage 将合并计数落盘");
    assert.ok(memDoc.raw!.includes('"useCount":1'));
  } finally {
    if (prevChrome === undefined) Reflect.deleteProperty(globalThis, "chrome");
    else Object.assign(globalThis, { chrome: prevChrome });
  }
});

test("写入失败时清空缓存，下一次读取从底层重新同步；MemoryRuntime 仅按引用 ID 计算指纹且命中缓存", async () => {
  const entries = Array.from({ length: 120 }, (_, i) => makeMemory(`mem-${i}`, `偏好条目 ${i}`));
  const memDoc = instrumentedDoc(JSON.stringify({
    format: MEMORY_FORMAT_VERSION,
    rev: 1,
    methodRev: 0,
    entries,
    forgottenExperiences: [],
  }) + "\n");

  const store = new MemoryStore(memDoc.doc);
  await store.list();
  memDoc.failWriteOnce();
  await assert.rejects(() => store.forget({ id: "mem-0", expectedVersion: 1 }), /Simulated write failure/);
  const readsAfterFailure = memDoc.reads;
  assert.equal((await store.list()).length, 120);
  assert.equal(memDoc.reads, readsAfterFailure + 1, "写失败后必须失效缓存并重新读取底层");

  const runtime = new MemoryRuntime(store, "c-hot", () => {});
  const host = new ExtensionHost({ factories: [runtime.extension()], allTools: () => [], activeToolNames: () => [], abort: () => {} });
  runtime.beginUserTurn("按我的偏好条目 0 整理一下", { tabId: 1, title: "T", url: "https://example.test/" });
  const started = await host.beforeAgentStart("按我的偏好条目 0 整理一下", "base");
  const msgs: HookMessage[] = [
    { role: "user", customType: "run-context", content: `${RUN_CONTEXT_HEADER}\n\n${started.context.join("\n\n")}` },
    { role: "user", content: "普通提问" },
  ];

  const refs = extractHostMemoryRefs(msgs);
  assert.equal(refs.hasHostMemory, true);
  assert.ok(refs.memoryIds.size > 0 && refs.memoryIds.size < 120);

  let shaCalls = 0;
  const origDigest = globalThis.crypto.subtle.digest.bind(globalThis.crypto.subtle);
  Object.defineProperty(globalThis.crypto.subtle, "digest", {
    configurable: true,
    value: (algo: AlgorithmIdentifier, data: BufferSource) => {
      shaCalls += 1;
      return origDigest(algo, data);
    },
  });
  try {
    const readsBefore = memDoc.reads;
    for (let r = 0; r < 10; r += 1) {
      const view = await host.context(msgs);
      assert.equal(view[0], msgs[0], "未改动时应复用原消息引用");
    }
    assert.equal(memDoc.reads, readsBefore, "连续 10 轮模型调用不得再读底层存储");
    assert.equal(shaCalls, 0, "已注入记忆在后续 10 轮模型调用中应 100% 命中指纹缓存");

    const plainOnly: HookMessage[] = [{ role: "user", content: "无宿主记忆的普通消息" }];
    await host.context(plainOnly);
    assert.equal(shaCalls, 0);

    const freshEntry = makeMemory("mem-fresh-check", "校验指纹缓存复用");
    const firstSources = await hostMemorySources([freshEntry], []);
    const callsAfterFirst = shaCalls;
    const secondSources = await hostMemorySources([{ ...freshEntry }], []);
    assert.deepEqual(secondSources, firstSources);
    assert.equal(shaCalls, callsAfterFirst, "相同指纹的克隆对象也应命中 SHA-256 缓存");
  } finally {
    Object.defineProperty(globalThis.crypto.subtle, "digest", { configurable: true, value: origDigest });
    runtime.invalidateUserTurn();
  }
});

test("恢复已落盘但通知尚未到达，排队的使用计数不得覆盖新记忆或任务", async () => {
  const memory = (id: string) => JSON.stringify({ format: MEMORY_FORMAT_VERSION, rev: 4, methodRev: 0, entries: [makeMemory(id, id)], forgottenExperiences: [] });
  const tasks = (id: string) => JSON.stringify({ format: 1, tasks: [makeTask(id, id)] });
  const memDoc = instrumentedDoc(memory("old"));
  const taskDoc = instrumentedDoc(tasks("old"));
  const store = new MemoryStore(memDoc.doc);
  const history = new TaskHistoryStore(taskDoc.doc);
  await store.markUsed([{ id: "old", version: 1 }]);
  await history.markUsed(["old"], Date.now());
  const restored = [memory("restored"), tasks("restored")];
  await Promise.all([
    memDoc.doc.exclusive(async () => memDoc.setRaw(restored[0]!)),
    taskDoc.doc.exclusive(async () => taskDoc.setRaw(restored[1]!)),
    store.flushPendingUsage(), history.flushPendingUsage(),
  ]);
  assert.deepEqual([memDoc.raw, taskDoc.raw], restored);
  assert.deepEqual((await store.list()).map(item => item.id), ["restored"]);
  assert.deepEqual((await history.list()).map(item => item.id), ["restored"]);
});

test("评测模式跳过写入时任务不可见，恢复正常后不得混入个人历史", async () => {
  const doc = instrumentedDoc(JSON.stringify({ format: 1, tasks: [makeTask("user", "个人任务")] }));
  let paused = true;
  const history = new TaskHistoryStore({
    read: doc.doc.read, exclusive: doc.doc.exclusive,
    write: async text => { if (!paused) await doc.doc.write(text); },
  });
  await history.record(makeTask("evaluation", "评测任务"));
  assert.deepEqual((await history.list()).map(t => t.id), ["user"]);
  paused = false;
  await history.record(makeTask("next", "继续工作"));
  assert.deepEqual((await new TaskHistoryStore(doc.doc).list()).map(t => t.id).sort(), ["next", "user"]);
});

test("恢复通知到达前的普通修改基于恢复后的文档，评测期间不累积使用计数", async () => {
  const memory = (id: string) => JSON.stringify({ format: MEMORY_FORMAT_VERSION, rev: 1, entries: [makeMemory(id, id)], forgottenExperiences: [] });
  const memDoc = instrumentedDoc(memory("old"));
  const store = new MemoryStore(memDoc.doc);
  await store.list();
  memDoc.setRaw(memory("fresh"));
  await assert.rejects(store.forget({ id: "old", expectedVersion: 1 }));
  assert.deepEqual((await store.list()).map(entry => entry.id), ["fresh"]);
  const tasks = (id: string) => JSON.stringify({ format: 1, tasks: [makeTask(id, id)] });
  const taskDoc = instrumentedDoc(tasks("old"));
  let paused = true;
  const history = new TaskHistoryStore(taskDoc.doc, () => paused);
  await history.list();
  await history.markUsed(["old"], Date.now());
  assert.equal((await history.list())[0]!.useCount, 0);
  paused = false;
  taskDoc.setRaw(tasks("fresh"));
  await history.record(makeTask("next", "新任务"));
  assert.deepEqual((await history.list()).map(task => task.id).sort(), ["fresh", "next"]);
});

test("两个会话并发使用不同或相同记忆时，所有已确认计数都保留到落盘", async () => {
  const doc = instrumentedDoc(JSON.stringify({ format: MEMORY_FORMAT_VERSION, rev: 1, entries: [makeMemory("a", "甲"), makeMemory("b", "乙")] }));
  const store = new MemoryStore(doc.doc);
  await store.list();
  await Promise.all(["a", "b", "a"].map(id => store.markUsed([{ id, version: 1 }])));
  assert.deepEqual((await store.list()).map(m => m.useCount), [2, 1]);
  await store.flushPendingUsage();
  store.invalidateCache();
  assert.deepEqual((await store.list()).map(m => m.useCount), [2, 1]);
});

test("评测期间能读偏好，但恢复正常模式以后也不能补写该次使用计数", async () => {
  const doc = instrumentedDoc(JSON.stringify({ format: MEMORY_FORMAT_VERSION, rev: 1, entries: [makeMemory("lang", "默认用简体中文")] }));
  let paused = true;
  const store = usePausedMemory(new MemoryStore(doc.doc), () => paused);
  const runtime = new MemoryRuntime(store, "check", () => {});
  const host = new ExtensionHost({ factories: [runtime.extension()], allTools: () => [], activeToolNames: () => [], abort: () => {} });
  runtime.beginUserTurn("用简体中文整理一下", { tabId: 1, title: "T", url: "https://example.test/" });
  const started = await host.beforeAgentStart("用简体中文整理一下", "base");
  assert.match(started.context.join(" "), /默认用简体中文/);
  assert.equal((await store.list())[0]!.useCount, 0);
  paused = false;
  await store.flushPendingUsage();
  assert.equal(doc.writes, 0);
  await store.markUsed([{ id: "lang", version: 1 }]);
  await store.flushPendingUsage();
  assert.equal(doc.writes, 1);
});

test("冷启动并发使用和修改不同记忆，两笔更新都保留到落盘", async () => {
  const doc = instrumentedDoc(JSON.stringify({ format: MEMORY_FORMAT_VERSION, rev: 1, entries: [makeMemory("a", "甲"), makeMemory("b", "乙")] }));
  const store = new MemoryStore(doc.doc);
  const [used] = await Promise.all([
    store.markUsed([{ id: "a", version: 1 }]),
    new MemoryStore(doc.doc).update({ id: "b", expectedVersion: 1, text: "已修改", scope: { kind: "all" } }),
  ]);
  assert.equal(used[0]?.useCount, 1);
  await store.flushPendingUsage();
  store.invalidateCache();
  const entries = await store.list();
  assert.equal(entries.find(e => e.id === "a")?.useCount, 1);
  assert.equal(entries.find(e => e.id === "b")?.text, "已修改");
});

test("冷启动并发使用和新增任务时保留使用次数", async () => {
  const doc = instrumentedDoc(JSON.stringify({ format: 1, tasks: [makeTask("old", "之前的任务")] }));
  const history = new TaskHistoryStore(doc.doc);
  await Promise.all([history.markUsed(["old"], Date.now()), new TaskHistoryStore(doc.doc).record(makeTask("new", "新任务"))]);
  await history.flushPendingUsage();
  history.invalidateCache();
  const tasks = await history.list();
  assert.equal(tasks.find(t => t.id === "old")?.useCount, 1);
  assert.ok(tasks.some(t => t.id === "new"));
});

test("历史查询也按当前站点过滤过去的记忆，但不隐藏允许查看的旧记录", async () => {
  const past = (id: string) => ({ ...makeMemory(id, '记录-' + id), kind: 'past' });
  const doc = instrumentedDoc(JSON.stringify({ format: MEMORY_FORMAT_VERSION, rev: 1, entries: [
    past("global"), { ...past("other"), scope: { kind: "site", hostname: "else.example" } },
    { ...past("hidden"), notOnHosts: ["site.example"] }, { ...past("here"), scope: { kind: "site", hostname: "site.example" } },
  ] }));
  const runtime = new MemoryRuntime(new MemoryStore(doc.doc), "cur", () => {}, undefined, { history: new TaskHistoryStore(instrumentedDoc().doc) });
  runtime.beginUserTurn("之前做过什么", { tabId: 1, title: "", url: "https://site.example/page" });
  const out = JSON.stringify((await runtime.tools()[0]!.execute("id", { action: "history" } as never, undefined, undefined, undefined as never)).content);
  assert.match(out, /记录-global/);
  assert.match(out, /记录-here/);
  assert.doesNotMatch(out, /记录-other|记录-hidden/);
});

test("暂停个人记忆后，后台恢复不领取待判断任务、不调用模型", async () => {
  const pending = instrumentedDoc(JSON.stringify({ items: [{ conversationId: "old", key: "pending", text: "我的偏好", attempts: 0, nextAt: 1, at: 1 }], done: [], userWriteAt: {} }));
  const store = usePausedMemory(usePendingMemoryJudgments(new MemoryStore(instrumentedDoc().doc), pending.doc), () => true);
  let calls = 0;
  new MemoryRuntime(store, "old", () => {}, async () => { calls++; throw new Error("paused"); });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual([pending.writes, calls], [0, 0]);
});
