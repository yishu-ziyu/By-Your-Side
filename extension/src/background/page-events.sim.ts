import assert from "node:assert/strict";
import { afterEach, beforeEach, test, type TestContext } from "node:test";

type Item = chrome.downloads.DownloadItem;
type Fired<Args extends unknown[]> = { addListener(fn: (...args: Args) => void): void; fire(...args: Args): void };

function event<Args extends unknown[]>(): Fired<Args> {
  const listeners: Array<(...args: Args) => void> = [];

  return { addListener: fn => { listeners.push(fn); }, fire: (...args) => { for (const fn of listeners) fn(...args); } };
}

const debuggerEvent = event<[{ tabId: number }, string, Record<string, unknown>]>();
const created = event<[Item]>();
const changed = event<[{ id: number; filename?: unknown; state?: unknown }]>();
const list = new Map<number, Item>();
const url = "https://example.com/export";
const folder = "/Users/someone/Downloads/";

Object.assign(globalThis, { chrome: {
  runtime: { id: "self", getURL: (path: string) => "chrome-extension://self/" + path },
  storage: { local: { get: async () => ({}) } },
  scripting: { executeScript: async () => [] },
  extension: { isAllowedFileSchemeAccess: async () => true },
  debugger: { onEvent: debuggerEvent, sendCommand: async () => ({}) },
  tabs: { onCreated: event(), onRemoved: event(), onUpdated: { addListener() {}, removeListener() {} }, get: async (id: number) => ({ id, url: "about:blank", status: "loading" }) },
  downloads: {
    onCreated: { ...created, removeListener() {} },
    onChanged: changed,
    search: async ({ id, startedAfter }: { id?: number; startedAfter?: string }) => [...list.values()]
      .filter(item => (id === undefined || item.id === id) && (!startedAfter || Date.parse(item.startTime) >= Date.parse(startedAfter)))
      .map(item => ({ ...item })),
  },
} });

const { armEventForTab, waitArmedEvent, notePageEventsDetached } = await import("./page-events.js");
const { waitForInteractive } = await import("./exec/page-readiness.js");

const flush = async () => { for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve)); };

let clock = Date.parse("2026-01-01T00:00:00Z");

beforeEach(t => {
  clock += 3_600_000;
  list.clear();
  (t as TestContext).mock.timers.enable({ apis: ["setTimeout", "Date"], now: clock });
});
afterEach(() => { for (const tabId of [1, 2, 3]) notePageEventsDetached(tabId); });

function chromeStarts(id: number, over: Partial<Item> = {}): void {
  const item = { id, url, finalUrl: url, filename: "", state: "in_progress", danger: "safe", exists: true, fileSize: -1, bytesReceived: 0, totalBytes: -1, startTime: new Date().toISOString(), ...over } as Item;
  list.set(id, item);
  created.fire({ ...item });
}

function chromeUpdates(id: number, change: Partial<Item>): void {
  const item = Object.assign(list.get(id)!, change);
  if (change.state === "complete") Object.assign(item, { bytesReceived: item.fileSize, totalBytes: item.fileSize, endTime: new Date().toISOString() });
  changed.fire({ id, filename: {}, state: {} });
}

const pageStarts = (tabId: number, guid: string, suggestedFilename = "a.csv") =>
  debuggerEvent.fire({ tabId }, "Page.downloadWillBegin", { guid, url, suggestedFilename });

async function waitFor(tabId: number) {
  const arm = await armEventForTab({ tabId, type: "download", timeoutMs: 120_000 });
  const seen: { result?: Record<string, unknown> } = {};
  void waitArmedEvent(arm.token).then(result => { seen.result = result; }, () => {});
  return seen;
}

async function settle(t: TestContext) {
  await flush();
  t.mock.timers.tick(61_000);
  await flush();
}

test("别处正在下载同一网址时，不把别处的文件当成这次的结果", async t => {
  const mine = await waitFor(1);
  chromeStarts(90, { filename: folder + "a.csv", fileSize: 900 });
  await flush();
  chromeStarts(91);
  pageStarts(1, "mine");
  await flush();
  chromeUpdates(90, { state: "complete" });
  await settle(t);
  assert.ok(mine.result);
  assert.notEqual(mine.result.bytes, 900);
  assert.equal(mine.result.completed, false);
});

test("两个对话同时下载同一网址，浏览器通知先后颠倒时不串到对方", async t => {
  const first = await waitFor(1), second = await waitFor(2);
  chromeStarts(1);
  chromeStarts(2);
  pageStarts(1, "one");
  chromeUpdates(2, { filename: folder + "a.csv", fileSize: 222, state: "complete" });
  await flush();
  pageStarts(2, "two");
  chromeUpdates(1, { filename: folder + "a (1).csv", fileSize: 111, state: "complete" });
  await settle(t);
  assert.ok(first.result && second.result);
  assert.notEqual(first.result.bytes, 222);
  assert.notEqual(second.result.bytes, 111);
});

test("前一次已认清的下载不妨碍紧接着的同网址下载", async t => {
  for (const [tabId, id, name, size] of [[1, 11, "a.csv", 111], [2, 12, "a (1).csv", 222]] as const) {
    const wait = await waitFor(tabId);
    chromeStarts(id);
    pageStarts(tabId, "g" + id);
    await flush();
    chromeUpdates(id, { filename: folder + name, fileSize: size, state: "complete" });
    await flush();
    assert.equal(wait.result?.bytes, size);
    assert.equal(wait.result?.completed, true);
    t.mock.timers.tick(1000);
  }
});

test("下载结果只给保存后的文件名，扩展仍按完整位置读到原件", async t => {
  const reads: string[] = [];
  t.mock.method(globalThis, "fetch", async (href: string) => {
    reads.push(href);
    const response = new Response("1,2\n", { headers: { "last-modified": new Date().toUTCString() } });
    Object.defineProperty(response, "url", { value: href });
    return response;
  });
  const wait = await waitFor(1);
  debuggerEvent.fire({ tabId: 1 }, "Fetch.requestPaused", { requestId: "r", request: { url }, responseStatusCode: 200, responseHeaders: [
    { name: "Content-Type", value: "text/csv" }, { name: "Content-Disposition", value: 'attachment; filename="a.csv"' },
  ] });
  await flush();
  chromeStarts(21);
  pageStarts(1, "own");
  await flush();
  chromeUpdates(21, { filename: folder + "a (1).csv", fileSize: 4, state: "complete" });
  await flush();
  const { capturedFile, ...told } = wait.result ?? {};
  assert.deepEqual(reads, ["file:///Users/someone/Downloads/a%20(1).csv"]);
  assert.equal((capturedFile as { dataBase64: string } | undefined)?.dataBase64, btoa("1,2\n"));
  assert.doesNotMatch(JSON.stringify(told), /someone/);
  assert.match(JSON.stringify(told), /"a \(1\)\.csv"/);
});

test("打开网址时，另一个标签的同网址下载不算这个标签的", async t => {
  await waitFor(1);
  const opened: { result?: unknown } = {};
  void waitForInteractive(3, 5_000, { requestedUrl: url, dispatch: async () => {
    chromeStarts(31);
    pageStarts(1, "other");
  } }).then(result => { opened.result = result; });
  await flush();
  chromeUpdates(31, { filename: folder + "a.csv", fileSize: 5, state: "complete" });
  for (let i = 0; i < 60 && !opened.result; i++) { t.mock.timers.tick(100); await flush(); }
  assert.equal((opened.result as { readiness: string }).readiness, "timeout");
});
