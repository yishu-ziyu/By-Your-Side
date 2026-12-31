import assert from "node:assert/strict";
import test from "node:test";
import { prepareSourceVisit, revokeSourceVisit } from "./source-visit.js";
import { observeSourceInput } from "./source-input.js";
import type { SourcePage } from "../shared/source-visit.js";

test("点击后尚未登记时切走再回来，旧请求不能复活", () => {
  const win = new EventTarget();
  const url = "https://example.invalid/article";
  const doc = { hidden: false };
  Object.assign(globalThis, { window: win, location: { href: url }, document: doc });
  observeSourceInput();
  const clicked = performance.timeOrigin + performance.now();
  doc.hidden = true;
  win.dispatchEvent(new Event("visibilitychange"));
  doc.hidden = false;
  win.dispatchEvent(new Event("visibilitychange"));
  const result = prepareSourceVisit("a", clicked, url);
  (globalThis as SourcePage).bysSourceVisit?.stop("stale");
  assert.equal(result, "stale");
});

test("撤销早到、重发和晚到均不能让已失效的跳转复活或误伤新请求", () => {
  const url = "https://example.invalid/article";
  const page = globalThis as SourcePage;
  Object.assign(globalThis, { window: new EventTarget(), location: { href: url }, document: { hidden: false } });
  const dispose = observeSourceInput();
  const order = performance.timeOrigin + performance.now() + 1;
  revokeSourceVisit("old", order);
  assert.equal(prepareSourceVisit("old", order, url), "stale");
  assert.equal(prepareSourceVisit("new", order + 1, url), "ready");
  revokeSourceVisit("old", order);
  assert.equal(page.bysSourceVisit!.check(), "ready");
  page.bysSourceVisit!.stop("intervened");
  assert.equal(prepareSourceVisit("new", order + 2, url), "stale");
  assert.equal(page.bysSourceVisit!.check(), "intervened");
  dispose();
});

test("按键落在登记前、站内点击落在登记后，各自都能保住阅读位置", () => {
  const listeners = new Map<string, (e: object) => void>();
  const win = { addEventListener: (name: string, listener: (e: object) => void) => listeners.set(name, listener) };
  const page = globalThis as SourcePage;
  delete page.bysSourceVisit;
  const url = "https://example.invalid/reader";
  Object.assign(globalThis, { window: win, document: { hidden: false }, location: { href: url }, HTMLElement: class {} });
  const dispose = observeSourceInput();
  const timeStamp = performance.now() + 10;
  const order = performance.timeOrigin + timeStamp;
  listeners.get("keydown")!({ key: "PageDown", isTrusted: true, timeStamp, composedPath: () => [] });
  assert.equal(prepareSourceVisit("first", order, url), "unknown");
  assert.equal(prepareSourceVisit("second", order + 1, url), "ready");
  listeners.get("pointerdown")!({ button: 0, isTrusted: false, timeStamp: timeStamp + 2 });
  const visit = (globalThis as SourcePage).bysSourceVisit!;
  assert.equal(visit.check(), "ready");
  listeners.get("pointerdown")!({ button: 0, isTrusted: true, timeStamp: timeStamp + 3 });
  assert.equal(visit.check(), "intervened");
  assert.ok(visit.signal.aborted);
  dispose();
});

test("旧章节脚本到达页面时后台已换请求，不能先改地址", async () => {
  const url = "https://example.invalid/reader";
  let assigned = false;
  const page = globalThis as SourcePage;
  delete page.bysSourceVisit;
  Object.assign(globalThis, { window: new EventTarget(), document: { hidden: false },
    chrome: { runtime: { sendMessage: async () => ({ ok: false }) } },
    location: { href: url, assign: () => { assigned = true; } } });
  const dispose = observeSourceInput();
  assert.equal(prepareSourceVisit("late", performance.timeOrigin + performance.now() + 100, url), "ready");
  assert.equal(await (globalThis as SourcePage).bysSourceVisit!.fragment("#old", true), "stale");
  assert.equal(assigned, false);
  dispose();
});
