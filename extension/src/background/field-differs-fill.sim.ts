import assert from "node:assert/strict";
import { test } from "node:test";
import { h, installFakePage } from "../testing/fake-page.js";

const quiet = { addListener() {}, removeListener() {} };
type Field = ReturnType<typeof h> & { value: string };
let field: Field;
const tab = { id: 7, url: "https://example.test/order", windowId: 1 };
const store = { get: async () => ({}), set: async () => {}, remove: async () => {} };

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
    debugger: {
      attach: async () => {}, detach: async () => {}, onEvent: quiet, onDetach: quiet, getTargets: async () => [],
      sendCommand: async (_target: unknown, method: string, params?: { expression?: string; functionDeclaration?: string; arguments?: Array<{ value: unknown }> }) => {
        if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "main", loaderId: "l" } } };
        if (method === "Page.createIsolatedWorld") return { executionContextId: 1 };
        if (method === "Runtime.evaluate") { try { return { result: { value: (0, eval)(params!.expression!) } }; } catch { return { result: {} }; } }
        if (method === "DOM.resolveNode") return { object: { objectId: "o" } };
        if (method === "Runtime.callFunctionOn") return { result: { value: await (0, eval)(`(${params!.functionDeclaration})`).apply(field, (params!.arguments ?? []).map(item => item.value)) } };
        return {};
      },
    },
    scripting: { executeScript: async ({ func, args = [] }: { func?: (...args: unknown[]) => unknown; args?: unknown[] }) => [{ documentId: "doc-1", result: func ? await func(...args) : undefined }] },
  },
});

test("拒写带着页面上的现值；现值里有调试器字样也不能当成调试器故障改走另一条写法", async () => {
  const undo = await import("./fill-undo.js");
  const input = await import("./exec/input.js");
  const { addAxRefs } = await import("./axstate.js");
  const box = { left: 1, top: 1, width: 10, height: 10, x: 1, y: 1, right: 11, bottom: 11 };
  field = Object.assign(h("input", { id: "note", type: "text", "aria-label": "Note" }), {
    type: "text", value: "", labels: [], dispatchEvent: () => true, focus() {}, select() {}, scrollIntoView() {},
    ownerDocument: { defaultView: { getComputedStyle: () => ({ display: "block", visibility: "visible", opacity: "1" }), frameElement: null, parent: null } },
    getBoundingClientRect: () => box, getClientRects: () => [box],
  }) as unknown as Field;
  installFakePage(h("body", {}, field));
  Object.assign(globalThis.window, { __sideagent: { dom: { resolve: () => field, readField: () => null, rectOf: () => box } } });
  addAxRefs(7, [11]);
  const first = await undo.beforeWrite("a::main", 7, { backendNodeId: 11 }, true, { value: "x" });
  field.value = "x";
  await first.done();
  field.value = "open DevTools";

  await assert.rejects(input.fill({ target: "@11", value: "y", tabId: 7 }, "a::main"), /被改过/);
  assert.equal(field.value, "open DevTools");
});
