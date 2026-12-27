import assert from "node:assert/strict";
import { idleSession } from "../../scripts/acceptance/fixtures/agent-session.js";
import { test } from "node:test";
import type { ConversationSummary, ServerMessage } from "../../shared/protocol.js";
import type { TaskRecord } from "../../shared/task-record.js";
import type { TaskProgressSnapshot } from "../../shared/voice.js";
import type { ConversationPersistence } from "./conversation-persistence.js";
import { ConversationManager } from "./conversation-manager.js";
import { TaskRecordStore } from "./task-record-store.js";
import { TaskProgress } from "./task-progress.js";
import { renderFactCheck } from "../../extension/src/sidepanel/fact-check-note.js";

function createHarnessStorage() {
  let summaries: ConversationSummary[] = [];
  let persistedSnapshot: TaskProgressSnapshot | null = null;
  let recordsRaw: string | null = null;

  const persistence: ConversationPersistence = {
    load: () => structuredClone(summaries),
    save: (next) => { summaries = structuredClone(next); },
    saveReading: () => {},
  };

  const taskRecords = new TaskRecordStore({
    read: async () => recordsRaw,
    write: async (text) => { recordsRaw = text; },
    exclusive: async (fn) => fn(),
  });

  const makeManager = (emitted: ServerMessage[], opts?: { paused?: boolean; waitForStop?: () => Promise<void> }) => {
    let held = opts?.paused ?? false;

    const manager = new ConversationManager(
      async (_id, emit) => {
        const session = {
          modelName: () => "custom/fixture",
          available: true,
          isStreaming: () => false,
          isHeld: () => held,
          ...idleSession,
          readPersistedTaskResults: () => structuredClone(persistedSnapshot),
          persistTaskResults: (s: TaskProgressSnapshot) => { persistedSnapshot = structuredClone(s); },
          persistAcceptedTask: (s: TaskProgressSnapshot) => { persistedSnapshot = structuredClone(s); },
          flushPersistence: async () => {},
          waitForStop: opts?.waitForStop ?? (async () => {}),
          abort: () => { held = false; },
          settleAnswerGate: () => {},
          startTask: () => {
            emit({ type: "status", state: held ? "user" : "running" });
            emit({ type: "agent_event", event: { kind: "agent_start" } });
          },
          dispose: () => {},
        };
        const runtime = {
          session,
          rpc: {},
          control: { setTabCoordinator: () => {}, setIdleOwnerCheck: () => {}, isGroupHeld: () => false },
          onHandToUser: () => {},
          onWaitForCondition: () => {},
          handleMessage: (msg: { type: string }) => {
            if (msg.type === "abort") {
              held = false;
              emit({ type: "status", state: "idle" });
            }
          },
          dispose: () => {},
        };
        return runtime as never;
      },
      (msg) => emitted.push(msg),
      persistence,
      undefined,
    );
    manager.taskRecords = taskRecords;

    return {
      manager,
      setHeld: (next: boolean) => { held = next; },
    };
  };

  return {
    taskRecords,
    makeManager,
    setSnapshot: (s: TaskProgressSnapshot | null) => { persistedSnapshot = structuredClone(s); },
    getSnapshot: () => structuredClone(persistedSnapshot),
    setSummaries: (s: ConversationSummary[]) => { summaries = structuredClone(s); },
    writeTaskRecords: async (tasks: TaskRecord[]) => {
      recordsRaw = JSON.stringify({ format: 1, tasks });
    },
  };
}

