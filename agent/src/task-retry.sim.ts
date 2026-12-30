import assert from "node:assert/strict";
import { test } from "node:test";
import { conversationWorld, settle } from "../../scripts/acceptance/fixtures/conversation-world.js";
import type { TaskActionRequest } from "../../shared/task-actions.js";
import { retryRequest } from "../../shared/task-retry.js";

type World = ReturnType<typeof conversationWorld>;

const retry = async (w: World, original: TaskActionRequest) => w.send(original.conversationId, retryRequest(original, w.panelRun(original.conversationId)));
const count = (w: World, text: string) => [...w.sessions.values()].flatMap((session) => session.started).filter((item) => item === text).length;

async function answered(w: World): Promise<void> {
  await w.manager.ensureDefault();
  await w.send("default", { text: "第一问" });
  await w.finish("default", "第一答");
}

test("没存上而没启动：重试能做成，只做一次", async () => {
  let full = false;
  const w = conversationWorld(undefined, { persistAccepted: () => { if (full) throw new Error("磁盘满了"); } });
  await answered(w);
  full = true;
  const ask = await w.send("default", { text: "第二问" });
  assert.equal(w.last("default", ask)?.status, "rejected");
  full = false;
  const again = await retry(w, ask);
  assert.equal(w.last("default", again)?.status, "accepted");
  assert.equal(count(w, "第二问"), 1);
  w.manager.dispose();
});

test("启动途中停下、会话编号变了：点重试按现在的会话重新开始", async () => {
  let stop = false;
  const w = conversationWorld(undefined, { persistAccepted: async (id) => { if (stop && id !== "default") { stop = false; w.queue.cancel(id); } } });
  const id = await (async () => { stop = true; return w.queued("启动途中停下"); })();
  const ask: TaskActionRequest = { requestId: "typed-1", conversationId: id, source: "text", action: "start", expectedRunId: null, text: "停下后问的" };
  await w.send(id, ask);
  assert.equal(w.last(id, ask)?.status, "rejected", "按旧编号发送仍会拦下");
  const again = await retry(w, ask);
  assert.equal(w.last(id, again)?.status, "accepted");
  assert.equal(count(w, "停下后问的"), 1);
  w.manager.dispose();
});

test("没送达之后，会话里又做完了别的事：重试仍能做成，之前的对话都在", async () => {
  let full = false;
  const w = conversationWorld(undefined, { persistAccepted: () => { if (full) throw new Error("磁盘满了"); } });
  await answered(w);
  full = true;
  const ask = await w.send("default", { text: "没送达的一问" });
  full = false;
  await w.send("default", { text: "中间另一件", source: "voice" });
  await w.finish("default", "另一件的回答");
  const again = await retry(w, ask);
  assert.equal(w.last("default", again)?.status, "accepted");
  const turns = w.manager.getTaskProgress("default")?.conversationContext?.recentTurns.map((turn) => turn.text) ?? [];
  for (const text of ["第一问", "第一答", "中间另一件", "另一件的回答", "没送达的一问"]) assert.ok(turns.includes(text), `${text} 不见了`);
  w.manager.dispose();
});

test("连点两次重试，只做一次", async () => {
  let full = false;
  const w = conversationWorld(undefined, { persistAccepted: () => { if (full) throw new Error("磁盘满了"); } });
  await answered(w);
  full = true;
  const ask = await w.send("default", { text: "第二问" });
  full = false;
  await Promise.all([retry(w, ask), retry(w, ask)]);
  await w.finish("default", "第二答");
  await settle();
  assert.equal(count(w, "第二问"), 1);
  w.manager.dispose();
});

