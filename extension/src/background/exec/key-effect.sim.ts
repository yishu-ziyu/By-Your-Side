import assert from "node:assert/strict";
import { test } from "node:test";
import { SEND_CONFIRM_PANEL_PORT } from "../../relay.js";
import { OVERLAY_ATTR } from "../../shared/overlay.js";
import { h, installFakePage, type FakeElement } from "../../testing/fake-page.js";

type Page = { body: FakeElement; active: FakeElement };
const world = globalThis as Record<string, any>;
const quiet = { addListener() {}, removeListener() {} };
const byTag = (tag: string) => class { static [Symbol.hasInstance](el: { tagName?: string }) { return el?.tagName === tag; } };
let outer: Page, inner: Page | undefined, unreadable = false;
let keys: string[] = [];
const panelOpened: Array<(port: unknown) => void> = [];
let staleContext = 0;

function dress(el: any): void {
  if (/^(BUTTON|INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) {
    el.type ??= el.getAttribute("type") ?? (el.tagName === "BUTTON" ? "submit" : "text");
    el.value ??= el.getAttribute("value") ?? "";
    Object.defineProperty(el, "form", { get: () => el.closest("form"), configurable: true });
  }
  if (el.tagName === "FORM") Object.defineProperty(el, "elements", { get: () => el.querySelectorAll("button,input,textarea,select"), configurable: true });
  Object.defineProperty(el, "ownerDocument", { get: () => document, configurable: true });
  el.focus = () => {};
  el.hasAttribute = (name: string) => el.getAttribute(name) !== null;
  el.children.forEach(dress);
}

// WHY: the page code itself runs here, on a page that is put in place for each call; canned answers would pass whatever that code did.
function onPage(page: Page, run: () => unknown): unknown {
  dress(page.body);
  installFakePage(page.body, { active: page.active });
  Object.assign(world, { HTMLInputElement: byTag("INPUT"), HTMLFormElement: byTag("FORM"), HTMLTextAreaElement: byTag("TEXTAREA"), __name: (fn: unknown) => fn });
  return run();
}

world.chrome = {
  runtime: { id: "ext-test-id", getURL: (path: string) => path, onConnect: { addListener: (listener: (port: unknown) => void) => { panelOpened.push(listener); }, removeListener() {} }, onMessage: quiet },
  tabs: { get: async (id: number) => ({ id, url: "https://form.example/", windowId: 1, active: true }), query: async () => [], update: async () => ({}), onRemoved: quiet, onUpdated: quiet, onActivated: quiet },
  windows: { get: async () => ({ id: 1, focused: true }), update: async () => ({}), onFocusChanged: quiet },
  storage: { local: { get: async () => ({}), set: async () => {} }, session: { get: async () => ({}), set: async () => {} }, onChanged: quiet },
  scripting: { executeScript: async ({ func }: { func?: { name: string } }) => { if (func?.name === "showSendConfirm") throw new Error("网页上不画提示"); return [{ documentId: "d", result: null }]; } },
  debugger: {
    attach: async () => {}, detach: async () => {}, getTargets: async () => [], onEvent: quiet, onDetach: quiet,
    sendCommand: async (_: unknown, method: string, params: { expression?: string; key?: string; type?: string; frameId?: string; contextId?: number }) => {
      const code = params.expression ?? "";
      if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "main" } } };
      if (method === "Page.createIsolatedWorld") return { executionContextId: params.frameId === "main" ? 1 : 2 };
      if (method === "DOM.describeNode") return { node: { nodeName: "IFRAME", frameId: "embedded" } };
      if (method === "Input.dispatchKeyEvent" && params.type !== "keyUp") keys.push(params.key ?? "");
      if (method !== "Runtime.evaluate" || params.contextId === undefined) return { result: { value: null } };
      const page = params.contextId === 2 ? inner! : outer;
      if (staleContext > 0) { staleContext -= 1; throw new Error("Cannot find context with specified id"); }
      if (code.startsWith("(() => { let el = document.activeElement")) return { result: page.active.tagName === "IFRAME" ? { objectId: "frame" } : {} };
      if (unreadable) return { exceptionDetails: {} };
      if (code.includes("InPage")) return { result: { value: onPage(page, () => (0, eval)(code)) } };
      if (code.includes("__sideagentEnterTarget =")) { onPage(page, () => { world.__sideagentEnterTarget = page.active; }); return { result: { value: true } }; }
      return { result: { value: true } };
    },
  },
};

