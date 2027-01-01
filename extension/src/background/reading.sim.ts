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

test("划词阅读细分 failureStage（未连接/初始化/鉴权拒绝/流中断）与划词翻译 reading_display 回执", async (t) => {
  const { ReadingProviderError, ReadingRequests, ReadingSetupError } = await import("../../../agent/src/reading.js");
  const transcript = {
    threadId: "t-stage",
    source: { text: "hello", surrounding: "hello world", truncated: false, tabId: 1, title: "P", url: "https://example.com" },
    turns: [{ question: "翻译", answer: "", state: "pending" as const }],
  };
  const requests = new ReadingRequests();
  const emitted: Array<{ state: string; failureStage?: string }> = [];

  await requests.run("r-setup", transcript, async () => { throw new ReadingSetupError("model"); }, (e) => emitted.push(e));
  assert.equal(emitted.at(-1)?.failureStage, "setup");

  await requests.run("r-auth", transcript, async () => { throw new ReadingProviderError("401 Unauthorized", "inception/mercury-3"); }, (e) => emitted.push(e));
  assert.equal(emitted.at(-1)?.failureStage, "auth");

  await requests.run("r-stream", transcript, async (_t, _sig, onText) => {
    onText("半句译文");
    throw new ReadingProviderError("503 Service Unavailable", "kimi-coding/kimi-for-coding");
  }, (e) => emitted.push(e));
  assert.equal(emitted.at(-1)?.failureStage, "stream_interrupted");

  const previous = Object.getOwnPropertyDescriptor(globalThis, "chrome");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.after(() => { if (previous) Object.defineProperty(globalThis, "chrome", previous); else Reflect.deleteProperty(globalThis, "chrome"); });

  let receive!: (raw: object, sender: object, respond: (data: { ok: boolean; record?: { threadId: string; requestId?: string; turns: Array<{ failureStage?: string }> } }) => void) => void;
  const noop = { addListener() {} };
  let connected = false;
  const tabMessages: unknown[] = [];
  Object.defineProperty(globalThis, "chrome", {
    configurable: true,
    value: {
      runtime: { id: "ext-sim", onMessage: { addListener(fn: typeof receive) { receive = fn; } } },
      tabs: { onRemoved: noop, onUpdated: noop, sendMessage: async (_id: number, msg: unknown) => { tabMessages.push(msg); } },
      storage: { session: { get: async () => ({}), set: async () => {} } },
      sidePanel: { open: async () => {} },
    },
  });

  const reading = installReading({
    ready: async () => connected,
    selected: () => "cur",
    send: () => connected,
    async act() { return false; },
    async import() {},
    select() {},
    stopTask() {},
    voice: { prepare() {}, hush() {}, speak() { return null; } },
  });
  const send = (raw: object) => new Promise<{ ok: boolean; record?: { threadId: string; requestId?: string; turns: Array<{ failureStage?: string }> } }>(
    (done) => receive(raw, { tab: { id: 12 }, frameId: 0, url: "https://example.com/", documentId: "doc-1" }, done),
  );

  const opened = await send({ type: "reading_open", source: { text: "Hello world", surrounding: "", truncated: false } });
  const threadId = opened.record!.threadId;

  const failedOff = await send({ type: "reading_send", threadId, question: "翻译", depth: "fast" });
  assert.equal(failedOff.record?.turns.at(-1)?.failureStage, "disconnected");

  connected = true;
  const live = await send({ type: "reading_send", threadId, question: "翻译", depth: "fast", retry: true });
  const requestId = live.record!.requestId!;
  reading.receive({ type: "reading_event", threadId, requestId, state: "streaming", text: "你好" });
  await new Promise((r) => setImmediate(r));
  reading.disconnected();
  await new Promise((r) => setImmediate(r));
  const afterDrop = await send({ type: "reading_get", threadId });
  assert.equal(afterDrop.record?.turns.at(-1)?.failureStage, "stream_interrupted");

  const doneReq = await send({ type: "reading_send", threadId, question: "翻译", depth: "fast", retry: true });
  const doneRequestId = doneReq.record!.requestId!;
  reading.receive({ type: "reading_event", threadId, requestId: doneRequestId, state: "done", text: "你好世界" });
  await new Promise((r) => setImmediate(r));
  const receipt = await send({ type: "reading_rendered", threadId, requestId: doneRequestId, surface: "translation", text: "你好世界" });
  assert.equal(receipt.ok, true);
  t.mock.timers.tick(200);
});

