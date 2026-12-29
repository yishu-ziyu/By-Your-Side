import assert from "node:assert/strict";
import { test } from "node:test";
import { SEND_CONFIRM_PANEL_PORT } from "../relay.js";
import type { SendConfirmView } from "../../../shared/protocol.js";

type ConnectListener = (port: chrome.runtime.Port) => void;
type RemovedListener = (tabId: number) => void;
type UpdatedListener = (tabId: number, info: { url?: string; status?: string }) => void;

function createChromeMock() {
  const connectListeners: ConnectListener[] = [];
  const removedListeners: RemovedListener[] = [];
  const updatedListeners: UpdatedListener[] = [];
  const executeCalls: Array<{ target: unknown; args: unknown[] }> = [];
  let executeImpl: (details: { target: { tabId: number }; func: (...args: unknown[]) => unknown; args: unknown[] }) => Promise<unknown> =
    async () => { throw new Error("Cannot access a chrome:// URL"); };

  const chromeMock = {
    runtime: {
      id: "ext-test-id",
      onConnect: {
        addListener: (fn: ConnectListener) => { connectListeners.push(fn); },
      },
    },
    tabs: {
      get: async (tabId: number) => ({ id: tabId, url: "https://example.com/page", windowId: 1 }),
      update: async () => ({}),
      onRemoved: {
        addListener: (fn: RemovedListener) => { removedListeners.push(fn); },
        removeListener: (fn: RemovedListener) => {
          const idx = removedListeners.indexOf(fn);
          if (idx >= 0) removedListeners.splice(idx, 1);
        },
      },
      onUpdated: {
        addListener: (fn: UpdatedListener) => { updatedListeners.push(fn); },
        removeListener: (fn: UpdatedListener) => {
          const idx = updatedListeners.indexOf(fn);
          if (idx >= 0) updatedListeners.splice(idx, 1);
        },
      },
    },
    windows: {
      update: async () => ({}),
      get: async () => ({ id: 1, focused: true }),
    },
    scripting: {
      executeScript: async (details: { target: { tabId: number }; func: (...args: unknown[]) => unknown; args: unknown[] }) => {
        executeCalls.push({ target: details.target, args: details.args });
        return executeImpl(details);
      },
    },
  };

  (globalThis as unknown as { chrome: unknown }).chrome = chromeMock;

  const openPanelPort = () => {
    const msgListeners: Array<(msg: unknown) => void> = [];
    const discListeners: Array<() => void> = [];
    const received: unknown[] = [];
    const port = {
      name: SEND_CONFIRM_PANEL_PORT,
      sender: { id: "ext-test-id", url: "chrome-extension://ext-test-id/sidepanel.html" },
      onMessage: { addListener: (fn: (msg: unknown) => void) => { msgListeners.push(fn); } },
      onDisconnect: { addListener: (fn: () => void) => { discListeners.push(fn); } },
      postMessage: (msg: unknown) => { received.push(msg); },
      disconnect: () => { for (const fn of discListeners) fn(); },
    } as unknown as chrome.runtime.Port;
    for (const fn of connectListeners) fn(port);
    return {
      received,
      answer: (id: string, choice: "send" | "decline") => {
        for (const fn of msgListeners) fn({ id, choice });
      },
      close: () => { for (const fn of discListeners) fn(); },
    };
  };

  return {
    executeCalls,
    setExecuteImpl: (fn: typeof executeImpl) => { executeImpl = fn; },
    openPanelPort,
  };
}

const mock = createChromeMock();
const mod = await import("./send-confirm.js");

function makeGuard(task?: string) {
  let cancelled = false;
  const views: SendConfirmView[] = [];
  const guard = {
    inProgram: false,
    task,
    cancelled: () => cancelled,
    waiting: (_on: boolean, _guide: unknown, send?: SendConfirmView) => {
      if (send) views.push(send);
    },
  };
  return {
    guard,
    views,
    cancel: () => {
      cancelled = true;
    },
  };
}

