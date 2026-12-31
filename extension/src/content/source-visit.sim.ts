import assert from "node:assert/strict";
import test from "node:test";
import { getEventListeners } from "node:events";
import { observeSourceInput } from "./source-input.js";
import { prepareSourceVisit } from "./source-visit.js";
import type { SourcePage } from "../shared/source-visit.js";

const url = "https://article.invalid/page";
const page = globalThis as SourcePage;
const now = () => performance.timeOrigin + performance.now();

function setup() {
  delete page.bysSourceVisit;
  const window = new EventTarget();
  Object.assign(globalThis, { window, document: { hidden: false }, location: { href: url } });
  return window;
}

test("监听未覆盖点击就暂停，覆盖期间的脚本滚动不代表用户接管", () => {
  setup();
  const before = now() - 100;
  observeSourceInput();
  assert.equal(prepareSourceVisit("a", before, url), "unknown");
  const clicked = now();
  window.dispatchEvent(new Event("scroll"));
  assert.equal(prepareSourceVisit("b", clicked, url), "ready");
  assert.equal(prepareSourceVisit("c", clicked + 10, url), "ready");
  page.bysSourceVisit!.stop("stale");
});

test("已登记后网站滚动不撤销定位，后一次点击使旧请求和迟到回调失效", () => {
  setup();
  observeSourceInput();
  const clicked = now() + 1;
  assert.equal(prepareSourceVisit("a", clicked, url), "ready");
  const a = page.bysSourceVisit!;
  window.dispatchEvent(new Event("scroll"));
  assert.equal(a.check(), "ready");
  assert.equal(prepareSourceVisit("b", clicked + 1, url), "ready");
  assert.equal(a.check(), "stale");
  assert.equal(prepareSourceVisit("old", clicked, url), "stale");
  assert.equal(page.bysSourceVisit!.id, "b");
  page.bysSourceVisit!.stop("intervened");
  assert.equal(page.bysSourceVisit!.check(), "intervened");
});

test("切走或者换地址以后不能重新获得滚动权", async () => {
  const win = setup();
  observeSourceInput();
  const clicked = now();
  prepareSourceVisit("a", clicked, url);
  win.dispatchEvent(new Event("pagehide"));
  assert.equal(await page.bysSourceVisit!.fragment("#late", true), "stale");
  prepareSourceVisit("b", clicked+1, url);
  location.href = url + "#changed";
  assert.equal(page.bysSourceVisit!.check(), "stale");
});

test("替换定位、完成和取消后不留下旧的输入监听", () => {
  const win = setup();
  observeSourceInput();
  const dispose = observeSourceInput();
  const order = now() + 1;
  const events = ["wheel", "click", "touchmove", "pointermove", "pointerdown", "keydown", "visibilitychange", "pagehide", "popstate", "hashchange"];
  for (let i = 0; i < 5; i++) {
    prepareSourceVisit("request-" + i, order + i, url);
    for (const event of events) assert.equal(getEventListeners(win, event).length, 1);
  }
  page.bysSourceVisit!.stop("located");
  for (const event of events) assert.equal(getEventListeners(win, event).length, 1);
  prepareSourceVisit("last", order + 6, url);
  page.bysSourceVisit!.stop("intervened");
  dispose();
  for (const event of events) assert.equal(getEventListeners(win, event).length, 0);
});

test("只有上一次定位刚写入的原历史条目可以接续，换页、替换记录和用户接管都应停下", async t => {
  let time = 100;
  t.mock.method(performance, "now", () => ++time);
  t.mock.method(Date, "now", () => performance.timeOrigin + time);
  for (const scenario of ["own", "replaced", "wrong-id", "intervened", "wrong-page"]) {
    const win = setup();
    const entry = { id: "initial" };
    Object.assign(win, { navigation: Object.assign(new EventTarget(), { currentEntry: entry }) });
    Object.assign(globalThis, { chrome: { runtime: { sendMessage: async () => ({ ok: true }) } } });
    Object.assign(document, { getElementById: () => null, getElementsByName: () => [] });
    let assigned!: () => void;
    const wrote = new Promise<void>(resolve => { assigned = resolve; });
    Object.assign(location, { assign(to: string) { location.href = to; entry.id = "owned"; assigned(); } });
    const dispose = observeSourceInput();
    assert.equal(prepareSourceVisit("old", now(), url), "ready");
    const next = now();
    const old = (globalThis as SourcePage).bysSourceVisit!;
    const pending = old.fragment("#late", true);
    await wrote;
    if (scenario === "replaced") entry.id = "site";
    if (scenario === "wrong-page") location.href = url + "?other";
    if (scenario === "intervened") {
      const leave = new Event("pagehide");
      Object.defineProperty(leave, "timeStamp", { value: performance.now() });
      win.dispatchEvent(leave);
    }
    const state = prepareSourceVisit("new", next, url, scenario === "wrong-id" ? "other" : "old");
    assert.equal(state, scenario === "own" ? "ready" : "stale", scenario);
    dispose();
    assert.equal(await pending, "stale");
    assert.ok(old.signal.aborted);
  }
});

test("等待后台核对时已取消，即使之后放行也不能跳回页首", async () => {
  const win = setup();
  let allow!: () => void;
  const response = new Promise<{ ok: boolean }>(resolve => { allow = () => resolve({ ok: true }); });
  Object.assign(globalThis, { chrome: { runtime: { sendMessage: () => response } } });
  Object.assign(win, { scrollTo() { assert.fail("取消后不能再移动"); } });
  const dispose = observeSourceInput();
  assert.equal(prepareSourceVisit("a", now(), url), "ready");
  const visit = page.bysSourceVisit!;
  const pending = visit.fragment("", true);
  visit.stop("intervened");
  visit.stop("stale");
  allow();
  assert.equal(await pending, "intervened");
  dispose();
});
