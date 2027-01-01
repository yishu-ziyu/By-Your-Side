import assert from "node:assert/strict";
import test from "node:test";
import type { ConversationSummary, ServerMessage } from "../../shared/protocol.js";
import type { TaskProgressSnapshot } from "../../shared/voice.js";
import { ConversationManager } from "./conversation-manager.js";
import { TaskRecordStore } from "./task-record-store.js";

const saved = (id: string): ConversationSummary => ({ id, title: `标题 ${id}`, createdAt: 1, updatedAt: 1, state: "idle", mode: "act" });

function savedWatch(now: number): TaskProgressSnapshot {
  return {
    conversationId: "c-continuation", observedAt: now, state: "idle", goal: "持续关注", startedAt: now - 5000,
    runId: "run-cont", active: [], lastAction: null, successVerified: false, results: [],
    continuation: {
      schema: 1, id: "cont-1", goalVersion: 1, controlVersion: 0, state: "WAITING_CONDITION", mode: "watch",
      tabId: 1, url: "https://example.com/", documentId: "doc-1",
      condition: { target: "#s", property: "text", operator: "contains", expected: "ok", goalItem: "done", description: "等完成" },
      createdAt: now - 5000, expiresAt: now + 60_000, observations: 0, maxObservations: 100, activeMs: 0, maxActiveMs: 60_000,
      modelCalls: 0, maxModelCalls: 30, pollMs: 2000, baseline: "a".repeat(64), observedVersion: "a".repeat(64),
      processingVersion: null, processedVersion: null, pendingVersion: null, requestId: null, segmentStartedAt: null,
    },
  };
}

function runtime(opts?: { persisted?: TaskProgressSnapshot | null; onAvailableModels?: () => void }) {
  return {
    rpc: { rejectAll() {}, notifyWait() {}, waitingForUser: () => false, continuationPage: undefined },
    control: { abortTeam() {}, teamView: () => null, isGroupHeld: () => false },
    session: {
      modelName: () => "demo/model", availableModels: async () => { opts?.onAvailableModels?.(); return []; }, thinkingInfo: () => null, setThinking() {}, emitThinkingLevel() {},
      isStreaming: () => false, isHeld: () => false, abort() {}, modelOrigin: () => null,
      readPersistedTaskResults: () => opts?.persisted ?? null,
    },
    handleMessage() {},
    dispose() {},
  };
}

function start(ids: string[], opens: (id: string) => boolean) {
  const emitted: ServerMessage[] = [];
  let index = ids.map(saved);
  const lengths: number[] = [];
  const manager = new ConversationManager(
    async id => { if (!opens(id)) throw new Error("读不出来"); return runtime() as never; },
    message => emitted.push(message),
    { load: () => index, save(next) { index = next; lengths.push(next.length); }, saveReading() {} },
  );

  return { manager, emitted, lengths, ids: () => index.map(item => item.id).sort() };
}

const all = ["default", "c1", "c2", "c3", "c4", "c5", "c6", "c7", "c8"];

test("一个旧会话打不开：助手照常启动，所有会话都还在列表里", async () => {
  const app = start(all, id => id !== "c4");
  await app.manager.ensureDefault();
  assert.deepEqual(app.ids(), [...all].sort());
  assert.ok(app.lengths.every(length => length === all.length), "恢复到一半时也不能把短了的列表存下来");
  await app.manager.handleMessage({ type: "conversation_list", requestId: "r" });
  const shown = app.emitted.find(message => message.type === "conversation_list");
  assert.ok(shown?.type === "conversation_list" && shown.conversations.some(item => item.id === "c4"));
  app.manager.dispose();
});

test("打不开的会话，用户再去用它时重新打开；还是不行就说清楚内容没丢", async () => {
  let healthy = false;
  const app = start(["default", "c1"], id => id !== "c1" || healthy);
  await app.manager.ensureDefault();
  await assert.rejects(app.manager.handleMessage({ type: "set_model", conversationId: "c1", model: "demo/model" }), /暂时打不开/);
  healthy = true;
  await app.manager.handleMessage({ type: "set_model", conversationId: "c1", model: "demo/model" });
  assert.deepEqual(app.manager.list().map(item => [item.id, item.title]).sort(), [["c1", "标题 c1"], ["default", "标题 default"]]);
  app.manager.dispose();
});

