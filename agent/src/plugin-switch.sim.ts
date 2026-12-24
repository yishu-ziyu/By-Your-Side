import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { withPlugin } from "../../shared/plugins.js";
import type { AgentLoop } from "./agent-loop.js";

interface Session {
  plugins: () => unknown;
  applyActiveTools(): void;
  togglePageTranslation(context: { tabId: number; title: string; url: string }): Promise<void>;
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const { build } = createRequire(path.join(root, "extension/package.json"))("esbuild") as {
  build: (options: Record<string, unknown>) => Promise<{ outputFiles: Array<{ text: string }> }>;
};

async function loadBundledSession(): Promise<{
  BrowserAgentSession: new (
    session: AgentLoop | null,
    initError: string | null,
    callbacks: { emit: (event: unknown) => void; setStatus: (state: string) => void },
    models: null,
    handbackRestoreTimeoutMs: number | undefined,
    memoryRuntime: null,
    rpc: unknown,
  ) => Session;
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


test("关着插件时聊过一轮，再打开后翻译按钮和快捷键马上能用", async () => {
  const { BrowserAgentSession } = await loadBundledSession();
  const translated: unknown[] = [];
  const events: Array<{ kind: string }> = [];
  const tool = { name: "page_translation", execute: async (_id: string, input: unknown) => { translated.push(input); return { content: [] }; } };
  const state = { messages: [], tools: [tool] };

  const loop = {
    isStreaming: false,
    agent: { state },
    subscribe: () => () => {},
    getActiveToolNames: () => state.tools.map(item => item.name),
    setActiveToolsByName: (names: string[]) => { state.tools = names.includes(tool.name) ? [tool] : []; },
  } as unknown as AgentLoop;

  const rpc = { call: async () => ({ translated: 0 }), getExecutionFact: () => "executed", drainTabActivity: () => null };
  const session = new BrowserAgentSession(loop, null, { emit: event => { events.push(event as { kind: string }); }, setStatus: () => {} }, null, undefined, null, rpc);
  let stored: unknown = withPlugin(undefined, "translation", false);
  session.plugins = () => stored;
  session.applyActiveTools();
  assert.deepEqual(state.tools, [], "关着时助手手里没有翻译工具");

  stored = withPlugin(stored, "translation", true);
  await session.togglePageTranslation({ tabId: 1, title: "", url: "https://example.com/" });
  assert.deepEqual(translated, [{ action: "translate", tabId: 1 }]);
  assert.deepEqual(events.filter(event => event.kind === "notice"), []);
});
