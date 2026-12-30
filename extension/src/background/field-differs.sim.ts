import assert from "node:assert/strict";
import { test } from "node:test";
import { h, installFakePage, type FakeElement } from "../testing/fake-page.js";

const quiet = { addListener() {}, removeListener() {} };
Object.assign(globalThis, {
  __name: (value: unknown) => value,
  location: { href: "https://example.test/order" },
  chrome: {
    runtime: { id: "ext-test-id", onMessage: quiet, onConnect: quiet },
    tabs: { onUpdated: quiet, onRemoved: quiet, get: async () => ({ id: 7, url: "https://example.test/order" }) },
    debugger: {
      attach: async () => {}, detach: async () => {}, onEvent: quiet, onDetach: quiet,
      sendCommand: async (_target: unknown, method: string, params?: { expression?: string }) => {
        if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "main" } } };
        if (method === "Page.createIsolatedWorld") return { executionContextId: 1 };
        if (method === "Runtime.evaluate") return { result: { value: (0, eval)(params!.expression!) } };
        return {};
      },
    },
    scripting: {
      executeScript: async ({ func, args = [] }: { func?: (...args: unknown[]) => unknown; args?: unknown[] }) =>
        [{ documentId: "doc-1", result: func ? await func(...args) : undefined }],
    },
  },
});

const undo = await import("./fill-undo.js");

function textField(id: string, label: string, value = "") {
  const field = h("input", { id, type: "text", "aria-label": label });
  return Object.assign(field, { type: "text", value, labels: [], dispatchEvent: () => true });
}

function checkbox(id: string, label: string) {
  const field = h("input", { id, type: "checkbox", "aria-label": label });
  return Object.assign(field, { type: "checkbox", value: "on", checked: false, labels: [], dispatchEvent: () => true });
}

function page(...fields: FakeElement[]) {
  installFakePage(h("body", {}, ...fields));
  Object.assign(globalThis.window, { __sideagent: { dom: { resolve: (target: string) => fields.find(field => "#" + field.id === target) ?? null, readField: () => null } } });
}

const where = (field: FakeElement) => ({ target: "#" + field.id });

async function fill(session: string, field: FakeElement, value: string) {
  const write = await undo.beforeWrite(session, 7, where(field), true, { value });
  Object.assign(field, { value });
  await write.done();
}

async function click(session: string, field: FakeElement) {
  const write = await undo.beforeWrite(session, 7, where(field));
  if ((field as unknown as { type: string }).type === "checkbox") Object.assign(field, { checked: !(field as unknown as { checked: boolean }).checked });
  await write.done();
}

const refusal = async (work: Promise<unknown>) => work.then(() => "", (error: Error) => error.message);

test("和助手写的不一样：第一次拒写并说明现值，同一个现值再写一次放行，现值又变了再拒一次", async () => {
  const tel = textField("tel", "Telephone");
  page(tel);
  await fill("a::main", tel, "13800000000");
  Object.assign(tel, { value: "13911112222" });

  const first = await refusal(fill("a::main", tel, "13800000000"));
  assert.match(first, /Telephone/);
  assert.match(first, /13911112222/);
  assert.match(first, /被改过/);
  assert.match(first, /再写一次/);
  assert.doesNotMatch(first, /你|用户改|用户后来/, "不断言是谁改的");
  assert.equal((tel as unknown as { value: string }).value, "13911112222");

  Object.assign(tel, { value: "13700000000" });
  assert.match(await refusal(fill("a::main", tel, "13800000000")), /13700000000/);
  await fill("a::main", tel, "13800000000");
  assert.equal((tel as unknown as { value: string }).value, "13800000000");

  Object.assign(tel, { value: "13700000000" });
  assert.match(await refusal(fill("a::main", tel, "13800000000")), /13700000000/, "写过之后又被改成同一个值，仍先说一次");
});

test("看过记录、撤过历史都不改变规则；不知道要写成什么的写入也只拒一次", async () => {
  const note = textField("note", "Note");
  page(note);
  await fill("b::main", note, "加急");
  Object.assign(note, { value: "不加急" });
  await undo.writtenFields("b");
  const typing = () => undo.beforeWrite("b::main", 7, where(note), true);
  assert.match(await refusal(typing()), /不加急/);
  await typing();
});

test("勾选框：点击同样先拒一次", async () => {
  const news = checkbox("news", "订阅邮件");
  page(news);
  await click("c::main", news);
  Object.assign(news, { checked: false });
  assert.match(await refusal(click("c::main", news)), /订阅邮件[^]*未勾选/);
  assert.equal((news as unknown as { checked: boolean }).checked, false);
  await click("c::main", news);
  assert.equal((news as unknown as { checked: boolean }).checked, true);
});

test("子代理各自先看到一次，别人看过的不算", async () => {
  const tel = textField("tel", "Telephone");
  page(tel);
  await fill("d::main", tel, "13800000000");
  Object.assign(tel, { value: "13911112222" });
  assert.match(await refusal(fill("d::worker-1", tel, "13800000000")), /被改过/);
  assert.match(await refusal(fill("d::main", tel, "13800000000")), /被改过/);
});

test("只是点到一个栏，不会把别人填的值认成助手写的", async () => {
  const tel = textField("tel", "Telephone");
  page(tel);
  await fill("e::main", tel, "13800000000");
  Object.assign(tel, { value: "13911112222" });
  await click("e::main", tel);
  assert.deepEqual((await undo.writtenFields("e")).map(item => item.state), ["changed"]);
  assert.match(await refusal(fill("e::main", tel, "13800000000")), /13911112222/);
});

test("敏感栏：换了一轮之后，看过拒绝再写进去的值同样记作助手写的", async () => {
  const pin = textField("pin", "Passcode");
  page(pin);
  Object.assign(globalThis.window, { __sideagent: { dom: { resolve: () => pin, readField: () => ({ sensitive: true }) } } });
  await fill("h::main", pin, "1111");
  undo.resetFillUndo("h");
  await fill("h::main", pin, "1500");
  await fill("h::main", pin, "1600");
  undo.resetFillUndo("h");
  Object.assign(pin, { value: "2222" });
  const message = await refusal(fill("h::main", pin, "3333"));
  assert.match(message, /内容不外传/);
  assert.doesNotMatch(message, /2222/);
  await fill("h::main", pin, "3333");
  await fill("h::main", pin, "4444");
});

test("写成现值不算改；页面把原本空的框清空了不拦", async () => {
  const tag = textField("tag", "标签"), tel = textField("tel", "Telephone");
  page(tag, tel);
  await fill("f::main", tag, "绿色");
  Object.assign(tag, { value: "" });
  await fill("f::main", tag, "蓝色");
  await fill("f::main", tel, "13800000000");
  Object.assign(tel, { value: "13911112222" });
  await fill("f::main", tel, "13911112222");
});

test("撤回后：原本空的栏和勾选框都是被撤回改掉的，各先说一次", async () => {
  const tel = textField("tel", "Telephone"), news = checkbox("news", "订阅邮件");
  page(tel, news);
  await fill("g::main", tel, "13800000000");
  await click("g::main", news);
  Object.assign(news, { click: () => Object.assign(news, { checked: !(news as unknown as { checked: boolean }).checked }) });
  await undo.restoreFills("g");
  assert.match(await refusal(fill("g::main", tel, "13800000000")), /Telephone/);
  await fill("g::main", tel, "13800000000");
  assert.match(await refusal(click("g::main", news)), /订阅邮件/);
  await click("g::main", news);
});