test("清空全部会话时，打不开的那个也一起清掉", async () => {
  const app = start(["default", "c1"], id => id !== "c1");
  await app.manager.ensureDefault();
  await app.manager.handleMessage({ type: "conversations_clear", requestId: "clear" });
  assert.deepEqual(app.ids(), ["default"]);
  app.manager.dispose();
});

test("读任务记录失败一次后，再试能打开", async () => {
  const app = start(["default"], () => true);
  const real = app.manager.taskRecords.findExecution.bind(app.manager.taskRecords);
  let failures = 2;
  app.manager.taskRecords.findExecution = async (...args) => { if (failures-- > 0) throw new Error("读取失败"); return real(...args); };
  await assert.rejects(app.manager.ensureDefault(), /读取失败/);
  assert.equal((await app.manager.ensureDefault()).summary.id, "default");
  app.manager.dispose();
});

test("冷启动仅按需恢复活跃与未完结会话，其余静态历史留待点击时透明打开，replayState 共用单次模型清单查询", async () => {
  const opened: string[] = [];
  const emitted: ServerMessage[] = [];
  let availableModelCalls = 0;
  let taskDocReads = 0;
  const now = Date.now();
  const summaries: ConversationSummary[] = [
    { ...saved("default"), model: "demo/model" },
    { ...saved("c-interrupted"), model: "demo/model", runId: "run-int" },
    { ...saved("c-continuation"), model: "demo/model", runId: "run-cont", continuing: true },
    ...Array.from({ length: 17 }, (_, i) => ({ ...saved(`idle-${i}`), model: "demo/model" })),
  ];
  let savedCatalog = structuredClone(summaries);
  let catalogSaves = 0;
  let rawTasks = JSON.stringify({
    format: 1,
    tasks: [
      { id: "t-int", originConversationId: "c-interrupted", executionConversationId: "c-interrupted", runId: "run-int", goal: "中断任务", revision: 0, controlVersion: 1, state: "running", updatedAt: now },
      { id: "t-cont", originConversationId: "c-continuation", executionConversationId: "c-continuation", runId: "run-cont", goal: "持续关注", revision: 0, controlVersion: 0, state: "waiting", updatedAt: now - 10 },
      { id: "t-old", originConversationId: "idle-0", executionConversationId: "idle-0", runId: "run-old", goal: "旧任务", revision: 1, controlVersion: 0, state: "completed", updatedAt: now - 100 },
    ],
  });

  const taskRecords = new TaskRecordStore({
    read: async () => { taskDocReads += 1; return rawTasks; },
    write: async (text) => { rawTasks = text; },
    exclusive: async (fn) => fn(),
  });

  const persistedById = new Map<string, TaskProgressSnapshot>([
    ["c-interrupted", {
      conversationId: "c-interrupted", observedAt: now, state: "running", goal: "中断任务", startedAt: now - 5000,
      runId: "run-int", active: [], lastAction: null, successVerified: false, results: [],
      recoveryInput: { requirements: ["中断任务"], attachmentKeys: [] },
    }],
    ["c-continuation", savedWatch(now)],
  ]);

  const manager = new ConversationManager(
    async (id) => {
      opened.push(id);
      return runtime({ persisted: persistedById.get(id) ?? null, onAvailableModels: () => { availableModelCalls += 1; } }) as never;
    },
    (msg) => emitted.push(msg),
    { load: () => structuredClone(savedCatalog), save(next) { catalogSaves += 1; savedCatalog = structuredClone(next); }, saveReading() {} },
  );
  manager.taskRecords = taskRecords;
  manager.continuationEnabled = () => true;

  await manager.ensureDefault();
  assert.deepEqual(opened.sort(), ["c-continuation", "c-interrupted", "default"]);
  assert.equal(manager.list().length, 3);
  assert.equal(manager.catalog().length, 20);
  assert.equal(manager.getTaskProgress("c-interrupted")?.state, "interrupted");
  assert.equal(manager.list().find(c => c.id === "c-interrupted")?.checkpoint, "interrupted");
  assert.equal(manager.getTaskProgress("c-continuation")?.continuation?.state, "WAITING_CONDITION");
  assert.equal(taskDocReads, 1, "TaskRecordStore 冷启动及多次查找只应读取底层文档 1 次");
  assert.ok(catalogSaves <= 1, `冷启动批量恢复应合并目录保存（实际 ${catalogSaves} 次）`);

  await manager.handleMessage({ type: "task_view_query", conversationId: "idle-5", requestId: "open-lazy" });
  assert.equal(manager.list().length, 4);
  assert.ok(manager.get("idle-5"), "点击历史会话时应透明按需打开");

  availableModelCalls = 0;
  const replayed: ServerMessage[] = [];
  await new Promise<void>((resolve) => {
    let modelInfos = 0;
    manager.replayState((msg) => {
      replayed.push(msg);
      if (msg.type === "model_info" && ++modelInfos >= 4) resolve();
    });
  });
  assert.equal(availableModelCalls, 1, "replayState 对全部已打开会话应共用单次 availableModels()");
  assert.equal(taskDocReads, 1, "后续按需打开历史会话也应命中 TaskRecordStore 内存缓存");
  manager.dispose();
});