test("其实已经收下的问题，再重试不会重做；做完后、排着队时都一样", async () => {
  const w = conversationWorld();
  await answered(w);
  const ask = await w.send("default", { text: "第二问" });
  const during = await retry(w, ask);
  assert.equal(w.last("default", during)?.status, "accepted");
  await w.finish("default", "第二答");
  await settle();
  const after = await retry(w, during);
  assert.equal(w.last("default", after)?.status, "accepted");
  await settle();
  assert.equal(count(w, "第二问"), 1);

  const id = await w.queued("另一件");
  const waiting = await w.send(id, { text: "排着队的追问" });
  assert.equal(w.last(id, waiting)?.status, "queued");
  await retry(w, waiting);
  await w.finish(id, "另一件的回答");
  await settle();
  await w.finish(id, "追问的回答");
  await settle();
  assert.equal(count(w, "排着队的追问"), 1);
  w.manager.dispose();
});

test("后台重启后重试：已经做过的不重做，没做成的可以再做", async () => {
  let full = false;
  const w = conversationWorld(undefined, { persistAccepted: () => { if (full) throw new Error("磁盘满了"); } });
  await answered(w);
  const done = await w.send("default", { text: "做过的" });
  await w.finish("default", "做过的回答");
  full = true;
  const lost = await w.send("default", { text: "没做成的" });
  const saved = w.saved();
  w.manager.dispose();
  const back = conversationWorld(saved);
  await back.manager.ensureDefault();
  await settle();
  await retry(back, done);
  assert.equal(count(back, "做过的"), 0);
  const again = await retry(back, lost);
  assert.equal(back.last("default", again)?.status, "accepted");
  assert.equal(count(back, "没做成的"), 1);
  back.manager.dispose();
});

test("补充和停止指向原来那件事：重试不会改投到新任务", async () => {
  const w = conversationWorld();
  await answered(w);
  const old = w.manager.getTaskProgress("default")?.runId ?? null;
  await w.send("default", { text: "新的一件" });
  const task = (await w.records()).find((record) => record.runId === old)!;
  const steer: TaskActionRequest = { requestId: "steer-1", conversationId: "default", taskId: task.id, source: "text", action: "steer", expectedRunId: old, text: "给旧任务的补充" };
  await w.send("default", steer);
  const again = await retry(w, steer);
  assert.equal(again.expectedRunId, old);
  assert.notEqual(w.last("default", again)?.status, "accepted");
  const stop: TaskActionRequest = { requestId: "stop-1", conversationId: "default", source: "text", action: "abort", expectedRunId: old };
  await retry(w, stop);
  await settle();
  assert.equal(w.manager.getTaskProgress("default")?.state, "running", "新任务没有被旧的停止请求停掉");
  w.manager.dispose();
});

test("别的任务正在做时重试：排在后面做一次，不打断", async () => {
  let full = false;
  const w = conversationWorld(undefined, { persistAccepted: () => { if (full) throw new Error("磁盘满了"); } });
  const id = await w.queued("查 MDN Example");
  await w.finish(id, "MDN 的回答");
  full = true;
  const ask = await w.send(id, { text: "没送达的一问" });
  full = false;
  await w.finish("default", "第一件好了");
  await w.send(id, { text: "先做这个" });
  await retry(w, ask);
  assert.equal(count(w, "没送达的一问") <= 1, true);
  await w.finish(id, "这个好了");
  await settle();
  assert.equal(count(w, "没送达的一问"), 1);
  assert.equal(count(w, "先做这个"), 1);
  w.manager.dispose();
});

test("排着队的追问被停止清掉：没做过就不能说收到了，重试会真的做一次", async () => {
  const w = conversationWorld(undefined, { route: (text) => [{ action: "chat", text }] });
  await answered(w);
  await w.send("default", { text: "正在做的" });
  const id = "default";
  const waiting = await w.send(id, { text: "排队的追问" });
  assert.equal(w.last(id, waiting)?.status, "queued");
  assert.equal(count(w, "排队的追问"), 0);
  await w.manager.handleMessage({ type: "abort", conversationId: id });
  await settle();
  await retry(w, waiting);
  await settle();
  assert.equal(count(w, "排队的追问"), 1);
  w.manager.dispose();
});

