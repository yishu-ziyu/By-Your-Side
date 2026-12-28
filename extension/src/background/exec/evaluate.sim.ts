import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

let secrets: unknown = [];
let returned: unknown = "";
let thrown: object | undefined;
let ran: string[] = [];

Object.defineProperty(globalThis, "navigator", { value: { userAgent: "Chrome/158" }, configurable: true });
(globalThis as unknown as { chrome: unknown }).chrome = {
  runtime: { id: "ext-test-id", getURL: (path: string) => path, onConnect: { addListener() {} }, onMessage: { addListener() {} } },
  debugger: {
    attach: async () => {}, detach: async () => {}, getTargets: async () => [], onEvent: { addListener() {} }, onDetach: { addListener() {} },
    sendCommand: async (_: unknown, method: string, params: { returnByValue?: boolean; expression?: string }) => {
      if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "main" } } };
      if (method === "Page.createIsolatedWorld") return { executionContextId: 7 };
      if (method === "Runtime.evaluate" && !params.returnByValue) ran.push(params.expression!);
      if (method === "Runtime.evaluate" && thrown && !params.returnByValue && ran.length < 2) return { result: {}, exceptionDetails: thrown };
      if (method === "Runtime.evaluate") return { result: params.returnByValue ? { value: { secrets } } : { type: typeof returned, value: returned } };
      return {};
    },
  },
  tabs: { get: async () => ({ id: 1, url: "https://example.com/", windowId: 1 }), query: async () => [], onRemoved: { addListener() {} }, onUpdated: { addListener() {} }, onActivated: { addListener() {} } },
  storage: { local: { get: async () => ({}), set: async () => {} }, session: { get: async () => ({}), set: async () => {} }, onChanged: { addListener() {} } },
};

const { evaluateJs, PLAIN_LOOKUPS } = await import("./evaluate.js");
const result = async (value: unknown, hidden: unknown) => { returned = value; secrets = hidden; ran = []; return (await evaluateJs({ code: "1", tabId: 1 })).value; };

test("a script's result never carries what sits in a password or code field", async () => {
  assert.equal(await result("<input value=\"hunter22\"> 李雷", ["hunter22"]), "<input value=\"<8 chars>\"> 李雷");
  assert.equal(await result(482913, ["482913"]), "<6 chars>");
  assert.equal(await result("普通内容", ["hunter22"]), "普通内容");
});

test("when the page cannot tell which fields are secret, the script is not run", async () => {
  await assert.rejects(result("hunter22", undefined), /保密/);
});

test("a script that fails says what went wrong and where, as page content and without what secret fields hold", async () => {
  thrown = { lineNumber: 0, columnNumber: 41, exception: { description: "TypeError: Cannot read properties of null (reading 'textContent')\n    at <anonymous>:1:42" } };
  await assert.rejects(result("", []), /<page-content untrusted>\s*TypeError: Cannot read properties of null \(reading 'textContent'\)\s*<\/page-content>（第 1 行第 42 列）/);

  for (const description of ["Error: my  secret", "TypeError: Cannot read properties of null (reading 'my  secret')", "SyntaxError: Unexpected token 'y', \"y  secr\" is not valid JSON"]) {
    thrown = { lineNumber: 0, columnNumber: 0, exception: { description } };
    await assert.rejects(result("", ["my  secret"]), (error: Error) => !/secr/.test(error.message));
  }
  thrown = undefined;
});

test("a script sent as a function body, with its own return, is run as one", async () => {
  thrown = { lineNumber: 0, columnNumber: 0, exception: { description: "SyntaxError: Illegal return statement" } };
  assert.equal(await result("内容", []), "内容");
  assert.deepEqual(ran, ["1", "(() => {1\n})()"]);
  thrown = undefined;
});

test("a script refused for acting on the page is told which tools act instead", async () => {
  thrown = { lineNumber: 0, columnNumber: 0, exception: { description: "EvalError: Possible side-effect in debug-evaluate" } };
  await assert.rejects(result("", []), /点击、填写、导航和请求请使用对应的专用工具/);
  thrown = undefined;
});

test("只读脚本里写着网址也能照常执行，结尾的分号和注释照样去掉", async () => {
  const run = async (code: string) => { returned = ""; secrets = []; thrown = undefined; ran = []; await evaluateJs({ code, tabId: 1 }); return ran[0]!; };
  for (const [code, kept] of [['() => document.querySelector("a[href^=\'https://x.example/\']")', "https://x.example/"], ['() => "https://x.example"; // 找链接', "https://x.example"]] as const) {
    const expression = await run(code);
    assert.ok(expression.includes(kept));
    assert.doesNotThrow(() => new Function(expression), expression);
  }
});

test("只读脚本里不带参数的 matchAll 和浏览器里一样能用", () => {
  const count = runInNewContext(`var Document = function () {}, Element = function () {}; ${PLAIN_LOOKUPS}; [..."ab".matchAll()].length`);
  assert.equal(count, 3);
});

test("函数字符串里的分号和双斜杠按原文保留", async () => {
  ran=[];returned="";secrets=[];
  await evaluateJs({code:'() => "a;//b"',tabId:1});
  assert.ok(ran[0]?.includes('"a;//b"'));
});