test("旧目录已完成任务仍可能在监听，升级时恢复一次并记下其余历史无需再开", async () => {
  const now = Date.now();
  let catalog: ConversationSummary[] = [saved("default"), { ...saved("c-continuation"), runId: "run-cont" }, { ...saved("finished"), runId: "run-old" }];
  const watch = savedWatch(now);
  const startLegacy = async () => {
    const manager = new ConversationManager(
      async id => runtime({ persisted: id === "c-continuation" ? watch : null }) as never,
      () => {},
      { load: () => structuredClone(catalog), save(next) { catalog = structuredClone(next); }, saveReading() {} },
    );
    manager.taskRecords = new TaskRecordStore({
      read: async () => JSON.stringify({ format: 1, tasks: [
        { id: "t-cont", originConversationId: "c-continuation", executionConversationId: "c-continuation", runId: "run-cont", goal: "持续关注", revision: 0, controlVersion: 0, state: "completed", updatedAt: now },
      ] }),
      write: async () => {}, exclusive: async fn => fn(),
    });
    manager.continuationEnabled = () => true;
    await manager.ensureDefault();
    return manager;
  };
  const first = await startLegacy();
  assert.equal(first.getTaskProgress("c-continuation")?.continuation?.state, "WAITING_CONDITION");
  assert.equal(catalog.find(c => c.id === "c-continuation")?.continuing, true);
  assert.equal(catalog.find(c => c.id === "finished")?.continuing, false);
  first.dispose();
  const second = await startLegacy();
  assert.equal(second.getTaskProgress("c-continuation")?.continuation?.state, "WAITING_CONDITION");
  assert.ok(!second.get("finished"));
  second.dispose();
});

test("未打开的历史任务向语音暴露已保存的控制版本，首次查状态不误判过期", async () => {
  const now = Date.now();
  const summary = { ...saved("past"), runId: "run-past", continuing: false };
  const snapshot: TaskProgressSnapshot = {
    conversationId: "past", observedAt: now, state: "idle", goal: "历史查询", startedAt: now - 5000,
    runId: "run-past", active: [], lastAction: null, successVerified: false, results: [],
  };
  const manager = new ConversationManager(
    async id => runtime({ persisted: id === "past" ? snapshot : null }) as never, () => {},
    { load: () => [saved("default"), summary], save() {}, saveReading() {} },
  );
  manager.taskRecords = new TaskRecordStore();
  for (const [runId, controlVersion] of [["run-past", 3], ["older", 6]] as const) {
    await manager.taskRecords.put({ id: "t-" + runId, originConversationId: "past", executionConversationId: "past", runId, goal: "历史查询", revision: 0, controlVersion, state: "completed", updatedAt: now - controlVersion });
  }
  try {
    await manager.ensureDefault();
    assert.ok(!manager.get("past"));
    const target = manager.voiceTargets().find(t => t.id === "past")!;
    assert.equal(target.controlVersion, 3);
    const receipt = await manager.dispatchTaskAction({
      requestId: "check", conversationId: target.id, source: "voice", action: "status",
      expectedRunId: target.runId, expectedControlVersion: target.controlVersion,
    });
    assert.equal(receipt.status, "applied");
  } finally { manager.dispose(); }
});

