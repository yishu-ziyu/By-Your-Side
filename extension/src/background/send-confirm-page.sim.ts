import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { contents, h, installFakePage, type FakeElement } from "../testing/fake-page.js";
import type { SendConfirmView } from "../../../shared/protocol.js";

type Listener = (...args: never[]) => void;
const events: string[] = [];
const connectListeners: Array<(port: unknown) => void> = [];
let closePagePort: (() => void) | undefined;
let whenActivated: () => void = () => {};

(globalThis as unknown as { chrome: unknown }).chrome = {
  runtime: {
    id: "ext-test-id",
    onConnect: { addListener: (listener: (port: unknown) => void) => { connectListeners.push(listener); } },
    connect: ({ name }: { name: string }) => {
      const gone: Listener[] = [];
      closePagePort = () => { for (const listener of gone) listener(); };
      const quiet = { addListener() {} };
      queueMicrotask(() => { for (const listener of connectListeners) listener({ name, sender: { id: "ext-test-id", frameId: 0, tab: { id: 7 }, url: "https://chat.example/" }, onMessage: quiet, onDisconnect: quiet, postMessage() {}, disconnect: () => closePagePort?.() }); });
      return { onDisconnect: { addListener: (listener: Listener) => { gone.push(listener); } }, onMessage: quiet, postMessage() {} };
    },
  },
  tabs: {
    get: async () => ({ id: 7, url: "https://chat.example/", windowId: 1, active: false }),
    update: async () => { events.push("activate"); setTimeout(() => { whenActivated(); events.push("reflow"); }, 30); },
    onRemoved: { addListener() {}, removeListener() {} },
    onUpdated: { addListener() {}, removeListener() {} },
  },
  windows: { get: async () => ({ id: 1, focused: true }) },
  scripting: { executeScript: async ({ func, args = [] }: { func: (...args: unknown[]) => unknown; args?: unknown[] }) => [{ result: await func(...args) }] },
};

const { confirmSend, readRecipientInPage } = await import("./send-confirm.js");
const HINT = "按住 Alt 键，再按上箭头即可移动此分区。";
const srOnly = (text: string) => h("span", { rect: [0, 0, 1, 1], style: { position: "absolute", overflowX: "hidden", overflowY: "hidden", clip: "rect(0px, 0px, 0px, 0px)" } }, text);
const composer = () => h("div", { rect: [200, 600, 400, 40], contenteditable: "true" }, "你好");
const recipient = (target: FakeElement) => readRecipientInPage(null, null, 40, target as unknown as Element);

test("收件人不取折叠侧栏里看不见的标题，回到网页标题", () => {
  const box = composer();
  installFakePage(h("body", {}, h("div", { id: "app-shell-sidebar" }, h("h2", { rect: [0, 0, 0, 0] }, "项目", srOnly(HINT))), h("main", {}, box)), { title: "阿青" });
  assert.equal(recipient(box), "阿青");
});

test("网页标题不含对话对象时，仍取主内容区看得见的标题，并去掉只给读屏的字", () => {
  const box = composer();
  installFakePage(h("body", {}, h("nav", {}, h("h2", {}, "频道")), h("main", {}, contents(h("h1", {}, "设计组", srOnly(HINT))), box)), { title: "工作台" });
  assert.equal(recipient(box), "设计组（工作台）");
});

test("聊天记录里的小标题不当收件人", () => {
  const box = composer();
  installFakePage(h("body", {}, h("main", {}, h("article", {}, h("h2", {}, "第一步：安装")), box)), { title: "阿青" });
  assert.equal(recipient(box), "阿青");
});

test("输入框自己就在侧栏里时，侧栏的标题就是对话对象", () => {
  const box = composer();
  installFakePage(h("body", {}, h("main", {}, h("h1", {}, "文档")), h("aside", {}, h("h2", {}, "和小林的对话"), box)), { title: "工作台" });
  assert.match(recipient(box) ?? "", /小林/);
});

function guard() {
  let stopped = false;
  const views: SendConfirmView[] = [];
  return {
    views,
    stop: () => { stopped = true; },
    guard: { inProgram: false, task: undefined, cancelled: () => stopped, waiting: (_on: boolean, _guide: unknown, send?: SendConfirmView) => { if (send) views.push(send); } },
  };
}

const overlay = () => document.querySelectorAll('[data-sideagent-overlay="send-confirm"]') as unknown as FakeElement[];
const ringBox = () => {
  const css = overlay().find(node => !node.textContent)?.style.cssText ?? "";
  const px = (name: string) => Number(new RegExp("(?:^|;)" + name + ":(-?[\\d.]+)px").exec(css)?.[1] ?? NaN);
  return /display:none/.test(css) || !css ? null : { left: px("left"), top: px("top"), right: px("left") + px("width"), bottom: px("top") + px("height") };
};

