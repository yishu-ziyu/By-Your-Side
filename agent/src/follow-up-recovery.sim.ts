import {test} from 'node:test';
import assert from 'node:assert/strict';
import {conversationWorld, settle} from '../../scripts/acceptance/fixtures/conversation-world.js';
import {retryRequest} from '../../shared/task-retry.js';
const home='default';
const chat=(text:string)=>[{action:'chat',taskId:null,text}];
type World=ReturnType<typeof conversationWorld>;
type Hooks=NonNullable<Parameters<typeof conversationWorld>[1]>;
async function boot(saved?: ReturnType<World['saved']>, hooks:Hooks={}){
  const w=conversationWorld(saved,{route:chat,...hooks});
  await w.manager.ensureDefault();await settle();
  return w;
}
async function restart(w: World,hooks:Hooks={}){
  const saved=w.saved();w.manager.dispose();
  return boot(saved,hooks);
}
async function resume(w:World){
  const result=await w.send(home,{action:'resume',expectedRunId:w.manager.getTaskProgress(home)?.runId??null,context:{tabId:1,url:'https://test.invalid/',title:'本地页'}});
  assert.equal(w.last(home,result)?.status,'accepted');
}
async function seed(){
  const w=await boot();
  await w.send(home,{text:'A'});
  const b=await w.send(home,{action:'steer',text:'B'});
  const c=await w.send(home,{action:'steer',text:'C'});
  assert.equal(w.last(home,b)?.status,'queued');
  assert.equal(w.last(home,c)?.status,'queued');
  return {w,b,c};
}

test('普通会话 A 中断，重启后等原任务结束，按 B、C 原顺序各启动一次',async()=>{
  const {w,b,c}=await seed();
  const back=await restart(w);
  back.manager.reconnect(); await settle();
  assert.deepEqual(back.started(home),[]);
  await resume(back);await back.finish(home,'A 已完成');
  assert.deepEqual(back.started(home),['B']);
  await back.finish(home,'B 已完成');
  assert.deepEqual(back.started(home),['B','C']);
  for(const req of [b,c])assert.equal(back.last(home,req)?.status,'accepted');
  back.manager.dispose();
});

test('相同请求重启后重复送达和并发重试，不产生新任务',async()=>{
  const {w,b}=await seed();
  const back=await restart(w);
  const again=retryRequest(b,back.panelRun(home));
  await Promise.all([back.send(home,b),back.send(home,again),back.send(home,again)]);
  assert.deepEqual(back.started(home),[]);
  await resume(back);await back.finish(home,'A 已完成');await back.finish(home,'B 已完成');
  assert.deepEqual(back.started(home),['B','C']);
  assert.equal(back.last(home,again)?.status,'accepted');
  back.manager.dispose();
});

test('中止已提交后重启，迟到的原消息不能再入队',async()=>{
  const {w,b}=await seed();
  await w.manager.handleMessage({type:'abort',conversationId:home});
  const back=await restart(w);
  await back.send(home,b);
  assert.equal(back.last(home,b)?.status,'rejected');
  assert.deepEqual(back.started(home),[]);
  back.manager.dispose();
});

for(const busy of [false,true])test('首次未保存、重试完成后重启，原编号重投不得重新分派 '+(busy?'另有任务运行':'原会话空闲'),async()=>{
  let failed=false;
  const w=await boot(undefined,{persistAccepted:()=>{if(!failed){failed=true;throw Error('模拟未保存')}}});
  const a=await w.send(home,{text:'只做一次',requestId:'first-send'});
  assert.equal(w.last(home,a)?.status,'rejected');
  const again=await w.send(home,retryRequest(a,w.panelRun(home)));
  assert.equal(w.last(home,again)?.status,'accepted');
  await w.finish(home,'完成');
  assert.deepEqual(w.started(home),['只做一次']);
  let routes=0;
  const b=await restart(w,{route:text=>{routes++;return [{action:'start',text}]}});
  if(busy)await b.send(home,{text:'新任务',source:'voice'});
  const original=await b.send(home,a);
  assert.equal(routes,0,'原请求不应重新走路由');
  assert.equal(b.queue.list().length,0);
  assert.equal(b.last(home,original)?.status,'accepted');
  assert.deepEqual(b.started(home),busy?['新任务']:[]);
  b.manager.dispose();
});

