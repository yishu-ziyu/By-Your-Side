import assert from "node:assert/strict";
import { test } from "node:test";
import { h, installFakePage, type FakeElement } from "../../testing/fake-page.js";

type View = { scale: number; left: number; top: number; width: number; height: number; pageX: number; pageY: number };
type Mouse = { type: string; x: number; y: number };
const UNZOOMED: View = { scale: 1, left: 0, top: 0, width: 900, height: 700, pageX: 0, pageY: 0 };
const ZOOMED: View = { scale: 2, left: 150, top: 100, width: 450, height: 350, pageX: 0, pageY: 0 };

let view = UNZOOMED;
let landed: Array<{ type: string; on: string }> = [];
let sent: Mouse[] = [];
let frameAsked: number[] = [];
let onMouse: (event: Mouse) => void = () => {};
let onMetrics: () => void = () => {};

const quiet = { addListener() {}, removeListener() {} };
const store = { get: async () => ({}), set: async () => {}, remove: async () => {} };
const tab = { id: 7, url: "https://example.test/order", windowId: 1 };

// WHY: 这里照抄在 Chrome 158 双指放大的网页上量到的规律：鼠标事件和 getBoxModel 按放大后看得到的画面算坐标，差的只有偏移、没有倍数；getNodeForLocation 和网页脚本按整个视口算。
function cdp(method: string, params: Record<string, unknown> = {}): unknown {
  if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "main", loaderId: "l" } } };
  if (method === "Page.createIsolatedWorld") return { executionContextId: params.frameId === "child" ? 2 : 1 };
  if (method === "Page.getLayoutMetrics") {
    const now = { cssVisualViewport: { offsetX: view.left, offsetY: view.top, clientWidth: view.width, clientHeight: view.height, scale: view.scale }, cssLayoutViewport: { pageX: view.pageX, pageY: view.pageY } };
    onMetrics();
    return now;
  }
  if (method === "Input.dispatchMouseEvent") {
    const event = params as Mouse;
    sent.push({ type: event.type, x: event.x, y: event.y });
    landed.push({ type: event.type, on: document.elementFromPoint(event.x + view.left, event.y + view.top)?.id ?? "" });
    onMouse(event);
    return {};
  }
  if (method === "DOM.getNodeForLocation") return { backendNodeId: 31, frameId: "child" };
  if (method === "DOM.describeNode") return { node: { nodeName: "BUTTON" } };
  if (method === "DOM.getFrameOwner") return { backendNodeId: 30 };
  if (method === "DOM.getBoxModel") {
    const [left, top, right, bottom] = [300 - view.left, 300 - view.top, 700 - view.left, 600 - view.top];
    return { model: { content: [left, top, right, top, right, bottom, left, bottom] } };
  }
  if (method === "DOM.resolveNode") return { object: { objectId: "o" } };
  if (method === "Runtime.callFunctionOn") {
    frameAsked = (params.arguments as Array<{ value: number }>).map(item => item.value);
    return { result: { value: { matched: true, plate: "下一步", buttons: ["下一步"] } } };
  }
  if (method === "Runtime.evaluate" && params.contextId === 2) return { result: { value: { width: 400, height: 300 } } };
  if (method === "Runtime.evaluate") { try { return { result: { value: (0, eval)(params.expression as string) } }; } catch { return { result: {} }; } }
  return {};
}

