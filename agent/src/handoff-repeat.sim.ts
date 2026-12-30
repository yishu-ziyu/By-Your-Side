import assert from "node:assert/strict";
import { test } from "node:test";
import { confirmsHandback } from "../../shared/handoff-choice.js";

test("交接中同一句指令重复说，还是那一句指令", () => {
  for (const text of ["继续继续", "继续，继续", "继续！继续！", "请继续请继续", "交还交还", "continue continue"]) {
    assert.equal(confirmsHandback(text), true, text);
  }
});

test("重复不会把问句、否定、等待或应答词变成交还", () => {
  for (const text of ["继续继续？", "先别继续继续", "继续继续，等等我", "好好", "嗯嗯", "做好了做好了", "继续啊继续"]) {
    assert.equal(confirmsHandback(text), false, text);
  }
});
