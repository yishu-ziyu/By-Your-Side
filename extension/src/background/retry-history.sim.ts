import {test} from "node:test";
import assert from "node:assert/strict";
import {PanelHistory} from "./panel-history.js";

test("重试复用原消息，重开历史不重复，同文新问保留独立编号", () => {
  const h = new PanelHistory();
  const original = h.record({kind:"user",text:"整理记录",requestId:"ask"});
  const retry = h.record({kind:"user",text:"整理记录",requestId:"ask-r1"}, "ask");
  assert.equal(retry.seq,original.seq);
  const back = new PanelHistory();
  back.restore(h.since());
  back.record({kind:"user",text:"整理记录",requestId:"ask-r2"}, "ask");
  back.record({kind:"user",text:"整理记录",requestId:"fresh"});
  assert.deepEqual(back.since().map(e => e.item.kind === "user" && e.item.requestId),["ask","fresh"]);
});
