import assert from "node:assert/strict";
import { test } from "node:test";
import { BROWSE_ASK_EVERY_MS, BROWSE_EVENT, BROWSE_INDUCE_EVERY_MS } from "../shared/browse-habits.js";

type Handler = (message: unknown, sender: unknown, respond: () => void) => void;

async function setup() {
  const store: Record<string, unknown> = {};
  const handlers: Handler[] = [];
  const local = { get: async (key: string | string[]) => Object.fromEntries([key].flat().map(name => [name, structuredClone(store[name])])), set: async (values: object) => { Object.assign(store, structuredClone(values)); }, remove: async (key: string) => { delete store[key]; } };
  Object.assign(globalThis, { chrome: { runtime: { id: "ext", onMessage: { addListener: (handler: Handler) => handlers.push(handler) }, getURL: (path: string) => `chrome-extension://ext/${path}` }, storage: { local, onChanged: { addListener() {} } }, debugger: { onEvent: { addListener() {} }, onDetach: { addListener() {} } } } });
  const { installBrowseHabits } = await import("./browse-habits.js");
  const sent: Array<{ type: string; requestId?: string }> = [];
  const panel = { open: false };
  const habits = installBrowseHabits({ send: message => { sent.push(message as { type: string }); return true; }, shown: () => panel.open ? "c1" : null, panelShows: () => panel.open });
  const settle = async () => { for (let i = 0; i < 30; i += 1) await new Promise(resolve => setImmediate(resolve)); };
  const browse = async (steps: number) => {
    for (let i = 0; i < steps; i += 1) for (const handler of handlers) handler({ type: BROWSE_EVENT, step: { kind: "visit", title: "t" } }, { id: "ext", tab: { id: 1, incognito: false }, frameId: 0, url: "https://site.example/a" }, () => {});
    await settle();
  };

  return { store, sent, panel, habits, browse, settle };
}

test("浏览习惯：侧栏关着不外发，打开时补一次；半小时内不重发；问过后停一天", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 23) });
  const { sent, panel, habits, browse, settle } = await setup();
  const requests = () => sent.filter(message => message.type === "browse_habit_request");

  await browse(12);
  t.mock.timers.tick(2 * BROWSE_INDUCE_EVERY_MS);
  await browse(6);
  assert.equal(requests().length, 0, "侧栏关着");

  panel.open = true;
  habits.panelOpened();
  await settle();
  assert.equal(requests().length, 1, "打开侧栏时补一次");
  await browse(8);
  assert.equal(requests().length, 1, "半小时内不重发");

  await habits.receive({ type: "browse_habit_result", requestId: requests()[0]!.requestId!, habits: [{ key: "a:b", habit: "看文档", hosts: ["site.example"], days: ["2026-12-22", "2026-12-23"], times: 2, ready: true }] });
  assert.equal(sent.filter(message => message.type === "browse_habit_ask").length, 1);
  t.mock.timers.tick(2 * BROWSE_INDUCE_EVERY_MS);
  await browse(8);
  assert.equal(requests().length, 1, "一天内问过就不再归纳");
  t.mock.timers.tick(BROWSE_ASK_EVERY_MS);
  await browse(1);
  assert.equal(requests().length, 2);
});
