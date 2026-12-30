import assert from "node:assert/strict";
import test from "node:test";
import { isPayLabel, SEND_LABEL_KIND_JS, sendLabelKind } from "./mark-actions.js";
test("最终付款与选择支付方式分开识别", () => {
  for(const label of ["Place your order","Submit payment","Confirm purchase","Pay now"]) assert.ok(isPayLabel(label), label);
  for(const label of ["Payment method","Apple Pay","Confirm address"]) assert.equal(isPayLabel(label),false);
});
test("the send rules work inside a page, which has none of this module's names", () => {
  const inPage = new Function(`return (${SEND_LABEL_KIND_JS})`)() as typeof sendLabelKind;
  for(const [label, kind] of [["发送","send"],[" Send  message ","send"],["发布动态","send"],["Post","send"],["回复","reply"],["Comment","reply"],["保存",null]] as const) {
    assert.equal(sendLabelKind(label), kind, label);
    assert.equal(inPage(label), kind, label);
  }
});
