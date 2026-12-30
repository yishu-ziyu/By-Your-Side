import assert from "node:assert/strict";
import test from "node:test";
import { assistantReply, scriptedHost, makeLoop, makeModels, type SessionModule } from "../../scripts/acceptance/fixtures/agent-session.js";
import { loadBundled } from "../../scripts/checks/bundled.js";
import {titleOnlyFor, type TitleLimit} from "../../shared/memo-pages.js";
import type { PageContext } from "../../shared/protocol.js";
import { TaskProgress } from "./task-progress.js";
import type { ToolRpc } from "./rpc.js";
import type { AnswerSourceMap } from "../../shared/answer-source.js";
import type { FactReview } from "./fact-review.js";
import type { GoalLedger } from "./goal-ledger.js";

const notes = {tabId:35,title:"浮墨测试",url:"https://v.flomoapp.com/mine"};
const article = {tabId:56,title:"合成文章",url:"https://example.org/articles/19"};
const form = {tabId:71,title:"登记表单",url:"https://example.org/forms/e"};
const initial = "只列最近十三条笔记的图片数，不读正文";
const all = [notes,article,form];
const bodies = ["SYNTHETIC_MEMO_BODY 合成引用定位短语","SYNTHETIC_ARTICLE_BODY","SYNTHETIC_FORM_FIELDS"];
type TaskState = ReturnType<TaskProgress["snapshot"]>;
type Internal = {
  activeGoal: string;
  activeGoalPage: PageContext;
  conversationSnapshot: () => TaskState | null;
  openSavedPages(): Promise<null>;
  readInitialPage(...args:unknown[]): Promise<string|null>;
  mentionedPagesText(...args:unknown[]): Promise<string>;
  setSourcePreparation(active:boolean):void;
  subscribeEvents():void;
  holdForUser():unknown;
  queueSteerForResume(text:string,context?:PageContext):void;
  continueAfterHandback(context:PageContext,snapshot:string):Promise<boolean>;
  promptWithFreshPageObservation(loop:ReturnType<typeof makeLoop>,text:string,context:PageContext,images:never[],pages?:PageContext[]):Promise<void>;
  steerCurrentTask(text:string,context?:PageContext,attachments?:undefined,options?:{pages:PageContext[]}):Promise<void>;
  resumeInterruptedTask(snapshot:TaskState,context:PageContext,attachments?:undefined,pages?:PageContext[]):Promise<void>;
  goalLedger: Pick<GoalLedger, "record" | "input">;
  quoteSources: {records:AnswerSourceMap};
  publishQuoteSources(text:string):void;
  answerCheck: {facts: FactReview; host:{side:()=>ReturnType<typeof scriptedHost>;page():{call(name:string,params:{tabId:number},ms:number):Promise<unknown>}}};
};

function signal<T>() {
  let resolve!:(value:T)=>void;
  const promise=new Promise<T>(done=>{resolve=done;});
  return {promise,resolve};
}

