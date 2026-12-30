import assert from "node:assert/strict";
import test from "node:test";
import { makeLoop, type SessionModule } from "../../scripts/acceptance/fixtures/agent-session.js";
import { loadBundled } from "../../scripts/checks/bundled.js";
import type { ToolRpc } from "./rpc.js";
import { TaskProgress } from "./task-progress.js";

const page = {tabId:35, url:"https://v.flomoapp.com/mine", title:"合成笔记"};
const counts = "只列最近三条笔记的图片数量，不读正文";
const allow = "现在允许读正文，请逐条总结这三条笔记";

type Session = {
  activeGoal: string;
  conversationSnapshot: () => unknown;
  readInitialPage: (context: typeof page, single: boolean) => Promise<string | null>;
  steerCurrentTask: (text: string, context: typeof page) => Promise<void>;
  answerCheck: {host:{page():{call(name:string, params:{tabId:number}, ms:number):Promise<unknown>}}};
};

test("改口进入当前任务后立即调整条数和正文范围，撤回许可时丢弃过期回读", async () => {
  const {BrowserAgentSession} = await loadBundled<SessionModule<Session>>("agent/src/session.ts");
  const progress = new TaskProgress("test");
  progress.request(counts,page);
  progress.observe({type:"agent_event",event:{kind:"agent_start"}});
  let sent = "", revoke = false, calls = 0;
  const loop = makeLoop({isStreaming:true,steer:async (text:string) => { sent = text; }});
  const rpc = {
    drainTabActivity: () => null,
    getPageTarget: () => page.tabId,
    call: async (name:string, params:{pick?:{memoRows?:number}; reviewMemoRows?:number;reviewMemoTextRows?:number}) => {
      calls++;
      if (revoke) progress.recordRequirement("还是不要读正文",page);
      const n = params.pick?.memoRows ?? params.reviewMemoRows;
      if (params.reviewMemoTextRows) return {...page,text:"合成正文"+params.reviewMemoTextRows,reviewScope:"text"};
      if (n) return {...page,sitePreview:"rows="+n,text:"rows="+n,totalChars:0,reviewScope:"counts"};
      return {...page,text:"合成正文",totalChars:4};
    },
  } as unknown as ToolRpc;
  const session = new BrowserAgentSession(loop,null,{emit(){},setStatus(){}},null,undefined,null,rpc);
  session.activeGoal = counts;
  session.conversationSnapshot = () => progress.snapshot();
  const review = () => session.answerCheck.host.page().call("snapshot",{tabId:page.tabId},500);
  assert.match(await session.readInitialPage(page,true) ?? "", /rows=3/);
  progress.recordRequirement("前十三条吧",page);
  await session.steerCurrentTask("前十三条吧",page);
  assert.match(sent,/rows=13/);
  assert.equal((await review() as {text:string}).text,"rows=13");
  progress.recordRequirement(allow,page);
  assert.equal((await review() as {text:string}).text,"合成正文13");
  const stale = session.answerCheck.host.page();
  revoke = true;
  assert.equal(await review(),null);
  const before = calls;
  assert.equal(await stale.call("snapshot",{tabId:page.tabId},500),null);
  assert.equal(calls,before);
  assert.equal((await review() as {text:string}).text,"rows=13");
});

test("当前页是表单且未点名标签号时，等原有标签清单再首读，只取一次清单", async () => {
  type Start = {activeGoal:string;activeGoalPage:typeof page;promptWithFreshPageObservation(loop:ReturnType<typeof makeLoop>,text:string,context:typeof page,images:never[]):Promise<void>};
  const {BrowserAgentSession} = await loadBundled<SessionModule<Start>>("agent/src/session.ts");
  const task = "只列最近三条笔记的图片数，不读正文；另一个标签页的文章只看标题；再核对表单的前两条记录";
  const article = {tabId:56, url:"https://example.org/articles/18", title:"文章"};
  const form = {tabId:71, url:"https://example.org/forms/event", title:"表单"};
  for (const selected of [form,article]) {
    const reads: number[] = [];
    let listings = 0, sent = "";
    const loop = makeLoop({prompt:async (text:string) => { sent = text; }});
    const rpc = {
      getPageTarget: () => selected.tabId,
      drainTabActivity: () => null,
      call: async (name:string, args:{tabId:number}) => {
        if (name === "list_tabs") {
          listings++;
          await new Promise(resolve => setImmediate(resolve));
          return {tabs:[article,page,form].map(p=>({...p,id:p.tabId,windowId:1,active:p===selected}))};
        }
        reads.push(args.tabId);
        return {...selected, text:"模拟字段", totalChars:4};
      },
    } as unknown as ToolRpc;
    const session = new BrowserAgentSession(loop,null,{emit(){},setStatus(){}},null,undefined,null,rpc);
    session.activeGoal = task;
    session.activeGoalPage = selected;
    await session.promptWithFreshPageObservation(loop, task, selected, []);
    assert.equal(listings,1);
    assert.equal(sent.includes("模拟字段"), selected===form);
    assert.equal(reads.length>0,selected===form);
    assert.ok(reads.every(id=>id===form.tabId));
  }
});

