import assert from "node:assert/strict";
import { test } from "node:test";

test("给代码上色的后台坏了：正在等的那几块照样上色", async () => {
  const workers: Array<{ onerror?: () => void }> = [];
  class DeadWorker { onerror?: () => void; constructor() { workers.push(this); } postMessage() {} terminate() {} }
  Object.assign(globalThis, { Worker: DeadWorker, window: globalThis, chrome: { runtime: { getURL: (path: string) => path } } });
  const { getCodeHighlighter } = await import("./code-highlighter.js");
  const done: string[] = [];
  const ask = (code: string) => new Promise<void>(resolve => {
    getCodeHighlighter().request("block", code, "js", result => { done.push(result.code); resolve(); });
  });
  const highlighted = Promise.all([ask("const a = 1;"), ask("const a = 12;")]);
  workers[0]!.onerror!();
  await highlighted;
  assert.deepEqual(done, ["const a = 1;", "const a = 12;"]);
});
