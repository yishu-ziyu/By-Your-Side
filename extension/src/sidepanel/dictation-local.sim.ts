import assert from "node:assert/strict";
import { test } from "node:test";
import { localPreview } from "./dictation-local.js";

function fixture() {
  let message: (value: object) => void = () => {};
  let disconnect: () => void = () => {};
  const sent: unknown[] = [];
  const seen: unknown[] = [];
  let closed = 0;
  const port = {
    onMessage: { addListener(fn: typeof message) { message = fn; } },
    onDisconnect: { addListener(fn: typeof disconnect) { disconnect = fn; } },
    postMessage(value: unknown) { sent.push(value); },
    disconnect() { closed++; },
  };
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { platform: "MacIntel" } });
  Object.assign(globalThis, { chrome: { runtime: { connectNative(name: string) {
    assert.equal(name, "com.byyourside.dictation");
    return port;
  } } } });
  const preview = localPreview(text => seen.push(text), ready => seen.push(ready));
  assert.ok(preview);
  return { message, disconnect, sent, seen, preview, closed: () => closed };
}

test("preview sends PCM only, accepts the last local result after stop and drops late messages", () => {
  const f = fixture();
  f.message({ type: "ready" });
  f.preview.push(new Uint8Array([1, 2, 3]).buffer);
  f.message({ type: "text", text: "嗨" });
  f.preview.finish();
  f.message({ type: "text", text: "嗨，你好" });
  f.message({ type: "done" });
  f.disconnect();
  f.message({ type: "text", text: "stale" });
  assert.deepEqual(f.sent, [{ pcm: "AQID" }, { type: "finish" }]);
  assert.deepEqual(f.seen, [true, "嗨", "嗨，你好"]);
  assert.equal(f.closed(), 1);
});

test("cancel closes the native port and never emits a late transcript", () => {
  const f = fixture();
  f.preview.close();
  f.preview.push(new ArrayBuffer(960));
  f.message({ type: "text", text: "迟到的字" });
  f.disconnect();
  assert.deepEqual(f.sent, []);
  assert.deepEqual(f.seen, []);
  assert.equal(f.closed(), 1);
});

test("a missing local component signals the batch fallback exactly once", () => {
  const f = fixture();
  f.disconnect();
  f.preview.push(new ArrayBuffer(960));
  f.preview.finish();
  f.preview.close();
  assert.deepEqual(f.seen, [false]);
  assert.deepEqual(f.sent, []);
  assert.equal(f.closed(), 1);
});
