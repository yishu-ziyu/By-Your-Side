import assert from "node:assert/strict";
import test from "node:test";

const sent: string[] = [];

(globalThis as unknown as { chrome: unknown }).chrome = {
  debugger: { sendCommand: async (_target: unknown, method: string) => { sent.push(method); return method === "Fetch.getResponseBody" ? { body: "a,b", base64Encoded: false } : {}; } },
};

const { enableDownloadBodyCapture, handleDownloadBodyCapture } = await import("./download-capture.js");

test("a response that does not state its size is read only when it is a document download", async () => {
  await enableDownloadBodyCapture(1, "t");
  const read = async (headers: Record<string, string>) => {
    sent.length = 0;
    await handleDownloadBodyCapture(1, { requestId: "r", request: { url: "https://a.example/x" }, responseStatusCode: 200, responseHeaders: Object.entries(headers).map(([name, value]) => ({ name, value })) }, () => "t");
    assert.equal(sent.at(-1), "Fetch.continueResponse", "the page always gets its response");

    return sent.includes("Fetch.getResponseBody");
  };

  assert.equal(await read({ "content-type": "text/csv", "content-disposition": "attachment; filename=a.csv" }), true);
  assert.equal(await read({ "content-type": "application/octet-stream", "content-disposition": "attachment; filename*=UTF-8''%E8%A1%A8.xlsx" }), true);
  assert.equal(await read({ "content-type": "text/event-stream" }), false);
  assert.equal(await read({ "content-type": "application/octet-stream", "content-disposition": "attachment; filename=movie.bin" }), false);
  assert.equal(await read({ "content-type": "text/csv", "content-length": String(9e9), "content-disposition": "attachment; filename=a.csv" }), false);
});