type PreparedSession = Session & {
  activeGoalPage: typeof page;
  promptWithFreshPageObservation(loop:ReturnType<typeof makeLoop>,text:string,context:typeof page,images:never[],pages?:typeof page[]): Promise<void>;
  resumeInterruptedTask(snapshot:unknown,context:typeof page):Promise<void>;
};

test("从中断恢复采用保存的最新条数，计数失败也不能回退正文", async () => {
  const {BrowserAgentSession}=await loadBundled<SessionModule<PreparedSession>>("agent/src/session.ts");
  for(const unavailable of [false,true]){
    let sent="";
    const loop=makeLoop({prompt:async(text:string)=>{sent=text;}});
    const rpc={getPageTarget:()=>page.tabId,drainTabActivity:()=>null,
      call:async(name:string,p:{reviewMemoRows?:number;pick?:{memoRows:number}})=>{
        const n=p.reviewMemoRows??p.pick?.memoRows;
        if(!n)return {...page,text:"旧笔记正文"};
        if(unavailable)throw Error("索引不可用");
        return {...page,text:"rows="+n,sitePreview:"rows="+n,reviewScope:"counts"};
      }} as unknown as ToolRpc;
    const session=new BrowserAgentSession(loop,null,{emit(){},setStatus(){}},null,undefined,null,rpc);
    const snapshot={state:"interrupted",runId:"test",goal:counts,recoveryInput:{requirements:[counts,"改为前两条"],attachmentKeys:[]}};
    const resume=session.resumeInterruptedTask(snapshot,page);
    if(unavailable)await assert.rejects(resume);
    else {await resume; assert.match(sent,/rows=2/);}
    assert.doesNotMatch(sent,/旧笔记正文/);
  }
});

test("恢复时工作页是表单，被提到的笔记也必须使用保存的最新要求", async () => {
  type Resume = { resumeInterruptedTask(snapshot:unknown,context:typeof page,attachments:never[],pages:typeof page[]):Promise<void> };
  const {BrowserAgentSession}=await loadBundled<SessionModule<Resume>>("agent/src/session.ts");
  const form={tabId:71,url:"https://example.org/forms/event",title:"表单"};
  let sent="";
  const loop=makeLoop({prompt:async(text:string)=>{sent=text;}});
  const rpc={getPageTarget:()=>form.tabId,drainTabActivity:()=>null,
    call:async(_name:string,p:{tabId:number;pick?:{memoRows:number}})=>{
      if(p.tabId===form.tabId)return {...form,text:"合成表单"};
      return p.pick ? {...page,sitePreview:"rows="+p.pick.memoRows} : {...page,text:"不应出现的正文",totalChars:7};
    }} as unknown as ToolRpc;
  const session=new BrowserAgentSession(loop,null,{emit(){},setStatus(){}},null,undefined,null,rpc);
  const goal="校对笔记正文，再核对表单";
  const snapshot={state:"interrupted",runId:"test",goal,recoveryInput:{requirements:[goal,"笔记只看前两条的图片数，不读正文"],attachmentKeys:[]}};
  await session.resumeInterruptedTask(snapshot,form,[],[page]);
  assert.ok(sent.includes("合成表单")&&sent.includes("rows=2")&&!sent.includes("不应出现的正文"));
});

test("限定正文的首读、提到页、恢复和核对都不能降级到整页，同条数撤回也作废",async()=>{
  const {BrowserAgentSession}=await loadBundled<SessionModule<PreparedSession>>("agent/src/session.ts");
  const goal="只校对最近两条笔记的错别字，列出各自的图片数";
  let sent="",fail=false;
  const calls:string[]=[];
  const loop=makeLoop({prompt:async(text:string)=>{sent=text;}});
  const rpc={getPageTarget:()=>page.tabId,drainTabActivity:()=>null,
    call:async(name:string,p:{reviewMemoRows?:number;reviewMemoTextRows?:number;reviewSourceUrl?:string})=>{
      if(name==="list_tabs")return {tabs:[]};
      calls.push(name);
      if(fail)return {...page,text:"整页"};
      if(p.reviewMemoTextRows!==2||p.reviewSourceUrl!==page.url)return {...page,text:"整页"};
      return {...page,text:"前两条正文",totalChars:5,reviewScope:"text"};
    }} as unknown as ToolRpc;
  const s=new BrowserAgentSession(loop,null,{emit(){},setStatus(){}},null,undefined,null,rpc);
  s.activeGoal=goal;
  s.activeGoalPage=page;
  assert.match(await s.readInitialPage(page,true)??"",/前两条正文/);
  assert.match(await s.readInitialPage(page,false)??"",/前两条正文/);
  fail=true;
  assert.equal(await s.readInitialPage(page,true),null);
  assert.ok(calls.length>=3 && calls.every(name=>name==="page_text"));
  fail=false;
  await s.resumeInterruptedTask({state:"interrupted",runId:"test",goal},page);
  assert.ok(sent.includes("前两条正文")&&!sent.includes("整页"));
  const pending=s.answerCheck.host.page();
  const before=calls.length;
  s.conversationSnapshot=()=>({recoveryInput:{requirements:[goal,"不要再读笔记正文"]}});
  assert.equal(await pending.call("snapshot",{tabId:page.tabId},500),null);
  assert.equal(calls.length,before);
});
