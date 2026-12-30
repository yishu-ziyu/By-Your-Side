import assert from "node:assert/strict";
import { test } from "node:test";
import { conversationWorld, settle } from "../../scripts/acceptance/fixtures/conversation-world.js";

const result = (world: ReturnType<typeof conversationWorld>, id: string) => world.job(id)?.receipt.result?.text;

test("排队任务答完后，在它的会话里提新问题会启动，两轮对话都在", async () => {
  const w = conversationWorld();
  const id = await w.queued("查 MDN Example");
  await w.finish(id, "MDN 的回答");
  const ask = await w.send(id, { text: "新问题" });
  assert.equal(w.last(id, ask)?.status, "accepted");
  assert.deepEqual(w.started(id), ["查 MDN Example", "新问题"]);
  assert.equal(w.manager.getTaskProgress(id)?.state, "running");
  const turns = w.manager.getTaskProgress(id)?.conversationContext?.recentTurns.map((turn) => turn.text) ?? [];
  for (const text of ["查 MDN Example", "MDN 的回答", "新问题"]) assert.ok(turns.includes(text), `${text} 不见了：${turns.join("｜")}`);
  w.manager.dispose();
});

test("语音排的任务答完后也能接着问", async () => {
  const w = conversationWorld();
  await w.manager.ensureDefault();
  await w.send("default", { text: "先做第一件" });
  w.queue.add({ requestId: "v1", conversationId: "voice-1", originConversationId: "default", source: "voice", action: "start", expectedRunId: null, text: "语音排的一件" }, "语音排的一件");
  await w.queue.pump();
  await settle();
  await w.finish("voice-1", "语音那件的回答");
  const ask = await w.send("voice-1", { text: "新问题" });
  assert.equal(w.last("voice-1", ask)?.status, "accepted");
  assert.equal(w.manager.isVoiceTask("default", "voice-1"), false, "新问题不再算原来那件语音任务");
  w.manager.dispose();
});

test("主动停止排队任务后再问：新问题照常启动，旧的仍是已取消", async () => {
  const w = conversationWorld();
  const id = await w.queued("要停掉的一件");
  await w.manager.handleMessage({ type: "abort", conversationId: id });
  await settle();
  const ask = await w.send(id, { text: "停掉后再问" });
  assert.equal(w.last(id, ask)?.status, "accepted");
  assert.equal(w.job(id)?.state, "cancelled");
  const states = Object.fromEntries((await w.manager.taskRecords.list(id)).concat(await w.records()).map((record) => [record.goal, record.state]));
  assert.equal(states["要停掉的一件"], "cancelled");
  assert.equal(states["停掉后再问"], "running", "新任务不能一开始就记成已取消");
  w.manager.dispose();
});

test("启动途中被取消：不启动，也不会被后来的问题救活", async () => {
  let stop = () => {};
  const w = conversationWorld(undefined, { persistAccepted: (id) => { if (id !== "default") stop(); } });
  stop = () => { for (const job of w.queue.list()) if (job.state === "starting") w.queue.cancel(job.request.conversationId); };
  const id = await w.queued("启动途中取消");
  assert.deepEqual(w.started(id), []);
  assert.equal(w.job(id)?.state, "cancelled");
  assert.equal((await w.records()).find((record) => record.goal === "启动途中取消")?.state, "cancelled");
  stop = () => {};
  const ask = await w.send(id, { text: "取消后另问" });
  assert.equal(w.last(id, ask)?.status, "accepted");
  assert.deepEqual(w.started(id), ["取消后另问"]);
  assert.equal((await w.records()).find((record) => record.goal === "启动途中取消")?.state, "cancelled", "取消的记录没有被新问题占用");
  w.manager.dispose();
});

