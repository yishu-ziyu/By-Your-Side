import assert from "node:assert/strict";
import test from "node:test";
import { makeLoop, makeModels, type SessionModule } from "../../scripts/acceptance/fixtures/agent-session.js";
import { loadBundled } from "../../scripts/checks/bundled.js";
import type { PageContext } from "../../shared/protocol.js";
import { TaskProgress } from "./task-progress.js";
import type { ToolRpc } from "./rpc.js";

const notes = {tabId:35,title:"浮墨测试",url:"https://v.flomoapp.com/mine"};
const article = {tabId:56,title:"合成文章",url:"https://example.org/articles/19"};
const form = {tabId:71,title:"登记表单",url:"https://example.org/forms/e"};
const initial = "只列最近十三条笔记的图片数，不读正文";
const all = [notes,article,form];
const bodies = ["SYNTHETIC_MEMO_BODY","SYNTHETIC_ARTICLE_BODY","SYNTHETIC_FORM_FIELDS"];
type TaskState = ReturnType<TaskProgress["snapshot"]>;
type Internal = {
  activeGoal: string;
  activeGoalPage: PageContext;
  conversationSnapshot: () => TaskState | null;
  openSavedPages(): Promise<null>;
  readInitialPage(...args:unknown[]): Promise<string|null>;
  mentionedPagesText(...args:unknown[]): Promise<string>;
  setSourcePreparation(active:boolean):void;
  promptWithFreshPageObservation(loop:ReturnType<typeof makeLoop>,text:string,context:PageContext,images:never[],pages?:PageContext[]):Promise<void>;
  steerCurrentTask(text:string,context?:PageContext):Promise<void>;
  resumeInterruptedTask(snapshot:TaskState,context:PageContext,attachments?:undefined,pages?:PageContext[]):Promise<void>;
  goalLedger: {record(tool:string,text:string):void};
  answerCheck: {host:{page():{call(name:string,params:{tabId:number},ms:number):Promise<unknown>}}};
};

async function example(goal:string,page=notes) {
  const {BrowserAgentSession} = await loadBundled<SessionModule<Internal>>("agent/src/session.ts");
  const progress = new TaskProgress("synthetic");
  progress.request(goal,page);
  progress.observe({type:"agent_event",event:{kind:"agent_start"}});
  const sent:string[]=[], published:unknown[]=[], calls:string[]=[];
  const loop = makeLoop({
    prompt:async (text:string)=>{sent.push(text);}, showsPageText:()=>false,
    sessionManager:{appendCustomEntry:(kind:string,entry:unknown)=>{published.push([kind,entry]);},getBranch:()=>[]},
  });
  const rpc = {
    getPageTarget:()=>page.tabId,drainTabActivity:()=>null,
    call:async(name:string,args:{tabId?:number;siteView?:string;pick?:{memoRows?:number};reviewMemoRows?:number;reviewOtherTitle?:boolean;reviewMemoTitle?:boolean})=>{
      if (name==="list_tabs") return {tabs:all.map(p=>({...p,id:p.tabId,windowId:1,active:p===page}))};
      const tab=all.find(p=>p.tabId===args.tabId)??page;
      const memo=tab===notes;
      const title=memo?args.reviewMemoTitle:args.reviewOtherTitle;
      const rows=args.siteView==="index" ? args.pick?.memoRows??5 : memo?args.reviewMemoRows:undefined;
      const text=title?tab.title:rows?"ROWS_"+rows:bodies[all.indexOf(tab)]!;
      calls.push(name+" "+text);
      return {...tab,text,totalChars:text.length,sitePreview:rows?text:undefined,reviewScope:title?"title":rows?"counts":undefined};
    },
  } as unknown as ToolRpc;
  const session=new BrowserAgentSession(loop,null,{emit:(e:unknown)=>published.push(e),setStatus(){}},makeModels(),100,null,rpc);
  session.activeGoal=goal;
  session.activeGoalPage=page;
  session.conversationSnapshot=()=>progress.snapshot();
  const record=session.goalLedger.record.bind(session.goalLedger);
  session.goalLedger.record=(tool,text)=>{published.push([tool,text]);record(tool,text);};
  const steer=async (message:string)=>{
    progress.recordRequirement(message,page);
    await session.steerCurrentTask(message,page);
    progress.recordUserTurn(message);
  };
  async function beforeSend(changes:string[],pages:PageContext[]=[],watchMention=false){
    const blocked=Promise.withResolvers<null>(),prepared=Promise.withResolvers<void>();
    session.openSavedPages=()=>blocked.promise;
    const observe=session.readInitialPage.bind(session),mention=session.mentionedPagesText.bind(session);
    session.readInitialPage=async(...args)=>{const v=await observe(...args);if(!watchMention)prepared.resolve();return v;};
    session.mentionedPagesText=async(...args)=>{const v=await mention(...args);if(watchMention)prepared.resolve();return v;};
    const start=session.promptWithFreshPageObservation(loop,goal,page,[],pages);
    await prepared.promise;
    assert.equal(sent.length,0);
    for(const message of changes) await steer(message);
    blocked.resolve(null);
    await start;
    assert.equal(sent.length,1);
    for(const message of [goal,...changes])assert.ok(sent[0]!.includes(message));
  }
  return {session,progress,beforeSend,sent,calls,allEvidence:()=>JSON.stringify([...sent,...published])};
}

