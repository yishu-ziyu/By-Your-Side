import assert from "node:assert/strict";
import { test } from "node:test";
import { loadBundled } from "../../../scripts/checks/bundled.js";
import { INPROC_PORT_NAME } from "./shared.js";

test("browser-host: inproc_sleep_check 不重置空闲时钟，遵守 deps.busy() 且 14s 门限后回复 idle:true", async (t) => {
  const { startInprocHost } = await loadBundled<typeof import("./browser-host.js")>("extension/src/inproc/browser-host.ts");
  let now = 1_000_000;
  t.mock.method(Date, "now", () => now);
  t.mock.timers.enable({ apis: ["setInterval"] });

  const connectListeners: Array<(port: chrome.runtime.Port) => void> = [];
  let busy = false;
  startInprocHost({
    busy: () => busy,
    createRuntime: (() => ({
      loadProviderModels: async () => {},
      ensureProvider: async () => {},
      ensureProviders: async () => {},
      credentials: { load: async () => {}, read: async () => undefined },
      applyCodexCatalog: async () => {},
      applyCustomCatalog() {},
      applyOpenDesignCatalog() {},
      applyAntigravityCatalog() {},
      applyLiveModels() {},
    })) as unknown as Parameters<typeof startInprocHost>[0]["createRuntime"],
    onConnect: (listener) => { connectListeners.push(listener); },
  });

  assert.equal(connectListeners.length, 1);
  const msgListeners: Array<(msg: unknown) => void> = [];
  const discListeners: Array<() => void> = [];
  const sent: Array<Record<string, unknown>> = [];
  const port = {
    name: INPROC_PORT_NAME,
    postMessage(msg: Record<string, unknown>) { sent.push(msg); },
    disconnect() { for (const fn of discListeners) fn(); },
    onMessage: { addListener(fn: (msg: unknown) => void) { msgListeners.push(fn); } },
    onDisconnect: { addListener(fn: () => void) { discListeners.push(fn); } },
  } as unknown as chrome.runtime.Port;
  const emit = (msg: unknown) => { for (const fn of msgListeners) fn(msg); };

  connectListeners[0]!(port);

  now += 5_000;
  emit({ type: "inproc_sleep_check" });
  assert.deepEqual(sent.at(-1), { type: "inproc_keepalive", idle: false }, "must not sleep before idle threshold");

  now += 10_000;
  busy = true;
  emit({ type: "inproc_sleep_check" });
  assert.deepEqual(sent.at(-1), { type: "inproc_keepalive", idle: false }, "must not sleep while voice/dictation is busy");

  busy = false;
  emit({ type: "inproc_sleep_check" });
  assert.deepEqual(sent.at(-1), { type: "inproc_keepalive", idle: true }, "prior inproc_sleep_check probes must not reset lastMessage");
});

test("browser-host: inproc_config 无凭据配置仍先 ensureProviders 再同步 resolveModel", async () => {
  const { startInprocHost } = await loadBundled<typeof import("./browser-host.js")>("extension/src/inproc/browser-host.ts");
  const connectListeners: Array<(port: chrome.runtime.Port) => void> = [];
  const events: string[] = [];
  const ensured = new Set<string>();

  startInprocHost({
    busy: () => false,
    createRuntime: (() => ({
      loadProviderModels: async () => {},
      ensureProvider: async (id: string) => { ensured.add(id); events.push(`ensure:${id}`); },
      ensureProviders: async (ids: Iterable<string>) => {
        const list = [...ids];
        for (const id of list) ensured.add(id);
        events.push(`ensureAll:${list.join(",")}`);
      },
      credentials: { load: async () => { events.push("credLoad"); }, read: async () => undefined },
      applyCodexCatalog: async () => {},
      applyCustomCatalog() {},
      applyOpenDesignCatalog() {},
      applyAntigravityCatalog() {},
      applyLiveModels() {},
      resolveModel(cfg: { provider: string; modelId: string } | null) {
        if (!cfg || !ensured.has(cfg.provider)) throw new Error(`unloaded:${cfg?.provider}`);
        events.push(`resolve:${cfg.provider}/${cfg.modelId}`);
        return { provider: cfg.provider, id: cfg.modelId };
      },
      createCoreModels: () => { throw new Error("stop-before-core"); },
    })) as unknown as Parameters<typeof startInprocHost>[0]["createRuntime"],
    onConnect: (listener) => { connectListeners.push(listener); },
  });

  const msgListeners: Array<(msg: unknown) => void> = [];
  const port = {
    name: INPROC_PORT_NAME,
    postMessage() {},
    disconnect() {},
    onMessage: { addListener(fn: (msg: unknown) => void) { msgListeners.push(fn); } },
    onDisconnect: { addListener() {} },
  } as unknown as chrome.runtime.Port;
  connectListeners[0]!(port);

  for (const fn of msgListeners) {
    fn({
      type: "inproc_config",
      config: { provider: "openai", modelId: "gpt-5" },
      fast: { provider: "kimi-coding", modelId: "k3.2-flash" },
      backup: { provider: "anthropic", modelId: "claude-sonnet-5-5" },
      connections: { deepseek: { provider: "deepseek", modelId: "deepseek-chat" } },
      credentials: {},
    });
  }
  await new Promise((r) => setTimeout(r, 20));

  assert.equal(events[0], "credLoad");
  assert.equal(events[1], "ensureAll:openai,kimi-coding,anthropic,deepseek");
  assert.equal(events[2], "resolve:openai/gpt-5");
});
