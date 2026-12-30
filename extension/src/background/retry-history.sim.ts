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

test("重试成功后重投原编号仍只有一条，旧版无编号的同文消息不被吞掉",()=>{
  const h=new PanelHistory();
  h.record({kind:'user',text:'整理资料'});
  h.record({kind:'user',text:'整理资料',requestId:'r'});
  h.record({kind:'user',text:'整理资料',requestId:'r-r1'},'r');
  const rebuilt=new PanelHistory();rebuilt.restore(h.since());
  rebuilt.record({kind:'user',text:'整理资料',requestId:'r'});
  rebuilt.record({kind:'user',text:'整理资料',requestId:'fresh'});
  assert.deepEqual(rebuilt.since().map(e=>e.item.kind==='user'&&e.item.requestId),[undefined,'r','fresh']);
});
