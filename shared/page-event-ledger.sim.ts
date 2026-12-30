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

import { bindChromeDownloads, savedFileName } from "./page-event-ledger.js";

test("相同网址按文件名识别反序事件，未登记的同名下载不误绑", () => {
  const ledger = createPageEventLedger();
  const url = "https://example.com/export";
  const start = (tabId: number, suggestedFilename: string, armed = true) => {
    if (armed) armPageEvent(ledger,{tabId,kind:"download",now:10000});
    matchDownloadBegin(ledger,{tabId,guid:String(tabId),url,suggestedFilename,now:10000});
  };
  const bind = (chromeId:number,path:string,startedAt=10000) => {
    bindChromeDownloads(ledger,[{chromeId,url,filename:savedFileName(path),startedAt}],ledger.starts);
    return [...ledger.downloads.values()].find(download => download.chromeId === chromeId);
  };
  start(1,"a.csv");
  start(2,"b.csv");
  assert.equal(bind(2,"/tmp/b.csv")?.tabId,2);
  assert.equal(bind(1,"/tmp/a.csv")?.tabId,1);
  start(3,"c.csv");
  start(4,"c.csv",false);
  assert.equal(bind(4,"c.csv"),undefined);
  start(5,"d.csv");
  assert.equal(bind(6,"d.csv",50000),undefined);
});

test("文件名未定的下载也算可能的另一方；读清单之后才开始的下载等下一次清单", () => {
  const ledger = createPageEventLedger();
  const url = "https://example.com/export";
  const item = (chromeId: number, filename: string) => ({ chromeId, url, filename, startedAt: 10000 });
  matchDownloadBegin(ledger, { tabId: 1, guid: "g", url, suggestedFilename: "a.csv", now: 10000 });
  const [start] = ledger.starts;
  assert.ok(start);
  bindChromeDownloads(ledger, [item(1, "a.csv"), item(2, "")], [start]);
  assert.equal(start.chromeId, undefined);
  bindChromeDownloads(ledger, [item(1, "a.csv")], []);
  assert.equal(start.chromeId, undefined);
  bindChromeDownloads(ledger, [item(1, "a.csv")], [start]);
  assert.equal(start.chromeId, 1);
});
