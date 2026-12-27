import assert from "node:assert/strict";
import { test } from "node:test";
import { armPageEvent, consumeArm, createPageEventLedger, matchPopup, matchDownloadBegin, cancelArm, disposeTabArms } from "./page-event-ledger.js";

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

test("反复取消或关闭页面时，不留下已失去用途的下载记录", () => {
  const ledger = createPageEventLedger();
  for (let i = 0; i < 200; i++) {
    const arm = armPageEvent(ledger, { kind: "download", tabId: 1 });
    const match = matchDownloadBegin(ledger, { tabId: 1, guid: String(i), url: "https://example.com/test", suggestedFilename: "test" });
    assert.ok(match && ledger.downloads.has(match.download.downloadId));
    if (i % 2) cancelArm(ledger, arm.token);
    else disposeTabArms(ledger, 1);
  }
  assert.equal(ledger.downloads.size, 0);
});
