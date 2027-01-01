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

test("永久性鉴权/不可达错误与瞬态限流严格区分，401/403/404 不被当作瞬态错误", async () => {
  const { isPermanentModelError, isTransientModelError, permanentModelErrorKind } = await loadBundled<typeof import("../shared/provider-busy.js")>("shared/provider-busy.ts");
  for (const msg of ["401 Unauthorized", "HTTP 403 Forbidden", "Invalid API key provided", "No credentials found for inception", "authentication failed"]) {
    assert.equal(permanentModelErrorKind(msg), "auth", msg);
    assert.equal(isPermanentModelError(msg), true, msg);
    assert.equal(isTransientModelError({ stopReason: "error", errorMessage: msg } as never), false, msg);
  }
  for (const msg of ["404 Not Found", "model_not_found: mercury-3", "The model does not exist"]) {
    assert.equal(permanentModelErrorKind(msg), "missing", msg);
    assert.equal(isPermanentModelError(msg), true, msg);
    assert.equal(isTransientModelError({ stopReason: "error", errorMessage: msg } as never), false, msg);
  }
  for (const msg of ["429 Too Many Requests", "rate limit exceeded", "concurrent request limit", "503 Service Unavailable", "insufficient_quota", "content_filter triggered", "failed to fetch"]) {
    assert.equal(permanentModelErrorKind(msg), null, msg);
    assert.equal(isPermanentModelError(msg), false, msg);
  }
  assert.equal(isTransientModelError({ stopReason: "error", errorMessage: "429 Too Many Requests" } as never), true);
  assert.equal(isTransientModelError({ stopReason: "error", errorMessage: "failed to fetch" } as never), true);
});
