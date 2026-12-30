import assert from "node:assert/strict";
import { test } from "node:test";

const quiet = { addListener() {}, removeListener() {}, hasListener: () => false };
const VALUE = "6222000011112222333";
const stored = (): Record<string, unknown> => ({
  "history:old": {
    updatedAt: 1_000,
    entries: [{ seq: 1, item: { kind: "server", msg: { type: "agent_event", conversationId: "old", event: { kind: "send_confirm_wait", waiting: true, confirm: { id: "c1", host: "form.example", label: "Submit", content: "收款账户：" + VALUE } } } } }],
  },
});
const local: Record<string, unknown> = { sideagent_history_clean_v: 1, ...stored() };
const session: Record<string, unknown> = {};
const area = (data: Record<string, unknown>) => ({
  async getKeys() { return Object.keys(data); },
  async get(keys: string | string[] | null) {
    if (keys == null) return structuredClone(data);
    return Object.fromEntries([keys].flat().map(key => [key, structuredClone(data[key])]));
  },
  async set(values: Record<string, unknown>) { for (const [key, value] of Object.entries(values)) data[key] = structuredClone(value); },
  async remove(keys: string | string[]) { for (const key of [keys].flat()) delete data[key]; },
});
const port = () => ({ name: "port", onMessage: quiet, onDisconnect: quiet, postMessage() {}, disconnect() {} });

Object.assign(globalThis, {
  chrome: {
    runtime: {
      id: "ext-sim", getURL: (path: string) => "chrome-extension://ext-sim/" + path, getManifest: () => ({ content_scripts: [] }),
      ContextType: { OFFSCREEN_DOCUMENT: "OFFSCREEN_DOCUMENT", SIDE_PANEL: "SIDE_PANEL" }, getContexts: async () => [{ contextType: "OFFSCREEN_DOCUMENT" }],
      connect: port, sendMessage: async () => undefined, onConnect: quiet, onMessage: quiet, onInstalled: quiet, onStartup: quiet,
    },
    offscreen: { Reason: { WORKERS: "WORKERS", USER_MEDIA: "USER_MEDIA" }, createDocument: async () => {} },
    storage: { local: area(local), session: area(session), onChanged: quiet },
    tabs: { query: async () => [], get: async () => ({ id: 1, windowId: 1 }), sendMessage: async () => undefined, onUpdated: quiet, onActivated: quiet, onRemoved: quiet, onCreated: quiet, onMoved: quiet, onDetached: quiet },
    tabGroups: { update: async () => {} },
    windows: { onRemoved: quiet, get: async (id: number) => ({ id, focused: true }), update: async () => {} },
    sidePanel: { setPanelBehavior: async () => {}, open: async () => {} },
    contextMenus: { removeAll(done?: () => void) { done?.(); }, create() {}, onClicked: quiet },
    commands: { onCommand: quiet },
    scripting: { executeScript: async () => [] },
    debugger: { onEvent: quiet, onDetach: quiet, sendCommand: async () => ({}), attach: async () => {}, detach: async () => {} },
    downloads: { onCreated: quiet, onChanged: quiet, search: async () => [] },
    alarms: { create: async () => {}, clear: async () => {}, onAlarm: quiet },
    declarativeNetRequest: { updateDynamicRules: async () => {}, getDynamicRules: async () => [] },
    permissions: { onAdded: quiet, onRemoved: quiet, contains: async () => false },
  },
});

test("升级后第一次启动，早就清理过一遍的旧历史里的表单内容也会被抹掉", async () => {
  await import("./index.js");
  for (let i = 0; i < 100 && JSON.stringify(local["history:old"]).includes(VALUE); i += 1) await new Promise(done => setTimeout(done, 10));
  assert.ok(!JSON.stringify(local["history:old"]).includes(VALUE), JSON.stringify(local["history:old"]));
  assert.match(JSON.stringify(local["history:old"]), /"label":"Submit"/);
});
