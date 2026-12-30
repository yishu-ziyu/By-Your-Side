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
