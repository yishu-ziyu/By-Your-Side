import type { Api, AssistantMessage, Model, Models } from "@earendil-works/pi-ai";
import type { AgentLoop, ModelPort } from "../../../agent/src/agent-loop.js";
import type { ConversationManager } from "../../../agent/src/conversation-manager.js";
import type { ToolRpc } from "../../../agent/src/rpc.js";
import type { SideCallHost } from "../../../agent/src/side-judgment.js";

export const fixtureModel: Model<Api> = {
  id: "fixture-model",
  name: "Fixture",
  api: "openai-completions",
  provider: "openai-codex",
  baseUrl: "https://example.invalid",
  reasoning: false,
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 128_000,
  maxTokens: 4_096,
};

export const kimiModel: Model<Api> = {
  ...fixtureModel,
  id: "kimi-k3.2-flash",
  name: "Kimi K3.2 Flash",
  provider: "opendesign",
  reasoning: true,
  input: ["text", "image"],
  contextWindow: 1_048_000,
  maxTokens: 65_536,
};

export function makeModels(model = fixtureModel, streamSimple: unknown = () => { throw new Error("unused"); }): ModelPort {
  const pi = {
    getModel: (provider: string, id: string) => (provider === model.provider && id === model.id ? model : undefined),
    streamSimple,
    completeSimple: async () => { throw new Error("unused"); },
    getAvailable: () => [model],
  } as unknown as Models;
  return { pi, getModel: pi.getModel, getAvailable: async () => [model], streamSimple: pi.streamSimple, completeSimple: pi.completeSimple };
}

export function makeLoop(overrides: Record<string, unknown> = {}): AgentLoop {
  return {
    model: fixtureModel,
    isStreaming: false,
    sessionId: "s1",
    systemPrompt: "",
    agent: { state: { messages: [], tools: [] }, continue: async () => {}, waitForIdle: async () => {} },
    sessionManager: { appendCustomEntry: () => "id", getBranch: () => [] },
    subscribe: () => () => {},
    sendCustomMessage: async () => {},
    clearQueue: () => ({ steering: [], followUp: [] }),
    abort: async () => {},
    dispose: () => {},
    prompt: async () => {},
    steer: async () => "queued",
    setModel: async () => {},
    getActiveToolNames: () => [],
    getToolDefinition: () => undefined,
    setActiveToolsByName: () => {},
    ...overrides,
  } as unknown as AgentLoop;
}

export const idleSession = {
  executionEpoch: () => 0,
  setThinking: () => {},
  emitThinkingLevel: () => {},
  bindTaskResults: () => {},
  bindDeliveryRun: () => {},
  bindVoiceTurnGate: () => {},
  bindConversationContext: () => {},
  bindVisitedUrls: () => {},
  readPersistedTaskResults: () => null,
  persistTaskResults: () => {},
  persistAcceptedTask: () => {},
  flushPersistence: async () => {},
  waitForStop: async () => {},
  availableModels: async () => [],
  thinkingInfo: () => null,
};

export async function openAll(manager: ConversationManager): Promise<void> {
  await manager.ensureDefault();
  while (manager.catalog().length > manager.list().length) await new Promise(done => setTimeout(done, 1));
}

export function assistantReply(text: string): AssistantMessage {
  return {
    role: "assistant",
    content: text ? [{ type: "text", text }] : [],
    api: "openai-responses",
    provider: "openai-codex",
    model: "gpt-6-luna",
    usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: "stop",
    timestamp: Date.now(),
  };
}

export function scriptedHost(replies: unknown[], seen: string[] = []): SideCallHost {
  return { models: { completeSimple: async (_model, context) => {
    seen.push(`${context.systemPrompt ?? ""}\n${JSON.stringify(context.messages)}`);
    return assistantReply(JSON.stringify(replies.shift()));
  } } };
}

export type SessionModule<T = Record<string, unknown>> = {
  BrowserAgentSession: new (
    session: AgentLoop | null,
    initError: string | null,
    callbacks: { emit: (event: unknown) => void; setStatus: (state: string) => void },
    models: ModelPort | null,
    handbackRestoreTimeoutMs?: number,
    memoryRuntime?: unknown,
    rpc?: ToolRpc | null,
  ) => T;
};