test("同时打开同一会话只读一次划词记录，读取失败可重试，导入前不会提前可用", async () => {
  const reads: string[] = [];
  const imported: string[] = [];
  const transcript = { threadId: "t", source: { title: "页", url: "https://example.com", text: "摘录", surrounding: "", truncated: false, tabId: 1 }, turns: [] };
  let failOnce = true;
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  let entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const manager = new ConversationManager(
    async id => {
      const base = runtime();
      return { ...base, session: { ...base.session, async importReading(value: unknown) {
        assert.deepEqual(value, transcript);
        imported.push(id);
      } } } as never;
    },
    () => {},
    {
      load: () => [saved("c1"), saved("c2")], save() {}, saveReading() {},
      async readingFor(id) {
        reads.push(id);
        if (failOnce) { failOnce = false; throw new Error("断开"); }
        entered();
        await hold;
        return transcript;
      },
    },
  );
  await manager.ensureDefault();
  assert.deepEqual(reads, []);
  await assert.rejects(manager.ensureOpen("c1"), /暂时打不开/);
  const first = manager.ensureOpen("c1");
  await started;
  const second = manager.ensureOpen("c1");
  assert.deepEqual(manager.list().map(row => row.id), ["default"]);
  release();
  assert.equal(await first, await second);
  assert.deepEqual(reads, ["c1", "c1"]);
  assert.deepEqual(imported, ["c1"]);
  manager.dispose();
});

test("休眠前等待保存，并在保存期间重新核对任务和接管", async () => {
  const app = start(["default"], () => true);
  const entry = await app.manager.ensureDefault();
  let streaming = true;
  let held = false;
  let flushes = 0;
  Object.assign(entry.runtime.session, {
    isStreaming: () => streaming,
    isHeld: () => held,
    flushPersistence: async () => { if (++flushes === 1) held = true; },
  });
  assert.equal(await app.manager.prepareSleep(), false);
  assert.equal(flushes, 0);
  streaming = false;
  assert.equal(await app.manager.prepareSleep(), false);
  assert.equal(flushes, 1);
  held = false;
  assert.equal(await app.manager.prepareSleep(), true);
  app.manager.dispose();
});

test("P1: 冷启动预恢复串行限流为 1，旧版探测写回 continuing:false 后即刻卸载释放", async () => {
  const now = Date.now();
  let inFlight = 0;
  let maxConcurrent = 0;
  const disposed: string[] = [];
  const flushed: string[] = [];
  const watch = savedWatch(now);
  let catalog: ConversationSummary[] = [
    saved("default"),
    { ...saved("legacy-1"), runId: "run-1" },
    { ...saved("legacy-2"), runId: "run-2" },
    { ...saved("legacy-3"), runId: "run-3" },
    { ...saved("c-continuation"), runId: "run-cont" },
  ];

  const manager = new ConversationManager(
    async (id) => {
      inFlight += 1;
      maxConcurrent = Math.max(maxConcurrent, inFlight);
      await new Promise(resolve => setTimeout(resolve, 5));
      inFlight -= 1;
      const base = runtime({ persisted: id === "c-continuation" ? watch : null });
      return {
        ...base,
        session: { ...base.session, flushPersistence: async () => { flushed.push(id); } },
        dispose() { disposed.push(id); },
      } as never;
    },
    () => {},
    { load: () => structuredClone(catalog), save(next) { catalog = structuredClone(next); }, saveReading() {} },
  );
  manager.continuationEnabled = () => true;

  await manager.ensureDefault();
  assert.equal(maxConcurrent, 1, "冷启动预恢复必须串行（并发度 1）避免反序列化尖峰叠加");
  assert.deepEqual(disposed.sort(), ["legacy-1", "legacy-2", "legacy-3"], "写回 continuing:false 的旧探测会话应即刻释放");
  assert.deepEqual(flushed.sort(), ["legacy-1", "legacy-2", "legacy-3"], "卸载旧探测会话前应完成持久化落盘");
  assert.deepEqual(manager.list().map(c => c.id).sort(), ["c-continuation", "default"], "仅默认会话与真实监听会话保留在内存中");
  for (const id of ["legacy-1", "legacy-2", "legacy-3"]) {
    assert.equal(catalog.find(c => c.id === id)?.continuing, false, `${id} 应在目录中持久化 continuing:false`);
  }
  assert.equal(catalog.find(c => c.id === "c-continuation")?.continuing, true);
  manager.dispose();
});

