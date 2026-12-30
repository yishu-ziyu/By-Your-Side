import test from "node:test";
import assert from "node:assert/strict";
import { ReadingProviderError } from "./reading.js";
import { ConversationManager } from "./conversation-manager.js";
import type { ConversationPersistence } from "./conversation-persistence.js";
import type { ConversationSummary, ServerMessage } from "../../shared/protocol.js";

function fakeRuntime(id: string, disposed: string[], readings: string[]) {
  return {
    rpc: {
      rejectAll() {},
      notifyWait() {},
      waitingForUser: () => false,
      continuationPage: undefined,
    },
    control: {
      abortTeam() {},
      teamView: () => null,
      isGroupHeld: () => false,
      stopMembersForForeignTakeover: async () => {},
      setTabCoordinator() {},
      setIdleOwnerCheck() {},
    },
    session: {
      modelName: () => "demo/model",
      availableModels: async () => [],
      thinkingInfo: () => null,
      setThinking() {},
      emitThinkingLevel() {},
      isStreaming: () => false,
      isHeld: () => false,
      keepsRunAfterDisconnect: false,
      abort() {},
      importReading: async () => { readings.push(id); },
      modelOrigin: () => null,
      warmPageObservation: async () => {},
      warmPromptCache: async () => {},
    },
    handleMessage() {},
    dispose() { disposed.push(id); },
  };
}

test("clearAll drains and invalidates in-flight conversation_create", async () => {
  const emitted: ServerMessage[] = [];
  const disposed: string[] = [];
  const importedReadings: string[] = [];
  const savedReadings: string[] = [];
  let savedSummaries: ConversationSummary[] = [];
  let cleared = 0;

  let creating!: () => void;
  const secondStarted = new Promise<void>(resolve => { creating = resolve; });
  let releaseSecond!: () => void;
  const secondGate = new Promise<void>((resolve) => { releaseSecond = resolve; });
  let createCalls = 0;

  const store: ConversationPersistence = {
    load: () => savedSummaries,
    save(next) { savedSummaries = next; },
    saveReading(id) { savedReadings.push(id); },
    clear() { cleared += 1; savedSummaries = []; },
  };

  const manager = new ConversationManager(
    async (id) => {
      createCalls += 1;
      if (id !== "default") { creating(); await secondGate; }
      return fakeRuntime(id, disposed, importedReadings) as never;
    },
    (msg) => emitted.push(msg),
    store,
  );

  await manager.ensureDefault();

  const createPromise = manager.handleMessage({
    type: "conversation_create",
    requestId: "req-create-race",
    title: "将被清空的会话",
    reading: {
      threadId: "t-1",
      source: { title: "页", url: "https://example.com", text: "摘录", surrounding: "", truncated: false, tabId: 1 },
      turns: [{ question: "问", answer: "答", state: "done" }],
    },
  });

  await secondStarted;
  const clearPromise = manager.handleMessage({ type: "conversations_clear", requestId: "req-clear" });
  releaseSecond();

  await Promise.all([createPromise, clearPromise]);

  assert.equal(cleared, 1, "clearAll 应清空持久化存储");
  assert.equal(createCalls, 3, "应包含初始 default、竞态新会话、清空后的新 default");
  assert.deepEqual(manager.list().map((c) => c.id), ["default"], "清空后只能剩下全新的 default 会话");
  assert.equal(importedReadings.length, 0, "被清空作废的会话不能导入阅读记录");
  assert.equal(savedReadings.length, 0, "被清空作废的会话不能落盘阅读记录");
  assert.equal(
    emitted.some((m) => m.type === "conversation_created" && m.requestId === "req-create-race"),
    false,
    "被清空作废的会话不能广播 conversation_created",
  );
  assert.ok(disposed.some((id) => id !== "default"), "竞态创建的旧 runtime 必须被 dispose");
  assert.ok(
    emitted.some((m) => m.type === "conversations_cleared" && m.requestId === "req-clear" && m.ok),
    "应返回 conversations_cleared ok",
  );
  manager.dispose();
});

test("clearAll wipes dispatcher receipts so replayState does not resurrect deleted text", async () => {
  const emitted: ServerMessage[] = [];
  const manager = new ConversationManager(
    async (id) => fakeRuntime(id, [], []) as never,
    (msg) => emitted.push(msg),
  );

  await manager.ensureDefault();
  await manager.dispatcher.dispatch(
    {
      requestId: "req-old-secret",
      conversationId: "default",
      source: "text",
      action: "start",
      expectedRunId: null,
      text: "旧的敏感任务内容",
    },
    "旧任务",
    async () => ({ status: "rejected", message: "旧任务被拒绝：旧的敏感任务内容", runId: null }),
  );

  const beforeClear: ServerMessage[] = [];
  manager.replayState((msg) => beforeClear.push(msg));
  assert.ok(
    JSON.stringify(beforeClear).includes("旧的敏感任务内容"),
    "清空前 replayState 应包含旧回执内容",
  );

  await manager.clearAll();

  const afterClear: ServerMessage[] = [];
  manager.replayState((msg) => afterClear.push(msg));
  assert.equal(
    JSON.stringify(afterClear).includes("旧的敏感任务内容"),
    false,
    "清空后 replayState 不能再重放旧任务回执",
  );
  manager.dispose();
});

