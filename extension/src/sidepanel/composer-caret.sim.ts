import assert from "node:assert/strict";
import { test } from "node:test";
import { caretMotion } from "./composer-caret.js";

const origin = { x: 46, y: 11, offset: 3, scroll: 0, width: 380 };
const next = { ...origin, x: 61, offset: 4 };

test("首字和慢打有短滑动，连续输入不追赶文字", () => {
  assert.equal(caretMotion(origin, next, "edit", Infinity), "glide");
  assert.equal(caretMotion(origin, next, "edit", 120), "glide");
  assert.equal(caretMotion(origin, next, "edit", 119), "snap");
  assert.equal(caretMotion(origin, { ...next, offset: 5 }, "edit", 40), "snap");
  assert.equal(caretMotion(origin, { ...next, offset: 10 }, "edit", 40), "glide");
});

test("点选同一行能滑动，方向键和删除立即落位，连续退格不留拖影", () => {
  assert.equal(caretMotion(next, origin, "pointer", 10), "glide");
  assert.equal(caretMotion(next, origin, "key", 10), "trail");
  assert.equal(caretMotion(next, origin, "edit", 200), "trail");
  assert.equal(caretMotion(next, origin, "edit", 60), "snap");
});

test("重获焦点、换行、滚动、侧栏变宽和草稿恢复不横扫旧位置", () => {
  assert.equal(caretMotion(undefined, next, "pointer", Infinity), "snap");
  assert.equal(caretMotion(origin, next, "layout", Infinity), "snap");
  for (const change of [{ y: 33 }, { scroll: 22 }, { width: 320 }, { x: 46 }]) {
    assert.equal(caretMotion(origin, { ...next, ...change }, "edit", 300), "snap");
  }
});