test("P1: 运行期非活跃 idle 会话按 LRU=2 驱逐，保留活跃与选中会话并支持透明重开 default", async () => {
  const now = Date.now();
  const opened: string[] = [];
  const disposed: string[] = [];
  const flushed: string[] = [];
  let storeLoads = 0;
  let catalog: ConversationSummary[] = [
    saved("default"),
    { ...saved("c-watch"), runId: "run-watch", continuing: true },
    { ...saved("c-interrupted"), runId: "run-int" },
    ...["c1", "c2", "c3", "c4"].map(id => ({ ...saved(id), continuing: false })),
  ];
  const watch = { ...savedWatch(now), conversationId: "c-watch", runId: "run-watch" };
  const persistedById = new Map<string, TaskProgressSnapshot>([
    ["c-watch", watch],
    ["c-interrupted", {
      conversationId: "c-interrupted", observedAt: now, state: "running", goal: "中断任务", startedAt: now - 5000,
      runId: "run-int", active: [], lastAction: null, successVerified: false, results: [],
      recoveryInput: { requirements: ["中断任务"], attachmentKeys: [] },
    }],
    ["default", {
      conversationId: "default", observedAt: now, state: "idle", goal: "默认历史任务", startedAt: now - 9000,
      runId: "run-default", active: [], lastAction: null, successVerified: false, results: [],
    }],
  ]);

  const manager = new ConversationManager(
    async (id) => {
      opened.push(id);
      const base = runtime({ persisted: persistedById.get(id) ?? null });
      return {
        ...base,
        session: { ...base.session, flushPersistence: async () => { flushed.push(id); } },
        dispose() { disposed.push(id); },
      } as never;
    },
    () => {},
    { load: () => { storeLoads += 1; return structuredClone(catalog); }, save(next) { catalog = structuredClone(next); }, saveReading() {} },
  );
  manager.taskRecords = new TaskRecordStore();
  await manager.taskRecords.put({
    id: "t-int", originConversationId: "c-interrupted", executionConversationId: "c-interrupted",
    runId: "run-int", goal: "中断任务", revision: 0, controlVersion: 1, state: "running", updatedAt: now,
  });
  await manager.taskRecords.put({
    id: "t-default", originConversationId: "default", executionConversationId: "default",
    runId: "run-default", goal: "默认历史任务", revision: 0, controlVersion: 4, state: "completed", updatedAt: now - 50,
  });
  manager.continuationEnabled = () => true;

  await manager.ensureDefault();
  assert.equal(storeLoads, 1);

  await manager.handleMessage({ type: "task_view_query", conversationId: "default", requestId: "sel-0" });
  await manager.handleMessage({ type: "task_view_query", conversationId: "c1", requestId: "sel-1" });
  await manager.handleMessage({ type: "task_view_query", conversationId: "c2", requestId: "sel-2" });
  assert.deepEqual(disposed, [], "选中会话之外仅 2 个 idle 会话时不应驱逐");

  await manager.handleMessage({ type: "task_view_query", conversationId: "c3", requestId: "sel-3" });
  assert.deepEqual(disposed, ["default"], "超过 LRU=2 应先卸载最久未用的 idle 会话 default");
  assert.deepEqual(flushed, ["default"], "卸载前必须先调用 flushPersistence");
  assert.ok(manager.get("c-watch") && manager.get("c-interrupted"), "监听与中断会话绝不能被 LRU 驱逐");
  assert.equal(manager.catalog().length, 7, "已卸载会话必须继续保留在目录中");

  manager.renameConversation("default", "改名后的默认会话");

  await manager.handleMessage({ type: "task_view_query", conversationId: "c4", requestId: "sel-4" });
  assert.deepEqual(disposed, ["default", "c1"], "切到 c4 应驱逐 c1，保留 c2 与 c3");

  const openedBeforeInstantSwitch = opened.length;
  await manager.handleMessage({ type: "task_view_query", conversationId: "c3", requestId: "sel-3-hit" });
  await manager.handleMessage({ type: "task_view_query", conversationId: "c4", requestId: "sel-4-hit" });
  assert.equal(opened.length, openedBeforeInstantSwitch, "最近 2 个非活跃 idle 会话切换应零重开瞬切");

  await manager.handleMessage({ type: "task_view_query", conversationId: "default", requestId: "sel-default-reopen" });
  assert.equal(storeLoads, 1, "重开被驱逐的 default 不得重新触发整库冷启动恢复");
  assert.ok(manager.get("default"), "切回 default 应透明重开");
  assert.equal(manager.get("default")?.summary.title, "改名后的默认会话", "重开应保留卸载期间的改名");
  assert.equal(manager.getTaskProgress("default")?.runId, "run-default", "重开应完整恢复持久化任务进度");
  assert.equal(manager.getTaskProgress("default")?.controlVersion, 4, "重开应保持控制版本单调不回退");
  assert.deepEqual(disposed, ["default", "c1", "c2"], "重开 default 后应驱逐最旧的 c2");
  manager.dispose();
});

