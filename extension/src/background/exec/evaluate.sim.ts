import assert from "node:assert/strict";
import { test } from "node:test";

let secrets: unknown = [];
let returned: unknown = "";

Object.defineProperty(globalThis, "navigator", { value: { userAgent: "Chrome/158" }, configurable: true });
(globalThis as unknown as { chrome: unknown }).chrome = {
  runtime: { id: "ext-test-id", getURL: (path: string) => path, onConnect: { addListener() {} }, onMessage: { addListener() {} } },
  debugger: {
    attach: async () => {}, detach: async () => {}, getTargets: async () => [], onEvent: { addListener() {} }, onDetach: { addListener() {} },
    sendCommand: async (_: unknown, method: string, params: { returnByValue?: boolean }) => {
      if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "main" } } };
      if (method === "Page.createIsolatedWorld") return { executionContextId: 7 };
      if (method === "Runtime.evaluate") return { result: params.returnByValue ? { value: secrets } : { type: typeof returned, value: returned } };
      return {};
    },
  },
  tabs: { get: async () => ({ id: 1, url: "https://example.com/", windowId: 1 }), query: async () => [], onRemoved: { addListener() {} }, onUpdated: { addListener() {} }, onActivated: { addListener() {} } },
  storage: { local: { get: async () => ({}), set: async () => {} }, session: { get: async () => ({}), set: async () => {} }, onChanged: { addListener() {} } },
};

const { evaluateJs } = await import("./evaluate.js");
const result = async (value: unknown, hidden: unknown) => { returned = value; secrets = hidden; return (await evaluateJs({ code: "1", tabId: 1 })).value; };

test("a script's result never carries what sits in a password or code field", async () => {
  assert.equal(await result("<input value=\"hunter22\"> 李雷", ["hunter22"]), "<input value=\"<8 chars>\"> 李雷");
  assert.equal(await result(482913, ["482913"]), "<6 chars>");
  assert.equal(await result("普通内容", ["hunter22"]), "普通内容");
});

test("when the page cannot tell which fields are secret, the script is not run", async () => {
  await assert.rejects(result("hunter22", undefined), /保密/);
});
