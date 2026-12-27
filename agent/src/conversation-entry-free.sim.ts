import test from "node:test";
import assert from "node:assert/strict";
import { ConversationManager } from "./conversation-manager.js";
import type { ConversationPersistence } from "./conversation-persistence.js";
import type { ServerMessage } from "../../shared/protocol.js";

test("停在还没建的空白上时，记忆、过往任务、模型设置的请求照常回答，真发任务才报会话不存在", async () => {
  const emitted: ServerMessage[] = [];
  const store: ConversationPersistence = { load: () => [], save() {}, saveReading() {} };
  const manager = new ConversationManager(async () => ({
    rpc: { rejectAll() {}, notifyWait() {}, waitingForUser: () => false, continuationPage: undefined },
    control: { abortTeam() {}, teamView: () => null, isGroupHeld: () => false, stopMembersForForeignTakeover: async () => {}, setTabCoordinator() {}, setIdleOwnerCheck() {} },
    session: { modelName: () => "demo/model", availableModels: async () => [], thinkingInfo: () => null, setThinking() {}, emitThinkingLevel() {}, isStreaming: () => false, isHeld: () => false, keepsRunAfterDisconnect: false, abort() {}, importReading: async () => {}, modelOrigin: () => null, warmPageObservation: async () => {}, warmPromptCache: async () => {} },
    handleMessage() {},
    dispose() {},
  }) as never, (msg) => emitted.push(msg), store);
  await manager.ensureDefault();
  manager.learnedOperations = { list: async () => [] } as unknown as NonNullable<typeof manager.learnedOperations>;
  await manager.handleMessage({ type: "skill_operations_list", requestId: "s", conversationId: "blank-1" });
  assert.ok(emitted.some(m => m.type === "skill_operations_result" && m.conversationId === "blank-1"
    && m.requestId === "s" && m.ok && m.operations?.length === 0), "空白页可查询保存的技能，列表仍归原窗口");
  assert.equal(manager.list().length, 1, "查看技能不留空白会话");

  await manager.handleMessage({ type: "task_history_list", requestId: "h", conversationId: "blank-1" });
  await manager.handleMessage({ type: "memory_list", requestId: "m", conversationId: "blank-1" });
  await manager.handleMessage({ type: "set_thinking", model: "demo/model", level: "low", conversationId: "blank-1" });
  await manager.handleMessage({ type: "set_model", model: "demo/other", conversationId: "blank-1" });
  assert.ok(emitted.some(m => m.type === "task_history_result" && m.conversationId === "blank-1"), "过往任务的回答要带回原编号");
  assert.ok(emitted.some(m => m.type === "memory_result" && m.conversationId === "blank-1"), "记忆的回答要带回原编号");
  assert.ok(!manager.list().some(c => c.id === "blank-1"), "这些请求不能把空白变成真会话");

  await assert.rejects(manager.handleMessage({ type: "task_action", conversationId: "blank-1", request: { requestId: "t", conversationId: "blank-1", source: "text", action: "start", expectedRunId: null, text: "你好" } }), /CONVERSATION_NOT_FOUND/);
  manager.dispose();
});