test('首次排队保存失败不能显示排队，恢复后允许用户明确重试一次',async()=>{
  let fail=true;
  const w=await boot(undefined,{saveFollowUps:async()=>{if(fail)throw Error('磁盘满')}});
  await w.send(home,{text:'A'});
  const q=await w.send(home,{text:'未保存的 B',action:'steer'});
  assert.equal(w.last(home,q)?.status,'rejected');
  assert(!w.saved().followUps?.rows.length);
  fail=false;
  const retry=retryRequest(q,w.panelRun(home));
  await w.send(home,retry);
  assert.equal(w.last(home,retry)?.status,'queued');
  await w.finish(home,'A 完成');
  assert.deepEqual(w.started(home),['A','未保存的 B']);
  w.manager.dispose();
});

test('并发投递同文不同编号，取消一项再重启，保留其他项及原始材料和顺序',async()=>{
  const w=await boot();await w.send(home,{text:'前问'});
  const context={tabId:23,documentId:'doc-23',url:'https://page.invalid/',title:'材料'};
  const [b,c]=await Promise.all(['b','c'].map(requestId=>w.send(home,{requestId,action:'steer',text:'同文',context,pages:[context]})));
  const rows=w.saved().followUps!.rows;
  assert.deepEqual(rows.map(r=>r.root),['b','c']);
  await w.manager.handleMessage({type:'follow_up_action',conversationId:home,action:'cancel',ticket:rows[0]!.ticket});
  assert.equal(w.saved().followUps!.rows[0]!.request,undefined);
  const back=await restart(w);
  assert.deepEqual(back.saved().followUps!.rows[1]!.request?.context,context);
  await back.send(home,b!);assert.equal(back.last(home,b!)?.status,'rejected');
  await back.send(home,c!);assert.equal(back.last(home,c!)?.status,'queued');
  await resume(back);await back.finish(home,'已完成');
  assert.deepEqual(back.started(home),['同文']);
  assert.equal(back.last(home,c!)?.status,'accepted');
  assert(back.saved().followUps!.rows.every(r=>!r.request));
  back.manager.dispose();
});

test('启动前写入失败不能执行，重新打开后仍可继续原追问',async()=>{
  let fail=true;
  const w=await boot(undefined,{saveFollowUps:async next=>{if(fail&&next.rows.some(r=>r.state==='starting'))throw Error('不能保存启动标记')}});
  await w.send(home,{text:'A'});await w.send(home,{text:'B',action:'steer'});
  await w.finish(home,'A 完成');assert.deepEqual(w.started(home),['A']);
  const b=await restart(w);
  fail=false;
  const row=b.saved().followUps!.rows[0]!;
  assert.equal(row.state,'waiting');
  await b.manager.handleMessage({type:'follow_up_action',conversationId:home,ticket:row.ticket,action:'continue'});
  await settle();
  assert.deepEqual(b.started(home),['B']);
  b.manager.dispose();
});

test('启动后最终保存失败，不能误报成功，重启后不再次执行',async()=>{
  const w=await boot(undefined,{saveFollowUps:async next=>{if(next.rows.some(r=>r.state==='accepted'))throw Error('确认落盘失败')}});
  await w.send(home,{text:'A'});const q=await w.send(home,{text:'B',action:'steer'});
  await w.finish(home,'A 完成');assert.deepEqual(w.started(home),['A','B']);
  assert.equal(w.last(home,q)?.status,'unknown');
  const b=await restart(w);
  const repeat=await b.send(home,retryRequest(q,b.panelRun(home)));
  assert.equal(b.last(home,repeat)?.status,'unknown');
  assert.deepEqual(b.started(home),[]);
  b.manager.dispose();
});

