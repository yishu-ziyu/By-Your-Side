import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Api, Model, Models } from "@earendil-works/pi-ai";
import type { PointAsk } from "../../shared/page-point.js";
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
  ) => {
    answerPagePoint(ask: PointAsk, signal: AbortSignal, onText: (text: string) => void, onRestart: () => void, onJoin?: () => void): Promise<string>;
  };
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
  const dir = await mkdtemp(path.join(tmpdir(), "bys-point-slow-"));
  const file = path.join(dir, "session.mjs");
  try {
    await writeFile(file, out.outputFiles[0]!.text, "utf8");
    return await import(pathToFileURL(file).href);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const mainModel: Model<Api> = {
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

const ask: PointAsk = {
  question: "翻译为中文",
  title: "GitHub README",
  url: "https://github.com/vitejs/vite",
  picks: [{ id: "p1", tabId: 1, title: "README", url: "https://github.com/vitejs/vite", pageTitle: "GitHub README", text: "Vite is a build tool." }],
  slots: [{ id: "p1t_1", pick: 1, kind: "text", label: "README", value: "Vite is a build tool." }],
  images: [],
  history: [],
};

interface StreamEvent { type: string; delta?: string }

function delayedStream(schedule: ReadonlyArray<{ atMs: number; event: StreamEvent }>, signal: AbortSignal | undefined, record: { abortedBeforeReply: boolean }) {
  let stopReason: "stop" | "aborted" = "stop";
  const events: StreamEvent[] = [];
  let done = false;
  let emittedText = false;
  let wake: (() => void) | null = null;
  const timers: ReturnType<typeof setTimeout>[] = [];

  const finish = (reason: "stop" | "aborted") => {
    if (done) return;
    done = true;
    stopReason = reason;
    for (const timer of timers) clearTimeout(timer);
    wake?.();
    wake = null;
  };

  if (signal?.aborted) {
    record.abortedBeforeReply = true;
    finish("aborted");
  } else {
    signal?.addEventListener("abort", () => {
      if (!emittedText) record.abortedBeforeReply = true;
      finish("aborted");
    }, { once: true });

    const maxAt = schedule.reduce((m, item) => Math.max(m, item.atMs), 0);
    for (const item of schedule) {
      timers.push(setTimeout(() => {
        if (done) return;
        if (item.event.type === "text_delta") emittedText = true;
        events.push(item.event);
        wake?.();
        wake = null;
      }, item.atMs));
    }
    timers.push(setTimeout(() => finish("stop"), maxAt + 10));
  }

  return {
    async *[Symbol.asyncIterator]() {
      while (!done || events.length) {
        if (events.length) { yield events.shift()!; continue; }
        await new Promise<void>(resolve => { wake = resolve; });
      }
    },
    async result() {
      return { stopReason };
    },
  };
}

async function flushMicrotasks() {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
}

test("model that starts answering at 11s succeeds instead of timing out at 10s", async (t) => {
  const { BrowserAgentSession } = await loadBundledSession();
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });

  const attempts: Array<{ startedAt: number; abortedBeforeReply: boolean }> = [];
  const streamSimple = (_model: Model<Api>, _context: unknown, options?: { signal?: AbortSignal }) => {
    const attemptIndex = attempts.length;
    const record = { startedAt: Date.now(), abortedBeforeReply: false };
    attempts.push(record);
    const schedule = attemptIndex === 0
      ? [
          { atMs: 5_000, event: { type: "thinking_delta", delta: "planning translation" } },
          { atMs: 11_000, event: { type: "text_delta", delta: "@@say\n已翻译\n@@end" } },
        ]
      : [
          { atMs: 16_000, event: { type: "text_delta", delta: "@@say\n第二路回复\n@@end" } },
        ];
    return delayedStream(schedule, options?.signal, record);
  };

  const pi = {
    getModel: () => mainModel,
    streamSimple,
    completeSimple: async () => { throw new Error("unused"); },
    getAvailable: () => [mainModel],
  } as unknown as Models;

  const models: ModelPort = {
    pi,
    getModel: pi.getModel,
    getAvailable: async () => [mainModel],
    streamSimple: streamSimple as never,
    completeSimple: pi.completeSimple,
  };

  const loop = {
    model: mainModel,
    isStreaming: false,
    sessionId: "s-point-slow",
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
  } as unknown as AgentLoop;

  const session = new BrowserAgentSession(loop, null, { emit: () => {}, setStatus: () => {} }, models, 100);
  const startedAt = Date.now();
  const state: { settled?: { ok: true; value: string } | { ok: false; error: unknown } } = {};
  const run = session.answerPagePoint(ask, new AbortController().signal, () => {}, () => {})
    .then(
      value => { state.settled = { ok: true, value }; },
      error => { state.settled = { ok: false, error }; },
    );

  for (let elapsed = 0; elapsed < 30_000 && !state.settled; elapsed += 500) {
    t.mock.timers.tick(500);
    await flushMicrotasks();
  }
  await run;

  assert.ok(state.settled, "answerPagePoint should settle within 30s of virtual time");
  if (!state.settled.ok) throw state.settled.error;
  assert.equal(state.settled.value, "@@say\n已翻译\n@@end");
  assert.equal(attempts[0]?.abortedBeforeReply, false, "first attempt should not be hung up on before 11s");
  assert.ok(Date.now() - startedAt < 12_000, `expected reply around 11s, got ${Date.now() - startedAt}ms`);
});
