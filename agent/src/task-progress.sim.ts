import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TaskProgress } from './task-progress.js';
import { projectTaskView } from '../../shared/task-view.js';

test('普通任务在核对窗口重启，恢复为已结束且未核对，不报任务中断', () => {
  let now = 1_000;
  const progress = new TaskProgress('c1', () => now);
  progress.request('读出页面标题');
  progress.observe({ type: 'agent_event', event: { kind: 'agent_start' } });
  progress.observe({ type: 'agent_event', event: { kind: 'text_delta', delta: '页面标题是整理资料。' } });
  now += 500;
  progress.observe({ type: 'agent_event', event: { kind: 'goal_check', status: 'checking' } });

  const saved = progress.snapshot();
  assert.equal(saved.state, 'running');
  assert.equal(saved.checking, true);

  const restarted = new TaskProgress('c1', () => now + 200);
  restarted.restoreResults(saved);
  const recovered = restarted.snapshot();
  assert.equal(recovered.state, 'idle');
  assert.equal(recovered.checking, undefined);
  assert.equal(recovered.interruptionReason, undefined);
  assert.equal(recovered.goalCheck, undefined);
  assert.equal(recovered.conversationContext?.latestResult?.text, '页面标题是整理资料。');
  assert.equal(projectTaskView(recovered).waiting, null);
});

test('回答被压住期间在核对窗口重启，仍按任务中断保留恢复入口', () => {
  let now = 2_000;
  const progress = new TaskProgress('c2', () => now);
  progress.request('1. 读出标题 2. 读出摘要');
  progress.observe({ type: 'agent_event', event: { kind: 'agent_start' } });
  progress.observe({ type: 'agent_event', event: { kind: 'goal_check', status: 'checking', held: true } });

  const saved = progress.snapshot();
  assert.equal(saved.state, 'running');
  assert.equal(saved.checking, undefined);

  const restarted = new TaskProgress('c2', () => now + 200);
  restarted.restoreResults(saved);
  const recovered = restarted.snapshot();
  assert.equal(recovered.state, 'interrupted');
  assert.equal(recovered.interruptionReason, 'host_restart');
  assert.equal(projectTaskView(recovered).waiting?.reason, 'restart_checkpoint');
});

test('从别的网页补充的要求没被接收：原任务记着的网页也退回去', () => {
  const progress = new TaskProgress('c3');
  progress.request('整理订单');
  progress.recordRequirement('整理订单', { tabId: 1, title: '', url: 'https://a.example/' });
  const before = progress.snapshot().recoveryInput;
  progress.recordRequirement('再加一列', { tabId: 2, title: '', url: 'https://b.example/' })();
  assert.deepEqual(progress.snapshot().recoveryInput, before);
});

test('流式增量事件不触发 onUpdate 重投影，结束时仍保留完整回答文本与轻量状态读取', () => {
  const progress = new TaskProgress('c4', () => 3_000);
  let updates = 0;
  progress.onUpdate = () => { updates += 1; };
  progress.request('总结正文');
  progress.observe({ type: 'agent_event', event: { kind: 'agent_start' } });
  const runId = progress.currentRunId();
  assert.ok(runId);
  assert.equal(progress.currentState(), 'running');

  updates = 0;
  for (let i = 0; i < 50; i += 1) {
    progress.observe({ type: 'agent_event', event: { kind: 'thinking_delta', delta: `思${i}` } });
    progress.observe({ type: 'agent_event', event: { kind: 'text_delta', delta: `字${i}` } });
    progress.observe({ type: 'agent_event', event: { kind: 'context_usage', used: i, window: 128_000, model: 'demo/model' } });
  }
  assert.equal(updates, 0, '流式增量与上下文用量事件不应触发 onUpdate');

  progress.observe({ type: 'agent_event', event: { kind: 'agent_end' } });
  assert.equal(progress.currentState(), 'idle');
  assert.equal(updates, 1);
  assert.equal(progress.snapshot().conversationContext?.latestResult?.text, Array.from({ length: 50 }, (_, i) => `字${i}`).join(''));
});

test("关闭工作页后按实际关闭的编号核对，旧记录也可用完整标签列表解除等待", async () => {
  const { TaskReadback } = await import("./task-readback.js");
  const read = new TaskReadback();
  read.closedTab("main", null, 9);
  read.observedTabs("main", [9], read.version());
  assert.ok(read.needsReadback());
  read.observedTabs("main", [10], read.version());
  assert.ok(!read.needsReadback());
  read.closedTab("main", null);
  read.observedTabs("other", [], read.version());
  read.observedTabs("main", [], read.version() - 1);
  assert.ok(read.needsReadback());
  read.observedTabs("main", [], read.version());
  assert.ok(!read.needsReadback());
});

