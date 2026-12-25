import assert from "node:assert/strict";
import test from "node:test";
import type { ConversationSummary, ServerMessage } from "../../shared/protocol.js";
import { ConversationManager } from "./conversation-manager.js";

const saved = (id: string): ConversationSummary => ({ id, title: `标题 ${id}`, createdAt: 1, updatedAt: 1, state: "idle", mode: "act" });

function runtime() {
  return {
    rpc: { rejectAll() {}, notifyWait() {}, waitingForUser: () => false, continuationPage: undefined },
    control: { abortTeam() {}, teamView: () => null, isGroupHeld: () => false },
    session: {
      modelName: () => "demo/model", availableModels: async () => [], thinkingInfo: () => null, setThinking() {}, emitThinkingLevel() {},
      isStreaming: () => false, isHeld: () => false, abort() {}, modelOrigin: () => null,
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
