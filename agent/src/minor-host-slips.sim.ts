import assert from "node:assert/strict";
import { test } from "node:test";
import { judgeNudge } from "./nudge.js";
import { runBrowserProgram } from "./browser-program.js";
import { ToolRpc } from "./rpc.js";
import { loadBundled } from "../../scripts/checks/bundled.js";
import { fixtureModel, scriptedHost } from "../../scripts/acceptance/fixtures/agent-session.js";

test("小程序不带原因地停下：说清是程序自己停的，不报成网页或工具出错", async () => {
  for (const code of ["throw null", "return Promise.reject()"]) await assert.rejects(runBrowserProgram({ code, call: async () => null } as never), /without giving a reason/);
  await assert.rejects(runBrowserProgram({ code: 'throw new Error("没找到按钮")', call: async () => null } as never), /没找到按钮/);
});

test("关掉翻译后：不再教模型提议翻译，提了也不显示", async () => {
  const page = { title: "A long article", url: "https://a.example/", text: "word ".repeat(300) };
  const offer = { offer: true, kind: "task", actionLabel: "翻译", sentence: "「这篇英文长文」", evidence: [{ text: "A long article", url: page.url }], prompt: "把《A long article》翻译成中文 https://a.example/" };
  const seen: string[] = [];
  const context = { page, recent: [] } as never;
  assert.equal(await judgeNudge(scriptedHost([offer], seen), fixtureModel, context, { canTranslate: false }), null);
  assert.doesNotMatch(seen[0]!, /\[翻译\]/);
  assert.ok(await judgeNudge(scriptedHost([offer]), fixtureModel, context, { canTranslate: true }));
  assert.equal(await judgeNudge(scriptedHost([{ ...offer, actionLabel: "转成" }]), fixtureModel, context, { canTranslate: false }), null);
  assert.equal(await judgeNudge(scriptedHost([{ ...offer, actionLabel: "转成", prompt: "把《A long article》全文转成中文 https://a.example/" }]), fixtureModel, context, { canTranslate: false }), null);
  assert.ok(await judgeNudge(scriptedHost([{ ...offer, actionLabel: "总结", prompt: "总结《A long article 中文版使用指南》的要点 https://a.example/" }]), fixtureModel, context, { canTranslate: false }));
  assert.ok(await judgeNudge(scriptedHost([{ ...offer, actionLabel: "编译", prompt: "编译《A long article》里的示例 https://a.example/" }]), fixtureModel, context, { canTranslate: false }));
});

test("等用户确认之后仍没结果：报的是真正等了多久；用户答完，原来允许更久的步骤不被缩短", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const run = (waits: boolean[]) => {
    const ids: string[] = [];
    const rpc = new ToolRpc((frame) => { if (frame.type === "tool_call") ids.push(frame.id); });
    let failed = "";
    void rpc.call("click", { target: "#a", tabId: 1 }, 90_000).catch((error: Error) => { failed = error.message; });
    return async () => {
      for (let i = 0; i < 5; i++) await Promise.resolve();
      for (const waiting of waits) rpc.waitingForUser(ids[0]!, waiting);
      return async (ms: number) => { t.mock.timers.tick(ms); for (let i = 0; i < 5; i++) await Promise.resolve(); return failed; };
    };
  };
  const waiting = await run([true])();
  assert.equal(await waiting(129_000), "");
  assert.match(await waiting(2_000), /after 130000ms/);
  const answered = await run([true, false])();
  assert.equal(await answered(60_000), "");
  assert.match(await answered(31_000), /after 90000ms/);
});

test("没读到的补充：确认撤掉了才让用户重发；没撤掉就说先别重发", async () => {
  const { BrowserAgentSession } = await loadBundled<typeof import("./session.js")>("agent/src/session.ts");
  const told = async (reason: string, withdrawn: boolean) => {
    const said: string[] = [];
    const session = Object.assign(Object.create(BrowserAgentSession.prototype), {
      pendingCorrections: [{ id: "1", input: "改成八折", text: "改成八折" }], runTrace: { record() {} }, handbackDelivery: null,
      session: { clearQueue: () => ({ steering: [], followUp: [], withdrawn: Promise.resolve(withdrawn) }) }, callbacks: { emit: (event: { message: string }) => said.push(event.message) },
    });
    session.abandonUnconsumedCorrections(reason);
    assert.deepEqual(said, [], "还不知道撤没撤掉时先不说");
    await new Promise((done) => setImmediate(done));
    return said.join();
  };
  for (const reason of ["ended", "stopped"]) assert.match(await told(reason, true), /改成八折.*请重新发送/);
  assert.match(await told("stopped", false), /先别重新发送/);
  assert.match(await told("ended", false), /不用重发/);
});