test("会话刚建好、还没登记就被取消：新问题另记一条，不改写取消的那条", async () => {
  let stop = () => {};
  const w = conversationWorld(undefined, { beforeCreate: async (id) => { if (id !== "default") stop(); } });
  stop = () => { for (const job of w.queue.list()) if (job.state === "starting") w.queue.cancel(job.request.conversationId); };
  const id = await w.queued("刚建好就取消");
  assert.deepEqual(w.started(id), []);
  const ask = await w.send(id, { text: "取消后另问" });
  assert.equal(w.last(id, ask)?.status, "accepted");
  const goals = (await w.records()).concat(await w.manager.taskRecords.list(id)).map((record) => record.goal);
  assert.ok(goals.includes("刚建好就取消"), goals.join("｜"));
  assert.ok(goals.includes("取消后另问"));
  w.manager.dispose();
});

test("排着队就被取消的任务不会启动", async () => {
  const w = conversationWorld();
  await w.queued("占第二个名额");
  const waiting = await w.queued("第三件，排队");
  assert.equal(w.job(waiting)?.state, "queued");
  await w.send(waiting, { action: "abort", expectedRunId: null, text: undefined });
  await w.finish("default", "第一件好了");
  await settle();
  assert.equal(w.job(waiting)?.state, "cancelled");
  assert.deepEqual(w.started(waiting), []);
  w.manager.dispose();
});

test("还在排队或重启后停着的任务，不会被新问题顶掉", async () => {
  const w = conversationWorld();
  await w.queued("占第二个名额");
  const waiting = await w.queued("第三件，排队");
  await w.send(waiting, { text: "插一句新问题", expectedRunId: null });
  assert.equal(w.job(waiting)?.state, "queued");
  assert.equal(w.job(waiting)?.request.text, "第三件，排队");
  const saved = w.saved();
  w.manager.dispose();

  const back = conversationWorld(saved);
  await back.manager.ensureDefault();
  await settle();
  assert.equal(back.job(waiting)?.state, "suspended");
  await back.send(waiting, { text: "重启后插一句", expectedRunId: null });
  assert.equal(back.job(waiting)?.state, "suspended");
  assert.deepEqual(back.started(waiting), []);
  await back.send(waiting, { action: "resume", expectedRunId: null, text: undefined });
  await settle();
  assert.deepEqual(back.started(waiting), ["第三件，排队"], "明确继续后，启动的仍是原来那件");
  back.manager.dispose();
});

test("重启后：答完的能接着问；做到一半的不被新问题覆盖，仍可继续", async () => {
  const w = conversationWorld();
  const id = await w.queued("查 MDN Example");
  await w.finish(id, "MDN 的回答");
  const saved = w.saved();
  const half = conversationWorld();
  const running = await half.queued("做到一半");
  const run = half.manager.getTaskProgress(running)?.runId;
  const cut = half.saved();
  w.manager.dispose();
  half.manager.dispose();

  const back = conversationWorld(saved);
  await back.manager.ensureDefault();
  await settle();
  const ask = await back.send(id, { text: "重启后再问" });
  assert.equal(back.last(id, ask)?.status, "accepted");
  assert.equal(result(back, id), "MDN 的回答");
  back.manager.dispose();

  const resumed = conversationWorld(cut);
  await resumed.manager.ensureDefault();
  await settle();
  assert.equal(resumed.job(running)?.state, "unknown");
  await resumed.send(running, { text: "另起一个新问题" });
  const progress = resumed.manager.getTaskProgress(running);
  assert.deepEqual([progress?.runId, progress?.state, progress?.goal], [run, "interrupted", "做到一半"]);
  resumed.manager.dispose();
});

test("没答完就追问：先排队，答完后只启动一次，第一件的结果照样交回主会话", async () => {
  const w = conversationWorld();
  const id = await w.queued("查 MDN Example");
  const ask = await w.send(id, { text: "没答完就追问" });
  assert.equal(w.last(id, ask)?.status, "queued");
  await w.finish(id, "MDN 的回答");
  await settle();
  assert.equal(w.last(id, ask)?.status, "accepted");
  assert.deepEqual(w.started(id), ["查 MDN Example", "没答完就追问"]);
  assert.equal(result(w, id), "MDN 的回答");
  w.manager.dispose();
});