test("无标签页 confirmUnverifiedNetwork 走纯侧栏审批且可放行", async () => {
  mock.executeCalls.length = 0;
  const panel = mock.openPanelPort();
  const { guard, views } = makeGuard("task-no-tab-1");
  const pending = mod.confirmUnverifiedNetwork(
    0,
    { url: "https://internal.example/api", origin: "https://internal.example", host: "internal.example", method: "GET", path: "/api" },
    guard,
    "conv-a",
  );

  for (let i = 0; i < 20 && !views.length; i++) await new Promise(r => setTimeout(r, 5));
  assert.ok(views.length >= 1, "应向侧栏发送审批视图");
  assert.equal(mock.executeCalls.length, 0, "无标签页不应调用 executeScript");
  panel.answer(views[0]!.id, "send");
  await pending;
  panel.close();
});

test("受限页 executeScript 注入失败时降级为纯侧栏审批而不拒发", async () => {
  mock.executeCalls.length = 0;
  mock.setExecuteImpl(async () => { throw new Error("Cannot access a chrome:// URL"); });
  const panel = mock.openPanelPort();
  const { guard, views } = makeGuard("task-restricted-1");
  const pending = mod.confirmUnverifiedNetwork(
    7,
    { url: "https://api.example/v1", origin: "https://api.example", host: "api.example", method: "POST", path: "/v1" },
    guard,
    "conv-b",
  );

  for (let i = 0; i < 20 && !views.length; i++) await new Promise(r => setTimeout(r, 5));
  assert.ok(views.length >= 1, "受限页注入失败仍应展示侧栏审批卡");
  panel.answer(views[0]!.id, "send");
  await pending;
  panel.close();
});

test("不同任务的无页确认互不阻塞，同一任务的无页确认互斥", async () => {
  mock.executeCalls.length = 0;
  const panel = mock.openPanelPort();
  const first = makeGuard("task-par-a");
  const second = makeGuard("task-par-b");
  const reqA = mod.confirmUnverifiedNetwork(
    0,
    { url: "https://a.example/x", origin: "https://a.example", host: "a.example", method: "GET", path: "/x" },
    first.guard,
    "conv-par-a",
  );
  const reqB = mod.confirmUnverifiedNetwork(
    0,
    { url: "https://b.example/y", origin: "https://b.example", host: "b.example", method: "GET", path: "/y" },
    second.guard,
    "conv-par-b",
  );

  for (let i = 0; i < 20 && (!first.views.length || !second.views.length); i++) await new Promise(r => setTimeout(r, 5));
  assert.ok(first.views.length >= 1 && second.views.length >= 1, "两个不同任务应能同时等待侧栏审批");

  await assert.rejects(
    mod.confirmUnverifiedNetwork(
      0,
      { url: "https://a.example/z", origin: "https://a.example", host: "a.example", method: "GET", path: "/z" },
      first.guard,
      "conv-par-a",
    ),
    (err: unknown) => (err as { heldReason?: string })?.heldReason === "busy",
  );

  panel.answer(first.views[0]!.id, "send");
  panel.answer(second.views[0]!.id, "send");
  await Promise.all([reqA, reqB]);
  panel.close();
});

test("同意删除后，只有紧接着的下一次点击才免问；别的删除、别的任务照样要问", async () => {
  mock.setExecuteImpl(async () => { throw new Error("Cannot access a chrome:// URL"); });
  const panel = mock.openPanelPort();
  const { guard, views } = makeGuard("task-delete");
  const button = { kind: "delete" as const, label: "删除", dialog: false };
  const inDialog = { ...button, dialog: true };
  let binding = "row-1";
  const details = async () => ({ binding, content: "旧照片.zip" });
  const ask = async (commit: typeof button, follows: string | false) => {
    const seen = views.length, pending = mod.confirmCommit(9, commit, follows, guard, details);
    for (let i = 0; i < 20 && views.length === seen; i++) await new Promise(r => setTimeout(r, 5));
    const asked = views.length > seen;
    if (asked) panel.answer(views.at(-1)!.id, "send");
    assert.equal(await pending, true);
    return asked;
  };

  assert.equal(await ask(button, await mod.takeDeleteAgreement(9, guard)), true, "第一次删除要问");
  assert.equal(await ask(inDialog, await mod.takeDeleteAgreement(9, guard)), true, "没有出现后续弹窗时，旧同意不能用于另一个删除");
  await ask(button, false);
  await mod.rememberDeleteDialog(9,guard,"row-1");
  binding="row-2";
  assert.equal(await ask(inDialog, await mod.takeDeleteAgreement(9, guard)), true, "换了删除目标必须重新确认");
  await ask(button,false);
  await mod.rememberDeleteDialog(9,guard,binding);
  assert.equal(await ask(inDialog, await mod.takeDeleteAgreement(9, guard)), false, "网页自己的二次确认不再问");
  assert.equal(await ask(inDialog, await mod.takeDeleteAgreement(9, guard)), true, "那次同意已经用掉，下一个弹窗要问");

  await ask(button, false);
  await mod.rememberDeleteDialog(9,guard,binding);
  assert.equal(await mod.takeDeleteAgreement(9, makeGuard("task-other").guard), false, "别的任务用不了");
  assert.equal(await mod.takeDeleteAgreement(9, guard), false, "中间点过别处就作废");
  panel.close();
});

