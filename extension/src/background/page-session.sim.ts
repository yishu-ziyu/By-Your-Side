import assert from "node:assert/strict";
import { test } from "node:test";
import { PAGE_POINT_PORT, type PointFromBackground, type PointToBackground } from "../../../shared/page-point.js";
import type { ClientMessage } from "../../../shared/protocol.js";
import { ConversationOpenings, type PageSession } from "./page-session.js";
import { installPagePoint } from "./page-point.js";

const tick = () => new Promise<void>(resolve => setImmediate(resolve));

test("同一空白页的首次提问合并创建，侧栏已经发出的创建也能接上，其他窗口互不影响", async () => {
  const sent: string[] = [], selected: string[] = [];
  const openings = new ConversationOpenings(id => { sent.push(id); return true; });
  const open = (id: string, sent = false) => openings.open(id, created => selected.push(created), sent);
  const a = open("draft-a"), b = open("draft-b", true), again = open("draft-a");
  assert.deepEqual(sent, ["draft-a"]);
  openings.finish("draft-b", "b");
  openings.finish("draft-a", "a");
  openings.finish("draft-a", "duplicate");
  assert.deepEqual(await Promise.all([a, b, again]), ["a", "b", "a"]);
  assert.deepEqual(selected, ["b", "a"]);
  const interrupted = open("draft-c");
  openings.disconnect();
  openings.finish("draft-c", "late");
  assert.equal(await interrupted, null);
  assert.equal(openings.has("draft-c"), false);
  assert.deepEqual(selected, ["b", "a"]);
});

function channel<T>() {
  const fns: ((message: T) => void)[] = [];
  return { addListener: (fn: (message: T) => void) => fns.push(fn), fire: (message: T) => fns.forEach(fn => fn(message)) };
}

const ask = { type: "ask", requestId: "q", question: "解释这里", title: "网页", shown: "解释这里", url: "https://a.example/", picks: [], slots: [], images: [], history: [] } as const;

function using(resolve: (window: number, cancelled: () => boolean) => Promise<PageSession>, ready?: () => Promise<boolean>) {
  const connect = channel<unknown>(), input = channel<PointToBackground>(), close = channel<void>();
  const sent: ClientMessage[] = [], posted: PointFromBackground[] = [], noted: string[] = [];
  let settings = 0;
  Object.assign(globalThis, { chrome: {
    runtime: { id: "ext", onConnect: connect, openOptionsPage: async () => { settings++; } },
    tabs: { onRemoved: channel(), onActivated: channel() },
  } });
  const service = installPagePoint({
    ...(ready ? { ready } : {}), send: msg => { sent.push(msg); return true; }, sessionForPoint: resolve, heldByUser: async () => false,
    openConversation: async () => null, act: async () => true, note: async id => { noted.push(id); }, stopTask: () => {},
  });
  connect.fire({ name: PAGE_POINT_PORT, sender: { id: "ext", frameId: 0, tab: { id: 17, windowId: 7 } },
    onMessage: input, onDisconnect: close, postMessage: (msg: PointFromBackground) => posted.push(msg) });
  return { send: input.fire, close: () => close.fire(), service, sent, posted, noted, settings: () => settings };
}

const request = (): PointToBackground => ({ ...ask, picks: [], slots: [], images: [], history: [] });

test("网页提问和记录共用发问时的真实会话，切换窗口不串到另一个会话", async () => {
  let current = "created";
  const h = using(async window => { assert.equal(window, 7); return { kind: "ready", id: current }; });
  h.send(request());
  h.send(request());
  await tick();
  assert.equal(h.sent.length, 1);
  assert.equal(h.sent[0]?.conversationId, "created");
  h.service.receive({ type: "page_point_event", requestId: "q", state: "done", text: "@@answer" });
  current = "another";
  h.send({ type: "exchange", requestId: "q", shown: "问题", answer: "回答", picks: [], images: [] });
  await tick();
  assert.deepEqual(h.noted, ["created"]);
});

test("只在确实没配模型的浮窗提供连接，连好后只通知一次，不在后台重放问题", async () => {
  const h = using(async () => ({ kind: "needs_model" }));
  h.send(request());
  await tick();
  assert.deepEqual(h.posted, [{ type: "reply", requestId: "q", state: "needs_model", text: "" }]);
  h.send({ type: "connect_model", requestId: "other" });
  h.send({ type: "connect_model", requestId: "q" });
  await tick();
  assert.equal(h.settings(), 1);
  h.service.modelReady();
  h.service.modelReady();
  assert.deepEqual(h.posted.slice(1), [{ type: "model_ready", requestId: "q" }]);
  assert.deepEqual(h.sent, []);
});

test("建会话失败不引导重配模型，在准备中停止提问或关掉浮窗不会迟发", async () => {
  const unavailable = using(async () => { throw new Error("offline"); });
  unavailable.send(request());
  await tick();
  const msg = unavailable.posted[0];
  assert.ok(msg?.type === "reply" && msg.state === "error" && !msg.error?.includes("模型"));
  for (const close of [true, false]) {
    const h = using(async () => ({ kind: "ready", id: "new" }));
    h.send(request());
    if (close) h.close(); else h.send({ type: "stop", requestId: "q" });
    await tick();
    assert.ok(!h.sent.some(m => m.type === "page_point_request"));
    assert.deepEqual(h.posted, []);
    const waiting = using(async () => ({ kind: "needs_model" }));
    waiting.send(request());
    await tick();
    if (close) waiting.close(); else waiting.send({ type: "stop", requestId: "q" });
    waiting.service.modelReady();
    assert.equal(waiting.posted.length, 1);
  }
});

test("冷启动期间的听写停止排在开始之后，取消则立即生效", async () => {
  for (const end of ["stop","cancel"] as const) {
    let release!: (value:boolean) => void;
    const h = using(async () => ({ kind: "unavailable" }), () => new Promise(r => { release = r; }));
    const sent: string[] = [];
    Object.assign(chrome.runtime, { sendMessage: async (msg: {phase:string}) => {
      sent.push(msg.phase);
      return {ok:true, text:"听写结果"};
    } });
    h.send({type:"dictate",id:"cold",phase:"start"});
    h.send({type:"dictate",id:"cold",phase:end});
    await tick();
    assert.equal(sent.includes("stop"), false);
    release(true);
    await tick();
    if (end === "stop") {
      assert.deepEqual(sent, ["start","stop"]);
      assert.ok(h.posted.some(m => m.type === "dictated" && m.phase === "done" && m.text === "听写结果"));
    } else assert.equal(sent.includes("start"), false);
    assert.equal(h.service.busy(),false);
  }
});

test("新的听写尚未准备好就取消，也要立即释放前一段录音", async () => {
  let first = true;
  let ready!: (value:boolean) => void;
  const h = using(async () => ({ kind: "unavailable" }), () => {
    if (first) { first = false; return Promise.resolve(true); }
    return new Promise(r => { ready = r; });
  });
  const sent: string[] = [];
  Object.assign(chrome.runtime, { sendMessage: async (msg: {phase:string;id:string}) => {
    sent.push(msg.phase + ":" + msg.id);
    return { ok: true };
  } });
  h.send({type:"dictate",id:"first",phase:"start"});
  await tick();
  h.send({type:"dictate",id:"second",phase:"start"});
  h.send({type:"dictate",id:"second",phase:"cancel"});
  ready(true);
  await tick();
  assert.deepEqual(sent, ["start:first","cancel:first","cancel:second"]);
  assert.equal(h.service.busy(), false);
});