test("非流式 interrupted 任务收到无 taskRequestId 的 abort 后重启不再恢复为 interrupted", async () => {
  const storage = createHarnessStorage();
  const id = "conv-interrupted";
  const runningSnap: TaskProgressSnapshot = {
    conversationId: id,
    observedAt: 1000,
    state: "running",
    goal: "测试中断停止",
    startedAt: 1000,
    runId: "run-1",
    active: [],
    lastAction: null,
    successVerified: false,
    results: [],
  };
  storage.setSummaries([{ id, title: "中断任务", createdAt: 1000, updatedAt: 1000, state: "idle", mode: "act", runId: "run-1" }]);
  storage.setSnapshot(runningSnap);
  await storage.writeTaskRecords([{
    id: "task-1",
    originConversationId: id,
    executionConversationId: id,
    runId: "run-1",
    goal: "测试中断停止",
    revision: 0,
    controlVersion: 0,
    state: "running",
    updatedAt: 1000,
  }]);

  const firstEmitted: ServerMessage[] = [];
  const first = storage.makeManager(firstEmitted);
  await first.manager.ensureDefault();
  assert.equal(first.manager.getTaskProgress(id)?.state, "interrupted");

  await first.manager.handleMessage({ type: "abort", conversationId: id });
  assert.equal(first.manager.getTaskProgress(id)?.state, "cancelled");

  const secondEmitted: ServerMessage[] = [];
  const second = storage.makeManager(secondEmitted);
  await second.manager.ensureDefault();
  assert.equal(second.manager.catalog().find((item) => item.id === id)?.checkpoint, undefined);
  await second.manager.handleMessage({ type: "task_view_query", conversationId: id, requestId: "rv-reopen-interrupted" });
  const summary = second.manager.list().find((item) => item.id === id);
  assert.equal(summary?.checkpoint, undefined);
  assert.equal(second.manager.getTaskProgress(id)?.state, "cancelled");
  assert.equal(
    secondEmitted.some((msg) => msg.type === "agent_event" && msg.conversationId === id && msg.event.kind === "notice" && msg.event.message.includes("中断")),
    false,
  );
});

test("非流式 paused 任务收到带 taskRequestId 的 abort 后重启保持取消且记录为 cancelled", async () => {
  const storage = createHarnessStorage();
  const id = "conv-paused";
  const pausedSnap: TaskProgressSnapshot = {
    conversationId: id,
    observedAt: 1000,
    state: "paused",
    goal: "暂停测试任务",
    startedAt: 1000,
    runId: "run-p1",
    active: [],
    lastAction: null,
    successVerified: false,
    results: [],
  };
  storage.setSummaries([{ id, title: "暂停任务", createdAt: 1000, updatedAt: 1000, state: "user", mode: "act", runId: "run-p1" }]);
  storage.setSnapshot(pausedSnap);
  await storage.writeTaskRecords([{
    id: "task-p1",
    originConversationId: id,
    executionConversationId: id,
    runId: "run-p1",
    goal: "暂停测试任务",
    revision: 0,
    controlVersion: 0,
    state: "paused",
    updatedAt: 1000,
  }]);

  const firstEmitted: ServerMessage[] = [];
  const first = storage.makeManager(firstEmitted, { paused: true });
  await first.manager.ensureDefault();

  const controlPromise = first.manager.controls.request(id, "req-abort-paused", "abort", "run-p1");
  await Promise.resolve();
  await first.manager.handleMessage({ type: "abort", conversationId: id, taskRequestId: "req-abort-paused" });
  const ack = firstEmitted.find((msg) => msg.type === "task_control_ack");
  assert.ok(ack && ack.type === "task_control_ack" && ack.ok);
  first.manager.controls.receive({ type: "task_control_result", conversationId: id, requestId: "req-abort-paused", action: "abort", runId: "run-p1", ok: true });
  await controlPromise;

  const savedRecord = await storage.taskRecords.get("task-p1");
  assert.equal(savedRecord?.state, "cancelled");

  const secondEmitted: ServerMessage[] = [];
  const second = storage.makeManager(secondEmitted);
  await second.manager.ensureDefault();
  assert.equal(second.manager.catalog().find((item) => item.id === id)?.checkpoint, undefined);
  await second.manager.handleMessage({ type: "task_view_query", conversationId: id, requestId: "rv-reopen-paused" });
  const summary = second.manager.list().find((item) => item.id === id);
  assert.equal(summary?.checkpoint, undefined);
  assert.equal(second.manager.getTaskProgress(id)?.state, "cancelled");
});

