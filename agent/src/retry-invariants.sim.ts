import {test} from 'node:test';
import assert from 'node:assert/strict';
import {conversationWorld, settle} from '../../scripts/acceptance/fixtures/conversation-world.js';
import {retryRequest} from '../../shared/task-retry.js';
import {parseTaskRouting} from './task-routing.js';
import {TaskRecordStore} from './task-record-store.js';
import {planInput} from './input-plan.js';

const home='default';
type Hooks=Parameters<typeof conversationWorld>[1];
type World=ReturnType<typeof conversationWorld>;
async function restart(w:World,hooks?:Hooks){
  const saved=w.saved();w.manager.dispose();
  const back=conversationWorld(saved,hooks);
  await back.manager.ensureDefault();await settle();
  return back;
}
const count=(w:World,t:string)=>[...w.sessions.values()].flatMap(s=>s.started).filter(s=>s===t).length;

test('同编号原始消息跨重启重投，不得在忙碌时改派成新任务',async()=>{
  const w=conversationWorld();await w.manager.ensureDefault();
  const a=await w.send(home,{text:'整理一份'});
  await w.finish(home,'完成');
  await w.send(home,{text:'正在处理的任务'});
  const b=await restart(w);
  const dup=await b.send(home,a);
  assert.equal(count(b,'整理一份'),0);
  assert.equal(b.queue.list().length,0);
  assert.equal(b.last(home,dup)?.status,'accepted');
  b.manager.dispose();
});

test('拒绝变更重试内容，即使前一次已在本进程中成功',async()=>{
  const w=conversationWorld();await w.manager.ensureDefault();
  const q=await w.send(home,{text:'任务甲'});
  const diff=await w.send(home,{...retryRequest(q,w.panelRun(home)),text:'任务乙'});
  assert.equal(w.last(home,diff)?.status,'rejected');
  assert.equal(count(w,'任务乙'),0);
  w.manager.dispose();
});

test('路由记录写不进去，不能在下次把旧补充重新分给另一个目标',async()=>{
  let fail=false;
  const hooks:Hooks={writeRecords:raw=>{if(fail&&raw.includes('"plans"'))throw Error('无空间')},route:(text,tasks)=>text==='改时间'
    ?[{action:'steer',text,taskId:tasks.find(t=>t.executionConversationId!==home&&t.state==='running')!.id}]
    :[{action:'start',text}]};
  const w=conversationWorld(undefined,hooks);
  const old=await w.queued('第一项');
  fail=true;
  const q=await w.send(home,{text:'改时间',action:'steer'});
  fail=false;
  assert.equal(w.last(home,q)?.status,'rejected');
  await w.finish(old,'完成');
  const next=await w.queued('第二项');
  const again=await w.send(home,retryRequest(q,w.panelRun(home)));
  assert.deepEqual(w.steered(next),[]);
  assert.equal(w.last(home,again)?.status,'rejected');
  w.manager.dispose();
});

test('送达补充后、确认落盘前中断，重启不再送第二次，也不报成功',async()=>{
  let breakCommit=false;
  const hooks:Hooks={route:(text,ts)=>[{action:'steer',taskId:ts[0]!.id,text}],writeRecords:raw=>{
    if(breakCommit&&JSON.parse(raw).plans?.[0].parts[0].state==='accepted')throw Error('确认写入中断');
  }};
  const w=conversationWorld(undefined,hooks);
  await w.manager.ensureDefault();await w.send(home,{text:'购买清单'});
  breakCommit=true;
  const ask=await w.send(home,{text:'追加一件',action:'steer'});
  assert.deepEqual(w.steered(home),['追加一件']);
  assert.equal(w.last(home,ask)?.status,'unknown');
  const b=await restart(w,hooks);
  const again=await b.send(home,retryRequest(ask,b.panelRun(home)));
  assert.equal(b.last(home,again)?.status,'unknown');
  assert.deepEqual(b.steered(home),[]);
  b.manager.dispose();
});

test('写待办未完成时并发调度不能偷跑，拒绝后其他请求也不能带活它',async()=>{
  let release!:()=>void;
  const gate=new Promise<void>(ok=>{release=ok});
  let started!:()=>void;
  const saving=new Promise<void>(ok=>{started=ok});
  const w=conversationWorld(undefined,{saveQueue:async jobs=>{
    if(jobs.some(j=>j.request.text==='尚未保存')){started();await gate;throw Error('队列写入拒绝')}
  }});
  await w.manager.ensureDefault();await w.send(home,{text:'主任务'});
  const waiting=w.send(home,{text:'尚未保存',action:'steer'});
  await saving;
  const racing=w.queue.pump();
  await settle();
  assert.equal(count(w,'尚未保存'),0);
  release();await racing;
  const ask=await waiting;
  assert.equal(w.last(home,ask)?.status,'rejected');
  await w.send(home,{text:'完全不同的任务',action:'steer'});
  assert.equal(count(w,'尚未保存'),0);
  assert.equal(count(w,'完全不同的任务'),1);
  assert(!w.saved().jobs.some(j=>j.request.text==='尚未保存'));
  w.manager.dispose();
});

