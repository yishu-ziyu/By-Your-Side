import assert from "node:assert/strict";
import { test } from "node:test";

type Script = { func: (...args: unknown[]) => unknown; args: unknown[] };
let answer: (name: string, args: unknown[]) => unknown = () => null;

(globalThis as unknown as { chrome: unknown }).chrome = {
  runtime: { id: "ext-test-id", getURL: (path: string) => path, onConnect: { addListener() {} }, onMessage: { addListener() {} } },
  debugger: { attach: async () => {}, detach: async () => {}, getTargets: async () => [], sendCommand: async () => ({}), onEvent: { addListener() {} }, onDetach: { addListener() {} } },
  tabs: { get: async () => ({ id: 1 }), onRemoved: { addListener() {} }, onUpdated: { addListener() {} } },
  scripting: {
    executeScript: async ({ func, args }: Script) => {
      // WHY: Chrome 真实行为：args 里有 undefined 就整次拒绝，脚本不会执行。
      if (args.includes(undefined)) throw new TypeError("Error at property 'args': Value is unserializable.");
      return [{ result: answer(func.name, args) }];
    },
  },
};

const { readDom } = await import("./page-call.js");
const { typeIntoField, TypingInterrupted } = await import("./fill-typing.js");
const run = ((fn: (...args: unknown[]) => unknown, args: unknown[]) => readDom(1, fn, ["#editor", ...args])) as unknown as Parameters<typeof typeIntoField>[1];
const TEXT = "第一段\n\n第二段\n第二行";

function editorAnswers(afterRepair: string | null) {
  let repaired = false;
  answer = name => {
    if (name === "prepareInPage") return { beforeLen: 0, beforeHash: 1, sameRequest: false, editor: true };
    if (name === "editorStillSelected") return true;
    if (name === "repairParagraphsInPage") { repaired = true; return "inserted"; }
    return name === "gradeInPage" ? repaired ? afterRepair : "equivalent" : null;
  };
}

test("段落修正后正文完整：正常返回，不误报中断", async () => {
  editorAnswers("exact");
  assert.deepEqual(await typeIntoField(1, run, TEXT), { grade: "exact" });
});

test("段落修正后内容重复或被清回原样：仍然拦下", async () => {
  for (const broken of ["appended", "unchanged"]) {
    editorAnswers(broken);
    await assert.rejects(typeIntoField(1, run, TEXT), (error: unknown) => error instanceof TypingInterrupted && /未保持完整/.test(error.message));
  }
});

test("段落修正后读不到输入框：拦下，并说是读不到，不说成正文丢了", async () => {
  editorAnswers(null);
  await assert.rejects(typeIntoField(1, run, TEXT), (error: unknown) => error instanceof TypingInterrupted && /读不到/.test(error.message));
});
