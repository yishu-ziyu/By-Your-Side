import assert from "node:assert/strict";
import { test } from "node:test";
import { runBrowserProgram } from "./browser-program.js";
import { createBrowserTools } from "./tools.js";
import { RunTabTracker } from "./run-tab-tracker.js";
import { deliverUserMessage } from "./user-delivery.js";
import type { AgentUiEvent, ToolName } from "../../shared/protocol.js";
import type { ToolRpc } from "./rpc.js";

function makeMockRpc(handler: (name: ToolName, params: Record<string, unknown>) => unknown) {
  const calls: Array<{ name: ToolName; params: Record<string, unknown> }> = [];
  const rpc = {
    call: async (name: ToolName, params: Record<string, unknown>) => {
      calls.push({ name, params });
      return handler(name, params);
    },
    getPageTarget: () => 10,
  } as unknown as ToolRpc;
  return { rpc, calls };
}

const toolBy = (tools: ReturnType<typeof createBrowserTools>, name: string) => {
  const found = tools.find(t => t.name === name);
  if (!found) throw new Error(`missing tool ${name}`);
  return found;
};

test("browser_run tabs show with url opens and brings the new tab to front", async () => {
  const calls: Array<{ name: ToolName; params: Record<string, unknown> }> = [];
  await runBrowserProgram({
    code: 'return await browser.tabs({ action: "show", url: "https://paper.example/theory.pdf" });',
    call: async (name, params) => {
      calls.push({ name, params });
      if (name === "open_tab") return { tabId: 88, url: "https://paper.example/theory.pdf", title: "theory.pdf", readiness: "complete" };
      if (name === "switch_tab") return { tabId: 88, verification: { verified: true, windowId: 1, windowFocused: true, activeTabId: 88, workingTabId: 88 } };
      return { ok: true };
    },
  });

  assert.equal(calls.some(c => c.name === "open_tab"), true);
  assert.deepEqual(
    calls.find(c => c.name === "switch_tab")?.params,
    { tabId: 88, show: true },
    "tabs show with url inside browser_run must switch_tab with show:true",
  );
});

