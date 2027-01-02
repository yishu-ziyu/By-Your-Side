import assert from "node:assert/strict";
import test from "node:test";
import type { Api, Model, Models } from "@earendil-works/pi-ai";
import { MemoryStorage } from "@earendil-works/pi-durable";
import { loadBundled } from "../../scripts/checks/bundled.js";
import type { ModelPort } from "./agent-loop.js";
import { ConversationManager } from "./conversation-manager.js";
import type { ConversationPersistence } from "./conversation-persistence.js";
import { SessionLog } from "./session-log.js";
import type { ServerMessage } from "../../shared/protocol.js";

const modelA: Model<Api> = {
  id: "gpt-6.3-astra",
  name: "GPT-6.3-Astra · ChatGPT",
  api: "openai-completions",
  provider: "custom",
  baseUrl: "https://example.invalid/v1",
  reasoning: true,
  thinkingLevelMap: { off: null, minimal: null, low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" },
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 128_000,
  maxTokens: 16_384,
};

const modelB: Model<Api> = {
  id: "minimax-m4",
  name: "M4 · MiniMax Code",
  api: "openai-completions",
  provider: "custom",
  baseUrl: "https://example.invalid/v1",
  reasoning: true,
  thinkingLevelMap: { off: null, minimal: null, low: "low", medium: "medium", high: "high", xhigh: null, max: null },
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 128_000,
  maxTokens: 16_384,
};

function makeTwoModelPort(): ModelPort {
  const list = [modelA, modelB];
  const getModel = (provider: string, id: string) => list.find(m => m.provider === provider && m.id === id);
  const pi = {
    getModel,
    streamSimple: () => { throw new Error("unused"); },
    completeSimple: async () => { throw new Error("unused"); },
    getAvailable: () => list,
  } as unknown as Models;
  return {
    pi,
    getModel,
    getAvailable: async () => list,
    streamSimple: pi.streamSimple,
    completeSimple: pi.completeSimple,
  };
}

test("空白新会话页切换模型时，model_info 与 thinking_level 带回该空白页编号，首次发消息建出的新会话沿用刚选的模型", async () => {
  const { createConversationRuntime } = await loadBundled<typeof import("./conversation-runtime.js")>("agent/src/conversation-runtime.ts");
  const emitted: ServerMessage[] = [];
  const store: ConversationPersistence = { load: () => [], save() {}, saveReading() {} };
  const models = makeTwoModelPort();
  let defaultPattern = "custom/gpt-6.3-astra";

  const manager = new ConversationManager(
    async (id, emit, summary) => {
      const log = SessionLog.load(SessionLog.header(id, 1000), async () => {}).log;
      return createConversationRuntime(id, emit, summary?.model ?? defaultPattern, {
        loop: {
          models,
          cwd: "/",
          session: log,
          openStorage: async () => new MemoryStorage(),
        },
      });
    },
    msg => emitted.push(msg),
    store,
  );

  try {
    await manager.ensureDefault();
    emitted.length = 0;

    await manager.handleMessage({ type: "set_model", conversationId: "blank-new-1", model: "custom/minimax-m4" });
    await new Promise(resolve => setTimeout(resolve, 30));

    assert.equal(manager.list().some(c => c.id === "blank-new-1"), false, "空白页换模型不应提前落盘空会话");

    const blankModelInfo = emitted.find(
      (m): m is Extract<ServerMessage, { type: "model_info" }> => m.type === "model_info" && m.conversationId === "blank-new-1",
    );
    assert.ok(blankModelInfo, "空白页换模型必须向该空白页 conversationId 返回 model_info，否则侧栏芯片不会更新");
    assert.equal(blankModelInfo.model, "custom/minimax-m4");

    const blankThinking = emitted.find(
      m => m.type === "agent_event" && m.conversationId === "blank-new-1" && m.event.kind === "thinking_level",
    );
    assert.ok(blankThinking, "空白页换模型应同步向该空白页发送新模型的思考档位");

    await manager.handleMessage({ type: "conversation_create", requestId: "blank-new-1" });
    const created = emitted.find(
      (m): m is Extract<ServerMessage, { type: "conversation_created" }> =>
        m.type === "conversation_created" && m.requestId === "blank-new-1",
    );
    assert.ok(created, "首次发消息时成功创建新会话");
    assert.equal(created.conversation.model, "custom/minimax-m4", "创建出的新会话应沿用空白页刚选的模型，不退回旧默认模型");
    assert.equal(manager.get(created.conversation.id)?.runtime.session.modelName(), "custom/minimax-m4");

    emitted.length = 0;
    await manager.handleMessage({ type: "set_model", conversationId: "blank-new-2", model: "custom/not-found" });
    await new Promise(resolve => setTimeout(resolve, 20));
    const blankError = emitted.find(
      m => m.type === "agent_event" && m.conversationId === "blank-new-2" && m.event.kind === "error",
    );
    assert.ok(blankError, "空白页切换到无效模型时错误提示也应发回该空白页");
    defaultPattern = "custom/minimax-m4";
  } finally {
    manager.dispose();
  }
});