test('只发附件也有可保存的任务名称，不替用户编造文字要求', () => {
  for (const text of ['', '  ']) {
    const progress = new TaskProgress('file-only');
    progress.request(text, undefined, [{ id: 'a', type: 'image', name: '图.png', mimeType: 'image/png', dataBase64: 'YWJj' }]);
    const snap = progress.snapshot();
    assert.equal(snap.goal, '使用所选资料');
    assert.deepEqual(snap.recoveryInput?.requirements, []);
    assert.equal(snap.recoveryInput?.attachmentKeys.length, 1);
  }
});

test("每次补充保留独立要求，用于核对和撤回，不把未核实的内容标成已完成", () => {
  const p = new TaskProgress("edits");
  p.request("写好推荐，不发送");
  p.recordRequirement("改成年付");
  const undo = p.recordRequirement("去掉第一家");
  const plan = p.snapshot().goalPlan!;
  assert.deepEqual(plan.goals.map(g => g.description), ["写好推荐，不发送","改成年付","去掉第一家"]);
  assert.ok(plan.goals.every(g => g.status === "pending"));
  assert.deepEqual(plan.goals.flatMap(g => g.requirements), ["requirement-1","requirement-2","requirement-3"]);
  undo();
  assert.deepEqual(p.snapshot().goalPlan!.goals.map(g => g.description), ["写好推荐，不发送","改成年付"]);
});

test("核对明细跨恢复保留，后续修改使旧结论失效，撤销修改才恢复", () => {
  const progress = new TaskProgress("revision");
  progress.request("登记三人");
  progress.observe({ type:"agent_event", event:{ kind:"goal_check", status:"open", items:[{text:"人数三人",done:false}] } });
  const stored = progress.snapshot();
  const restored = new TaskProgress("revision");
  restored.restoreResults(stored);
  assert.equal(restored.snapshot().goalCheck?.items?.[0]?.text, "人数三人");
  const undo = restored.recordRequirement("改成两人");
  assert.equal(restored.snapshot().goalCheck, undefined);
  undo();
  assert.deepEqual(restored.snapshot().goalCheck,stored.goalCheck);
});

test("未登记的读取失败原因在重启后仍可见，不增加写入记录",()=>{
  const progress=new TaskProgress("chat");
  progress.request("读页面");
  progress.observe({type:"agent_event",event:{kind:"tool_start",name:"snapshot",toolCallId:"s",params:{}}});
  progress.observe({type:"agent_event",event:{kind:"tool_end",name:"snapshot",toolCallId:"s",isError:true,resultText:"失败",reason:"网页没有加载完成"}});
  const restored=new TaskProgress("chat");
  restored.restoreResults(progress.snapshot());
  const snapshot=restored.snapshot();
  assert.equal(projectTaskView(snapshot).failureReason,"网页没有加载完成");
  assert.equal(snapshot.results?.length??0,0);
});

test("回车状态、写入事实在满账本折叠后保留，不保留原字段值",async()=>{
  const {endingFromResults}=await import("../../shared/task-results.js");
  const p=new TaskProgress("chat");
  p.request("填写");
  p.observe({type:"agent_event",event:{kind:"agent_start"}});
  for(let i=0;i<64;i++){
    p.observe({type:"agent_event", event:{kind:"tool_start",name:"fill",toolCallId:"f"+i,params:{target:"#item"+i,value:"示例内容"}}});
    p.observe({type:"agent_event", event:{kind:"tool_end",name:"fill",toolCallId:"f"+i,isError:false,resultText:"done",executionFact:"executed",submitPressed:true}});
    if(i===0)assert.equal(p.snapshot().results?.[0]?.evidence?.submitPressed,true);
  }
  p.recordRequirement("补充");
  const restarted=new TaskProgress("chat");
  restarted.restoreResults(p.snapshot());
  const snapshot=restarted.snapshot();
  assert.equal(snapshot.foldedResults?.effects?.acted,true);
  assert.equal(snapshot.foldedResults?.effects?.committed,true);
  assert.match(endingFromResults(snapshot.results??[],"complete",snapshot.foldedResults?.effects),/填写.*回车/);
  assert.doesNotMatch(JSON.stringify(snapshot.foldedResults?.effects),/示例内容/);
});
