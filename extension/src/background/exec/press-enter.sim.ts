import assert from "node:assert/strict";
import { test } from "node:test";

const keys: string[] = [];
const quiet = { addListener() {}, removeListener() {} };
let button = "";

(globalThis as unknown as { chrome: unknown }).chrome = {
  runtime: { id: "ext-test-id", getURL: (path: string) => path, onConnect: quiet, onMessage: quiet },
  tabs: { get: async (id: number) => ({ id, url: "https://form.example/", windowId: 1 }), query: async () => [], onRemoved: quiet, onUpdated: quiet, onActivated: quiet },
  windows: { get: async () => ({ id: 1, focused: true }), onFocusChanged: quiet },
  storage: { local: { get: async () => ({}), set: async () => {} }, session: { get: async () => ({}), set: async () => {} }, onChanged: quiet },
  scripting: { executeScript: async ({ func }: { func?: { name: string } }) => [{ documentId: "d", result: func?.name === "readNamesInPage" ? { plate: "", buttons: button ? [button] : [] } : null }] },
  debugger: {
    attach: async () => {}, detach: async () => {}, getTargets: async () => [], onEvent: quiet, onDetach: quiet,
    sendCommand: async (_: unknown, method: string, params: { expression?: string; key?: string }) => {
      const code = params.expression ?? "";
      if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "main" } } };
      if (method === "Page.createIsolatedWorld") return { executionContextId: 1 };
      if (method === "Input.dispatchKeyEvent") keys.push(params.key ?? "");
      if (code.includes("function keyPayCandidatesInPage")) return { result: { value: { focused: true, frame: false, names: button ? [button] : [] } } };
      if (code.includes("function enterCommitButtonInPage")) return { result: { value: button ? { x: 1, y: 1 } : null } };
      if (code.includes("function buttonPlaceInPage")) return { result: { value: { submits: true, search: false, dialog: false, link: false } } };
      return { result: { value: null } };
    },
  },
};

const { pressKey, pressKeyGuarded } = await import("./input.js");
const asked: boolean[] = [];
const guard = { inProgram: false, task: "t", cancelled: () => false, waiting: (on: boolean) => { asked.push(on); } };
const press = (key: string, name: string) => { button = name; keys.length = asked.length = 0; return pressKeyGuarded({ key, tabId: 1 }, "lead", guard); };

test("a key that would submit, book or delete is not pressed, and nobody is asked: the button is the way to do it", async () => {
  for (const name of ["Submit", "提交", "立即报名", "删除"]) for (const key of ["Enter", "Space"]) {
    await assert.rejects(press(key, name), (error: Error & { executionFact?: string }) => error.message.includes(`「${name}」：没有按`) && error.executionFact === "not_executed");
    assert.deepEqual([keys, asked], [[], []]);
  }
});

test("Enter still goes through where it only logs in or searches", async () => {
  await press("Enter", "登录").catch(() => {});
  assert.ok(keys.includes("Enter"));
});

test("组合键按到一半被停下，之后在别的标签页照常能按键", async () => {
  button = "";
  let sent = 0;
  const stop = () => { if (sent) throw new Error("已停止"); };
  const guardOnce = Object.assign(async () => stop(), { kind: "write" as const, checkNow: stop, noteEffect: () => { sent += 1; } });
  await assert.rejects(pressKey({ key: "Shift+Tab", tabId: 1 }, "lead", guardOnce as never));
  assert.equal(sent, 1);
  keys.length = 0;
  await pressKey({ key: "Tab", tabId: 2 }, "lead").catch((error: Error) => assert.doesNotMatch(error.message, /先释放/));
  assert.ok(keys.includes("Tab"));
});

test("单行框中 Shift+Enter 同样核对支付操作", async () => {
  await assert.rejects(press("Shift+Enter", "立即支付"), /可能直接付款/);
  assert.deepEqual(keys, []);
});

test("确认摘要隐藏嵌套银行卡字段，不隐藏订单号", async () => {
  const {requestSummary} = await import("../send-confirm.js");
  const summary = requestSummary(JSON.stringify({order: {number: "ABC"}, card:{number:"test_card_number", cvc:"test_cvc"}}));
  assert.match(summary!, /ABC/);
  assert.doesNotMatch(summary!, /test_card_number|test_cvc/);
});

test("自动回车会检查表单外的关联按钮与引用的名称", async () => {
  const { submitProbeInPage } = await import("./fill-typing.js");
  class Input {
    type="text"; tagName="INPUT";
    getAttribute() { return null; }
    closest() { return null; }
    ownerDocument = {activeElement:this, getElementById: () => ({textContent:"立即支付"})};
    form = {querySelectorAll: () => [], elements: [{tagName:"BUTTON",textContent:"",getAttribute:(key:string) => key==="aria-labelledby"?"pay":null}]};
  }
  Object.assign(globalThis,{Element:Input});
  const result = submitProbeInPage.call(new Input(), null);
  assert.ok("labels" in result && result.labels.includes("立即支付"));
});

test("只切换助手工作页时，前台保持原页仍算成功", async () => {
  const { switchTab } = await import("./tabs.js");
  const selection = await switchTab({ tabId: 1 }, "lead");
  assert.equal(selection.verification?.verified, true);
});

test("操作后跳转不改变步骤原来的页面和栏名", async () => {
  const { rememberActionTarget, takeActionTarget } = await import("./input.js");
  await rememberActionTarget(1, "@17", "收件人", "call", "https://before.example/");
  assert.deepEqual(takeActionTarget("call"), {tabId:1,target:"@17",label:"收件人",url:"https://before.example/"});
});
