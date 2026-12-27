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