test("主动建议只有明确拒绝才算无建议，格式错误也保留一次判断记录", async () => {
  const context = { page: {title:"Blog",url:"https://example.com/", text:"demo"}, recent:[] } as never;
  const seen:string[]=[];
  for (const reply of [{offer:false}, {}, {offer:"false"}, null]) {
    await judgeNudge(scriptedHost([reply]),fixtureModel,context,{onVerdict: v=>seen.push(v.verdict)}).catch(()=>null);
  }
  assert.deepEqual(seen,["no_offer","rejected","rejected","failed"]);
});

test("撤回未读补充不受已消费的旧指令影响", async () => {
  const { DurableAgentLoop } = await loadBundled<typeof import("./durable-loop.js")>("agent/src/durable-loop.ts");
  const loop = Object.assign(Object.create(DurableAgentLoop.prototype),{
    queued: [{id:"old",kind:"steer",text:"补充"},{id:"pending",kind:"steer",text:"补充"}],
    harness: {abortSubmission:async (id:string)=>id==="old"?"settled":"aborted"},
  });
  assert.equal(await loop.clearQueue(["补充"]).withdrawn,true);
});

test("同一任务插话后仍登记已提交的复制，换任务后不再登记",async()=>{
  const {BrowserAgentSession}=await loadBundled<typeof import("./session.js")>("agent/src/session.ts");
  let scope="a";
  const seen:string[]=[];
  const session=Object.assign(Object.create(BrowserAgentSession.prototype),{
    controlEpoch:1,copyScope:()=>scope,copyIntentForRequest:async()=>({}),hold:{isHeld:()=>false},
    copiedFields:{record:(_value:unknown,key:string)=>seen.push(key)},
  });
  const copy=await session.prepareCopyCheck();
  session.controlEpoch+=1;copy.record({});
  scope="b";copy.record({});
  assert.deepEqual(seen,["a"]);
});

test("迟到的复制结果仅向私有核对登记一次",async t=>{
  t.mock.timers.enable({apis:["setTimeout","Date"]});
  let id="";
  const rpc=new ToolRpc(frame=>{if(frame.type==="tool_call")id=frame.id;});
  const privateRecords:unknown[]=[], events:unknown[]=[];
  rpc.onLateResult=info=>events.push(info);
  const call=rpc.call("fill", {target:"@1",from:{target:"@2"}},100,undefined,undefined,undefined,"fill-one",undefined,undefined,undefined,
    (proof:unknown)=>privateRecords.push(proof));
  t.mock.timers.tick(100);
  await assert.rejects(call,/timed out/);
  for(let i=0;i<2;i++)rpc.handleResult(id,true,{copyProof:{example:"private"}});
  assert.deepEqual(privateRecords,[{example:"private"}]);
  assert.doesNotMatch(JSON.stringify(events),/private/);
});

test("查前台标签时任务切换，旧回复不再自动切页",async()=>{
  const {BrowserAgentSession}=await loadBundled<typeof import("./session.js")>("agent/src/session.ts");
  let run="a",switches=0;
  const session=Object.assign(Object.create(BrowserAgentSession.prototype),{
    controlEpoch:1,deliveryRunId:()=>run,activeGoal:"打开网站",activeGoalPage:{tabId:1},
    rpc:{getPageTarget:()=>2,call:async(name:string)=>{
      if(name==="get_active_tab"){run="b";return {tab:{id:1}};}
      switches+=1;
    }},
    hold:{isHeld:()=>false},runTabs:{wasOpenedInRun:()=>true},
  });
  await session.showOpenedPage();
  assert.equal(switches,0);
  session.activeGoal="打开官网并总结这篇文章";
  assert.equal(session.userAskedToOpen(),false);
});