test("streaming text deltas do not trigger redundant task result persistence in ConversationManager pump", async () => {
  let persistCalls = 0;
  let pumpEmit!: (msg: ServerMessage) => void;

  const manager = new ConversationManager(
    async (id, emit) => {
      pumpEmit = emit;
      const base = fakeRuntime(id, [], []);
      return {
        ...base,
        session: {
          ...base.session,
          persistTaskResults: () => {
            persistCalls += 1;
          },
        },
      } as never;
    },
    () => {},
  );

  await manager.ensureDefault();
  persistCalls = 0;

  pumpEmit({ type: "agent_event", event: { kind: "agent_start" } });
  for (let i = 0; i < 20; i++) {
    pumpEmit({ type: "agent_event", event: { kind: "text_delta", delta: `块${i}` } });
    pumpEmit({ type: "agent_event", event: { kind: "thinking_delta", delta: `思${i}` } });
  }

  assert.equal(persistCalls, 1, "agent_start 后连续收到流式 delta 不应重复触发 persistTaskResults");
  manager.dispose();
});

test("clearAll aborts active reading requests so cleared threads stop streaming", async () => {
  const emitted: ServerMessage[] = [];
  let readingSignal: AbortSignal | undefined;
  let releaseReading!: () => void;
  const readingGate = new Promise<void>((resolve) => { releaseReading = resolve; });

  const manager = new ConversationManager(
    async (id) => {
      const base = fakeRuntime(id, [], []);
      return {
        ...base,
        session: {
          ...base.session,
          answerReading: async (_transcript: unknown, signal: AbortSignal, onText: (t: string) => void) => {
            readingSignal = signal;
            onText("前半句");
            await readingGate;
            onText("清空后不应发出的后半句");
            return "清空后不应发出的后半句";
          },
        },
      } as never;
    },
    (msg) => emitted.push(msg),
  );

  await manager.ensureDefault();
  const running = manager.handleMessage({
    type: "reading_request",
    requestId: "read-1",
    transcript: {
      threadId: "thread-1",
      source: { title: "页", url: "https://example.com", text: "原文", surrounding: "", truncated: false, tabId: 1 },
      turns: [{ question: "解释", answer: "", state: "pending" }],
    },
  });

  await new Promise((done) => setTimeout(done, 10));
  assert.equal(readingSignal?.aborted, false);

  await manager.clearAll();
  assert.equal(readingSignal?.aborted, true, "clearAll 必须立即中止在途划词阅读请求");

  const countAfterClear = emitted.length;
  releaseReading();
  await running;

  const leaked = emitted.slice(countAfterClear).some(
    (m) => m.type === "reading_event" && m.text.includes("清空后不应发出"),
  );
  assert.equal(leaked, false, "clearAll 后旧阅读流不能再向外推送内容");
  manager.dispose();
});

test("清空时有一段对话没写完：照样清空，之后的对话正常", async () => {
  const emitted: ServerMessage[] = [], pumps: Array<(message: ServerMessage) => void> = [];
  const manager = new ConversationManager(async (id, emit) => {
    pumps.push(emit);
    const runtime = fakeRuntime(id, [], []);
    return { ...runtime, session: { ...runtime.session, flushPersistence: async () => { throw new Error("磁盘满了"); } } } as never;
  }, message => emitted.push(message));
  await manager.ensureDefault();
  await manager.handleMessage({ type: "conversations_clear", requestId: "clear" });
  assert.ok(emitted.some(message => message.type === "conversations_cleared" && message.ok));
  emitted.length = 0;
  pumps.at(-1)!({ type: "status", state: "running" });
  assert.ok(emitted.some(message => message.type === "status"));
  manager.dispose();
});

test("空白侧栏划词借用默认模型，重试也不新建对话或导入选段", async () => {
  const emitted: ServerMessage[] = [], imports: string[] = [];
  let attempts = 0;
  const manager = new ConversationManager(async id => {
    const base = fakeRuntime(id, [], imports);
    return { ...base, session: { ...base.session,
      judgeReadingKind: async () => "claim",
      answerReading: async () => {
        if (!attempts++) throw new Error("private provider details");
        return "遮住重要内容或被屏幕边缘截断时。";
      },
    } } as never;
  }, msg => emitted.push(msg));
  try {
    await manager.ensureDefault();
    const conversationId = "blank-draft";
    await manager.handleMessage({ type: "reading_kind", requestId: "kind", conversationId, selection: "a claim" });
    for (const requestId of ["first", "retry"]) {
      await manager.handleMessage({ type: "reading_request", conversationId, requestId, transcript: {
        threadId: "t", source: { title: "指南", url: "https://example.com", text: "原文", surrounding: "", truncated: false, tabId: 1 },
        turns: [{ question: "什么时候改变方向？", answer: "", state: "pending" }],
      } });
    }
    const events = emitted.filter(m => m.type === "reading_event");
    assert.deepEqual(events.map(m => m.state), ["pending", "error", "pending", "done"]);
    assert.doesNotMatch(events[1]!.error!, /private provider/);
    assert.match(events.at(-1)!.text, /屏幕边缘/);
    assert.ok(emitted.some(m => m.type === "reading_kind_result" && m.kind === "claim"));
    assert.equal(manager.get(conversationId), undefined);
    assert.deepEqual(imports, []);
  } finally { manager.dispose(); }
});

test("划词服务错误只显示故障类别，不把服务端原文送到页面", () => {
  assert.equal(new ReadingProviderError("401 unauthorized private", "openai-codex/test").message, "ChatGPT 登录已失效");
  assert.equal(new ReadingProviderError("network error private", "custom/test").message, "连不上模型服务");
  assert.equal(new ReadingProviderError("429 private", "custom/test").message, "模型太忙了");
});
