import assert from "node:assert/strict";
import test from "node:test";
import { TabFocus } from "./tab-focus.js";

test("按窗口区分上一页，重复激活、移走、关闭、跳转和过期不串页", () => {
  let now = 0;
  const focus = new TabFocus(() => now);
  focus.activate(1, 10);
  focus.activate(2, 20);
  focus.activate(1, 11);
  focus.activate(1, 11);
  focus.activate(2, 21);
  assert.equal(focus.previous(11), 10);
  assert.equal(focus.previous(21), 20);
  assert.equal(focus.previous(10), undefined);
  focus.navigate(10);
  assert.equal(focus.previous(11), undefined);
  focus.remove(20);
  assert.equal(focus.previous(21), undefined);
  focus.activate(2, 22);
  focus.close(2);
  assert.equal(focus.previous(22), undefined);
  focus.activate(1, 12);
  now += 5 * 60_000;
  assert.equal(focus.previous(12), undefined);
});
