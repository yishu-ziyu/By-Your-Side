import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { test } from "node:test";
import { loadBundled } from "./checks/bundled.js";

test("服务繁忙重试后不残留取消监听器", async t => {
  const { retryWhenBusy } = await loadBundled<typeof import("../shared/provider-busy.js")>("shared/provider-busy.ts");
  t.mock.timers.enable({apis:["setTimeout"]});
  const signal = new AbortController().signal;
  let calls = 0;
  const result = retryWhenBusy(async () => ++calls === 1 ? {stopReason:"error",errorMessage:"429"} : {stopReason:"stop"}, signal);
  await Promise.resolve();
  assert.equal(getEventListeners(signal, "abort").length, 1);
  t.mock.timers.tick(1500);
  assert.equal((await result).stopReason, "stop");
  assert.equal(getEventListeners(signal, "abort").length, 0);
});