test("真正取消过的问题，重启后重试也不重做，并说清楚", async () => {
  const w = conversationWorld();
  await answered(w);
  const ask = await w.send("default", { text: "做到一半取消的" });
  await w.manager.handleMessage({ type: "abort", conversationId: "default" });
  await settle();
  await retry(w, ask);
  assert.equal(count(w, "做到一半取消的"), 1, "没重启时也不重做");
  const saved = w.saved();
  w.manager.dispose();
  const back = conversationWorld(saved);
  await back.manager.ensureDefault();
  await settle();
  const again = await retry(back, ask);
  assert.equal(count(back, "做到一半取消的"), 0);
  assert.equal(back.last("default", again)?.status, "rejected");
  assert.match(back.last("default", again)!.message, /取消/);
  const fresh = await back.send("default", { text: "做到一半取消的" });
  assert.notEqual(fresh.requestId, ask.requestId);
  assert.equal(back.last("default", fresh)?.status, "accepted", "重新输入发送不受影响");
  assert.equal(count(back, "做到一半取消的"), 1);
  const records = (await back.records()).filter(task => task.goal === fresh.text);
  assert.deepEqual(records.map(task => task.state).sort(), ["cancelled", "running"]);
  back.manager.dispose();
});

test("指定给某个任务的补充已经送到：重试不会再送一遍", async () => {
  const w = conversationWorld();
  await answered(w);
  await w.send("default", { text: "正在做的" });
  const run = w.manager.getTaskProgress("default")?.runId ?? null;
  const task = (await w.records()).find((record) => record.runId === run)!;
  const steer = await w.send("default", { action: "steer", taskId: task.id, text: "补充一点", expectedRunId: run });
  assert.equal(w.last("default", steer)?.status, "accepted");
  assert.deepEqual(w.steered("default"), ["补充一点"]);
  const again = await retry(w, steer);
  assert.equal(w.last("default", again)?.status, "accepted");
  assert.deepEqual(w.steered("default"), ["补充一点"]);
  w.manager.dispose();
});

test("连点两次之间会话编号变了：后一次不会另做一遍", async () => {
  const w = conversationWorld();
  await answered(w);
  const ask: TaskActionRequest = { requestId: "typed-2", conversationId: "default", source: "text", action: "start", expectedRunId: "old-run", text: "第二问" };
  await w.send("default", ask);
  assert.equal(count(w, "第二问"), 0);
  const first = retryRequest(ask, w.panelRun("default"));
  await w.send("default", first);
  await w.send("default", { ...first, expectedRunId: w.panelRun("default") });
  await w.finish("default", "第二答");
  await settle();
  assert.equal(count(w, "第二问"), 1);
  w.manager.dispose();
});

test("排队的追问正要启动时重试：只做一次，结果回到这次重试上", async () => {
  let slow = false;
  const w = conversationWorld(undefined, { route: (text) => [{ action: "chat", text }], persistAccepted: async () => { if (slow) for (let i = 0; i < 4; i += 1) await settle(); } });
  await answered(w);
  await w.send("default", { text: "正在做的" });
  const waiting = await w.send("default", { text: "正要启动的追问" });
  slow = true;
  await w.finish("default", "做完了");
  assert.equal(count(w, "正要启动的追问"), 0, "还在登记，尚未启动");
  const again = await retry(w, waiting);
  slow = false;
  for (let i = 0; i < 6; i += 1) await settle();
  assert.equal(count(w, "正要启动的追问"), 1);
  assert.equal(w.last("default", again)?.status, "accepted");
  await retry(w, again);
  await w.finish("default", "追问的回答");
  await settle();
  assert.equal(count(w, "正要启动的追问"), 1);
  w.manager.dispose();
});

