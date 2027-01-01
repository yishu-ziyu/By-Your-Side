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
