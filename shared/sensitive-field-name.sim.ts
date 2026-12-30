import assert from "node:assert/strict";
import { test } from "node:test";
import { isUnsafeDemonstratedStep } from "./demonstrated-skill.js";
import { protectedResult } from "./page-transfer.js";
import { toolStartForUi, type StepDetail } from "./tool-event-for-ui.js";
import { isSensitiveGuideField } from "../extension/src/shared/guide-intent.js";
import { keptOutOfLog } from "../extension/src/shared/browse-habits.js";

test("栏名里的词怎么连写、大小写怎么分，各处都认得是同一类秘密栏", () => {
  for (const name of ["userPin", "smsOtp", "userSsn", "pass_word", "PassCode", "one_time_code", "One time code", "PINCode", "ccNo"]) {
    assert.equal(isUnsafeDemonstratedStep({ action: "fill", path: "/", target: { tag: "input", label: "内容", attribute: { key: "name", value: name } } }), true, "示范技能 " + name);
    assert.equal(protectedResult(name, "482913"), "[redacted]", "跨页取值 " + name);
    assert.equal(toolStartForUi<{ kind: "tool_start"; name: string; params: Record<string, unknown>; detail?: StepDetail }>({ kind: "tool_start", name: "fill", params: { label: name, value: "482913" } }).detail, undefined, "步骤明细 " + name);
    assert.equal(isSensitiveGuideField("text", name), true, "带做 " + name);
    assert.equal(keptOutOfLog(name), true, "浏览习惯 " + name);
  }
  for (const name of ["shippingAddress", "isPinned", "phoneTime", "opinion", "oneTimeAmount", "One-time donation", "one_time_price", "one time fee"]) assert.equal(protectedResult(name, "482913"), "482913", name);
});