async function example(goal:string,page=notes) {
  const {BrowserAgentSession} = await loadBundled<SessionModule<Internal>>("agent/src/session.ts");
  const progress = new TaskProgress("synthetic");
  progress.request(goal,page);
  progress.observe({type:"agent_event",event:{kind:"agent_start"}});
  const sent:string[]=[], published:unknown[]=[], calls:string[]=[];
  let notify: ((event:{type:"agent_start"})=>void)|undefined;
  const loop = makeLoop({
    subscribe:(handler:typeof notify)=>{notify=handler;return ()=>{notify=undefined;};},
    prompt:async (text:string)=>{sent.push(text);notify?.({type:"agent_start"});}, showsPageText:()=>false,
    sessionManager:{appendCustomEntry:(kind:string,entry:unknown)=>{published.push([kind,entry]);},getBranch:()=>[]},
  });
  const rpc = {
    getPageTarget:()=>page.tabId,drainTabActivity:()=>null,
    call:async(name:string,args:{tabId?:number;siteView?:string;pick?:{memoRows?:number};reviewMemoRows?:number;reviewOtherTitle?:TitleLimit;reviewMemoTitle?:boolean;reviewMemoTextRows?:number})=>{
      if (name==="list_tabs") return {tabs:all.map(p=>({...p,id:p.tabId,windowId:1,active:p===page}))};
      if (name==="field_history") return {fields:[]};
      const tab=all.find(p=>p.tabId===args.tabId)??page;
      const memo=tab===notes;
      const title=memo?args.reviewMemoTitle:titleOnlyFor(args.reviewOtherTitle??false,tab.tabId,tab.url);
      const rows=args.siteView==="index" ? args.pick?.memoRows??5 : memo?args.reviewMemoRows:undefined;
      const text=title?tab.title:rows?"ROWS_"+rows:bodies[all.indexOf(tab)]!;
      calls.push(name+" "+text);
      return {...tab,text,totalChars:text.length,sitePreview:rows?text:undefined,reviewScope:title?"title":rows?"counts":memo&&args.reviewMemoTextRows?"text":undefined};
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
    const blocked=signal<null>(),prepared=signal<void>();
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
  return {session,progress,loop,published,beforeSend,sent,calls,allEvidence:()=>JSON.stringify([...sent,...published])};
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

test("用户接管期间收紧范围，交还时不复用全页正文，普通表单仍能恢复",async()=>{
  for (const page of [notes,article,form]){
    const x=await example(page===notes?"总结最近十三条笔记的正文":page===article?"阅读文章正文":"核对表单",page);
    x.session.subscribeEvents();
    x.session.holdForUser();
    const correction=page===notes?"不要再读取笔记正文，只统计前两条":page===article?"只看标题":"继续核对表单";
    x.progress.recordRequirement(correction,page);
    x.session.queueSteerForResume(correction,page);
    assert.equal(await x.session.continueAfterHandback(page,bodies[all.indexOf(page)]!),true);
    assert.equal(x.sent.length,1);
    assert.doesNotMatch(x.allEvidence(),/SYNTHETIC_(MEMO|ARTICLE)_BODY/);
    assert(x.sent[0]!.includes(page===form?bodies[2]!:page===article?article.title:"ROWS_2"));
  }
});

test("允许校对时可以引文，提交后撤回时实际校对输入和引用都排除旧笔记，保留表单",async()=>{
  const goal="校对最近七条笔记的错别字，同时统计图片数量";
  for (const revoke of [false,true]) {
    const {session,progress,loop,published,sent}=await example(goal);
    await session.promptWithFreshPageObservation(loop,goal,notes,[],[form]);
    assert.match(sent[0]!,/SYNTHETIC_MEMO_BODY/);
    const source=[...session.quoteSources.records.values()].find(v=>v.from===notes.url);
    assert.ok(source);
    const answer='以下是合成样本的核对结果。<cite source="'+source.id+'" anchor="合成引用定位短语">摘录</cite>';
    if(revoke)progress.recordRequirement("不要再读取笔记正文，只统计前两条",notes);
    const messages=loop.agent.state.messages;
    messages.push({role:"user",content:sent[0]!,timestamp:Date.now()},assistantReply(answer));
    const requests:string[]=[];
    session.answerCheck.host.side=()=>scriptedHost([{problems:[]}],requests);
    await session.answerCheck.facts.review({type:"agent_end",messages,willRetry:false});
    const check=session.goalLedger.input({snapshot:progress.snapshot(),goal,requestStartedAt:0,copies:[],files:[],lastReply:answer,tabId:notes.tabId,page:null,userTookOver:false});
    const start=published.length;
    session.publishQuoteSources(answer);
    assert.equal(requests.length,1);
    assert.match(requests[0]!,/SYNTHETIC_FORM_FIELDS/);
    if(revoke)assert.match(requests[0]!,/ROWS_2/);
    assert.equal(JSON.stringify(check.sourceCitations?.documents).includes("SYNTHETIC_MEMO_BODY"),!revoke);
    assert.equal(JSON.stringify(published.slice(start)).includes("SYNTHETIC_MEMO_BODY"),!revoke);
    assert.equal(check.observations?.some(v=>v.text.includes("SYNTHETIC_MEMO_BODY"))??false,!revoke);
    assert.equal(requests[0]!.includes("SYNTHETIC_MEMO_BODY"),!revoke);
    assert.equal(requests[0]!.includes("合成引用定位短语"),!revoke);
    assert.equal(JSON.stringify(check.sourceCitations).includes("合成引用定位短语"),!revoke);
  }
});

test("省略本页名称时，明确另有一项任务才能把标题限制和另一页分开",async()=>{
  const otherForm="再核对另一个标签页表单的前两条记录";
  const proof="另一页的最近七条笔记请校对错别字，同时统计图片数";
  for (const [active,extra,task] of [[article,form,otherForm],[notes,form,otherForm],[article,notes,proof],[form,article,"再看另一页的文章正文"]] as const) {
    const x=await example("只看本页标题，不读正文；"+task,active);
    await x.beforeSend([],[extra]);
    assert(x.sent[0]!.includes(active.title));
    assert(!x.sent[0]!.includes(bodies[all.indexOf(active)]!));
    assert(x.sent[0]!.includes(bodies[all.indexOf(extra)]!),task);
  }
  const unclear=await example("只看标题，不读正文",article);
  await unclear.beforeSend([],[form,notes]);
  assert.doesNotMatch(unclear.allEvidence(),/SYNTHETIC_/);
});

test("重启后重新确认文章与表单的归属，恢复提问保留独立的表单核对",async()=>{
  for (const target of [article,form]) {
    const x=await example("另一个标签页的文章只看标题；再核对表单的前两条记录",target);
    x.progress.interrupt("host_restart");
    await x.session.resumeInterruptedTask(x.progress.snapshot(),target);
    assert.equal(x.sent.length,1);
    assert.equal(x.sent[0]!.includes(bodies[2]!),target===form);
    assert(!x.sent[0]!.includes(bodies[1]!));
    if(target===article)assert(x.sent[0]!.includes(article.title));
  }
});

test("交还时重新读取尚未消费的提及页，暂停期间新限制优先，不重放旧正文", async()=>{
  for (const restrict of [false,true]) {
    const x=await example("核对本页表单", form);
    const steered:string[]=[];
    Object.assign(x.loop,{isStreaming:true,showsPageText:()=>true,steer:async(text:string)=>{steered.push(text);return "queued";},
      abort:async()=>{Object.assign(x.loop,{isStreaming:false});}});
    x.session.subscribeEvents();
    const amend="同时读取文章内容，比较两个页面";
    x.progress.recordRequirement(amend,form);
    await x.session.steerCurrentTask(amend,form,undefined,{pages:[article]});
    assert(steered[0]?.includes(bodies[1]!));
    x.session.holdForUser();
    if(restrict){
      const title="文章只看标题，表单仍按原要求核对";
      x.progress.recordRequirement(title,form);
      x.session.queueSteerForResume(title,form);
    }
    x.calls.length=0;
    assert(await x.session.continueAfterHandback(form,bodies[2]!));
    assert(x.sent[0]?.includes(amend));
    assert(x.sent[0]?.includes(bodies[2]!));
    assert(x.sent[0]?.includes(article.title));
    assert.equal(x.sent[0]!.includes(bodies[1]!),!restrict);
    assert.equal(x.calls.some(call=>call.includes(bodies[1]!)),!restrict);
  }
});

test("分派为独立任务时仅提供明确要求的有限笔记，不预读表单和普通聊天",async()=>{
  type Worker={startTask(text:string,context:undefined,attachments:undefined,options:{pageObservation:"on-demand";conversationOnly:boolean;pages:PageContext[]}):void};
  const {BrowserAgentSession}=await loadBundled<SessionModule<Worker>>("agent/src/session.ts");
  for(const conversationOnly of [false,true]){
    const ready=signal<string>();
    const calls:unknown[]=[];
    const loop=makeLoop({prompt:async(text:string)=>ready.resolve(text)});
    const rpc={drainTabActivity:()=>null,getPageTarget:()=>null,call:async(name:string,p:Record<string,unknown>)=>{
      calls.push([name,p.tabId,p.reviewMemoTextRows]);
      return {...notes,text:"前两条笔记正文",totalChars:7,reviewScope:"text"};
    }} as unknown as ToolRpc;
    const s=new BrowserAgentSession(loop,null,{emit(){},setStatus(){}},makeModels(),100,null,rpc);
    s.startTask("只读前两条笔记的正文，请校对里面的错别字",undefined,undefined,{pageObservation:"on-demand",conversationOnly,pages:[notes,form]});
    const prompt=await ready.promise;
    assert.equal(prompt.includes("前两条笔记正文"),!conversationOnly);
    // WHY: field_history 只告诉扩展“别人改过的栏还拦不拦”，不读页面。
    assert.deepEqual(calls.filter(call=>(call as unknown[])[0]!=="field_history"),conversationOnly?[]:[["page_text",notes.tabId,2]]);
  }
});

test("中断前转到另一页时，原要求中的本页仍指任务起始页",async()=>{
  for(const [start,work,question] of [
    [article,form,"只看本页标题，不读正文；再核对另一个标签页表单的前两条记录"],
    [form,article,"只看本页标题；请概括另一页的文章正文"],
  ] as const) {
    const x=await example(question,start);
    x.progress.recordRequirement("继续核对",work);
    x.progress.interrupt("host_restart");
    const saved=x.progress.snapshot();
    assert.equal(saved.goalPage?.url,start.url);
    await x.session.resumeInterruptedTask(saved,work);
    assert(x.sent[0]!.includes(bodies[all.indexOf(work)]!),question);
    assert(!x.sent[0]!.includes(bodies[all.indexOf(start)]!),question);
  }
});

test("限定校对允许引用已核实的元素与长笔记续读，收窄或撤回后不再发布",async()=>{
  const {BrowserAgentSession}=await loadBundled<SessionModule<{
    activeGoal:string;
    quoteSources:{mark(text:string):string;records:AnswerSourceMap};
    readEvidence:{sources(map:AnswerSourceMap):AnswerSourceMap};
    collectQuoteSources(name:string,result:unknown):void;
    observeProgramStep(step:unknown):void;
    publishQuoteSources(text:string):void;
    promptWithFreshPageObservation(loop:ReturnType<typeof makeLoop>,text:string,context:PageContext,images:never[]):Promise<void>;
  }>>("agent/src/session.ts");
  const events:unknown[]=[];
  const loop=makeLoop();
  const field="来自第二条笔记且已经核实的合成段落";
  const next="第二条笔记后半段的合成续读内容。"+"后续段落中的说明。".repeat(7);
  const outside="第三条笔记内容不应借第二条的许可作为来源";
  const rpc={getPageTarget:()=>notes.tabId,getExecutionFact:()=>"executed",call:async(name:string)=>name==="list_tabs"?{tabs:[]}:
    {...notes,text:"第一条和第二条："+field,totalChars:field.length+8,reviewScope:"text"}} as unknown as ToolRpc;
  const s=new BrowserAgentSession(loop,null,{emit(e:unknown){events.push(e);},setStatus(){}},null,undefined,null,rpc);
  s.activeGoal="校对最近两条笔记正文";
  await s.promptWithFreshPageObservation(loop,s.activeGoal,notes,[]);
  for(const text of [field,outside])s.collectQuoteSources("read_element",{...notes,tagName:"P",textContent:text});
  for(const [position,text] of [[2,next],[3,outside]] as const){
    s.observeProgramStep({parentId:"p",id:"p/"+position,phase:"end",name:"siteMethod",params:{id:"flomo.read"},
      result:{method:"flomo.read",sourceUrl:notes.url,tabId:notes.tabId,position,offset:6500,memoId:"memo-000000000000000"+position,status:"partial",text}});
  }
  const slice=next.slice(4,55);
  s.collectQuoteSources("browser_run",{value:{excerpt:slice}});
  const records=s.quoteSources.records;
  const source=(text:string)=>{
    s.quoteSources.mark(text);
    return [...records.values()].find(v=>v.text===text);
  };
  const target=source(field),continued=source(next),fragment=source(slice);
  const filtered=()=>s.readEvidence.sources(records);
  assert.ok(target&&filtered().has(target.id),"element");
  assert.ok(continued&&filtered().has(continued.id),"continuation");
  assert.ok(fragment&&filtered().has(fragment.id),"program slice");
  const third=source(outside);
  assert.ok(!third||!filtered().has(third.id));
  s.publishQuoteSources('<cite source="'+continued.id+'" anchor="第二条笔记后半段的合成续读内容">校对</cite>');
  assert.ok(events.some(e=>(e as {kind:string}).kind==="answer_sources"));
  const selectedIds:string[]=[target.id,continued.id,fragment.id];
  for(const goal of ["校对最近一条笔记正文","最近两条笔记不读正文"]){
    s.activeGoal=goal;
    for(const id of selectedIds)assert.equal(filtered().get(id),undefined);
  }
});
