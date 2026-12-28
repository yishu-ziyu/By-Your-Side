import assert from "node:assert/strict";
import { test } from "node:test";
import { PAGE_POINT_PORT } from "../../../shared/page-point.js";
import type { TaskView } from "../../../shared/task-view.js";
import { PTT_CAPSULE, type PttCapsule } from "../shared/ptt.js";
import { installPagePoint } from "./page-point.js";
import { installPttCapsule } from "./ptt-capsule.js";

test("按住说话派出的任务断了：小胶囊不再一直写着正在做", async () => {
  const shown: PttCapsule[] = [];
  Object.assign(globalThis, { chrome: { tabs: { sendMessage: async (_tab: number, message: { type: string; capsule: PttCapsule }) => { if (message.type === PTT_CAPSULE) shown.push(message.capsule); } } } });
  const capsule = installPttCapsule(() => {}, { prepare() {}, speak: () => null, hush() {} });
  const view = (state: string) => capsule.server({ type: "task_view", view: { conversationId: "c1", state, active: [], revisions: [] } as unknown as TaskView } as never);
  capsule.handedOff(7, "c1", "整理订单");
  view("running");
  capsule.disconnected();
  const last = shown.at(-1);
  assert.equal(last?.phase, "waiting");
  assert.match(last?.phase === "waiting" ? last.reason : "", /继续原任务/);
  view("running");
  assert.equal(shown.at(-1), last, "重连后别的任务不再改这个胶囊");
});

test("语音任务正等你回话时断线：之后同一对话的新任务不接到旧胶囊上", () => {
  const shown: PttCapsule[] = [];
  Object.assign(globalThis, { chrome: { tabs: { sendMessage: async (_tab: number, message: { capsule: PttCapsule }) => { shown.push(message.capsule); } } } });
  const capsule = installPttCapsule(() => {}, { prepare() {}, speak: () => null, hush() {} });
  const view = (state: string) => capsule.server({ type: "task_view", view: { conversationId: "c1", state, active: [], revisions: [] } as unknown as TaskView } as never);
  capsule.handedOff(7, "c1", "整理订单");
  view("running");
  view("paused");
  capsule.disconnected();
  const last = shown.at(-1);
  assert.equal(last?.phase, "waiting");
  view("running");
  assert.equal(shown.at(-1), last);
});

test("在网页上指着提问时助手断线：卡片马上说断线了，之后别的任务的答案不会填进来", async () => {
  type Listener<T extends unknown[]> = { fire: (...args: T) => void; addListener: (fn: (...args: T) => void) => void };
  const listener = <T extends unknown[]>(): Listener<T> => { const fns: Array<(...args: T) => void> = []; return { fire: (...args) => fns.forEach(fn => fn(...args)), addListener: fn => { fns.push(fn); } }; };
  const onConnect = listener<[unknown]>(), onMessage = listener<[unknown]>();
  Object.assign(globalThis, { chrome: { runtime: { id: "ext", onConnect }, tabs: { onRemoved: listener(), onActivated: listener() } } });
  const posted: Array<{ type: string; state?: string; error?: string }> = [];
  const point = installPagePoint({ send: () => true, sessionForPoint: async () => ({ kind: "ready", id: "c1" }), heldByUser: async () => false, act: async () => true } as never);
  onConnect.fire({ name: PAGE_POINT_PORT, sender: { id: "ext", frameId: 0, tab: { id: 7, windowId: 1, title: "页", url: "https://a.example/" } }, onMessage, onDisconnect: listener(), postMessage: (message: never) => posted.push(message) });
  const ask = { question: "这是什么", title: "页", url: "https://a.example/", picks: [{ id: "p1", title: "标题", url: "https://a.example/", pageTitle: "页", tabId: 7, text: "正文" }], slots: [], images: [], history: [] };
  onMessage.fire({ type: "ask", requestId: "q2", shown: "去做", ...ask });
  await new Promise(resolve => setImmediate(resolve));
  point.receive({ type: "page_point_event", requestId: "q2", state: "done", text: "@@agent" });
  assert.equal(posted.pop()?.state, "done");
  onMessage.fire({ type: "agent", requestId: "q2", shown: "去做", ask });
  onMessage.fire({ type: "ask", requestId: "q1", shown: "这是什么", ...ask });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(posted.length, 0, JSON.stringify(posted));
  point.disconnected();
  assert.deepEqual(posted.map(item => [item.type, item.state]), [["reply", "error"], ["result", undefined]]);
  assert.match(posted[0]!.error!, /断线/);
  assert.equal(posted[1]!.error, undefined, "已经交出去的事不提示重试");
  point.server({ type: "task_view", view: { conversationId: "c1", state: "running", active: [] } } as never);
  assert.equal(posted.length, 2);
});

test("语音任务收尾断线保留失败或停止状态，空闲时立即停止确认句", () => {
  const shown: Array<PttCapsule | null> = [];
  Object.assign(globalThis, { chrome: { tabs: { sendMessage: async (_tab: number, msg: { capsule: PttCapsule | null }) => shown.push(msg.capsule) } } });
  let hushed = 0;
  const capsule = installPttCapsule(() => {}, { prepare() {}, speak: () => new Promise(() => {}), hush() { hushed++; } });
  const view = (state: string) => capsule.server({ type: "task_view", view: { conversationId: "c", state, active: [] } } as never);
  for (const [state, expected] of [["failed", "failed"], ["cancelled", "stopped"]]) {
    capsule.handedOff(7, "c", "整理订单");
    view("running");
    view(state!);
    capsule.disconnected();
    assert.equal(shown.at(-1)?.phase, expected);
  }
  capsule.handedOff(7, "c", "帮我取消明天的会议");
  view("running");
  const before = hushed;
  view("idle");
  assert.equal(hushed, before + 1);
  capsule.closed(7);
});
