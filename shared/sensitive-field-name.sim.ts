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

test("「一次性」的栏：连字符写法照旧遮（说钱的除外），别的写法要跟着密码码类字样才遮", () => {
  const secret = [
    "One-time login code", "One-time access code", "one-time authentication code", "One-time 6-digit code", "one-time key", "One-time secret", "oneTimeLink", "onetimecode", "One-time passwords",
    "One-time (6-digit) code", "One-time: code", "One-time, 6-digit code", "One-time recovery phrase", "One time (6-digit) code", "one time: recovery code", "one-time login", "one-time verification", "One-time passphrase", "One-time payment verification",
    "One-time payment code", "one-time payment auth code", "One-time code for payment", "one_time_login_token", "One-time gift card PIN",
  ];
  const money = [
    "One-time donation", "one_time_price", "one time fee", "oneTimeAmount", "oneTimeAmountInput", "One-time payment amount (USD)", "One-time purchase", "One-time setup fee",
    "One-time gift", "one-time contribution", "One time charge", "One-time total cost", "One-time deposit",
  ];
  const ordinary = [
    "Select one time slot", "Choose one timezone", "Pick one time", "one_time_slot", "Guests at one time", "One time zone", "onetime_delivery_date", "Every one time",
    "one time passenger count", "one time monkey", "one time shipping",
  ];
  assert.deepEqual(ordinary.filter(name => protectedResult(name, "482913") !== "482913"), [], "时间、数量类的栏要让人看得见");
  assert.deepEqual(secret.filter(name => protectedResult(name, "482913") !== "[redacted]"), [], "该遮的");
  assert.deepEqual(money.filter(name => protectedResult(name, "482913") !== "482913"), [], "金额要让人看得见");
});
