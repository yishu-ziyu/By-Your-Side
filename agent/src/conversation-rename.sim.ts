import test from "node:test";
import assert from "node:assert/strict";
import { ConversationManager } from "./conversation-manager.js";
import type { ConversationPersistence } from "./conversation-persistence.js";
import type { ConversationSummary, ServerMessage } from "../../shared/protocol.js";

function fakeRuntime(nameCalls: string[]) {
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
      nameTask: async () => { nameCalls.push("called"); return "模型起的任务名"; },
    },
    handleMessage() {},
    dispose() {},
  };
}

test("conversation_rename 改标题、记下 renamed，模型起名不再覆盖", async () => {
  const emitted: ServerMessage[] = [];
  const nameCalls: string[] = [];
  let saved: ConversationSummary[] = [];
  const store: ConversationPersistence = { load: () => saved, save(next) { saved = next; }, saveReading() {} };
  const manager = new ConversationManager(async () => fakeRuntime(nameCalls) as never, (msg) => emitted.push(msg), store);
  await manager.ensureDefault();

  (manager as unknown as { nameTask(id: string, snap: unknown, pages: unknown[]): void }).nameTask("default", { runId: "run-1", goal: "整理" }, []);
  assert.deepEqual(nameCalls, ["called"], "没手动改名时照常让模型起名");

  await manager.handleMessage({ type: "conversation_rename", conversationId: "default", title: "  申请退款 " });
  const summary = manager.list()[0]!;
  assert.equal(summary.title, "申请退款", "首尾空格要去掉");
  assert.equal(summary.isUntitled, false);
  assert.equal(summary.renamed, true);
  assert.equal(saved[0]?.title, "申请退款", "改名要写进目录");
  assert.deepEqual(
    emitted.filter((m) => m.type === "conversation_updated").map((m) => (m as { conversation: ConversationSummary }).conversation.title),
    ["申请退款"],
    "改名后要广播一次",
  );

  (manager as unknown as { nameTask(id: string, snap: unknown, pages: unknown[]): void }).nameTask("default", { runId: "run-2", goal: "再整理" }, []);
  assert.equal(nameCalls.length, 1, "手动改过名就不再让模型起名");
  assert.equal(manager.list()[0]?.title, "申请退款");

  emitted.length = 0;
  await manager.handleMessage({ type: "conversation_rename", conversationId: "default", title: "   " });
  await manager.handleMessage({ type: "conversation_rename", conversationId: "default", title: "申请退款" });
  await manager.handleMessage({ type: "conversation_rename", conversationId: "missing", title: "不存在的会话" });
  assert.equal(manager.list()[0]?.title, "申请退款", "空名不改");
  assert.equal(emitted.length, 0, "名字没变就不广播");
  manager.dispose();
});

test("历史会话暂时打不开时也能改目录名，恢复后标题保留，排序和未读不变", async () => {
  const old: ConversationSummary = { id:"saved-1", title:"旧标题", createdAt:1, updatedAt:23, state:"idle", mode:"act", unread:true };
  let saved: ConversationSummary[] = [old];
  const store: ConversationPersistence = { load:() => structuredClone(saved), save(rows){ saved=structuredClone(rows); }, saveReading() {} };
  const first = new ConversationManager(async id => {
    if (id === old.id) throw new Error("暂时打不开");
    return fakeRuntime([]) as never;
  }, () => {}, store);
  await first.ensureDefault();
  assert.ok(!first.get(old.id));
  await first.handleMessage({type:"conversation_rename", conversationId:old.id, title:"读书会"});
  const renamed = saved.find(s=>s.id===old.id);
  assert.equal(renamed?.title, "读书会");
  assert.equal(renamed?.updatedAt, 23);
  assert.equal(renamed?.unread, true);
  first.dispose();

  const restored = new ConversationManager(async () => fakeRuntime([]) as never, () => {}, store);
  await restored.ensureDefault();
  const catalogRow = restored.catalog().find(s=>s.id===old.id);
  assert.equal(catalogRow?.title, "读书会");
  assert.equal(catalogRow?.renamed, true);
  await restored.ensureOpen(old.id);
  const row = restored.list().find(s=>s.id===old.id);
  assert.equal(row?.title, "读书会");
  assert.equal(row?.renamed, true);
  restored.dispose();
});