test("后台还在等待停稳时，取消记录已可用于重启恢复", async () => {
  const storage = createHarnessStorage();
  const id = "conv-stop-in-flight";
  const snapshot: TaskProgressSnapshot = {
    conversationId: id, observedAt: 1000, state: "running", goal: "保留作业结果", startedAt: 1000,
    runId: "run-stop", active: [], lastAction: null, successVerified: false, results: [],
  };
  storage.setSnapshot(snapshot);
  storage.setSummaries([{ id, title: "正在收尾", createdAt: 1000, updatedAt: 1000, state: "running", mode: "act", runId: "run-stop" }]);
  await storage.writeTaskRecords([{
    id: "task-stop", originConversationId: id, executionConversationId: id, runId: "run-stop",
    goal: snapshot.goal!, revision: 0, controlVersion: 0, state: "running", updatedAt: 1000,
  }]);
  let entered!: () => void;
  let release!: () => void;
  const waitEntered = new Promise<void>(resolve => { entered = resolve; });
  const waitReleased = new Promise<void>(resolve => { release = resolve; });
  const { manager } = storage.makeManager([], { waitForStop: () => { entered(); return waitReleased; } });
  await manager.ensureDefault();
  const stopping = manager.handleMessage({ type: "abort", conversationId: id });
  try {
    await waitEntered;
    assert.equal((await storage.taskRecords.get("task-stop"))?.state, "cancelled", "等待旧运行停稳前先保存取消");
    const restarted = storage.makeManager([]).manager;
    await restarted.ensureDefault();
    await restarted.ensureOpen(id);
    assert.equal(restarted.getTaskProgress(id)?.state, "cancelled");
  } finally {
    release();
    await stopping;
  }
});

test("崩溃窗口恢复：taskRecords 已记 cancelled 但会话快照停留在 running 时不误报中断且立即落盘修正", async () => {
  const storage = createHarnessStorage();
  const id = "conv-crash-window";
  storage.setSummaries([{ id, title: "崩溃窗口", createdAt: 1000, updatedAt: 1000, state: "running", mode: "act", runId: "run-c1" }]);
  storage.setSnapshot({
    conversationId: id,
    observedAt: 1000,
    state: "running",
    goal: "刚点停止就崩溃",
    startedAt: 1000,
    runId: "run-c1",
    active: [],
    lastAction: null,
    successVerified: false,
    results: [],
  });
  await storage.writeTaskRecords([{
    id: "task-c1",
    originConversationId: id,
    executionConversationId: id,
    runId: "run-c1",
    goal: "刚点停止就崩溃",
    revision: 0,
    controlVersion: 1,
    state: "cancelled",
    updatedAt: 1500,
  }]);

  const emitted: ServerMessage[] = [];
  const { manager } = storage.makeManager(emitted);
  await manager.ensureDefault();

  const summary = manager.list().find((item) => item.id === id);
  assert.equal(summary?.checkpoint, undefined);
  assert.equal(summary?.state, "idle");
  assert.equal(manager.getTaskProgress(id)?.state, "cancelled");
  assert.equal(storage.getSnapshot()?.state, "cancelled");
  assert.equal(
    emitted.some((msg) => msg.type === "agent_event" && msg.conversationId === id && msg.event.kind === "notice"),
    false,
  );
});

test("TaskProgress.abort 后拒绝迟到结果改写任务项状态", () => {
  const progress = new TaskProgress("conv-late", () => 1000);
  progress.request("点保存");
  progress.observe({ type: "agent_event", event: { kind: "agent_start" } });
  progress.observe({ type: "agent_event", event: { kind: "tool_start", toolCallId: "tc-1", name: "click", params: { target: "#save" } } });
  progress.observe({ type: "agent_event", event: { kind: "tool_end", toolCallId: "tc-1", name: "click", isError: true, executionFact: "unknown", resultText: "timeout" } });
  assert.equal(progress.snapshot().results?.[0]?.status, "unknown");

  progress.abort();
  progress.observe({ type: "agent_event", event: { kind: "tool_late_result", toolCallId: "tc-1", name: "click", ok: true, executionFact: "executed" } });
  assert.equal(progress.snapshot().results?.[0]?.status, "unknown");
});

