import assert from "node:assert/strict";
import { test } from "node:test";

const opened: unknown[] = [];
const commands: string[] = [];
let redirect: string | undefined;
let paused: ((source: { tabId: number }, method: string, params: unknown) => void) | undefined;
const tab = { id: 1, windowId: 1, url: "https://example.com/", active: true };
const quiet = { addListener() {}, removeListener() {} };
const store = { get: async () => ({}), set: async () => {}, remove: async () => {} };

Object.assign(globalThis, { chrome: {
  runtime: { id: "self", onMessage: quiet, onConnect: quiet },
  storage: { session: store, local: store, onChanged: quiet },
  windows: { getLastFocused: async () => ({ id: 1 }), get: async () => ({ id: 1 }), getAll: async () => [{ id: 1 }], WINDOW_ID_NONE: -1 },
  downloads: { onCreated: quiet, onChanged: quiet, search: async () => [] },
  debugger: {
    onEvent: { ...quiet, addListener: (fn: typeof paused) => { const before = paused; paused = (...args) => { before?.(...args); fn?.(...args); }; } },
    onDetach: quiet, attach: async () => {}, detach: async () => {},
    sendCommand: async (_: unknown, method: string, params?: { url?: string }) => {
      commands.push(method);
      if (method !== "Page.navigate") return {};
      paused?.({ tabId: 2 }, "Fetch.requestPaused", { requestId: "r", request: { url: params?.url }, responseStatusCode: 302, responseHeaders: [{ name: "Location", value: redirect }] });
      await new Promise(resolve => setImmediate(resolve));
      return { errorText: "net::ERR_FAILED" };
    },
  },
  tabs: {
    onCreated: quiet, onRemoved: quiet, onUpdated: quiet, onActivated: quiet, onReplaced: quiet,
    get: async () => tab, query: async () => [tab], remove: async () => {},
    create: async (options: unknown) => { opened.push(options); if (redirect) return { id: 2, windowId: 1 }; throw new Error("opened a tab"); },
  },
} });

const { downloadUrl } = await import("./download.js");

test("直接写明的本机和内网地址不下载，公开地址照常开始", async () => {
  for (const url of ["http://127.0.0.1:8080/a.pdf", "http://localhost/a.pdf", "http://192.168.1.1/a.pdf", "http://[::1]/a.pdf", "http://printer.local./a.pdf"]) {
    await assert.rejects(downloadUrl({ url }), (error: Error & { executionFact?: string }) => /本机或内网/.test(error.message) && error.executionFact === "not_executed", url);
  }
  assert.equal(opened.length, 0);
  await assert.rejects(downloadUrl({ url: "https://example.com/a.pdf" }), /opened a tab/);
  assert.equal(opened.length, 1);
});

test("已经在本机或内网页面上时，同一主机的文件照常下载，别的本机或内网主机仍不下载", async t => {
  const before = tab.url;
  t.after(() => { tab.url = before; });
  for (const [page, file] of [["http://192.168.1.1:8080/files", "http://192.168.1.1:8080/a.pdf"], ["http://localhost:3000/", "http://localhost:3000/a.pdf"], ["http://printer.local/", "http://printer.local./a.pdf"]] as const) {
    tab.url = page;
    await assert.rejects(downloadUrl({ url: file }), /opened a tab/, file);
    await assert.rejects(downloadUrl({ url: "http://192.168.1.2/a.pdf" }), /本机或内网/);
  }
});

test("途中跳转也按同一规则：只能转到当前页面自己的主机", async t => {
  const before = tab.url;
  t.after(() => { tab.url = before; redirect = undefined; });
  const go = (page: string, to: string) => { tab.url = page; redirect = to; commands.length = 0; return downloadUrl({ url: "https://example.com/a.pdf" }); };

  await assert.rejects(go("https://example.com/", "http://192.168.1.1/a.pdf"), /转到了本机或内网/);
  assert.ok(commands.includes("Fetch.failRequest"));
  await assert.rejects(go("http://192.168.1.1/files", "http://192.168.1.2/a.pdf"), /转到了本机或内网/);
  assert.equal((await go("http://192.168.1.1/files", "http://192.168.1.1/a.pdf")).failure, "net::ERR_FAILED");
  assert.ok(commands.includes("Fetch.continueResponse") && !commands.includes("Fetch.failRequest"));
});
