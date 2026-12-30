import assert from 'node:assert/strict';
import { test } from 'node:test';
import { conversationWorld, settle } from '../../scripts/acceptance/fixtures/conversation-world.js';
import { retryRequest } from '../../shared/task-retry.js';
import type { TaskActionRequest } from '../../shared/task-actions.js';

const home = 'default';
type World = ReturnType<typeof conversationWorld>;
const retry = (w: World, q: TaskActionRequest) => w.send(home, retryRequest(q, w.panelRun(home)));
const starts = (w: World, text: string) => [...w.sessions.values()].flatMap(s => s.started).filter(t => t === text).length;
async function reboot(w: World, hooks?: Parameters<typeof conversationWorld>[1]) {
  const saved = w.saved();
  w.manager.dispose();
  const back = conversationWorld(saved, hooks);
  await back.manager.ensureDefault();
  await settle();
  return back;
}

test('长补充挤掉原问题后，重启和并发重试不重做已完成任务', async () => {
  const w = conversationWorld();
  await w.manager.ensureDefault();
  const ask = await w.send(home, { text: '整理公告' });
  const task = (await w.records())[0]!;
  const steer = await w.send(home, { text: '补充长文' + '文'.repeat(11996), action: 'steer', taskId: task.id, expectedRunId: task.runId });
  assert.equal(w.last(home, steer)?.status, 'accepted');
  await w.finish(home, '已完成');
  const record = (await w.records())[0]!;
  assert.equal(record.state, 'completed');
  assert.equal(record.goal.includes('整理公告'), false);
  const b = await reboot(w);
  const [again] = await Promise.all([retry(b, ask), retry(b, ask)]);
  assert.equal(starts(b, '整理公告'), 0);
  assert.equal(b.last(home, again)?.status, 'accepted');
  assert.equal((await b.records()).length, 1);
  b.manager.dispose();
});

for (const restart of [true, false]) test('待办异步写入失败，不留可执行幽灵项，重试只启动一次 '+(restart?'重启后':'原进程'), async () => {
  let broken = true;
  const w = conversationWorld(undefined, {saveQueue: async jobs => {
    if (broken && jobs.some(j => j.request.text === '重要待办')) throw Error('模拟队列落盘失败');
  }});
  await w.manager.ensureDefault();
  await w.send(home, {text:'保持主会话运行'});
  const ask = await w.send(home, {text:'重要待办', action:'steer'});
  assert.equal(w.saved().jobs.length, 0);
  assert.equal(starts(w,'重要待办'), 0);
  assert(!['queued','accepted'].includes(w.last(home,ask)!.status));
  broken = false;
  const b = restart ? await reboot(w) : w;
  const [again] = await Promise.all([retry(b,ask),retry(b,ask)]);
  await settle();
  assert.equal(starts(b,'重要待办'), 1);
  assert.equal(b.queue.list().filter(j=>j.request.text==='重要待办').length,1);
  assert.equal(b.last(home,again)?.status,'accepted');
  await retry(b,again);
  assert.equal(starts(b,'重要待办'),1);
  b.manager.dispose();
});

test('分项中一项排队失败，查询进度后仍只补未收的项',async()=>{
  const w=conversationWorld(undefined,{route:(text,ts)=>text==='甲；乙'
    ? [{action:'start',text:'甲；'},{action:'start',text:'乙'}]
    : text==='进度？'?[{action:'status',taskId:ts.find(t=>t.executionConversationId===home)!.id,text}]:[{action:'start',text}]});
  const holder=await w.queued('占用执行位');
  for(let i=0;i<7;i++)await w.send(home,{action:'steer',text:'填队列'+i});
  const ask=await w.send(home,{action:'steer',text:'甲；乙'});
  assert.equal(w.last(home,ask)?.status,'rejected');
  await w.send(home,{text:'进度？',action:'steer'});
  for(const j of w.queue.list().filter(j=>j.request.text?.startsWith('填队列')))w.queue.cancel(j.request.conversationId);
  await w.finish(holder,'完成');
  await w.finish(w.queue.list().find(j=>j.request.text==='甲；')!.request.conversationId,'甲完成');
  const again=await retry(w,ask);
  await settle();
  assert.deepEqual([starts(w,'甲；'),starts(w,'乙')],[1,1]);
  assert.equal(w.last(home,again)?.status,'accepted');
  w.manager.dispose();
});