test('结果不明的前一项不放行后一项，重启重试也不补跑',async()=>{
  const w=await boot(undefined,{startTask:(_id,text)=>{if(text==='B')throw Error('可能已执行')}});
  await w.send(home,{text:'A'});const q=await w.send(home,{text:'B',action:'steer'});
  await w.send(home,{text:'C',action:'steer'});await w.finish(home,'完成');
  assert.equal(w.last(home,q)?.status,'unknown');
  const b=await restart(w);b.manager.reconnect();await settle();
  const retry=await b.send(home,retryRequest(q,b.panelRun(home)));
  assert.equal(b.last(home,retry)?.status,'unknown');
  assert.deepEqual(b.started(home),[]);
  assert.equal(b.saved().followUps!.rows[1]!.state,'waiting');
  b.manager.dispose();
});

test('一条追问正在入库时中止，迟到的写入不能复活队列',async()=>{
  let unblock!:()=>void,writing!:()=>void;
  const gate=new Promise<void>(r=>unblock=r),inside=new Promise<void>(r=>writing=r);
  const w=await boot(undefined,{saveFollowUps:async next=>{if(next.version===1){writing();await gate}}});
  await w.send(home,{text:'A'});const sending=w.send(home,{text:'B',action:'steer'});
  await inside;
  const stop=w.manager.handleMessage({type:'abort',conversationId:home});await settle();
  unblock();await stop;const q=await sending;
  assert(!w.receipts(home,q.requestId).some(r=>r.status==='queued'));
  const back=await restart(w);await back.send(home,q);
  assert.equal(back.last(home,q)?.status,'rejected');
  assert.deepEqual(back.started(home),[]);back.manager.dispose();
});

test('取消写入失败不能显示取消成功，队列与存档一致',async()=>{
  const w=await boot(undefined,{saveFollowUps:async next=>{if(next.rows.some(r=>r.state==='cancelled'))throw Error('中止未保存')}});
  await w.send(home,{text:'A'});const q=await w.send(home,{text:'B',action:'steer'});
  const ticket=w.saved().followUps!.rows[0]!.ticket;
  await w.manager.handleMessage({type:'follow_up_action',action:'cancel',conversationId:home,ticket});
  assert.equal(w.saved().followUps!.rows[0]!.state,'waiting');
  assert(!w.receipts(home,q.requestId).some(r=>r.followUp?.state==='cancelled'));
  assert(w.sent.some(m=>m.type==='agent_event'&&m.event.kind==='error'&&m.event.message.includes('未确认')));
  w.manager.dispose();
});

test('重启后不能把追问挂到另一个会话或换轮次后的任务',async()=>{
  const {w}=await seed();
  const state=w.saved();w.manager.dispose();
  state.followUps!.rows.forEach(row=>row.after='different-run');
  const b=await boot(state);
  await b.manager.handleMessage({type:'conversation_create',requestId:'two',title:'另一个会话'});
  const other=b.manager.catalog().find(c=>c.id!==home)!.id;
  const ticket=state.followUps!.rows[0]!.ticket;
  await b.manager.handleMessage({type:'follow_up_action',action:'cancel',conversationId:other,ticket});
  await resume(b);await b.finish(home,'完成');
  await b.manager.handleMessage({type:'follow_up_action',action:'continue',conversationId:home,ticket});
  assert.deepEqual(b.started(home),[]);assert.deepEqual(b.started(other),[]);
  assert(b.saved().followUps!.rows.every(r=>r.state==='waiting'));
  b.manager.dispose();
});

test('旧版本存档无追问键时按空队列读取，正常任务和旧记录保留',async()=>{
  const w=await boot();const a=await w.send(home,{text:'旧消息'});await w.finish(home,'旧答');
  const saved=w.saved();delete saved.followUps;w.manager.dispose();
  const b=await boot(saved);
  await b.send(home,a);assert.deepEqual(b.started(home),[]);
  await b.send(home,{text:'新消息'});assert.deepEqual(b.started(home),['新消息']);
  assert((await b.records()).some(t=>t.goal==='旧消息'));
  b.manager.dispose();
});

