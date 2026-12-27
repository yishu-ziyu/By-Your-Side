import test from "node:test";
import assert from "node:assert/strict";
import { ConversationManager } from "./conversation-manager.js";
import type { ConversationPersistence } from "./conversation-persistence.js";
import type { TaskRecordStore } from "./task-record-store.js";
import type { ConversationSummary, ServerMessage } from "../../shared/protocol.js";

function fakeRuntime(id: string, disposed: string[]) {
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
      importReading: async () => {},
      modelOrigin: () => null,
      warmPageObservation: async () => {},
      warmPromptCache: async () => {},
    },
    handleMessage() {},
    dispose() { disposed.push(id); },
  };
}

async function setup() {
  const emitted: ServerMessage[] = [];
  const disposed: string[] = [];
  const forgotten: string[] = [];
  let saved: ConversationSummary[] = [];
  const store: ConversationPersistence = {
    load: () => saved,
    save(next) { saved = next; },
    saveReading() {},
    async forget(id) { forgotten.push(id); saved = saved.filter((summary) => summary.id !== id); },
  };
  const manager = new ConversationManager(async (id) => fakeRuntime(id, disposed) as never, (msg) => emitted.push(msg), store);
  await manager.ensureDefault();
  await manager.handleMessage({ type: "conversation_create", requestId: "req-keep", title: "留下的" });
  await manager.handleMessage({ type: "conversation_create", requestId: "req-drop", title: "要删的" });
  const idOf = (title: string) => manager.list().find((c) => c.title === title)!.id;
  return { manager, emitted, disposed, forgotten, saved: () => saved, idOf };
}

test("删一个会话：它的事停掉、磁盘记录删掉、别的会话原样", async () => {
  const { manager, emitted, disposed, forgotten, saved, idOf } = await setup();
  const drop = idOf("要删的");
  const keep = idOf("留下的");
  const records = (manager as unknown as { taskRecords: TaskRecordStore }).taskRecords;
  await records.put({ id: "t-drop", originConversationId: drop, executionConversationId: drop, runId: null, goal: "要删的任务", revision: 0, controlVersion: 0, state: "running", updatedAt: 1 });
  await records.put({ id: "t-keep", originConversationId: keep, executionConversationId: keep, runId: null, goal: "留下的任务", revision: 0, controlVersion: 0, state: "running", updatedAt: 2 });

  await manager.handleMessage({ type: "conversation_delete", conversationId: drop });

  assert.deepEqual(disposed, [drop], "要删的会话要被停掉，别的不动");
  assert.deepEqual(forgotten, [drop], "磁盘上的记录只删这一个会话的");
  assert.ok(!saved().some((c) => c.id === drop), "目录里不能再有它");
  assert.ok(manager.list().some((c) => c.id === keep), "别的会话还在");
  assert.deepEqual((await records.list()).map((r) => r.id), ["t-keep"], "执行记录跟着会话删");
  const deleted = emitted.find((m) => m.type === "conversation_deleted");
  assert.equal(deleted?.conversationId, drop);
  assert.equal((deleted as { conversations: ConversationSummary[] }).conversations.length, 2, "广播的是删完后的目录");
  manager.dispose();
});

test("删掉最后一个会话会新建一个空会话；删不存在的会话不报错也不动目录", async () => {
  const { manager, emitted, idOf } = await setup();
  for (const summary of manager.list()) await manager.handleMessage({ type: "conversation_delete", conversationId: summary.id });
  assert.deepEqual(manager.list().map((c) => [c.id, c.title, c.isUntitled]), [["default", "新会话", true]]);

  const before = manager.list().length;
  await manager.handleMessage({ type: "conversation_delete", conversationId: "missing" });
  assert.equal(manager.list().length, before);
  assert.ok(emitted.some((m) => m.type === "conversation_deleted" && m.conversationId === "missing"));
  assert.equal(idOf("新会话"), "default");
  manager.dispose();
});

test("两个窗口同时确认删除只停一次，同一个创建请求重放也不能再指向已删除会话", async () => {
  const { manager, emitted, disposed, forgotten, idOf } = await setup();
  const id = idOf("要删的");
  try {
    await Promise.all([manager.deleteConversation(id), manager.deleteConversation(id)]);
    assert.deepEqual(disposed, [id]);
    assert.deepEqual(forgotten, [id]);
    emitted.length = 0;
    await manager.handleMessage({ type: "conversation_create", requestId: "req-drop", title: "要删的" });
    assert.ok(!emitted.some(event => event.type === "conversation_created" && event.conversation.id === id));
    assert.equal(manager.list().length, 2);
  } finally {
    manager.dispose();
  }
});

test("删除占用执行名额的会话后，等候的任务立即获得名额", async () => {
  const { manager, idOf } = await setup();
  const drop = idOf("要删的");
  const busy = idOf("留下的");
  const { pendingStarts, taskQueue } = manager as unknown as {
    pendingStarts: Set<string>;
    taskQueue: import("./task-queue.js").TaskQueue;
  };
  const started: string[] = [];
  manager.dispatchTaskAction = async request => {
    started.push(request.conversationId);
    return { ...taskQueue.get(request.conversationId)!.receipt, status: "accepted", runId: "run-next" };
  };
  try {
    pendingStarts.add(drop);
    pendingStarts.add(busy);
    taskQueue.add({ requestId: "req-next", conversationId: "next", expectedRunId: null, action: "start", source: "text", text: "下一个任务" }, "下一个任务");
    await taskQueue.pump();
    assert.equal(taskQueue.get("next")?.state, "queued");
    await manager.deleteConversation(drop);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(started, ["next"]);
    assert.ok(pendingStarts.has(busy));
  } finally {
    manager.dispose();
  }
});
