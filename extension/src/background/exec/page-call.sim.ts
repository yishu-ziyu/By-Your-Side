import assert from "node:assert/strict";
import { test } from "node:test";

let executeCount = 0;
let nextResult: unknown = undefined;

(globalThis as unknown as { chrome: unknown }).chrome = {
  scripting: {
    executeScript: async () => {
      executeCount += 1;
      return [{ result: nextResult }];
    },
  },
};

const pageCall = await import("./page-call.js");

test("callDom 不再发起二次 executeScript 读取 lastDomError", async () => {
  executeCount = 0;
  nextResult = undefined;
  const result = await pageCall.callDom(1, () => undefined, []);
  assert.equal(result, undefined);
  assert.equal(executeCount, 1, "只应执行一次 executeScript");
});

test("callDomOp 使用结构化信封在单次往返中返回正常值或抛出异常", async () => {
  executeCount = 0;
  nextResult = { ok: true, value: { clicked: true } };
  const ok = await pageCall.callDomOp<{ clicked: true }>(1, "click", ["@1"]);
  assert.deepEqual(ok, { clicked: true });
  assert.equal(executeCount, 1);

  executeCount = 0;
  nextResult = { ok: false, error: "元素不可见（零尺寸）" };
  await assert.rejects(
    pageCall.callDomOp(1, "click", ["@2"]),
    /元素不可见（零尺寸）/,
  );
  assert.equal(executeCount, 1);
});
