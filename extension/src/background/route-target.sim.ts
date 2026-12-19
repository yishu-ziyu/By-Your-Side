import assert from "node:assert/strict";
import { test } from "node:test";

const cdpCalls: Array<{ method: string; params?: Record<string, unknown> }> = [];
const scriptCalls: unknown[] = [];
const debuggerEventListeners: Array<(s: { tabId?: number }, m: string, p?: unknown) => void> = [];

(globalThis as unknown as { chrome: unknown }).chrome = {
  runtime: { id: "ext-test-id" },
  debugger: {
    attach: async () => {},
    detach: async () => {},
    sendCommand: async (_target: { tabId: number }, method: string, params?: Record<string, unknown>) => {
      cdpCalls.push({ method, params });
      if (method === "Runtime.enable") {
        for (const fn of debuggerEventListeners) {
          fn({ tabId: 9 }, "Runtime.executionContextCreated", { context: { id: 33, auxData: { isDefault: false } } });
        }
        return {};
      }
      if (method === "Runtime.evaluate") {
        const expr = String(params?.expression ?? "");
        if (expr.includes("globalThis.chrome?.runtime?.id")) {
          return { result: { value: true } };
        }
        if (expr.includes("dom?.resolve")) {
          return { result: { objectId: "obj-btn-1" } };
        }
        return { result: { value: true } };
      }
      if (method === "DOM.describeNode") return { node: { backendNodeId: 55 } };
      if (method === "Runtime.releaseObject") return {};
      if (method === "Accessibility.getFullAXTree") {
        return {
          nodes: [
            { nodeId: "ax-1", backendDOMNodeId: 55, role: { value: "button" }, name: { value: "立即购买" } },
          ],
        };
      }
      if (method === "DOM.getDocument") throw new Error("不应再拉取整页 DOM.getDocument");
      return {};
    },
    onEvent: {
      addListener: (fn: (s: { tabId?: number }, m: string, p?: unknown) => void) => {
        debuggerEventListeners.push(fn);
      },
    },
    onDetach: { addListener: () => {} },
  },
  tabs: {
    get: async (id: number) => ({ id, url: "https://shop.example" }),
    onUpdated: { addListener: () => {} },
    onRemoved: { addListener: () => {} },
  },
  scripting: {
    executeScript: async (details: unknown) => {
      scriptCalls.push(details);
      return [{ result: true }];
    },
  },
};

const { describeTarget } = await import("./route-target.js");

test("describeTarget 通过隔离世界 objectId + DOM.describeNode 获取 backendNodeId 且不污染 DOM", async () => {
  const res = await describeTarget({ tabId: 9, target: "button.buy" });
  assert.deepEqual(res.target, { role: "button", name: "立即购买", area: "", box: "" });
  assert.equal(cdpCalls.some(c => c.method === "DOM.getDocument"), false, "不应调用 DOM.getDocument");
  assert.ok(cdpCalls.some(c => c.method === "DOM.describeNode" && c.params?.objectId === "obj-btn-1"));
  assert.ok(cdpCalls.some(c => c.method === "Runtime.releaseObject" && c.params?.objectId === "obj-btn-1"));
});
