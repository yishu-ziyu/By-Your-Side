import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { Api, Model, Models } from "@earendil-works/pi-ai";
import type { AgentLoop, ModelPort } from "./agent-loop.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const { build } = createRequire(path.join(root, "extension/package.json"))("esbuild") as {
  build: (options: Record<string, unknown>) => Promise<{ outputFiles: Array<{ text: string }> }>;
};

async function loadBundledSession(): Promise<{
  BrowserAgentSession: new (
    session: AgentLoop | null,
    initError: string | null,
    callbacks: { emit: (event: unknown) => void; setStatus: (state: string) => void },
    models: ModelPort | null,
    handbackRestoreTimeoutMs?: number,
  ) => Record<string, unknown>;
}> {
  const pi = path.join(root, "node_modules/@earendil-works");
  const shims = path.join(root, "extension/src/inproc/shims");
  const out = await build({
    absWorkingDir: path.join(root, "extension"),
    entryPoints: [path.join(root, "agent/src/session.ts")],
    bundle: true,
    write: false,
    format: "esm",
    platform: "browser",
    target: "chrome120",
    define: { "process.env": "{}" },
    alias: {
      "@earendil-works/pi-ai": path.join(pi, "pi-ai/dist"),
      "@earendil-works/pi-agent-core": path.join(pi, "pi-agent-core/dist"),
      ws: path.join(shims, "ws.ts"),
      "node:crypto": path.join(shims, "node-crypto.ts"),
      "node:fs": path.join(shims, "node-fs.ts"),
      "node:fs/promises": path.join(shims, "node-fs.ts"),
      fs: path.join(shims, "node-fs.ts"),
      "fs/promises": path.join(shims, "node-fs.ts"),
      "node:path": path.join(shims, "node-path.ts"),
      "node:os": path.join(shims, "node-os.ts"),
      "node:http": path.join(shims, "node-http.ts"),
    },
  });
  const encoded = Buffer.from(out.outputFiles[0]!.text, "utf8").toString("base64");
  return import(`data:text/javascript;base64,${encoded}`);
}

const model: Model<Api> = {
  id: "kimi-k3.2-flash",
  name: "Kimi K3.2 Flash",
  api: "openai-completions",
  provider: "opendesign",
  baseUrl: "https://example.invalid",
  reasoning: true,
  input: ["text", "image"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 1_048_000,
  maxTokens: 65_536,
};

const makeModels = (): ModelPort => {
  const pi = {
    getModel: () => model,
    streamSimple: () => { throw new Error("unused"); },
    completeSimple: async () => { throw new Error("unused"); },
    getAvailable: () => [model],
  } as unknown as Models;
  return {
    pi,
    getModel: pi.getModel,
    getAvailable: async () => [model],
    streamSimple: pi.streamSimple,
    completeSimple: pi.completeSimple,
  };
};

function makeHarness() {
  const listeners: Array<(event: Record<string, unknown>) => void> = [];
  const prompts: string[] = [];
  const events: Array<Record<string, unknown>> = [];
  const statuses: string[] = [];

  const loop = {
    model,
    isStreaming: false,
    sessionId: "s-length",
    systemPrompt: "",
    agent: { state: { messages: [], tools: [] }, continue: async () => {}, waitForIdle: async () => {} },
    sessionManager: { appendCustomEntry: () => "id", getBranch: () => [] },
    subscribe: (fn: (event: Record<string, unknown>) => void) => {
      listeners.push(fn);
      return () => {};
    },
    sendCustomMessage: async () => {},
    clearQueue: () => ({ steering: [], followUp: [] }),
    abort: async () => {},
    dispose: () => {},
    prompt: async (text: string) => { prompts.push(text); },
    steer: async () => "queued",
    setModel: async () => {},
    getActiveToolNames: () => [],
    getToolDefinition: () => undefined,
    setActiveToolsByName: () => {},
  } as unknown as AgentLoop;

  return {
    loop,
    prompts,
    events,
    statuses,
    emitLoopEvent(event: Record<string, unknown>) {
      for (const listener of listeners) listener(event);
    },
  };
}

test("stopReason=length with truncated tool call triggers one bounded in-run continuation instead of silent completion", async () => {
  const { BrowserAgentSession } = await loadBundledSession();
  const h = makeHarness();
  const session = new BrowserAgentSession(
    h.loop,
    null,
    { emit: event => h.events.push(event as Record<string, unknown>), setStatus: state => h.statuses.push(state) },
    makeModels(),
    100,
  );
  session.activeGoal = "把刚学的文章做成白板笔记卡片";
  session.deliveryRunId = () => "run-len-1";
  (session.subscribeEvents as () => void)();

  h.emitLoopEvent({
    type: "agent_end",
    willRetry: false,
    messages: [
      {
        role: "assistant",
        stopReason: "length",
        content: [
          { type: "thinking", thinking: "Let's write the generator code now." },
          { type: "toolCall", id: "tc-1", name: "artifacts", arguments: { command: "create" } },
        ],
      },
    ],
  });

  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(h.prompts.length, 1);
  assert.match(h.prompts[0]!, /output length limit/i);
  assert.equal(h.events.some(e => e.kind === "agent_end"), false);
  assert.equal(h.events.some(e => e.kind === "notice" && e.progress === true), true);

  h.emitLoopEvent({
    type: "agent_end",
    willRetry: false,
    messages: [
      {
        role: "assistant",
        stopReason: "stop",
        content: [{ type: "text", text: "已经生成 4 张白板笔记卡片。" }],
      },
    ],
  });

  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(h.prompts.length, 1);
  assert.equal(h.events.some(e => e.kind === "agent_end"), true);
  assert.equal(h.events.some(e => e.kind === "notice" && typeof e.message === "string" && e.message.includes("长度上限")), false);
});

test("second consecutive stopReason=length stops cleanly and surfaces explicit truncation notice instead of looping", async () => {
  const { BrowserAgentSession } = await loadBundledSession();
  const h = makeHarness();
  const session = new BrowserAgentSession(
    h.loop,
    null,
    { emit: event => h.events.push(event as Record<string, unknown>), setStatus: state => h.statuses.push(state) },
    makeModels(),
    100,
  );
  session.activeGoal = "总结整篇长论文";
  session.deliveryRunId = () => "run-len-2";
  (session.subscribeEvents as () => void)();

  const truncatedReply = {
    type: "agent_end",
    willRetry: false,
    messages: [
      {
        role: "assistant",
        stopReason: "length",
        content: [{ type: "text", text: "第一部分：委托代理成本的核心定义是" }],
      },
    ],
  };

  h.emitLoopEvent(truncatedReply);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(h.prompts.length, 1);
  assert.equal(h.events.some(e => e.kind === "agent_end"), false);

  h.emitLoopEvent(truncatedReply);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(h.prompts.length, 1);
  assert.equal(h.events.some(e => e.kind === "agent_end"), true);
  const truncationNotice = h.events.find(e => e.kind === "notice" && e.progress !== true && typeof e.message === "string" && e.message.includes("长度上限"));
  assert.ok(truncationNotice, "expected explicit truncation notice when second turn still hits length");
});