test('新任务与补充混合，补充失败后只补发失败的补充', async()=>{
  let refuse=true;
  const w=conversationWorld(undefined,{rejectSteer:()=>refuse,route:(_text,ts)=>[
    {action:'start',text:'做甲；'},{action:'steer',text:'改乙',taskId:ts.find(t=>t.executionConversationId===home)!.id}]});
  await w.manager.ensureDefault();
  await w.send(home,{text:'乙任务'});
  const ask=await w.send(home,{text:'做甲；改乙',action:'steer'});
  assert.equal(w.last(home,ask)?.status,'rejected');
  refuse=false;
  const [again]=await Promise.all([retry(w,ask),retry(w,ask)]);
  await retry(w,again);
  assert.equal(w.last(home,again)?.status,'accepted');
  assert.equal(starts(w,'做甲；'),1);
  assert.deepEqual(w.steered(home),['改乙']);
  w.manager.dispose();
});

test('两条补充中第二条被拒，重试不再重复第一条',async()=>{
  let calls=0;
  const w=conversationWorld(undefined,{rejectSteer:()=>++calls===2,route:(text,ts)=>text==='甲补；乙补'?[
    {action:'steer',text:'甲补；',taskId:ts.find(t=>t.executionConversationId===home)!.id},
    {action:'steer',text:'乙补',taskId:ts.find(t=>t.executionConversationId!==home&&t.state==='running')!.id}]:[{action:'start',text}]});
  const id=await w.queued('任务乙');
  const ask=await w.send(home,{text:'甲补；乙补',action:'steer'});
  assert.equal(w.last(home,ask)?.status,'rejected');
  const again=await retry(w,ask);
  assert.equal(w.last(home,again)?.status,'accepted');
  assert.deepEqual(w.steered(home),['甲补；']);
  assert.deepEqual(w.steered(id),['乙补']);
  w.manager.dispose();
});

for(const restart of [false,true])test('主会话轮次不变，旧补充不能转投新子任务 '+(restart?'重启后':'原进程'),async()=>{
  let refuse=true;
  const hooks:Parameters<typeof conversationWorld>[1]={rejectSteer:()=>refuse,route:(text,ts)=>text==='改明天'
    ? [{action:'steer',text,taskId:ts.find(t=>t.executionConversationId!==home&&t.state==='running')!.id}]:[{action:'start',text}]};
  const w=conversationWorld(undefined,hooks);
  const id=await w.queued('旧子任务');
  const ask=await w.send(home,{text:'改明天',action:'steer'});
  assert.equal(w.last(home,ask)?.status,'rejected');
  await w.finish(id,'旧答');
  const next=await w.queued('新子任务');
  refuse=false;
  assert.equal(ask.expectedRunId,w.panelRun(home));
  const b=restart?await reboot(w,hooks):w;
  const again=await retry(b,ask);
  assert.equal(b.last(home,again)?.status,'rejected');
  assert.deepEqual(b.steered(next),[]);
  assert.deepEqual(b.steered(home),[]);
  assert(!JSON.stringify(b.saved().snapshots[next]).includes('改明天'));
  b.manager.dispose();
});

test('第二项索引写入失败，重启仍知道遗漏项和原来拆分',async()=>{
  let fail=true;
  const w=conversationWorld(undefined,{route:()=>[{action:'start',text:'甲；'},{action:'start',text:'乙'}],writeRecords:raw=>{
    if(fail&&JSON.parse(raw).tasks.some((t:{goal:string})=>t.goal==='乙')){fail=false;throw Error('写入失败')}
  }});
  await w.manager.ensureDefault();
  await w.send(home,{text:'先做主任务'});
  const ask=await w.send(home,{action:'steer',text:'甲；乙'});
  const a=w.queue.list().find(j=>j.request.text==='甲；')!;
  await w.finish(a.request.conversationId,'完成甲');
  const b=await reboot(w,{route:()=>{throw Error('不应重新拆分')}});
  const again=await retry(b,ask);
  assert.equal(b.last(home,again)?.status,'accepted');
  assert.equal(starts(b,'甲；'),0);
  assert.equal(starts(b,'乙'),1);
  b.manager.dispose();
});
