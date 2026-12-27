import assert from "node:assert/strict";
import { test } from "node:test";
import { providePointSetup } from "./point-voice.js";
import type { PointSetup } from "../shared/ptt.js";

test("听写配置只交给正在录音的扩展隐藏页，浏览器自带识别不启用付费连接", async t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "chrome");
  const runtime = { id: "own", getURL: (file: string) => "chrome-extension://own/" + file };
  let reads = 0;
  const storage = { local: { get: async () => { reads++; return { dictation_config: { provider: "chrome" }, inproc_voice_key: "fixture" }; } } };
  Object.defineProperty(globalThis, "chrome", { configurable: true, value: { runtime, storage } });
  t.after(() => { if (previous) Object.defineProperty(globalThis, "chrome", previous); else Reflect.deleteProperty(globalThis, "chrome"); });
  const recorder = { id: "own", url: runtime.getURL("inproc.html") };
  const open = (sender: object, active: boolean) => new Promise<PointSetup | null>(resolve => {
    providePointSetup({ sender, postMessage: resolve, disconnect: () => resolve(null), onDisconnect: { addListener() {} } } as unknown as chrome.runtime.Port, () => active);
  });
  assert.equal(await open({ ...recorder, id: "other" }, true), null);
  assert.equal(await open({ ...recorder, tab: { id: 1 } }, true), null);
  assert.equal(await open({ ...recorder, url: runtime.getURL("settings.html") }, true), null);
  assert.equal(await open(recorder, false), null);
  assert.equal(reads, 0);
  assert.deepEqual(await open(recorder, true), { provider: "chrome" });
  assert.equal(reads, 1);
});

test("实时听写准备期间断开，迟到的临时规则必须撤销，配置不能再发出", async t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "chrome");
  let installed!: () => void, finish!: () => void, disconnect!: () => void;
  const pending = new Promise<void>(done => { installed = done; });
  const gate = new Promise<void>(done => { finish = done; });
  const rules = new Set<number>();
  const runtime = { id: "own", getURL: (file: string) => "chrome-extension://own/" + file };
  const storage = { local: { get: async () => ({ dictation_config: { provider: "stepfun-realtime" }, "dictation_key:stepfun-realtime": "fixture" }) } };
  const declarativeNetRequest = {
    RuleActionType: {}, HeaderOperation: {}, ResourceType: {},
    async updateSessionRules(input: { addRules?: { id: number }[]; removeRuleIds?: number[] }) {
      if (input.addRules) { installed(); await gate; for (const rule of input.addRules) rules.add(rule.id); }
      for (const id of input.removeRuleIds ?? []) rules.delete(id);
    },
  };
  Object.defineProperty(globalThis, "chrome", { configurable: true, value: { runtime, storage, declarativeNetRequest } });
  t.after(() => { if (previous) Object.defineProperty(globalThis, "chrome", previous); else Reflect.deleteProperty(globalThis, "chrome"); });
  const sent: unknown[] = [];
  const ended = new Promise<void>(done => providePointSetup({
    sender: { id: "own", url: runtime.getURL("inproc.html") },
    onDisconnect: { addListener(fn: () => void) { disconnect = fn; } },
    postMessage: (setup: unknown) => sent.push(setup), disconnect: done,
  } as unknown as chrome.runtime.Port, () => true));
  await pending;
  disconnect();
  finish();
  await ended;
  assert.deepEqual(sent, []);
  assert.equal(rules.size, 0);
});