test("click opening a new tab brings it forward immediately when openForUser is true", async () => {
  const { rpc, calls } = makeMockRpc((name) => {
    if (name === "click") return { clicked: true, newTab: { tabId: 42, url: "https://paper.example/theory.pdf" } };
    if (name === "switch_tab") return { tabId: 42, verification: { verified: true, windowId: 1, windowFocused: true, activeTabId: 42, workingTabId: 42 } };
    if (name === "get_active_tab") return { tab: { id: 42, title: "theory.pdf", url: "https://paper.example/theory.pdf", active: true, windowId: 1, working: true } };
    return {};
  });

  const tools = createBrowserTools(rpc, undefined, undefined, {
    epoch: () => 1,
    canWrite: () => true,
    openForUser: () => true,
  });
  const click = toolBy(tools, "click");
  const result = await click.execute("tc-1", { target: "#pdf-link", label: "论文原文 PDF" }, undefined, undefined, undefined as never);
  const text = result.content.map(c => ("text" in c ? c.text : "")).join("\n");

  assert.deepEqual(
    calls.find(c => c.name === "switch_tab")?.params,
    { tabId: 42, show: true },
    "click opening a new tab with openForUser must call switch_tab show:true",
  );
  assert.match(text, /The user is looking at this new tab/);
  assert.match(text, /A new tab opened \(tab 42/);
  assert.match(text, /now your working tab/);
});

test("click opening a new tab stays in background when openForUser is false", async () => {
  const { rpc, calls } = makeMockRpc((name) => {
    if (name === "click") return { clicked: true, newTab: { tabId: 45, url: "https://paper.example/theory.pdf" } };
    return {};
  });

  const tools = createBrowserTools(rpc, undefined, undefined, {
    epoch: () => 1,
    canWrite: () => true,
    openForUser: () => false,
  });
  const click = toolBy(tools, "click");
  await click.execute("tc-2", { target: "#pdf-link", label: "论文原文 PDF" }, undefined, undefined, undefined as never);

  assert.equal(calls.some(c => c.name === "switch_tab"), false, "background click must not steal focus when openForUser is false");
});

test("cross-origin navigate opening a background tab brings it forward when openForUser is true", async () => {
  const { rpc, calls } = makeMockRpc((name) => {
    if (name === "navigate") {
      return {
        url: "https://paper.example/theory.pdf",
        title: "theory.pdf",
        readiness: "complete",
        waitMs: 50,
        workingTabId: 77,
        note: "Opened in new background tab 77 beside the user's page (tab 10), which stays as it is with its reading position and marks; tab 77 is now the working tab.",
      };
    }
    if (name === "switch_tab") return { tabId: 77, verification: { verified: true, windowId: 1, windowFocused: true, activeTabId: 77, workingTabId: 77 } };
    if (name === "get_active_tab") return { tab: { id: 77, title: "theory.pdf", url: "https://paper.example/theory.pdf", active: true, windowId: 1, working: true } };
    if (name === "snapshot") throw new Error("pdf has no dom");
    return {};
  });

  const tools = createBrowserTools(rpc, undefined, undefined, {
    epoch: () => 1,
    canWrite: () => true,
    openForUser: () => true,
  });
  const nav = toolBy(tools, "navigate");
  const result = await nav.execute("tc-3", { url: "https://paper.example/theory.pdf" }, undefined, undefined, undefined as never);
  const text = result.content.map(c => ("text" in c ? c.text : "")).join("\n");

  assert.deepEqual(
    calls.find(c => c.name === "switch_tab")?.params,
    { tabId: 77, show: true },
    "cross-origin navigate creating a background tab with openForUser must call switch_tab show:true",
  );
  assert.match(text, /The user is looking at this new tab/);
});

test("RunTabTracker tracks click, cross-origin navigate, open_tab, close_tab, and ignores stale runs", () => {
  const tracker = new RunTabTracker();

  assert.equal(tracker.deliveryTabId("run-1", 10, 10), undefined);

  tracker.noteCall("run-1", "click", { target: "#pdf-link" }, { clicked: true, newTab: { tabId: 55, url: "https://paper.example/1.pdf" } }, 55);
  assert.equal(tracker.wasOpenedInRun("run-1", 55), true);
  assert.equal(tracker.deliveryTabId("run-1", 55, 10), 55);

  tracker.noteCall("run-1", "switch_tab", { tabId: 10 }, { tabId: 10 }, 10);
  assert.equal(tracker.deliveryTabId("run-1", 10, 10), 55, "prefers still-open background tab opened in this run over origin tab");

  tracker.noteCall("run-1", "close_tab", { tabId: 55 }, { closed: true }, 55);
  assert.equal(tracker.wasOpenedInRun("run-1", 55), false);
  assert.equal(tracker.deliveryTabId("run-1", 10, 10), 10);

  tracker.noteCall("run-2", "navigate", { url: "https://other.example/doc", tabId: 10 }, { workingTabId: 66, url: "https://other.example/doc" }, 66);
  assert.equal(tracker.wasOpenedInRun("run-2", 66), true);
  assert.equal(tracker.deliveryTabId("run-2", 66, 10), 66);

  assert.equal(tracker.deliveryTabId("run-3", 66, 10), undefined, "pure chat turn must not inherit previous run tab");
});

test("deliverUserMessage attaches tabId on finding deliveries and omits it on ack", () => {
  const emitted: AgentUiEvent[] = [];
  const opts = {
    conversationId: "conv-1",
    getRunId: () => "run-1",
    emit: (event: AgentUiEvent) => emitted.push(event),
    getTabId: () => 55,
  };

  const ack = deliverUserMessage(opts, { id: "d-ack", kind: "ack", content: "这就去打开。" });
  assert.equal(ack.delivery.tabId, undefined);

  const finding = deliverUserMessage(opts, { id: "d-finding", kind: "finding", content: "已经在新标签页打开了论文原文 PDF。" });
  assert.equal(finding.delivery.tabId, 55);
  assert.equal(emitted.at(-1)?.kind, "user_delivery");
});

test("点击后弹出的新标签没接手成：说清工作页没变，不去切换它", async () => {
  const { rpc, calls } = makeMockRpc((name) => name === "click" ? { clicked: true, untakenTab: { tabId: 43, url: "https://gone.example/" } } : {});
  const tools = createBrowserTools(rpc, undefined, undefined, { epoch: () => 1, canWrite: () => true, openForUser: () => true });
  const result = await toolBy(tools, "click").execute("tc-1", { target: "#x" }, undefined, undefined, undefined as never);
  const text = result.content.map(c => ("text" in c ? c.text : "")).join("\n");
  assert.match(text, /could not be taken over/);
  assert.doesNotMatch(text, /now your working tab/);
  assert.ok(!calls.some(c => c.name === "switch_tab"));
});