test("排队的追问最后没存上：如实告诉这次重试，之后还能再试", async () => {
  let slow = false, full = false;
  const w = conversationWorld(undefined, { route: (text) => [{ action: "chat", text }], persistAccepted: async () => { if (slow) for (let i = 0; i < 4; i += 1) await settle(); if (full) throw new Error("磁盘满了"); } });
  await answered(w);
  await w.send("default", { text: "正在做的" });
  const waiting = await w.send("default", { text: "存不上的追问" });
  slow = full = true;
  await w.finish("default", "做完了");
  const again = await retry(w, waiting);
  for (let i = 0; i < 6; i += 1) await settle();
  assert.equal(w.last("default", again)?.status, "rejected");
  assert.equal(count(w, "存不上的追问"), 0);
  slow = full = false;
  const third = await retry(w, again);
  assert.equal(w.last("default", third)?.status, "accepted");
  assert.equal(count(w, "存不上的追问"), 1);
  w.manager.dispose();
});

test("别的追问正在启动时，被清掉的那句不会被误说成已收到", async () => {
  let slow = false;
  const w = conversationWorld(undefined, { route: (text) => [{ action: "chat", text }], persistAccepted: async () => { if (slow) for (let i = 0; i < 4; i += 1) await settle(); } });
  await answered(w);
  await w.send("default", { text: "先停掉的" });
  const dropped = await w.send("default", { text: "被清掉的追问" });
  await w.manager.handleMessage({ type: "abort", conversationId: "default" });
  await settle();
  await w.send("default", { text: "正在做的" });
  await w.send("default", { text: "另一句追问" });
  slow = true;
  await w.finish("default", "做完了");
  const again = await retry(w, dropped);
  slow = false;
  for (let i = 0; i < 6; i += 1) await settle();
  assert.doesNotMatch(w.receipts("default", again.requestId).map((receipt) => receipt.message).join("；"), /已经收到/);
  // WHY: An explicitly retried start arriving while another question is committing goes behind that question.
  assert.equal(w.last("default", again)?.status, "queued");
  assert.equal(count(w, "另一句追问"), 1);
  assert.equal(count(w, "被清掉的追问"), 0);
  await w.finish("default", "另一句已完成");
  assert.equal(count(w, "被清掉的追问"), 1);
  assert.equal(w.last("default", again)?.status, "accepted");
  w.manager.dispose();
});

test("一句话拆成两件分派出去的，重启后重试不会再分派一遍", async () => {
  const w = conversationWorld(undefined, { route: () => [{ action: "start", text: "甲" }, { action: "start", text: "乙" }] });
  await w.manager.ensureDefault();
  await w.send("default", { text: "先做第一件" });
  const ask = await w.send("default", { text: "再做甲和乙" });
  assert.equal(w.queue.list().length, 2);
  const saved = w.saved();
  w.manager.dispose();
  const back = conversationWorld(saved, { route: () => [{ action: "start", text: "甲" }, { action: "start", text: "乙" }] });
  await back.manager.ensureDefault();
  await settle();
  const again = await retry(back, ask);
  assert.equal(back.queue.list().length, 2);
  assert.match(back.last("default", again)?.message ?? "", /已经收到/);
  back.manager.dispose();
});

test("启动时出了意外、结果不明：重试不会贸然再做", async () => {
  let tries = 0;
  const w = conversationWorld(undefined, { startTask: (_id, text) => { if (text === "出意外的") { tries += 1; throw new Error("意外"); } } });
  await answered(w);
  const ask = await w.send("default", { text: "出意外的" });
  assert.equal(w.last("default", ask)?.status, "unknown");
  const again = await retry(w, ask);
  assert.equal(w.last("default", again)?.status, "unknown");
  assert.equal(tries, 1);
  const fresh = await w.send("default", { text: "换个问题" });
  assert.equal(w.last("default", fresh)?.status, "accepted", "会话还能继续用");
  w.manager.dispose();
});
