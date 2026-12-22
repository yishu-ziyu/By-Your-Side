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

test("readDom 与 ReadGuard 失败记 not_executed 且绝不触发 noteEffect，WriteGuard 派发时触发 noteEffect", async () => {
  let effectCount = 0;
  let readCount = 0;
  const readGuard = Object.assign(async () => { readCount += 1; }, { kind: "read" as const, checkNow: () => {} });
  const writeGuard = Object.assign(async () => {}, { kind: "write" as const, checkNow: () => {}, noteEffect: () => { effectCount += 1; } });
  const pair = { read: readGuard, write: writeGuard };

  assert.equal(pageCall.isWriteGuard(readGuard), false);
  assert.equal(pageCall.isWriteGuard(writeGuard), true);
  assert.equal(pageCall.writeGuardOf(readGuard), undefined);
  assert.equal(pageCall.writeGuardOf(pair), writeGuard);
  assert.equal(pageCall.readGuardOf(pair), readGuard);

  nextResult = "ok";
  const r1 = await pageCall.readDom(1, () => "ok", [], undefined, pair);
  assert.equal(r1, "ok");
  assert.equal(readCount, 1);
  assert.equal(effectCount, 0);

  const r2 = await pageCall.callDom(1, () => "ok", [], undefined, readGuard);
  assert.equal(r2, "ok");
  assert.equal(effectCount, 0);

  const origExec = (globalThis as unknown as { chrome: { scripting: { executeScript: unknown } } }).chrome.scripting.executeScript;
  (globalThis as unknown as { chrome: { scripting: { executeScript: () => Promise<never> } } }).chrome.scripting.executeScript = async () => {
    throw new Error("tab closed during read");
  };
  try {
    await assert.rejects(
      pageCall.readDom(1, () => "ok", [], undefined, pair),
      (err: unknown) => Boolean(err && typeof err === "object" && (err as { executionFact?: string }).executionFact === "not_executed"),
    );
    assert.equal(effectCount, 0);
  } finally {
    (globalThis as unknown as { chrome: { scripting: { executeScript: unknown } } }).chrome.scripting.executeScript = origExec;
  }

  nextResult = "written";
  await pageCall.callDom(1, () => "written", [], undefined, pair);
  assert.ok(effectCount >= 1);
});
