import assert from "node:assert/strict";
import test from "node:test";
import { observeSourceInput } from "./source-input.js";
import { prepareSourceVisit } from "./source-visit.js";
import type { SourcePage } from "../shared/source-visit.js";

const url = "https://article.invalid/page";
const page = globalThis as SourcePage;

function setup({ scrollY = 0 } = {}) {
  delete page.bysSourceVisit;
  const window = Object.assign(new EventTarget(), { scrollY });
  Object.assign(globalThis, { window, document: { hidden: false }, location: { href: url, hash: "" } });  return window;
}

for (const [name, state, expected] of [
  ["这次点击才打开、还没人碰过的页面照常定位", {}, "ready"],
  ["监听开始前页面已被滚走就暂停", { scrollY: 300 }, "unknown"],
] as const) {
  test(name, () => {
    setup(state);
    const clicked = Date.now() - 100;
    const dispose = observeSourceInput();
    assert.equal(prepareSourceVisit("a", clicked, url), expected);
    page.bysSourceVisit!.stop("stale");
    dispose();
  });
}

test("电脑睡眠让页面计时器落后时，用户滚动仍算接管", async t => {
  const real = performance.now.bind(performance);
  t.mock.method(performance, "now", () => real() - 30_000);
  const win = setup();
  const dispose = observeSourceInput();
  assert.equal(prepareSourceVisit("a", Date.now() + 1, url), "ready");
  await new Promise(resolve => setTimeout(resolve, 10));
  const wheel = Object.assign(new Event("wheel"), { deltaX: 0, deltaY: 40, ctrlKey: false });
  Object.defineProperties(wheel, { isTrusted: { value: true }, timeStamp: { value: performance.now() } });
  win.dispatchEvent(wheel);
  assert.equal(page.bysSourceVisit!.check(), "intervened");
  dispose();
});

test("网页里的同名元素不能让页面内脚本出错", () => {
  setup();
  Object.assign(globalThis, { bysSourceVisit: { id: "bysSourceVisit" } });
  const dispose = observeSourceInput();
  assert.equal(prepareSourceVisit("a", Date.now() + 1, url), "ready");
  page.bysSourceVisit!.stop("stale");
  dispose();
});

test("只换章节号的 replaceState 不打断定位，换页或新增记录仍撤销", () => {
  for (const [navigationType, to, expected] of [
    ["replace", url + "#s5", "ready"],
    ["push", url + "#s5", "stale"],
    ["replace", url + "?other", "stale"],
    ["replace", url + "#/route", "stale"],
  ] as const) {
    const win = setup();
    const navigation = new EventTarget();
    Object.assign(win, { navigation });
    const dispose = observeSourceInput();
    assert.equal(prepareSourceVisit("a", Date.now() + 1, url), "ready");
    location.href = to;
    const change = Object.assign(new Event("currententrychange"), { from: { url }, navigationType });
    Object.defineProperty(change, "timeStamp", { value: performance.now() + 5 });
    navigation.dispatchEvent(change);
    assert.equal(page.bysSourceVisit!.check(), expected, navigationType + " " + to);
    page.bysSourceVisit!.stop("stale");
    dispose();
  }
});

test("章节藏在内部滚动框里时先滚出来，再报已定位", async () => {
  const win = setup();
  let scrolled = false;
  const rect = (top: number, height: number) => ({ left: 0, top, width: 400, height, right: 400, bottom: top + height });
  const box = { parentElement: null, clientTop: 0, clientLeft: 0, clientWidth: 400, clientHeight: 200, getBoundingClientRect: () => rect(0, 200) };
  const target = {
    parentElement: box, isConnected: true, clientTop: 0, clientLeft: 0, clientWidth: 400, clientHeight: 40,
    getClientRects: () => [1], getBoundingClientRect: () => rect(scrolled ? 20 : 500, 40),
    scrollIntoView() { scrolled = true; },
  };
  const at = url + "#late";
  Object.assign(location, { href: at, hash: "#late" });
  Object.assign(document, { getElementById: () => target, getElementsByName: () => [], documentElement: {} });
  Object.assign(globalThis, {
    innerHeight: 800, innerWidth: 400,
    getComputedStyle: (el: unknown) => ({ display: "block", position: "static", scrollBehavior: "auto", overflowX: "visible", overflowY: el === box ? "auto" : "visible" }),
    chrome: { runtime: { sendMessage: async () => ({ ok: true }) } },
  });
  const dispose = observeSourceInput();
  assert.equal(prepareSourceVisit("a", Date.now() + 1, at), "ready");
  Object.assign(win, { scrollY: 0 });
  assert.equal(await page.bysSourceVisit!.fragment("#late", false), "located");
  assert.ok(scrolled, "被内部滚动框挡住的章节应当滚出来");
  dispose();
});

test("零尺寸的章节锚点滚到之后算已定位", async () => {
  const win = setup();
  const target = {
    parentElement: null, isConnected: true,
    getClientRects: () => [1], getBoundingClientRect: () => ({ left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 }),
    scrollIntoView() {},
  };
  const at = url + "#late";
  Object.assign(location, { href: at, hash: "#late" });
  Object.assign(document, { getElementById: () => target, getElementsByName: () => [], documentElement: {} });
  Object.assign(globalThis, {
    innerHeight: 800, innerWidth: 400,
    getComputedStyle: () => ({ display: "inline", position: "static", scrollBehavior: "auto", overflowX: "visible", overflowY: "visible" }),
    chrome: { runtime: { sendMessage: async () => ({ ok: true }) } },
  });
  const dispose = observeSourceInput();
  assert.equal(prepareSourceVisit("a", Date.now() + 1, at), "ready");
  Object.assign(win, { scrollY: 0 });
  assert.equal(await page.bysSourceVisit!.fragment("#late", false), "located");
  dispose();
});

test("写在 body 上但作用于整个窗口的 overflow 不算遮挡", async () => {
  const win = setup();
  const rect = (top: number, height: number) => ({ left: 0, top, width: 400, height, right: 400, bottom: top + height });
  const body = { parentElement: null, clientTop: 0, clientLeft: 0, clientWidth: 400, clientHeight: 800, getBoundingClientRect: () => rect(-1300, 800) };
  const html = {};
  const target = { parentElement: body, isConnected: true, getClientRects: () => [1], getBoundingClientRect: () => rect(20, 40), scrollIntoView() {} };
  const at = url + "#late";
  Object.assign(location, { href: at, hash: "#late" });
  Object.assign(document, { body, documentElement: html, getElementById: () => target, getElementsByName: () => [] });
  Object.assign(globalThis, {
    innerHeight: 800, innerWidth: 400,
    getComputedStyle: (el: unknown) => ({ display: "block", position: "static", scrollBehavior: "auto", overflowX: el === body ? "hidden" : "visible", overflowY: el === body ? "auto" : "visible" }),
    chrome: { runtime: { sendMessage: async () => ({ ok: true }) } },
  });
  const dispose = observeSourceInput();
  assert.equal(prepareSourceVisit("a", Date.now() + 1, at), "ready");
  Object.assign(win, { scrollY: 0 });
  assert.equal(await page.bysSourceVisit!.fragment("#late", false), "located");
  dispose();
});