test("新问题的回答、停止都不改动主会话里旧任务的结果", async () => {
  const w = conversationWorld();
  const id = await w.queued("查 MDN Example");
  await w.finish(id, "MDN 的回答");
  const first = w.job(id)?.receipt.runId;
  await w.send(id, { text: "新问题" });
  await w.finish(id, "新问题的回答");
  assert.equal(result(w, id), "MDN 的回答");
  await w.send(id, { text: "再来一个" });
  const current = () => w.manager.getTaskProgress(id)?.runId ?? null;
  const task = (await w.manager.taskRecords.list(id)).find((record) => record.runId === current())!;
  const added = await w.send(id, { action: "steer", taskId: task.id, text: "补充一点", expectedRunId: current() });
  assert.equal(w.last(id, added)?.status, "accepted");
  assert.equal(result(w, id), "MDN 的回答");
  const stopped = await w.send(id, { action: "abort", text: undefined, expectedRunId: current() });
  await settle();
  await settle();
  assert.equal(w.last(id, stopped)?.status, "applied");
  assert.deepEqual([w.job(id)?.state, w.job(id)?.receipt.runId, result(w, id)], ["completed", first, "MDN 的回答"]);
  assert.equal(w.receipts("default").filter((receipt) => receipt.conversationId === id).at(-1)?.result?.text, "MDN 的回答");
  w.manager.dispose();
});

test("刚答完就立刻提问：旧结果先交回主会话，再启动新问题", async () => {
  const w = conversationWorld(undefined, { slowHandover: async () => { for (let i = 0; i < 4; i += 1) await settle(); } });
  const id = await w.queued("查 MDN Example");
  const finished = w.finish(id, "MDN 的回答");
  const ask = w.send(id, { text: "马上再问" });
  await Promise.all([finished, ask]);
  for (let i = 0; i < 6; i += 1) await settle();
  assert.equal(result(w, id), "MDN 的回答");
  assert.equal(w.started(id).filter((text) => text === "马上再问").length, 1);
  w.manager.dispose();
});

test("旧任务没留下结果时，点「改成补充上一件」不会停掉正在做的新问题", async () => {
  const w = conversationWorld();
  const id = await w.queued("没给出回答的一件");
  await w.finish(id);
  await w.send(id, { text: "新问题" });
  await w.finish("default", "第一件好了");
  await w.send(id, { action: "abort", supplement: true, expectedRunId: null });
  await settle();
  assert.ok(w.started("default").includes("没给出回答的一件"), "补充已经交给主会话");
  assert.equal(w.manager.getTaskProgress(id)?.state, "running");
  assert.equal(w.sessions.get(id)?.streaming, true);
  w.manager.dispose();
});

test("同时来两个新问题：各做一次，不丢也不重复", async () => {
  const w = conversationWorld();
  const id = await w.queued("查 MDN Example");
  await w.finish(id, "MDN 的回答");
  const asks = await Promise.all([w.send(id, { text: "问题甲" }), w.send(id, { text: "问题乙" })]);
  for (const ask of asks) assert.ok(["accepted", "queued"].includes(w.last(id, ask)?.status ?? ""), w.last(id, ask)?.message ?? "没有收到处理结果");
  await w.finish("default", "第一件好了");
  await w.finish(id, "甲的回答");
  await settle();
  const all: string[] = [...w.sessions.values()].flatMap((session) => session.started);
  assert.deepEqual(["问题甲", "问题乙"].map((text) => all.filter((item) => item === text).length), [1, 1]);
  w.manager.dispose();
});

test("同一条消息重复送达，只启动一次", async () => {
  const w = conversationWorld();
  const id = await w.queued("查 MDN Example");
  await w.finish(id, "MDN 的回答");
  const ask = await w.send(id, { text: "新问题" });
  await w.send(id, ask);
  await w.finish(id, "新问题的回答");
  await w.send(id, ask);
  assert.deepEqual(w.started(id), ["查 MDN Example", "新问题"]);
  w.manager.dispose();
});