test("renderFactCheck 携带 answerId 时精准更新目标气泡而不误改同前缀后续气泡", () => {
  const makeBubble = (deliveryId: string, markdown: string) => ({
    dataset: { deliveryId, markdown } as Record<string, string>,
    textContent: markdown,
    querySelector: () => null,
  });
  const oldBubble = makeBubble("d-old", "当前库存为 12 件。");
  const newBubble = makeBubble("d-new", "当前库存为 12 件。");
  const messages = {
    querySelectorAll: () => [oldBubble, newBubble],
  };

  let replacedId = "";
  const hit = renderFactCheck(
    { answer: "当前库存为 12 件。", problems: [], replacement: "当前库存为 15 件。", answerId: "d-old" } as never,
    messages as unknown as HTMLElement,
    (el) => { replacedId = el.dataset.deliveryId ?? ""; },
  );
  assert.equal(hit, oldBubble as unknown as HTMLElement);
  assert.equal(replacedId, "d-old");
});

test("同步启动失败时列表、当前运行和持久化快照都不能留下运行中的任务", async () => {
  const storage = createHarnessStorage();
  const { manager } = storage.makeManager([]);
  const entry = await manager.ensureDefault();
  const before = manager.getTaskProgress("default")!;
  entry.runtime.session.startTask = () => { throw new Error("start refused"); };
  const receipt = await manager.dispatchTaskAction({ conversationId: "default", action: "start", requestId: "refused", expectedRunId: null, source: "voice", text: "整理资料" });
  assert.notEqual(receipt.status, "accepted");
  assert.equal(manager.getTaskProgress("default")?.state, before.state);
  assert.equal(storage.getSnapshot()?.runId ?? null, before.runId ?? null);
  assert.ok((await storage.taskRecords.list()).every(t => t.state !== "running"));
  manager.dispose();
});

test("用户接管中发来的原始消息不建立幽灵任务", async () => {
  const storage = createHarnessStorage();
  const { manager } = storage.makeManager([], { paused: true });
  await manager.ensureDefault();
  await manager.handleMessage({ type: "user_message", conversationId: "default", text: "接管中" });
  assert.equal(manager.getTaskProgress("default")?.state, "none");
  assert.equal(storage.getSnapshot(), null);
  assert.equal((await storage.taskRecords.list()).length, 0);
  manager.dispose();
});

test("按请求取消时清掉尚未启动和等待恢复的标记", async () => {
  const storage = createHarnessStorage();
  const { manager } = storage.makeManager([]);
  await manager.ensureDefault();
  await manager.dispatchTaskAction({ conversationId: "default", action: "start", requestId: "start-1", expectedRunId: null, source: "voice", text: "开始整理资料" });
  const runId = manager.getTaskProgress("default")!.runId!;
  assert.ok(runId);
  const state = manager as unknown as { pendingStarts: Set<string>; checkpointResumes: Set<string> };
  state.pendingStarts.add("default");
  state.checkpointResumes.add("default");
  const pending = manager.controls.request("default", "abort-1", "abort", runId);
  await Promise.resolve();
  await manager.handleMessage({ type: "abort", conversationId: "default", taskRequestId: "abort-1" });
  assert.equal(state.pendingStarts.has("default"),false);
  assert.equal(state.checkpointResumes.has("default"),false);
  manager.controls.receive({ type: "task_control_result", conversationId: "default", requestId: "abort-1", action: "abort", runId, ok: true });
  await pending;
  manager.dispose();
});