const { pressKeyGuarded } = await import("./input.js");
let turn = 0;
let answer: (message: unknown) => void = () => {};
for (const listener of panelOpened) listener({ name: SEND_CONFIRM_PANEL_PORT, sender: { id: "ext-test-id", url: "chrome-extension://ext-test-id/sidepanel.html" }, onDisconnect: quiet, onMessage: { addListener: (listener: typeof answer) => { answer = listener; } }, postMessage() {}, disconnect() {} });

async function press(key: string, page: Page, embedded?: Page, agree?: () => void): Promise<{ pressed: boolean; asked: string | null; content?: string; why: string }> {
  [outer, inner, keys] = [page, embedded, []];
  let asked: string | null = null, content: string | undefined, stop = false, why = "";
  const guard = { inProgram: false, task: `t${turn += 1}`, cancelled: () => stop, waiting: (on: boolean, _: unknown, view?: { id: string; label: string; content?: string }) => {
    if (!on) return;
    [asked, content] = [view?.label ?? "", view?.content];
    if (!agree) { stop = true; return; }
    agree();
    setTimeout(() => answer({ id: view?.id, choice: "send" }), 0);
  } };
  await pressKeyGuarded({ key, tabId: 1 }, "lead", guard as never).catch((error: Error) => { why = error.message; });
  return { pressed: keys.length > 0, asked, content, why };
}

const box = (value = "周五开会", rect: [number, number, number, number] = [0, 0, 200, 20]) => h("textarea", { value, rect });
const at = (active: FakeElement, ...parts: FakeElement[]): Page => ({ body: h("body", {}, h("main", {}, ...parts)), active });
const both = async (key: string, build: () => Page) => {
  const frame = h("iframe");
  return [await press(key, build()), await press(key, at(frame, frame), build())];
};

test("焦点在发送按钮上，回车和空格都先问用户，外层和内嵌页面一样", async () => {
  for (const inForm of [true, false]) for (const key of ["Enter", "Space"]) {
    for (const got of await both(key, () => { const send = h("button", { rect: [0, 40, 60, 20] }, "发送"); return at(send, h(inForm ? "form" : "div", {}, box(), send)); })) {
      assert.deepEqual([got.pressed, got.asked], [false, "发送"], JSON.stringify({ inForm, key, got }));
    }
  }
});

test("焦点在菜单项上时，删除、付款不按，发送先问", async () => {
  for (const key of ["Enter", "Space"]) for (const [name, asked] of [["删除", null], ["立即支付", null], ["发送", "发送"]] as const) {
    for (const got of await both(key, () => { const item = h("div", { role: "menuitem", tabindex: "0" }, name); return at(item, box(), h("div", { role: "menu" }, item)); })) assert.deepEqual([got.pressed, got.asked], [false, asked], `${key} ${name} ${got.why}`);
  }
});

test("发送按钮旁边的取消、附件、候选人和搜索框照常按", async () => {
  const beside = (make: () => FakeElement) => () => { const own = make(); return at(own, h("div", {}, own, box(), h("button", { rect: [50, 0, 40, 20] }, "发送"))); };
  for (const make of [() => h("div", { role: "button", tabindex: "0" }, "取消"), () => h("a", { href: "/f" }, "附件"), () => h("li", { role: "option", tabindex: "0" }, "张三"), () => h("input", { type: "search", placeholder: "搜索联系人", value: "张三" }), () => h("input", { type: "checkbox", value: "on" })]) {
    for (const got of await both("Enter", beside(make))) assert.deepEqual([got.pressed, got.asked], [true, null], got.why);
  }
});

test("登录框里回车就是登录，不当成旁边的发送验证码", async () => {
  for (const got of await both("Enter", () => { const password = h("input", { type: "password", value: "x" }); return at(password, h("form", {}, h("input", { type: "text", value: "a" }), password, h("button", { type: "button" }, "发送验证码"), h("button", { type: "submit" }, "登录"))); })) assert.deepEqual([got.pressed, got.asked], [true, null], got.why);
});

test("没写草稿时按评论按钮只是打开评论，写了才算发送", async () => {
  for (const [draft, asked] of [["", null], ["说得好", "评论"]] as const) {
    for (const got of await both("Enter", () => { const reply = h("button", { rect: [0, 40, 60, 20] }, "评论"); return at(reply, h("div", {}, ...(draft ? [box(draft)] : []), reply)); })) assert.deepEqual([got.pressed, got.asked], [!asked, asked], got.why);
  }
});