test("错误与中止的回复不更新用量，正常回复标明真正的回答模型",async()=>{
  const {BrowserAgentSession}=await loadBundled<typeof import("./session.js")>("agent/src/session.ts");
  const session=Object.assign(Object.create(BrowserAgentSession.prototype),{
    session:{model:{provider:"test",id:"selected",contextWindow:1000}},
    modelRuntime:{getModel:()=>({contextWindow:2000})},
  });
  const msg={provider:"test",model:"answered",usage:{input:4,cacheRead:0,cacheWrite:0}};
  for (const stopReason of ["error","aborted"]) assert.equal(session.contextUsage({...msg,stopReason}),null);
  assert.equal(session.contextUsage({...msg,stopReason:"stop"}).model,"test/answered");
});

test("切换模型后清除旧预热状态",async()=>{
  const {DurableAgentLoop}=await loadBundled<typeof import("./durable-loop.js")>("agent/src/durable-loop.ts");
  const warming=new AbortController();
  const loop=Object.assign(Object.create(DurableAgentLoop.prototype),{warming,modelRef:{provider:"test",id:"a"},modelCalledAt:100,lastWarm:{},configure:async()=>{}});
  await loop.setModel({provider:"test",id:"b"});
  assert.equal(loop.modelCalledAt,0);
  assert.ok(warming.signal.aborted);
  assert.equal(loop.lastWarm,undefined);
});

test("程序未执行填写时保留已探索次数，危险控件找不到时让用户处理",async()=>{
  const { ExploreLadderPolicy }=await import("./explore-ladder.js");
  const policy=new ExploreLadderPolicy();
  let toolResult!:(event:unknown)=>{content:{text:string}[]}|undefined;
  await policy.extension()({on(name:string,fn:typeof toolResult){if(name==="tool_result")toolResult=fn;}} as never);
  const missing=(target:string)=>toolResult({toolName:"click",input:{target},isError:true,content:[{type:"text",text:"未找到目标"}]});
  missing("Menu"); missing("Menu");
  toolResult({toolName:"browser_run",input:{code:"if (false) browser.fill({})"},isError:false,content:[]});
  assert.match(JSON.stringify(missing("Menu")),/3 places/);
  assert.match(JSON.stringify(missing("Remove")),/pays, deletes or sends/);
});

test("按需提问也按当前用户目标和文档建立核对依据",async()=>{
  const {BrowserAgentSession}=await loadBundled<typeof import("./session.js")>("agent/src/session.ts");
  let prompt="",seen=0;
  const agent=Object.assign(Object.create(BrowserAgentSession.prototype),{
    setSourcePreparation(){},answerCheck:{forgetUnsavedFields(){}},session:{model:{},prompt:async(text:string)=>{prompt=text;}},runningOrStarting:()=>false,abandonUnconsumedCorrections:()=>true,
    takePendingDownloadAttachments:()=>[],rememberAttachments(){},mainEffort:{reset(){}},modelSeesImages:()=>false,
    conversationSnapshot:()=>null,runTrace:{begin(){}},deliveryRunId:()=>"r",hold:{isHeld:()=>false},plugins:()=>[],
    goalLedger:{beginRequest(){seen++;}},openSavedPages:async()=>"已处理打开口令",
    clearTransientPhase(){},callbacks:{emit(){},setStatus(){}},runTabs:{begin(){}},controlEpoch:1,
  });
  agent.sendUserMessage("上班",undefined,[],{pageObservation:"on-demand"});
  await new Promise(done=>setImmediate(done));
  assert.equal(seen,1);
  assert.match(prompt,/已处理打开口令/);
});

test("记忆读取不能当成成功写入",async()=>{
  const {memoryChangedInRun}=await import("./run-messages.js");
  const check=(action:string)=>memoryChangedInRun([{role:"toolResult",toolName:"user_memory",details:{action}}]);
  for(const action of ["none","recall","history","clarify"]) assert.equal(check(action),false);
  for(const action of ["saved","updated","forgotten"]) assert.equal(check(action),true);
});
