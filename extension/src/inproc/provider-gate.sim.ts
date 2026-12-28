import assert from "node:assert/strict";
import test from "node:test";
import {createAssistantMessageEventStream, type Api, type Model} from "@earendil-works/pi-ai";
import {ProviderGate, gatedStream} from "./provider-gate.js";

test("取消后源流未结束，排队任务不能占用同一个名额",async t=>{
  t.mock.timers.enable({apis:["setTimeout"]});
  const gate = new ProviderGate(()=>1);
  const model = {provider:"test"} as Model<Api>;
  const ctrl = new AbortController();
  const source = createAssistantMessageEventStream();
  const next = createAssistantMessageEventStream();
  gatedStream(gate,model,"main",ctrl.signal,()=>source,()=>{});
  let started = false;
  gatedStream(gate,model,"main",undefined,()=>{started=true;return next;},()=>{});
  ctrl.abort();
  t.mock.timers.tick(5000);
  await new Promise<void>(r=>setImmediate(r));
  assert.equal(started,false);
  source.end();
  await new Promise<void>(r=>setImmediate(r));
  assert.ok(started);
  next.end();
});