test('损坏的追问存档不当成空队列，不覆盖原数据',async()=>{
  const {w}=await seed();const s=w.saved();w.manager.dispose();
  s.followUps!.rows[0]!.request!.conversationId='wrong';
  const back=await boot(s);const q=await back.send(home,{text:'再问'});
  assert.equal(back.last(home,q)?.status,'unknown');
  assert.deepEqual(back.saved().followUps,s.followUps);assert.deepEqual(back.started(home),[]);
  back.manager.dispose();
});

test('清空后重启不恢复任何已清空的追问',async()=>{
  const {w}=await seed();
  await w.manager.clearAll();
  const b=await restart(w);assert.equal(b.saved().followUps,undefined);
  await b.send(home,{text:'新问'});await b.finish(home,'新答');assert.deepEqual(b.started(home),['新问']);
  b.manager.dispose();
});

test('已取消的追问遇到断线前生成的迟到重试，不得复活', async()=>{
  const w=await boot();await w.send(home,{text:'A'});
  const q=await w.send(home,{text:'B'});
  const delayed=retryRequest(q,w.panelRun(home));
  const ticket=w.saved().followUps!.rows[0]!.ticket;
  await w.manager.handleMessage({type:'follow_up_action',conversationId:home,action:'cancel',ticket});
  const b=await restart(w);
  const answer=await b.send(home,delayed);
  assert.equal(b.last(home,answer)?.status,'rejected');
  assert.deepEqual(b.started(home),[]);
  b.manager.dispose();
});

test('5ee3fa8a 旧记录只有重试编号，原编号重投确认同一任务，同文新问保持独立',async()=>{
  const {textInputId,taskRecordId}=await import('./input-plan.js');
  const w=await boot();const a=await w.send(home,{text:'历史原文',requestId:'initial'});
  await w.finish(home,'答');const s=w.saved();w.manager.dispose();
  const legacy=JSON.parse(s.records!);
  const retryId=taskRecordId(home,textInputId(home,'initial-r1'));
  legacy.tasks[0].id=retryId;
  s.records=JSON.stringify(legacy);
  const b=await boot(s);
  await b.send(home,a);
  assert.equal(b.last(home,a)?.status,'accepted');
  assert.deepEqual(b.started(home),[]);
  await b.send(home,{text:'历史原文',requestId:'different'});
  assert.deepEqual(b.started(home),['历史原文']);
  b.manager.dispose();
});

test('重启前有两条追问，首条完成启动并再次中断，后续只跟随首条恢复',async()=>{
  const {w}=await seed();
  const one=await restart(w);await resume(one);await one.finish(home,'A 完成');
  assert.deepEqual(one.started(home),['B']);
  const two=await restart(one);await resume(two);await two.finish(home,'B 完成');
  assert.deepEqual(two.started(home),['C']);
  two.manager.dispose();
});

test('追问启动标记已写入、启动结果仍未知时关掉后台，不能当成未执行再次启动',async()=>{
  let release!:()=>void,begin!:()=>void;
  const gate=new Promise<void>(ok=>release=ok),entered=new Promise<void>(ok=>begin=ok);
  const w=await boot(undefined,{persistAccepted:async(_id,snapshot)=>{
    if(snapshot.goal==='B'){begin();await gate}
  }});
  await w.send(home,{text:'A'});const q=await w.send(home,{text:'B',action:'steer'});
  const finished=w.finish(home,'已回答 A');await entered;
  const s=w.saved();w.manager.dispose();release();await finished;
  assert.equal(s.followUps!.rows[0]!.state,'starting');
  const b=await boot(s);
  await b.send(home,q);
  assert.equal(b.last(home,q)?.status,'unknown');
  assert.deepEqual(b.started(home),[]);
  b.manager.dispose();
});