test("没人应答的确认，这一轮换什么办法都不再弹，也不说成用户拒绝；下一轮照常问", async t => {
  mock.setExecuteImpl(async () => { throw new Error("Cannot access a chrome:// URL"); });
  const reasonOf = (work: Promise<unknown>) => work.then(() => "sent", (error: Error & { heldReason?: string }) => `${error.heldReason}：${error.message}`);
  const flush = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)); };
  const { guard, views, cancel } = makeGuard("task-away");
  t.after(cancel);
  const send = () => reasonOf(mod.confirmSend(11, "发送", guard, async () => "会议改到 B203"));
  const submit = () => reasonOf(mod.confirmCommit(11, { kind: "submit", label: "提交预订", dialog: false }, false, guard, async () => ({ content: "4 人" })));

  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const ask of [send, submit]) {
    const first = ask(), shown = views.length;
    await flush();
    assert.ok(views.length > shown, "第一次要问");
    t.mock.timers.tick(121_000);
    assert.match(await first, /timeout：用户 2 分钟内没有确认/);

    const asked = views.length, second = ask();
    await flush();
    assert.equal(views.length, asked, "不再弹第二次");
    const again = await second;
    assert.match(again, /timeout：用户 2 分钟内没有确认/);
    assert.doesNotMatch(again, /拒绝|选了/);
  }
  t.mock.timers.reset();

  const next = makeGuard("task-away-2"), panel = mock.openPanelPort();
  const pending = reasonOf(mod.confirmSend(11, "发送", next.guard, async () => "会议改到 B203"));
  for (let i = 0; i < 20 && !next.views.length; i++) await new Promise(r => setTimeout(r, 5));
  panel.answer(next.views[0]!.id, "send");
  assert.equal(await pending, "sent");
  panel.close();
});

test("跨站填写同意只对指定内容有效，拒绝后不写入，不授予提交权限", async()=>{
  mock.setExecuteImpl(async()=>{throw Error("no page overlay")});
  const panel=mock.openPanelPort();
  const {guard,views}=makeGuard("copy-test");
  let binding="before";
  const confirm = ()=>mod.confirmPageTransfer(9,guard,async()=>({binding,host:"target.example",recipient:"source.example",label:"备注",content:"20 个字符"}));
  const pending=confirm();
  for(let i=0;i<20&&!views.length;i++)await new Promise(r=>setTimeout(r,5));
  assert.equal(views[0]!.kind,"fill");
  binding="after";
  panel.answer(views[0]!.id,"send");
  await assert.rejects(pending,/变化/);
  const seen=views.length;
  const rejected=confirm();
  for(let i=0;i<20&&views.length===seen;i++)await new Promise(r=>setTimeout(r,5));
  panel.answer(views.at(-1)!.id,"decline");
  await assert.rejects(rejected,/填写/);
  panel.close();
});

test("跨站填写在询问前已不能核对时，说明未填写，不展示发送提示",async()=>{
  const {guard,views}=makeGuard("copy-early");
  let count=0;
  await assert.rejects(mod.confirmPageTransfer(10,guard,async()=>({binding:String(++count),label:"城市"})),/未填写/);
  assert.deepEqual(views,[]);
});
