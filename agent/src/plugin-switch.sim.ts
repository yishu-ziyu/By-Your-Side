import assert from "node:assert/strict";
import { test } from "node:test";
import { withPlugin } from "../../shared/plugins.js";
import type { AgentLoop } from "./agent-loop.js";
import { loadBundled } from "../../scripts/checks/bundled.js";

interface Session {
  plugins: () => unknown;
  applyActiveTools(): void;
  togglePageTranslation(context: { tabId: number; title: string; url: string }): Promise<void>;
}

const loadBundledSession = () => loadBundled<{
  BrowserAgentSession: new (
    session: AgentLoop | null,
    initError: string | null,
    callbacks: { emit: (event: unknown) => void; setStatus: (state: string) => void },
    models: null,
    handbackRestoreTimeoutMs: number | undefined,
    memoryRuntime: null,
    rpc: unknown,
  ) => Session;
}>("agent/src/session.ts");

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
