import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { conversationWorld, settle } from "../../scripts/acceptance/fixtures/conversation-world.js";
import { retryRequest } from "../../shared/task-retry.js";

const home = "default";
type World = ReturnType<typeof conversationWorld>;
const count = (w: World, text: string) => [...w.sessions.values()].flatMap(s => s.started).filter(t => t === text).length;
const split = (text: string) => text === "甲；乙" ? ["甲；", "乙"].map(part => ({ action: "start", text: part })) : [{ action: "start", text }];

async function partialFailure() {
  const w = conversationWorld(undefined, { route: split });
  const holder = await w.queued("占用第二个执行位");
  for (let i = 0; i < 7; i++) {
    w.queue.add({ requestId: "pad-" + i, conversationId: "slot-" + i, originConversationId: home, action: "start", source: "text", expectedRunId: null, text: "占位" }, "占位");
  }
  const ask = await w.send(home, { requestId: "split", text: "甲；乙", action: "steer" });
  assert.equal(w.last(home, ask)?.status, "rejected");
  return { w, ask, holder };
}

for (const restart of [false, true]) test("部分分派失败只补未收的那件" + (restart ? "，包括重启后" : "，包括连续拒绝"), async () => {
  const {w, ask, holder} = await partialFailure();
  const retry = retryRequest(ask, w.panelRun(home));
  await w.send(home, retry);
  assert.equal(w.last(home, retry)?.status, "rejected");
  for (let i = 0; i < 7; i++) w.queue.cancel("slot-" + i);
  await w.finish(holder, "完成");
  const first = w.queue.list().find(job => job.request.text === "甲；")!;
  await w.finish(first.request.conversationId, "甲完成");
  assert.equal(count(w, "甲；"), 1);
  const saved = w.saved();
  if (restart) w.manager.dispose();
  const back = restart ? conversationWorld(saved, {route: split}) : w;
  await back.manager.ensureDefault();
  const next = await back.send(home, retryRequest(retry, back.panelRun(home)));
  assert.equal(back.last(home, next)?.status, "accepted");
  await settle();
  assert.equal(count(back, "甲；"), restart ? 0 : 1);
  assert.equal(count(back, "乙"), 1);
  await back.send(home, retryRequest(next, back.panelRun(home)));
  assert.equal(back.queue.list().filter(j => j.request.text === "甲；" || j.request.text === "乙").length, 2);
  back.manager.dispose();
});

test("已排队的 B 先于交回 A 期间新来的 C，两条都执行一次", async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const w = conversationWorld(undefined, { slowHandover: () => gate });
  const id = await w.queued("A");
  const b = await w.send(id, {text: "B"});
  assert.equal(w.last(id,b)?.status, "queued");
  await w.finish(id, "A的结果");
  const incoming = w.send(id, {text:"C"});
  await settle();
  release();
  const c = await incoming;
  await settle();
  assert.deepEqual(w.started(id), ["A","B"]);
  assert.equal(w.job(id)?.receipt.result?.text, "A的结果");
  await w.finish(id,"B的结果");
  assert.deepEqual(w.started(id), ["A","B","C"]);
  for (const ask of [b,c]) assert.equal(w.last(id,ask)?.status,"accepted");
  w.manager.dispose();
});

const digest = (s: string) => createHash("sha256").update(s).digest("hex").slice(0,32);
for (const collision of [false,true]) test("第二步存档失败不遗留未启动轮次，重试能实际启动 " + (collision ? "旧记录冲突" : "写入失败"), async () => {
  const id = "task-" + digest("default:input-" + digest("default:fresh"));
  let fail = !collision;
  const w = conversationWorld(undefined,{writeRecords: raw => {
    if (fail && raw.includes(id)) { fail = false; throw new Error("记录写入失败"); }
  }});
  await w.manager.ensureDefault();
  await w.send(home,{text:"前问"});
  await w.finish(home,"前答");
  const prior = w.panelRun(home);
  if (collision) await w.manager.taskRecords.put({id,originConversationId:home,executionConversationId:home,runId:"other",goal:"另一件已完成的事",state:"completed",revision:3,controlVersion:2,updatedAt:Date.now()});
  const ask = await w.send(home,{requestId:"fresh",text:"未启动的新问"});
  assert.equal(w.last(home,ask)?.status,"rejected");
  assert.equal(count(w,"未启动的新问"),0);
  const saved = w.saved();
  w.manager.dispose();
  const back = conversationWorld(saved);
  await back.manager.ensureDefault();
  assert.equal(back.panelRun(home),prior);
  const again = await back.send(home,retryRequest(ask,back.panelRun(home)));
  assert.equal(back.last(home,again)?.status,"accepted");
  assert.equal(count(back,"未启动的新问"),1);
  if (collision) assert.equal((await back.manager.taskRecords.get(id))?.runId,"other");
  back.manager.dispose();
});

test("普通补充被拒后，带着旧轮次重试不能修改新任务", async () => {
  let refuse = true;
  const w = conversationWorld(undefined,{rejectSteer:()=>refuse,route:(text,tasks) => [{action:"steer",text,taskId:tasks.find(t=>t.state==="running")!.id}]});
  await w.manager.ensureDefault();
  await w.send(home,{text:"旧任务"});
  const ask = await w.send(home,{text:"改成明天",action:"steer"});
  assert.equal(w.last(home,ask)?.status,"rejected");
  refuse=false;
  await w.finish(home,"旧答");
  await w.send(home,{text:"新任务",source:"voice"});
  const retry = await w.send(home,retryRequest(ask,w.panelRun(home)));
  assert.deepEqual(w.steered(home),[]);
  assert.equal(w.last(home,retry)?.status,"rejected");
  assert.doesNotMatch(JSON.stringify(w.saved().snapshots[home]),/改成明天/);
  w.manager.dispose();
});
