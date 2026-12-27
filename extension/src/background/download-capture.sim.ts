import assert from "node:assert/strict";
import { test } from "node:test";
import { captureDirectLink, enableDownloadBodyCapture, handleDownloadBodyCapture, releaseDownloadBodyCapture } from "./download-capture.js";

test("响应准备失败时也必须把下载交还给浏览器，而且只交还一次", async t => {
  const commands: string[] = [];
  const previous = Object.getOwnPropertyDescriptor(globalThis, "chrome");
  Object.defineProperty(globalThis, "chrome", { configurable: true, value: { debugger: {
    sendCommand: async (_tab: unknown, method: string) => { commands.push(method); },
  } } });
  t.after(() => { if (previous) Object.defineProperty(globalThis, "chrome", previous); else Reflect.deleteProperty(globalThis, "chrome"); });
  await enableDownloadBodyCapture(2, "item");
  const url = "https://example.com/file";
  captureDirectLink(2, "item", url);
  await handleDownloadBodyCapture(2, { requestId: "a", request: {url}, responseStatusCode: 302, responseHeaders: [{ name: "location", value: "https://[" }] }, () => "item");
  await handleDownloadBodyCapture(2, { requestId: "b" }, () => { throw new Error("cancelled"); });
  await releaseDownloadBodyCapture(2, "item");
  assert.deepEqual(commands, ["Fetch.enable", "Fetch.continueResponse", "Fetch.continueResponse", "Fetch.disable"]);
});