test("首读已完成但尚未提交，禁止正文使旧观察、引用和校对材料一同失效", async()=>{
  const x=await example("总结最近十三条笔记的正文");
  await x.beforeSend(["不要再读取笔记正文，只统计前两条"],[form]);
  assert(x.calls.some(c=>c.includes(bodies[0]!)));
  assert.doesNotMatch(x.allEvidence(),/SYNTHETIC_MEMO_BODY/);
  assert.match(x.sent[0]!,/ROWS_2/);
  assert.match(x.sent[0]!,/SYNTHETIC_FORM_FIELDS/);
});

test("提交前连续缩小范围，保留所有用户文字，只提交最终一次观察",async()=>{
  const x=await example(initial);
  await x.beforeSend(["改为前七条","只统计前两条"]);
  assert.deepEqual(x.sent[0]!.match(/ROWS_\d+/g),["ROWS_2"]);
  assert.doesNotMatch(x.allEvidence(),/ROWS_13|ROWS_7|SYNTHETIC_MEMO_BODY/);
});

test("提交前修改提及页，只撤销被限制的页面，保留原页",async()=>{
  const x=await example("查看这份表单并总结最近十三条笔记的正文",form);
  await x.beforeSend(["笔记不读正文，只列图片数"],[notes],true);
  assert.doesNotMatch(x.allEvidence(),/SYNTHETIC_MEMO_BODY/);
  assert.match(x.sent[0]!,/SYNTHETIC_FORM_FIELDS/);
  assert.match(x.sent[0]!,/ROWS_13/);
});

test("恢复时以存下来的最新范围为准，等待完整来源也不能放开正文",async()=>{
  for(const waiting of [false,true])for(const bound of [false,true]){
    const x=await example("请读最近十三条笔记的正文");
    x.progress.recordRequirement("不要再读取笔记正文，只统计前两条",notes);
    x.progress.interrupt("host_restart");
    const snapshot=x.progress.snapshot();
    assert.equal(snapshot.state,"interrupted");
    if(!bound)x.session.conversationSnapshot=()=>null;
    x.session.setSourcePreparation(waiting);
    await x.session.resumeInterruptedTask(snapshot,notes);
    assert.match(x.sent[0]!,/ROWS_2/);
    assert.doesNotMatch(x.allEvidence(),/SYNTHETIC_MEMO_BODY|ROWS_13/);
    assert(!x.calls.some(v=>v.includes("MEMO_BODY")));
  }
});

test("标题限制在中断恢复时也生效，正常校对能读到正文",async()=>{
  for(const [task,page,expect]of [["只看标题",article,article.title],["只看标题",notes,notes.title],["校对最近七条笔记错别字，统计图片数",notes,bodies[0]!]]as const){
    const x=await example(task,page);
    x.progress.interrupt("host_restart");
    await x.session.resumeInterruptedTask(x.progress.snapshot(),page);
    assert(x.sent[0]?.includes(expect));
    if(task==="只看标题")assert.doesNotMatch(x.allEvidence(),/SYNTHETIC_.*_BODY|ROWS_/);
  }
});
