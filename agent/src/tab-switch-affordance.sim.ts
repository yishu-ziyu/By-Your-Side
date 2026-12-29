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

test("未确认切到前台时，不宣称用户已经看到了",async()=>{
  const {rpc}=makeMockRpc(name=>name==="open_tab"?{tabId:42,url:"https://x.example/"}:{tabId:42});
  const tool=toolBy(createBrowserTools(rpc),"tabs");
  const result=await tool.execute("tc",{action:"show",url:"https://x.example/"},undefined,undefined,undefined as never);
  assert.doesNotMatch(JSON.stringify(result.content),/looking at it now|in front of the user/);
});

test("用户离开原标签时不自动把新页带到前台",async()=>{
  const {rpc,calls}=makeMockRpc(name=>name==="open_tab"?{tabId:42,url:"https://x.example/"}:
    name==="get_active_tab"?{tab:{id:27}}:{});
  const tool=toolBy(createBrowserTools(rpc,undefined,undefined,{epoch:()=>1,canWrite:()=>true,openForUser:()=>true,openingTab:()=>10}),"tabs");
  await tool.execute("tc",{action:"open",url:"https://x.example/"},undefined,undefined,undefined as never);
  assert.ok(!calls.some(c=>c.name==="switch_tab"));
});

test("仅按域名列出标签页时保留筛选范围",async()=>{
  const {rpc}=makeMockRpc(()=>({tabs:[]}));
  const tool=toolBy(createBrowserTools(rpc),"tabs");
  const result=await tool.execute("tc",{action:"list",url:"https://x.example"},undefined,undefined,undefined as never);
  assert.ok(result.details && typeof result.details === "object" && "filtered" in result.details && result.details.filtered===true);
});

test("点击后有大幅重绘时即使不能归因也提醒重读",async()=>{
  const {rpc}=makeMockRpc(()=>({clicked:true,appeared:{redrawn:true},effect:{changed:false,evidence:[],weak:[],alerts:[]}}));
  const result=await toolBy(createBrowserTools(rpc),"click").execute("tc",{target:"#next"},undefined,undefined,undefined as never);
  assert.match(JSON.stringify(result.content),/large part.*snapshot/i);
});

test("属性列表没有可识别项时仍返回普通读取的正文",async()=>{
  const {rpc}=makeMockRpc(()=>({tagName:"div",tabId:1,textContent:"完整正文"}));
  const read=toolBy(createBrowserTools(rpc),"read_element");
  const result=await read.execute("t",{target:"main",properties:["innerText"]},undefined,undefined,undefined as never);
  assert.match(JSON.stringify(result.content),/完整正文/);
});

test("导航返回前用户已改变要求，不再发出旧补读",async()=>{
  let epoch=1;
  const {rpc,calls}=makeMockRpc(name=>{
    if(name==="navigate"){ epoch++;return {workingTabId:10,url:"https://a.example/",readiness:"complete"}; }
    return {tabId:10,text:"旧结果"};
  });
  const tool=toolBy(createBrowserTools(rpc,undefined,undefined,{epoch:()=>epoch,canWrite:()=>true}),"navigate");
  await tool.execute("tc",{url:"https://a.example/"},undefined,undefined,undefined as never);
  assert.ok(!calls.some(c=>c.name==="snapshot"));
});

test("单行输入框填好并回车后无变化，提示核对效果",async()=>{
  const {rpc}=makeMockRpc(()=>({filled:true,submit:{pressed:true,singleLineInput:true,effect:{changed:false,evidence:[],weak:[],alerts:[]}}}));
  const result=await toolBy(createBrowserTools(rpc),"fill").execute("t",{target:"#q",value:"Kyoto",submit:true},undefined,undefined,undefined as never);
  assert.match(JSON.stringify(result.content),/attributable to this key press/);
});

test("打开地址后只根据目标标签和窗口焦点的核验结果报告前台可见", async () => {
  for(const [tab,active,focused,expected] of [
    [42,42,true,true],[42,42,false,false],[42,13,true,false],[13,13,true,false],
  ] as const) {
    const {rpc}=makeMockRpc(name => name==="open_tab"
      ? {tabId:42,url:"https://example.org/"}
      : {tabId:tab,verification:{verified:true,windowFocused:focused,activeTabId:active}});
    const tool=toolBy(createBrowserTools(rpc),"tabs");
    const result=await tool.execute("t",{action:"show",url:"https://example.org/"},undefined,undefined,undefined as never);
    const text=JSON.stringify(result.content);
    assert.equal(text.includes("in front of the user"), expected);
    assert.equal(text.includes("the user was on this page"), expected);
  }
});
