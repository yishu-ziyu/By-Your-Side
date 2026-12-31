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
