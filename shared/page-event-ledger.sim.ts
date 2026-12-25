import assert from "node:assert/strict";
import { test } from "node:test";
import { armPageEvent, consumeArm, createPageEventLedger, matchPopup } from "./page-event-ledger.js";

test("等弹窗用过很多次以后还能继续等；真有太多没结束的才拒绝", () => {
  const ledger = createPageEventLedger();
  for (let i = 0; i < 200; i++) {
    const arm = armPageEvent(ledger, { kind: "popup", tabId: 1 });
    matchPopup(ledger, { openerTabId: 1, popupTabId: 100 + i });
    consumeArm(ledger, arm.token);
  }
  const busy = createPageEventLedger();
  for (let tabId = 1; tabId <= 64; tabId++) armPageEvent(busy, { kind: "popup", tabId });
  assert.throws(() => armPageEvent(busy, { kind: "popup", tabId: 65 }), /too many/);
});
