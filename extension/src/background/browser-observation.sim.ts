import assert from "node:assert/strict";
import { test } from "node:test";
import { decisionControls } from "./browser-observation.js";

test("网页里同一个元素报了两次时只留一个，优先留说得出是什么控件的那个", () => {
  const twice = (first: string, second: string) => decisionControls([first, second].map((role, i) => ({
    nodeId: `ax-${i}`, backendDOMNodeId: 101, role: { value: role }, name: { value: "城市选择" }, properties: [{ name: "focusable", value: { value: true } }],
  })));

  assert.deepEqual(twice("generic", "button").map((control) => control.role), ["button"]);
  assert.deepEqual(twice("button", "generic").map((control) => control.role), ["button"]);
});