test("整页都是正文的编辑器里回车是换段，消息框里回车先问，Shift+Enter 只是换行", async () => {
  const frame = h("iframe");
  const paper = h("body", { contenteditable: "true" }, "第一段");
  assert.equal((await press("Enter", at(frame, frame), { body: paper, active: paper })).pressed, true);
  const message = () => { const text = box(); return at(text, h("div", {}, text, h("button", { rect: [0, 40, 60, 20] }, "发送"))); };
  for (const got of await both("Enter", message)) assert.deepEqual([got.pressed, got.asked], [false, "发送"], got.why);
  for (const got of await both("Shift+Enter", message)) assert.deepEqual([got.pressed, got.asked], [true, null], got.why);
});

test("单行框会提交时不按，带 Shift 也一样；像卡号的内容不拿去确认", async () => {
  for (const key of ["Enter", "Shift+Enter"]) for (const got of await both(key, () => { const text = h("input", { type: "text", value: "x" }); return at(text, h("form", {}, text, h("button", {}, "提交"))); })) {
    assert.equal(got.pressed, false);
    assert.match(got.why, /「提交」：没有按/);
  }
  const single = (name: string, value: string) => () => { const text = h("input", { type: "text", name, value }); return at(text, h("form", {}, text, h("button", {}, "发送"))); };
  for (const got of await both("Enter", single("note", "周五开会"))) assert.deepEqual([got.asked, got.content], ["发送", "周五开会"], got.why);
  for (const got of await both("Enter", single("cardnumber", "4111111111111111"))) {
    assert.deepEqual([got.pressed, got.asked], [false, null]);
    assert.match(got.why, /无法核对发送内容/);
  }
});

test("焦点在助手自己的确认卡上不按；读不到会触发什么也不按；页面空白处照常按", async () => {
  const yes = h("button", {}, "好");
  assert.match((await press("Enter", at(yes, h("div", { [OVERLAY_ATTR]: "" }, yes)))).why, /只能由用户/);
  unreadable = true;
  try { for (const key of ["Enter", "Space"]) { const got = await press(key, at(box())); assert.equal(got.pressed, false); assert.match(got.why, /无法核对/); } } finally { unreadable = false; }
  const blank = h("body", {}, h("button", {}, "发送"));
  assert.equal((await press("Space", { body: blank, active: blank })).pressed, true);
});

test("用户同意后恰好按一次；等确认时草稿变了就不按", async () => {
  const draft = () => { const text = box(); return { text, page: at(text, h("div", {}, text, h("button", { rect: [0, 40, 60, 20] }, "发送"))) }; };
  for (const embedded of [false, true]) {
    const run = (page: Page, agree: () => void) => { const frame = h("iframe"); return embedded ? press("Enter", at(frame, frame), page, agree) : press("Enter", page, undefined, agree); };
    const kept = draft();
    const sent = await run(kept.page, () => {});
    assert.deepEqual([sent.pressed, sent.asked, sent.content, keys.length], [true, "发送", "周五开会", 1], sent.why);
    const changed = draft();
    const refused = await run(changed.page, () => { Object.assign(changed.text, { value: "改成周六" }); });
    assert.equal(refused.pressed, false);
    assert.match(refused.why, /发生变化/);
  }
});

test("评论旁边的内容核对不了就不按，不当成没写草稿", async () => {
  for (const key of ["Enter", "Space"]) for (const got of await both(key, () => { const reply = h("button", { rect: [0, 40, 60, 20] }, "评论"); return at(reply, h("form", {}, box("说得好"), h("input", { type: "text", name: "otp", value: "123456", rect: [0, 80, 60, 20] }), reply)); })) {
    assert.equal(got.pressed, false);
    assert.match(got.why, /无法核对/);
  }
});

test("页面刷新后留下的旧环境会重新建立，不会一直按不了", async () => {
  staleContext = 1;
  const plain = h("body", {}, h("p", {}, "正文"));
  assert.equal((await press("Enter", { body: plain, active: plain })).pressed, true);
});

test("名字里带搜索字样的消息框仍按发送处理", async () => {
  for (const got of await both("Enter", () => { const text = h("input", { type: "text", placeholder: "搜索或输入消息", value: "在吗" }); return at(text, h("form", {}, text, h("button", { type: "button" }, "发送"))); })) assert.deepEqual([got.pressed, got.asked], [false, "发送"], got.why);
});
