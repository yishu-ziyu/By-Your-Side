import assert from "node:assert/strict";
import { test } from "node:test";
import { createPttKeys } from "./ptt-keys.js";

test("独立按住已绑定的功能键才接管默认动作，组合键不会启动录音", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const actions: string[] = [];
  const keys = createPttKeys({ onStart: () => actions.push("start"), onStop: () => actions.push("stop"), onCancel: () => actions.push("cancel") }, () => "F5");
  const key = (code: string, type: "keydown" | "keyup" = "keydown", modified = false) => keys.handle({ code, type, repeat: false, modified });
  assert.equal(key("F6"), false);
  assert.equal(key("F5"), false);
  t.mock.timers.tick(160);
  keys.reset();
  assert.equal(key("F5", "keydown", true), false);
  key("F5","keyup");
  assert.equal(key("F5"), true);
  t.mock.timers.tick(160);
  assert.equal(key("F5", "keyup"), true);
  assert.deepEqual(actions, ["start","stop"]);
});