Object.assign(globalThis, {
  __name: (value: unknown) => value,
  location: { href: tab.url },
  chrome: {
    runtime: { id: "ext-test-id", onMessage: quiet, onConnect: quiet, sendMessage: async () => {}, getURL: (path: string) => path },
    windows: { getLastFocused: async () => ({ id: 1 }), onRemoved: quiet, onFocusChanged: quiet, get: async () => ({ id: 1 }) },
    storage: { session: store, local: store, onChanged: quiet },
    tabGroups: { onRemoved: quiet, onUpdated: quiet },
    tabs: { onUpdated: quiet, onRemoved: quiet, onActivated: quiet, onCreated: quiet, onReplaced: quiet, get: async () => tab, query: async () => [], sendMessage: async () => {} },
    webNavigation: { onCommitted: quiet, onBeforeNavigate: quiet, onHistoryStateUpdated: quiet, onCompleted: quiet, getFrame: async () => ({ documentId: "doc-1" }), getAllFrames: async () => [] },
    debugger: { attach: async () => {}, detach: async () => {}, onEvent: quiet, onDetach: quiet, getTargets: async () => [], sendCommand: async (_: unknown, method: string, params?: Record<string, unknown>) => cdp(method, params) },
    scripting: { executeScript: async ({ func, args = [] }: { func?: (...args: unknown[]) => unknown; args?: unknown[] }) => [{ documentId: "doc-1", result: func ? await func(...args) : undefined }] },
  },
});

const input = await import("./input.js");
const { typeIntoField } = await import("./fill-typing.js");

// WHY: 「下一步」在 (200,150)；放大后画面往右下挪了 (150,100)，原坐标直接按下去就是 (350,250) 的「立即支付」。
function openPage(at: View, ...more: FakeElement[]) {
  view = at; landed = []; sent = []; frameAsked = []; onMouse = () => {}; onMetrics = () => {};
  installFakePage(h("body", { id: "body", rect: [0, 0, 900, 700] },
    h("button", { id: "next", rect: [180, 140, 40, 20] }, "下一步"), h("button", { id: "pay", rect: [330, 240, 40, 20] }, "立即支付"), ...more));
  const rectOf = (target: string) => (document.querySelector(target) as Element).getBoundingClientRect();
  const same = (_target: string, x: number, y: number) => { if (document.elementFromPoint(x, y)?.id !== "next") throw new Error("目标被其他元素覆盖"); return { hit: true }; };
  const dom: Record<string, (...args: never[]) => unknown> = { resolve: (target: string) => document.querySelector(target), rectOf, confirmForClick: rectOf, hitTestAt: same, rememberPoint: () => ({}), confirmPoint: () => ({}), readField: () => null };
  const domEnvelope = (name: string, args: never[]) => { try { return { ok: true, value: dom[name]!(...args) }; } catch (error) { return { ok: false, error: (error as Error).message }; } };
  Object.assign(globalThis.window, { __sideagent: { dom, domEnvelope } });
}

// WHY: 这时鼠标已移到目标上、正做按下前最后一次核对时，画面变成 next。
function changeWhileChecking(next: View) { onMetrics = () => { if (landed.length === 1) view = next; }; }

const pressed = () => landed.filter(event => event.type !== "mouseMoved");
const NEXT = [{ type: "mousePressed", on: "next" }, { type: "mouseReleased", on: "next" }];
const WAYS = { "截图坐标": { point: [200, 150] as [number, number] }, "网页元素": { target: "#next" } };

for (const [way, params] of Object.entries(WAYS)) {
  test(`双指放大并挪动后按${way}点「下一步」：按在「下一步」上，不按到「立即支付」`, async () => {
    openPage(ZOOMED);
    await input.click({ ...params, tabId: 7 }, "a::main");
    assert.deepEqual(pressed(), NEXT);
    assert.deepEqual(landed[0], { type: "mouseMoved", on: "next" });
  });

  test(`没放大时按${way}点：发出去的坐标和原来一样`, async () => {
    openPage(UNZOOMED);
    await input.click({ ...params, tabId: 7 }, "a::main");
    assert.deepEqual(sent, [{ type: "mouseMoved", x: 200, y: 150 }, { type: "mousePressed", x: 200, y: 150 }, { type: "mouseReleased", x: 200, y: 150 }]);
  });
}

test("移到目标上也按放大后的画面换算", async () => {
  openPage(ZOOMED);
  const guard = <K extends "read" | "write">(kind: K) => Object.assign(async () => {}, { kind, noteEffect: () => {} });
  await input.hover({ target: "#next", tabId: 7 }, "a::main", { read: guard("read"), write: guard("write") }, "call");
  assert.deepEqual(landed, [{ type: "mouseMoved", on: "next" }]);
});

