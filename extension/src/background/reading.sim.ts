import assert from "node:assert/strict";
import { test } from "node:test";
import { installReading } from "./reading.js";

test("阅读转交中断或标签消失后，打开侧栏不会继续等已经失效的请求", async t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "chrome");
  t.mock.timers.enable({apis:["setTimeout"]});
  t.after(() => { if (previous) Object.defineProperty(globalThis, "chrome", previous); else Reflect.deleteProperty(globalThis, "chrome"); });
  for (const exit of ["disconnected","removed","navigation"]) {
    let receive!: (raw:object, sender:object, respond:(data:{ok:boolean;record:{threadId:string}})=>void) => void;
    let remove!: (id:number)=>void;
    let navigate!: (id:number, info:object)=>void;
    const chrome = {
      runtime: {onMessage:{addListener(fn: typeof receive) {receive=fn;}}},
      tabs: {onRemoved:{addListener(fn:typeof remove){remove=fn;}},onUpdated:{addListener(fn:typeof navigate){navigate=fn;}}},
      storage: { session: {get:async()=>({}), set:async()=>{}} }, sidePanel:{ open:async()=>{} },
    };
    Object.defineProperty(globalThis, "chrome", {configurable:true,value:chrome});
    const reading = installReading({ selected:()=>"cur",send:()=>true } as never);
    const send = (raw: object) => new Promise<{ok:boolean;record:{threadId:string}}>(done => receive(raw, { tab:{id:12},frameId:0,url:"https://example.com/",documentId:"a" },done));
    const { record } = await send({type:"reading_open",source:{text:"selection",surrounding:"",truncated:false}});
    assert.ok((await send({type:"reading_handoff",threadId:record.threadId})).ok);
    assert.ok(reading.resumeOnOpen("other"));
    if (exit === "disconnected") reading.disconnected();
    else if (exit === "removed") remove(12);
    else navigate(12,{status:"loading"});
    await Promise.resolve();
    assert.equal(reading.resumeOnOpen("other"),false);
    t.mock.timers.tick(200);
  }
});

function readingHarness(t: import("node:test").TestContext) {
  t.mock.timers.enable({apis:["setTimeout"]});
  const record = {
    threadId:"reading1", documentKey:"document:doc1", updatedAt:1, modelConversationId:"c", agentConversationId:"agent",
    source:{text:"原文", surrounding:"", truncated:false, tabId:1, title:"网页", url:"https://example.org"},
    turns:[{question:"解释",answer:"说明",state:"done",agent:true}],
  };
  const noop={addListener(){}};
  Object.assign(globalThis, {chrome:{
    runtime:{onMessage:noop}, tabs:{onRemoved:noop,onUpdated:noop},
    storage:{session:{get:async()=>({readingRecords:[record]})}},
  }});
  const sent:Array<{type:string;requestId?:string}>=[];
  const reading=installReading({selected:()=>"c", send(msg) {sent.push(msg);return true;},
    async act(){return false;}, async import(){}, select(){}, stopTask(){},
    voice:{prepare(){},hush(){},speak(){return null;}},
  });
  return {reading,sent,flush:()=>new Promise(resolve=>setImmediate(resolve))};
}

test("旧轮次取消不影响当前阅读预取，转交过的阅读卡仍在原会话追问", async t => {
  const {reading,sent,flush} = readingHarness(t);
  const p=reading.prefetch(1,"说短点",undefined,2);
  await flush();
  const requestId=sent.at(-1)?.requestId;
  assert.ok(requestId);
  reading.cancelPrefetch(1);
  assert.equal(sent.at(-1)?.type,"reading_request");
  reading.receive({type:"reading_event",threadId:"reading1",requestId,act:true,state:"done",text:""});
  assert.equal(await p,"reading");
  t.mock.timers.tick(21_000);
  assert.equal(sent.at(-1)?.type,"reading_cancel");
});

test("未认领预取遇到断线立即结束，超时不会再次取消", async t => {
  const {reading,sent,flush}=readingHarness(t);
  let settled=false;
  void reading.prefetch(1,"一起核对",undefined).then(() => {settled=true;});
  await flush();
  reading.disconnected();
  await flush();
  assert.ok(settled);
  const count=sent.length;
  t.mock.timers.tick(21_000);
  assert.equal(sent.length,count);
});

test("分段朗读不切进未闭合的 Markdown 链接", async () => {
  const {speechPart} = await import("./reading.js");
  assert.equal(speechPart("[详情请看这里！](https://example.org",false,true).consumed,0);
  const segment=speechPart("很长的解释。".repeat(200),true,false);
  assert.ok(segment.consumed>0 && segment.text.length<200);
  assert.equal(speechPart("去看[链接！](https://example.org)。",true,false).text,"去看链接！。");
});