test('不连续分句与共享限制条件按原分派重试，分派表不另存用户文字',async()=>{
  const input='先做甲，改周二，均使用中文。';
  let refuse=true;
  const w=conversationWorld(undefined,{rejectSteer:()=>refuse,route:(text,ts)=>parseTaskRouting(JSON.stringify({steps:[
    {action:'start',taskId:null,clauses:[0,2]},{action:'steer',taskId:ts[0]!.id,clauses:[1,2]}
  ]}),ts,text)});
  await w.manager.ensureDefault();await w.send(home,{text:'既有任务'});
  const q=await w.send(home,{text:input,action:'steer'});
  refuse=false;
  await w.send(home,retryRequest(q,w.panelRun(home)));
  assert.equal(count(w,'先做甲，均使用中文。'),1);
  assert.deepEqual(w.steered(home),['改周二，均使用中文。']);
  assert(!JSON.stringify(JSON.parse(w.saved().records!).plans).includes('均使用中文'));
  w.manager.dispose();
});

test('分派记录拒绝过期写入，清空和删除原会话后不复活',async()=>{
  const store=new TaskRecordStore();
  const plan=planInput({conversationId:home,requestId:'abc',source:'text',action:'start',expectedRunId:null,text:'测试'},[{action:'start',text:'测试',taskId:null}],[]);
  await store.savePlan(plan);
  const stale=structuredClone(plan);
  await store.savePlan(plan);await assert.rejects(store.savePlan(stale));
  await store.deleteConversation(home);
  assert.equal(await store.inputPlan(home,'abc'),undefined);
  await assert.rejects(store.savePlan(plan));
  await store.savePlan({...plan,version:0});
  await store.clear();
  assert.equal(await store.inputPlan(home,'abc'),undefined);
});

test('同文重试换了附带页也不能复用成功记录',async()=>{
  const w=conversationWorld();await w.manager.ensureDefault();
  const ask=await w.send(home,{text:'整理资料',pages:[{title:'A',url:'https://a.invalid',tabId:1}]});
  const changed=await w.send(home,{...retryRequest(ask,w.panelRun(home)),pages:[{title:'B',url:'https://b.invalid',tabId:2}]});
  assert.equal(w.last(home,changed)?.status,'rejected');
  assert.equal(count(w,'整理资料'),1);
  w.manager.dispose();
});

test('普通会话正在交付 A，已排队 B 先于此时到达的 C',async()=>{
  let release!:()=>void;
  const gate=new Promise<void>(done=>{release=done});
  const w=conversationWorld(undefined,{slowHandover:()=>gate,route:text=>[{action:'chat',text}]});
  await w.manager.ensureDefault();await w.send(home,{text:'A'});
  const b=await w.send(home,{action:'steer',text:'B'});
  assert.equal(w.last(home,b)?.status,'queued');
  await w.finish(home,'A 的回答');
  const incoming=w.send(home,{text:'C'});
  await settle();release();await incoming;await settle();
  await w.finish(home,'第二条的回答');await settle();
  assert.deepEqual(w.started(home),['A','B','C']);
  w.manager.dispose();
});

test('已经完成的分项被删除后重试，不能靠进程内成功记录误报仍在队列',async()=>{
  const w=conversationWorld();
  await w.manager.ensureDefault();
  await w.send(home,{text:'主任务'});
  const ask=await w.send(home,{text:'子任务',action:'steer'});
  const id=w.queue.list()[0]!.request.conversationId;
  await w.finish(id,'完成');
  await w.manager.deleteConversation(id);
  const again=await w.send(home,retryRequest(ask,w.panelRun(home)));
  assert.equal(w.last(home,again)?.status,'rejected');
  assert.equal(w.queue.list().length,0);
  w.manager.dispose();
});

test('待办在接收存档阶段失败，重试不得把失败当成正在排队',async()=>{
  const w=conversationWorld(undefined,{persistAccepted:id=>{if(id!==home)throw Error('子任务无法保存')}});
  await w.manager.ensureDefault();
  await w.send(home,{text:'主任务'});
  const q=await w.send(home,{action:'steer',text:'子项'});
  await settle();
  assert.equal(count(w,'子项'),0);
  assert.equal(w.queue.list()[0]?.state,'failed');
  const again=await w.send(home,retryRequest(q,w.panelRun(home)));
  assert(!['accepted','queued'].includes(w.last(home,again)!.status));
  w.manager.dispose();
});
