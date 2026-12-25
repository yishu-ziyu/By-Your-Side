import assert from "node:assert/strict";
import { test } from "node:test";

type Tab = { id: number; url: string; title: string; active: boolean; windowId: number; index: number };
let tabs: Tab[] = [], broken = new Set<number>();
const loads: string[] = [];
const area = () => { const data: Record<string, unknown> = {}; return { get: async () => ({ ...data }), set: async (next: object) => { Object.assign(data, next); }, remove: async () => {} }; };
const listener = { addListener() {}, removeListener() {} };

Object.assign(globalThis, { chrome: {
  runtime: { id: "sim", getURL: (path: string) => path, onMessage: listener, onConnect: listener },
  storage: { session: area(), local: area(), onChanged: listener },
  tabs: {
    query: async () => tabs, group: async () => 1, onUpdated: listener, onRemoved: listener, onCreated: listener, onActivated: listener,
    get: async (id: number) => { const tab = tabs.find(item => item.id === id); if (!tab) throw new Error("No tab with id"); return tab; },
    update: async (_id: number, change: { url?: string }) => { if (change.url) { loads.push(change.url); throw new Error("开始加载"); } },
  },
  tabGroups: { update: async () => {}, query: async () => [], onRemoved: listener },
  windows: { get: async () => ({ focused: true }), onFocusChanged: listener },
  debugger: { attach: async () => {}, sendCommand: async () => ({}), onEvent: listener, onDetach: listener },
  scripting: { executeScript: async ({ target }: { target: { tabId: number } }) => { if (broken.has(target.tabId)) throw new Error("Frame with ID 0 is showing error page"); return [{ documentId: "d", result: { url: tabs.find(tab => tab.id === target.tabId)?.url, readyState: "complete", shown: 300 } }]; } },
} });

const { navigate, besideUserPage } = await import("./navigate.js");
const { getWorkingTabId, setWorkingTab } = await import("../state.js");
const tab = (id: number, url: string, active = false): Tab => ({ id, url, title: `页 ${id}`, active, windowId: 1, index: id });

async function go(open: Tab[], url: string, errors: number[] = []) {
  tabs = open; broken = new Set(errors); loads.length = 0;
  await setWorkingTab(1);

  return navigate({ url }).catch((error: Error) => error.message);
}

test("同一网站的另一个标签停在别的栏目：不能当成已经打开", async () => {
  const mail = "https://mail.example/u/0/";
  await go([tab(1, mail + "#settings", true), tab(2, mail + "#inbox")], mail + "#sent");
  assert.deepEqual(loads, [mail + "#sent"]);
  const same = await go([tab(1, "https://a.example/", true), tab(2, mail + "#sent")], mail + "#sent");
  assert.ok(typeof same === "object" && same.workingTabId === 2);
  const whole = await go([tab(1, "https://a.example/", true), tab(2, mail + "#inbox")], mail);
  assert.ok(typeof whole === "object" && whole.workingTabId === 2);
  const exact = await go([tab(1, "https://a.example/", true), tab(2, mail + "#draft"), tab(3, mail)], mail);
  assert.ok(typeof exact === "object" && exact.workingTabId === 3);
  const here = await go([tab(1, mail, true), tab(2, mail + "#draft")], mail);
  assert.ok(typeof here === "object" && here.workingTabId === undefined && here.url === mail);
});

test("另一个标签里这个网址是报错页：重新加载，不说已经打开", async () => {
  const url = "https://down.example/";
  await go([tab(1, "https://down.example/other", true), tab(2, url)], url, [2]);
  assert.deepEqual(loads, [url]);
});

test("新标签因为下载被关掉：不说它是当前页", () => {
  const closed = besideUserPage({ tabId: 9, url: "https://b.example/f.zip", title: "", note: "已开始下载", tabClosed: true }, 1);
  assert.deepEqual([closed.workingTabId, closed.tabClosed], [undefined, true]);
  assert.equal(closed.note, "已开始下载");
  assert.equal(besideUserPage({ tabId: 9, url: "https://b.example/", title: "" }, 1).workingTabId, 9);
});

test("点击弹出的新标签马上又关了：报告没有接手成", async () => {
  const { followOpenedTab } = await import("./input.js");
  const watch = { workingTabId: 1, windowOpens: 1, windowId: 1, stop() {} } as never;
  const popup = tab(5, "https://pop.example/");
  tabs = [tab(1, "https://a.example/", true), popup];
  assert.equal((await followOpenedTab(new Set([1]), watch, "default")).newTab?.tabId, 5);
  await setWorkingTab(1);
  const real = chrome.tabs.get;
  for (const livesFor of [0, 1, 2]) {
    let reads = 0;
    chrome.tabs.get = (async () => { if (reads++ >= livesFor) throw new Error("No tab with id"); return popup; }) as never;
    assert.deepEqual(await followOpenedTab(new Set([1]), watch, "default"), { untakenTab: { tabId: 5, url: "https://pop.example/" } });
  }
  chrome.tabs.get = real;
  let reads = 0;
  chrome.tabs.get = (async (id: number) => { if (id === 5 && reads++ >= 2) throw new Error("No tab with id"); return tabs.find(item => item.id === id); }) as never;
  await followOpenedTab(new Set([1]), watch, "default");
  assert.equal(await getWorkingTabId(), 1);
  chrome.tabs.get = real;
});

test("用户自己新开的标签，不当成助手点出来的", async () => {
  const { followOpenedTab } = await import("./input.js");
  const mine = tab(6, "https://user.example/"), popup = { ...tab(7, "https://pop.example/"), openerTabId: 1 };
  tabs = [tab(1, "https://a.example/", true), mine];
  assert.deepEqual(await followOpenedTab(new Set([1]), { workingTabId: 1, windowOpens: 0, windowId: 1, stop() {} } as never, "default"), {});
  tabs = [tab(1, "https://a.example/", true), { ...mine, windowId: 9 }];
  assert.deepEqual(await followOpenedTab(new Set([1]), { workingTabId: 1, windowOpens: 1, windowId: 1, stop() {} } as never, "default"), {});
  tabs = [tab(1, "https://a.example/", true), mine, popup];
  assert.equal((await followOpenedTab(new Set([1]), { workingTabId: 1, windowOpens: 1, windowId: 1, stop() {} } as never, "default")).newTab?.tabId, 7);
});
