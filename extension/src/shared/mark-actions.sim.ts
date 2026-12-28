import assert from "node:assert/strict";
import test from "node:test";
import { isPayLabel } from "./mark-actions.js";
test("最终付款与选择支付方式分开识别", () => {
  for(const label of ["Place your order","Submit payment","Confirm purchase","Pay now"]) assert.ok(isPayLabel(label), label);
  for(const label of ["Payment method","Apple Pay","Confirm address"]) assert.equal(isPayLabel(label),false);
});