test("连续划词各自携带独立 selectionId，按 requestId 关联且延迟回执不串台", async (t) => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "chrome");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.after(() => { if (previous) Object.defineProperty(globalThis, "chrome", previous); else Reflect.deleteProperty(globalThis, "chrome"); });

  let receive!: (raw: object, sender: object, respond: (data: { ok: boolean; selectionId?: string; record?: { threadId: string; requestId?: string } }) => void) => void;
  const noop = { addListener() {} };
  Object.defineProperty(globalThis, "chrome", {
    configurable: true,
    value: {
      runtime: { id: "ext-sim", onMessage: { addListener(fn: typeof receive) { receive = fn; } } },
      tabs: { onRemoved: noop, onUpdated: noop, sendMessage: async () => {} },
      storage: { session: { get: async () => ({}), set: async () => {} } },
      sidePanel: { open: async () => {} },
    },
  });

  const traceLines: string[] = [];
  const reading = installReading({
    ready: async () => true,
    selected: () => "cur",
    send: () => true,
    async act() { return false; },
    async import() {},
    select() {},
    stopTask() {},
    voice: { prepare() {}, hush() {}, speak() { return null; } },
    traceSink: () => ({ prepare: async () => {}, append: async (line) => { traceLines.push(line); } }),
  });

  const send = (raw: object) => new Promise<{ ok: boolean; selectionId?: string; record?: { threadId: string; requestId?: string } }>(
    (done) => receive(raw, { tab: { id: 19 }, frameId: 0, url: "https://example.com/article", documentId: "doc-sel" }, done),
  );

  const opened = await send({ type: "reading_open", source: { text: "First clause", surrounding: "First clause context", truncated: false } });
  const threadId = opened.record!.threadId;

  // WHY: issue request 1, finish it, then immediately issue request 2 on the SAME threadId BEFORE request 1's reading_rendered arrives.
  const first = await send({ type: "reading_send", threadId, question: "翻译", depth: "fast" });
  const req1 = first.record!.requestId!;
  const sel1 = first.selectionId!;
  assert.ok(sel1);
  reading.receive({ type: "reading_event", threadId, requestId: req1, state: "done", text: "第一段译文" });
  await new Promise((r) => setImmediate(r));

  const second = await send({
    type: "reading_send",
    threadId,
    question: "解释",
    depth: "fast",
    source: { text: "Second clause", surrounding: "Second clause context", truncated: false },
  });
  const req2 = second.record!.requestId!;
  const sel2 = second.selectionId!;
  assert.ok(sel2);
  assert.notEqual(sel1, sel2, "连续两次划词必须生成不同的 selectionId");

  // WHY: delayed reading_rendered for req1 arrives while req2 is still pending/busy — must still correlate to sel1/req1 without cross-talk.
  const receipt1 = await send({ type: "reading_rendered", threadId, requestId: req1, surface: "translation", text: "第一段译文" });
  assert.equal(receipt1.ok, true);

  // WHY: req2 finishes with a failureStage — its reading_result must keep sel2 and failureStage.
  reading.receive({ type: "reading_event", threadId, requestId: req2, state: "error", text: "", error: "失败", failureStage: "auth" });
  await new Promise((r) => setImmediate(r));
  const receipt2 = await send({ type: "reading_rendered", threadId, requestId: req2, surface: "card", text: "失败" });
  assert.equal(receipt2.ok, true);
  t.mock.timers.tick(200);

  const parsed = traceLines.map((line) => JSON.parse(line) as {
    type: string;
    trafficSource?: string;
    data: { selectionId?: string; requestId?: string; failureStage?: string; surface?: string };
  });
  const forReq1 = parsed.filter((row) => row.data.requestId === req1);
  const forReq2 = parsed.filter((row) => row.data.requestId === req2);

  assert.deepEqual(forReq1.map((row) => row.type), ["reading_start", "reading_result", "reading_display"]);
  assert.ok(forReq1.every((row) => row.data.selectionId === sel1), "req1 全部事件必须绑定 sel1");
  assert.equal(forReq1.find((row) => row.type === "reading_display")?.data.surface, "translation");

  assert.deepEqual(forReq2.map((row) => row.type), ["reading_start", "reading_result", "reading_display"]);
  assert.ok(forReq2.every((row) => row.data.selectionId === sel2), "req2 全部事件必须绑定 sel2");
  assert.equal(forReq2.find((row) => row.type === "reading_result")?.data.failureStage, "auth");
  assert.ok(parsed.every((row) => row.trafficSource === "user" || row.trafficSource === "automation"));
});