test("P1: 卸载前 flushPersistence 期间被重新选中，自动中止卸载不释放运行时", async () => {
  const disposed: string[] = [];
  let releaseFlush!: () => void;
  let flushEntered!: () => void;
  const flushStarted = new Promise<void>(resolve => { flushEntered = resolve; });
  const flushGate = new Promise<void>(resolve => { releaseFlush = resolve; });

  const manager = new ConversationManager(
    async (id) => {
      const base = runtime();
      return {
        ...base,
        session: {
          ...base.session,
          flushPersistence: id === "default"
            ? async () => { flushEntered(); await flushGate; }
            : async () => {},
        },
        dispose() { disposed.push(id); },
      } as never;
    },
    () => {},
    { load: () => [saved("default"), saved("c1"), saved("c2"), saved("c3")], save() {}, saveReading() {} },
  );

  await manager.ensureDefault();
  await manager.handleMessage({ type: "task_view_query", conversationId: "c1", requestId: "r1" });
  await manager.handleMessage({ type: "task_view_query", conversationId: "c2", requestId: "r2" });

  const switchingToC3 = manager.handleMessage({ type: "task_view_query", conversationId: "c3", requestId: "r3" });
  await flushStarted;
  await manager.handleMessage({ type: "task_view_query", conversationId: "default", requestId: "r-back" });
  releaseFlush();
  await switchingToC3;

  assert.ok(!disposed.includes("default"), "flush 期间被切回的 default 不得被误卸载");
  assert.ok(manager.get("default"), "切回后 default 运行时必须保持存活");
  manager.dispose();
});

test("P1: 经 conversation_create 创建后被 LRU 驱逐再删除，重放原 requestId 仍不可复活", async () => {
  const emitted: ServerMessage[] = [];
  const manager = new ConversationManager(
    async () => runtime() as never,
    msg => emitted.push(msg),
    { load: () => [], save() {}, saveReading() {} },
  );
  await manager.ensureDefault();
  await manager.handleMessage({ type: "conversation_create", requestId: "req-a", title: "会话A" });
  const idA = manager.catalog().find(c => c.title === "会话A")!.id;
  await manager.handleMessage({ type: "conversation_create", requestId: "req-b", title: "会话B" });
  await manager.handleMessage({ type: "conversation_create", requestId: "req-c", title: "会话C" });
  await manager.handleMessage({ type: "conversation_create", requestId: "req-d", title: "会话D" });
  assert.equal(manager.get(idA), undefined, "最旧的会话A应已被 LRU 驱逐到 unopened");

  await manager.deleteConversation(idA);
  emitted.length = 0;
  await manager.handleMessage({ type: "conversation_create", requestId: "req-a", title: "会话A" });
  assert.equal(emitted.some(m => m.type === "conversation_created"), false, "删除被驱逐会话后重放原创建请求不得复活");
  assert.equal(manager.catalog().some(c => c.id === idA), false);
  manager.dispose();
});