async function duringConfirmation(t: TestContext, target: FakeElement, verify: () => void) {
  // WHY: 排版、帧回调和稳定时间共用一个时钟，机器卡顿不会让第一帧误报已经稳定。
  t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"] });
  t.mock.method(performance, "now", () => Date.now());
  t.mock.method(globalThis, "requestAnimationFrame", (run: FrameRequestCallback) => setTimeout(() => run(Date.now()), 16));
  const user = guard();
  const pending = confirmSend(7, "发送", user.guard, async () => {
    events.push("measure");
    const { left, top, width, height } = target.getBoundingClientRect();
    return { content: "你好", rect: { left, top, width, height } };
  });
  pending.catch(() => {});
  try {
    for (let i = 0; i < 300 && !user.views.length; i++) {
      await new Promise(done => setImmediate(done));
      t.mock.timers.tick(10);
    }
    assert.ok(user.views.length, "等待确认卡超时");
    verify();
  } finally {
    whenActivated = () => {};
    user.stop();
    t.mock.timers.tick(200);
    await assert.rejects(pending);
    closePagePort?.();
  }
}

test("先切前台、等版面变完，再量位置", async t => {
  events.length = 0;
  const send = h("button", { "aria-label": "发送", rect: [1100, 640, 36, 36] });
  const page = installFakePage(h("body", { rect: [0, 0, 1530, 700] }, send), { width: 1530 });
  whenActivated = () => { page.resize(900, 700); send.rect = [700, 640, 36, 36]; };
  await duringConfirmation(t, send, () => {
    assert.deepEqual(events.slice(0, 3), ["activate", "reflow", "measure"]);
    assert.ok(Math.abs(ringBox()!.left - 700) <= 9);
  });
});

test("目标比滚动区和窗口大：橙框只框看得见的部分", async t => {
  const editor = h("div", { rect: [200, 300, 736, 600], contenteditable: "true" }, "长文");
  installFakePage(h("body", { rect: [0, 0, 900, 700] }, h("div", { rect: [200, 420, 736, 200], style: { overflowX: "auto", overflowY: "auto" } }, contents(editor))));
  await duringConfirmation(t, editor, () => {
    const ring = ringBox()!;
    assert.ok(ring.left >= 191 && ring.top >= 411 && ring.right <= 900 && ring.bottom <= 629, JSON.stringify(ring));
  });
});

test("等确认时版面变了：橙框跟着走；目标没了就收起；结束后不留监听", async t => {
  const send = h("button", { "aria-label": "发送", rect: [700, 640, 36, 36] });
  const page = installFakePage(h("body", { rect: [0, 0, 900, 700] }, send));
  await duringConfirmation(t, send, () => {
    send.rect = [400, 500, 36, 36];
    page.fire("resize");
    assert.ok(Math.abs((ringBox()?.left ?? 0) - 400) <= 9);
    send.rect = [400, 300, 36, 36];
    page.fire("scroll");
    assert.ok(Math.abs((ringBox()?.top ?? 0) - 300) <= 9);
    send.remove();
    page.fire("scroll");
    assert.equal(ringBox(), null);
  });
  assert.equal(overlay().length, 0);
  assert.equal(page.listening(), 0);
});

test("点击结果单独恢复时仍能看出用户已确认发送", async () => {
  const {SEND_CONFIRM_PANEL_PORT} = await import("../relay.js");
  const {reportSendClick}=await import("./send-confirm.js");
  let reply!: (m:object)=>void;
  let disconnect!: ()=>void;
  for(const listen of connectListeners) listen({
    name:SEND_CONFIRM_PANEL_PORT, sender:{id:"ext-test-id",url:"chrome-extension://ext-test-id/sidepanel.html"},
    onMessage:{addListener(fn:typeof reply){reply=fn;}},onDisconnect:{addListener(fn:typeof disconnect){disconnect=fn;}},
    postMessage(){},disconnect(){},
  });
  const user=guard();
  const pending = confirmSend(0,"确认",user.guard,async()=>"draft");
  await new Promise(done=>setImmediate(done));
  assert.ok(user.views[0]?.id);
  reply({id:user.views[0].id,choice:"send"});
  assert.equal(await pending,true);
  await reportSendClick(user.guard, Promise.resolve({sendConfirmed:true}));
  disconnect();
  assert.equal(user.views.at(-1)?.clicked,"yes");
  assert.equal(user.views.at(-1)?.outcome,"send");
});
