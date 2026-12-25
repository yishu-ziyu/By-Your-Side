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