test("核对之后、按下之前网页又被放大或挪动：不按，并说没有执行", async () => {
  for (const [from, to] of [[ZOOMED, { ...ZOOMED, left: 260 }], [UNZOOMED, ZOOMED], [ZOOMED, { ...ZOOMED, pageY: 40 }]] as const) {
    openPage(from);
    changeWhileChecking(to);
    await assert.rejects(input.click({ point: [200, 150], tabId: 7 }, "a::main"), (error: Error & { executionFact?: string }) => /缩放或挪动/.test(error.message) && error.executionFact === "not_executed");
    assert.deepEqual(pressed(), []);
  }
});

test("没放大的网页自己滚动：和原来一样照点，不因此拒绝", async () => {
  openPage(UNZOOMED);
  changeWhileChecking({ ...UNZOOMED, pageY: 40 });
  await input.click({ point: [200, 150], tabId: 7 }, "a::main");
  assert.deepEqual(pressed(), NEXT);
});

test("按下后画面才挪动：松开仍落在同一个目标上", async () => {
  openPage(ZOOMED);
  onMouse = event => { if (event.type === "mousePressed") view = { ...ZOOMED, left: 20, top: 10 }; };
  await input.click({ target: "#next", tabId: 7 }, "a::main");
  assert.deepEqual(pressed(), NEXT);
});

test("双击中途画面挪动：第二下不按，也不说成没执行过", async () => {
  openPage(ZOOMED);
  onMouse = event => { if (event.type === "mouseReleased") view = { ...ZOOMED, left: 20 }; };
  await assert.rejects(input.doubleClick({ point: [200, 150], tabId: 7 }, "a::main"), (error: Error & { executionFact?: string }) => error.executionFact === "unknown");
  assert.deepEqual(pressed(), NEXT);
});

test("放大后点内嵌网页里的按钮：核对的就是要按的那一处", async () => {
  openPage(ZOOMED, h("iframe", { id: "frame", rect: [300, 300, 400, 300] }));
  await input.click({ point: [450, 360], tabId: 7 }, "a::main");
  assert.deepEqual(frameAsked, [150, 60]);
  assert.deepEqual(pressed(), NEXT.map(event => ({ ...event, on: "frame" })));

  openPage(ZOOMED, h("iframe", { id: "frame", rect: [300, 300, 400, 300] }));
  await assert.rejects(input.click({ point: [650, 360], tabId: 7 }, "a::main"), (error: Error & { executionFact?: string }) => /画面外/.test(error.message) && error.executionFact === "not_executed");
  assert.deepEqual(pressed(), []);
});

test("填写没写进去、改为先点输入框时，点的是输入框", async () => {
  openPage(ZOOMED, h("input", { id: "field", rect: [180, 180, 40, 20] }));
  let tries = 0;
  const run = (async (fn: (target: string) => unknown) => {
    if (fn.name === "prepareInPage") { tries += 1; return { beforeLen: 0, beforeHash: 1 }; }
    if (fn.name === "gradeInPage") return tries > 1 ? "exact" : "unchanged";
    return fn.call(null, "#field");
  }) as unknown as Parameters<typeof typeIntoField>[1];
  Object.assign(globalThis.window, { top: globalThis.window });
  assert.deepEqual(await typeIntoField(7, run, "x"), { grade: "exact" });
  assert.deepEqual(pressed(), [{ type: "mousePressed", on: "field" }, { type: "mouseReleased", on: "field" }]);

  openPage(ZOOMED, h("input", { id: "field", rect: [180, 180, 40, 20] }));
  tries = 0;
  onMetrics = () => { view = { ...ZOOMED, left: 260 }; };
  assert.deepEqual(await typeIntoField(7, run, "x"), { grade: "unchanged", fallback: { beforeLen: 0, beforeHash: 1 } });
  assert.deepEqual(pressed(), []);
});