test("P1: 语音 resumeReadOnly=status 查询已被 LRU 驱逐的目标会话时按需透明重开并回答", async () => {
  const now = Date.now();
  let composedFacts = "";
  const persistedDefault: TaskProgressSnapshot = {
    conversationId: "default", observedAt: now, state: "idle", goal: "历史查价任务", startedAt: now - 5000,
    runId: "run-price", active: [], lastAction: null, successVerified: false, results: [],
  };
  const manager = new ConversationManager(
    async (id) => {
      const base = runtime({ persisted: id === "default" ? persistedDefault : null });
      return {
        ...base,
        session: {
          ...base.session,
          voiceTaskEvidence: (snap: TaskProgressSnapshot) => ({ goal: snap.goal, runId: snap.runId }),
          composeUserDelivery: async (input: { facts: string }) => {
            composedFacts = input.facts;
            return "历史查价任务已完成。";
          },
        },
      } as never;
    },
    () => {},
    { load: () => [saved("default"), saved("c1"), saved("c2"), saved("c3")], save() {}, saveReading() {} },
  );

  await manager.ensureDefault();
  await manager.handleMessage({ type: "task_view_query", conversationId: "default", requestId: "s0" });
  await manager.handleMessage({ type: "task_view_query", conversationId: "c1", requestId: "s1" });
  await manager.handleMessage({ type: "task_view_query", conversationId: "c2", requestId: "s2" });
  await manager.handleMessage({ type: "task_view_query", conversationId: "c3", requestId: "s3" });
  assert.equal(manager.get("default"), undefined, "default 应已被 LRU 驱逐至 unopened");

  const result = await manager.routeVoiceInput("c3", "刚才那个查价怎么样了", () => true, {
    voiceId: "v1",
    turn: 2,
    requestId: "vr-status",
    runId: null,
    resumeReadOnly: "status",
    resumeTargetId: "default",
  });

  assert.equal(result.kind, "none", "应成功透明重开并回答状态，而非返回 clarify 不可用");
  assert.equal(result.resumeReadOnly, "status");
  assert.equal(result.spokenText, "历史查价任务已完成。");
  assert.ok(composedFacts.includes("历史查价任务"), "重开后应向语音答复提供已恢复的目标任务事实");
  assert.ok(manager.get("default"), "查询后 default 应已透明重开");
  manager.dispose();
});

test("P1: 带 reading 的 conversation_create 在导入未完成期间不被并发新建会话 LRU 驱逐且正常回执", async () => {
  const events: Array<{ type: string; requestId?: string; conversationId?: string }> = [];
  let releaseImport!: () => void;
  const importGate = new Promise<void>(resolve => { releaseImport = resolve; });
  let importStarted!: () => void;
  const waitImportStarted = new Promise<void>(resolve => { importStarted = resolve; });
  const savedReadings: string[] = [];
  let index: ConversationSummary[] = [];

  const manager = new ConversationManager(
    async () => {
      const rt = runtime();
      return {
        ...rt,
        session: {
          ...rt.session,
          importReading: async () => {
            importStarted();
            await importGate;
          },
        },
      } as never;
    },
    (event) => { events.push(event as { type: string; requestId?: string; conversationId?: string }); },
    {
      load: () => index,
      save(next) { index = next; },
      saveReading(id) { savedReadings.push(id); },
    },
  );

  await manager.ensureDefault();
  const reading = {
    threadId: "t-create",
    source: { tabId: 1, url: "https://example.com/a", title: "示例", text: "正文", surrounding: "上下文", truncated: false },
    turns: [{ question: "问", answer: "答", state: "done" as const }],
  };

  const createWithReading = manager.handleMessage({ type: "conversation_create", requestId: "req-reading", title: "划词续聊", reading });
  await waitImportStarted;
  const retrySameRequest = manager.handleMessage({ type: "conversation_create", requestId: "req-reading", title: "划词续聊", reading });

  await manager.handleMessage({ type: "conversation_create", requestId: "req-other-1", title: "其他 1" });
  await manager.handleMessage({ type: "conversation_create", requestId: "req-other-2", title: "其他 2" });
  await manager.handleMessage({ type: "conversation_create", requestId: "req-other-3", title: "其他 3" });

  releaseImport();
  await Promise.all([createWithReading, retrySameRequest]);

  const createdEvents = events.filter(e => e.type === "conversation_created" && e.requestId === "req-reading");
  assert.equal(createdEvents.length, 2, `初次创建与并发重试都应收到 conversation_created 回执，实际 ${createdEvents.length}`);
  assert.equal(createdEvents[0]?.conversationId, createdEvents[1]?.conversationId);
  assert.equal(savedReadings.length, 1, "阅读上下文应落盘一次");
  manager.dispose();
});
