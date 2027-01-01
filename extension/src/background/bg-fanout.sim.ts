import assert from "node:assert/strict";
import { test } from "node:test";
import { BLANK_DRAFT_PREFIX, PANEL_PORT_NAME, type BgToPanel } from "../relay.js";
import { INPROC_PORT_NAME } from "../inproc/shared.js";
import type { ConversationSummary, ServerMessage } from "../../../shared/protocol.js";

type Listener<T extends unknown[] = unknown[]> = (...args: T) => unknown;
function makeEvent<T extends unknown[] = unknown[]>() {
  const list: Listener<T>[] = [];
  return {
    addListener(fn: Listener<T>) { list.push(fn); },
    removeListener(fn: Listener<T>) { const i = list.indexOf(fn); if (i >= 0) list.splice(i, 1); },
    fire(...args: T) { for (const fn of [...list]) fn(...args); },
  };
}

test("background/index.ts: 懒实例化、双窗口精准路由、全局广播去扇出、waiting 恢复与热唤醒零 get(null)", async t => {
  const onConnect = makeEvent<[unknown]>();
  const onMessage = makeEvent<[unknown, unknown, unknown]>();
  const tabsOnUpdated = makeEvent<[number, unknown, unknown]>();
  const windowRemoved = makeEvent<[number]>();
  const tabsOnActivated = makeEvent<[{ tabId: number; windowId: number }]>();
  const storageOnChanged = makeEvent<[unknown, string]>();

  const localStore: Record<string, unknown> = {
    selectedConversationId: "default",
    "history:conv-waiting": {
      updatedAt: 1_000,
      entries: [
        { seq: 1, item: { kind: "user", text: "旧消息" } },
        { seq: 2, item: { kind: "server", msg: { type: "agent_event", conversationId: "conv-waiting", event: { kind: "thinking_delta", delta: "drop-me" } } } },
      ],
      waiting: [{ text: "页面上问的", answer: "回答内容", attachments: [], transcript: { source: { text: "s", title: "t", url: "https://a.example", tabId: 101 }, turns: [] } }],
    },
    "sideagent_conversation_draft_attachments:huge": "X".repeat(50_000),
  };
  const sessionStore: Record<string, unknown> = {
    selectedConversationId: "default",
  };

  let localGetNullCalls = 0;
  let localGetCalls = 0;
  let sessionGetCalls = 0;
  const readHistoryIds: string[] = [];
  let inprocSent: unknown[] = [];
  const inprocState: { port: { onMessage: ReturnType<typeof makeEvent<[unknown]>>; onDisconnect: ReturnType<typeof makeEvent<[]>>; disconnect(): void } | null } = { port: null };

  const mockTabs = [
    { id: 101, windowId: 1, active: true, url: "https://a.example/", title: "A", groupId: -1 },
    { id: 102, windowId: 2, active: true, url: "https://b.example/", title: "B", groupId: -1 },
  ];

  const makePanel = () => {
    const onMsg = makeEvent<[unknown]>();
    const onDisc = makeEvent<[]>();
    const received: BgToPanel[] = [];
    return {
      name: PANEL_PORT_NAME,
      sender: { id: "ext-sim", url: "chrome-extension://ext-sim/sidepanel.html" },
      onMessage: onMsg,
      onDisconnect: onDisc,
      received,
      postMessage(msg: BgToPanel) { received.push(structuredClone(msg)); },
      disconnect() { onDisc.fire(); },
    };
  };

  const prevChrome = (globalThis as Record<string, unknown>).chrome;
  (globalThis as Record<string, unknown>).chrome = {
    runtime: {
      id: "ext-sim",
      getURL: (p: string) => `chrome-extension://ext-sim/${p}`,
      getManifest: () => ({ content_scripts: [] }),
      ContextType: { OFFSCREEN_DOCUMENT: "OFFSCREEN_DOCUMENT", SIDE_PANEL: "SIDE_PANEL" },
      async getContexts() { return [{ contextType: "OFFSCREEN_DOCUMENT" }]; },
      connect({ name }: { name: string }) {
        if (name === INPROC_PORT_NAME) {
          const onMsg = makeEvent<[unknown]>();
          const onDisc = makeEvent<[]>();
          inprocState.port = { onMessage: onMsg, onDisconnect: onDisc, disconnect: () => onDisc.fire() };
          return {
            name: INPROC_PORT_NAME,
            onMessage: onMsg,
            onDisconnect: onDisc,
            postMessage(msg: unknown) { inprocSent.push(msg); },
            disconnect() { onDisc.fire(); },
          };
        }
        return makePanel();
      },
      async sendMessage() { return undefined; },
      onConnect,
      onMessage,
      onInstalled: makeEvent(),
      onStartup: makeEvent(),
    },
    offscreen: { Reason: { WORKERS: "WORKERS", USER_MEDIA: "USER_MEDIA" }, async createDocument() {} },
    storage: {
      local: {
        async getKeys() { return Object.keys(localStore); },
        async get(keys: string | string[] | null) {
          localGetCalls += 1;
          if (typeof keys === "string" && keys.startsWith("history:")) readHistoryIds.push(keys);
          if (keys == null) { localGetNullCalls += 1; return structuredClone(localStore); }
          if (typeof keys === "string") return { [keys]: structuredClone(localStore[keys]) };
          return Object.fromEntries(keys.map((k) => [k, structuredClone(localStore[k])]));
        },
        async set(obj: Record<string, unknown>) {
          for (const [k, v] of Object.entries(obj)) localStore[k] = structuredClone(v);
        },
        async remove(keys: string | string[]) {
          for (const k of Array.isArray(keys) ? keys : [keys]) delete localStore[k];
        },
      },
      session: {
        async getKeys() { return Object.keys(sessionStore); },
        async get(keys: string | string[] | null) {
          sessionGetCalls += 1;
          if (keys == null) return structuredClone(sessionStore);
          if (typeof keys === "string") return { [keys]: structuredClone(sessionStore[keys]) };
          return Object.fromEntries(keys.map((k) => [k, structuredClone(sessionStore[k])]));
        },
        async set(obj: Record<string, unknown>) {
          for (const [k, v] of Object.entries(obj)) sessionStore[k] = structuredClone(v);
        },
        async remove(keys: string | string[]) {
          for (const k of Array.isArray(keys) ? keys : [keys]) delete sessionStore[k];
        },
      },
      onChanged: storageOnChanged,
    },
    tabs: {
      async query(q: { active?: boolean; windowId?: number }) {
        if (q?.active) return mockTabs.filter((t) => q.windowId == null || t.windowId === q.windowId);
        return mockTabs;
      },
      async get(tabId: number) { return mockTabs.find((t) => t.id === tabId) ?? mockTabs[0]; },
      async sendMessage() { return undefined; },
      async update() { return mockTabs[0]; },
      async create() { return mockTabs[0]; },
      async remove() {},
      onUpdated: tabsOnUpdated,
      onActivated: tabsOnActivated,
      onRemoved: makeEvent(),
      onCreated: makeEvent(),
      onMoved: makeEvent(),
      onDetached: makeEvent(),
    },
    tabGroups: { async update() {} },
    windows: { onRemoved: windowRemoved, async get(id: number) { return { id, focused: true }; }, async update() {} },
    sidePanel: { async setPanelBehavior() {}, async open() {} },
    contextMenus: { removeAll(cb?: () => void) { cb?.(); }, create() {}, onClicked: makeEvent() },
    commands: { onCommand: makeEvent() },
    scripting: { async executeScript() { return [{ result: false }]; } },
    debugger: { onEvent: makeEvent(), onDetach: makeEvent(), async sendCommand() { return {}; }, async attach() {}, async detach() {} },
    downloads: { onCreated: makeEvent(), onChanged: makeEvent(), async search() { return []; } },
    alarms: { async create() {}, async clear() {}, onAlarm: makeEvent() },
    declarativeNetRequest: { async updateDynamicRules() {}, async getDynamicRules() { return []; } },
    permissions: { onAdded: makeEvent(), onRemoved: makeEvent(), async contains() { return false; } },
  };

  const realTimeout = setTimeout;
  const settle = () => new Promise((r) => realTimeout(r, 40));

  try {
    await import("./index.js");
    await settle();

    sessionStore[BLANK_DRAFT_PREFIX + 1] = { text: "甲" };
    sessionStore[BLANK_DRAFT_PREFIX + 2] = { text: "乙" };
    windowRemoved.fire(1);
    await settle();
    assert.equal(sessionStore[BLANK_DRAFT_PREFIX + 1], undefined);
    assert.deepEqual(sessionStore[BLANK_DRAFT_PREFIX + 2], { text: "乙" });
    assert.ok(inprocState.port, "inproc port should connect on boot");
    const inproc = inprocState.port;
    const cleanedWaiting = localStore["history:conv-waiting"] as { entries: Array<{ item: { kind: string; msg?: { event?: { kind?: string } } } }> };
    assert.equal(cleanedWaiting.entries.some((e) => e.item.msg?.event?.kind === "thinking_delta"), false, "legacy thinking_delta should be cleaned once");
    assert.equal(localStore["sideagent_history_clean_v"], 2, "schema version marker must be written after cleanup");
    assert.ok(localStore["sideagent_history_meta_v1"], "history metadata index must be populated");

    const panelA = makePanel();
    const panelB = makePanel();
    onConnect.fire(panelA);
    panelA.onMessage.fire({ kind: "panel_window", windowId: 1 });
    onConnect.fire(panelB);
    panelB.onMessage.fire({ kind: "panel_window", windowId: 2 });
    await settle();

    const conversations: ConversationSummary[] = Array.from({ length: 120 }, (_, i) => ({
      id: i === 0 ? "default" : i === 1 ? "conv-waiting" : `conv-${i}`,
      title: `会话 ${i}`,
      state: "idle",
      mode: "act",
      createdAt: 1_000 + i,
      updatedAt: 2_000 + i,
      runId: null,
    }));

    const localGetsBeforeList = localGetCalls;
    const sessionGetsBeforeList = sessionGetCalls;
    panelA.received.length = 0;
    panelB.received.length = 0;
    inprocSent = [];

    inproc.onMessage.fire({ type: "conversation_list", conversations } satisfies ServerMessage);
    await settle();

    assert.ok(localGetCalls - localGetsBeforeList <= 4, `conversation_list must not eagerly instantiate 120 controllers (localGets=${localGetCalls - localGetsBeforeList})`);
    assert.ok(sessionGetCalls - sessionGetsBeforeList <= 4, `conversation_list must not hydrate 120 control gates (sessionGets=${sessionGetCalls - sessionGetsBeforeList})`);
    assert.equal(panelA.received.filter((m) => m.kind === "conversations").length, 1);
    assert.equal(panelA.received.filter((m) => m.kind === "server" && m.msg.type === "conversation_list").length, 0, "conversation_list must not double broadcast");
    assert.equal(inprocSent.some((m) => (m as { type?: string }).type === "reading_import"), true, "waiting exchange on conv-waiting must still be restored and reported");

    panelA.received.length = 0;
    panelB.received.length = 0;
    inproc.onMessage.fire({ type: "hello_ok", version: 1, model: "m1", models: [{ id: "m1", name: "M1", provider: "p1", modelId: "m1" }] } satisfies ServerMessage);
    await settle();
    assert.equal(panelA.received.filter((m) => m.kind === "server" && m.msg.type === "hello_ok").length, 1, "hello_ok must be sent once per panel");
    assert.equal(panelB.received.filter((m) => m.kind === "server" && m.msg.type === "hello_ok").length, 1, "hello_ok must be sent once per panel");
    assert.equal(panelA.received.filter((m) => m.kind === "conn").length, 1, "conn must be sent once per panel");

    panelA.received.length = 0;
    panelB.received.length = 0;
    inproc.onMessage.fire({
      type: "agent_event",
      conversationId: "default",
      event: { kind: "text_delta", delta: "同窗同步片段" },
    } satisfies ServerMessage);
    await settle();
    assert.equal(panelA.received.filter((m) => m.kind === "history").length, 1, "window 1 viewing default gets delta");
    assert.equal(panelB.received.filter((m) => m.kind === "history").length, 1, "window 2 ALSO viewing default gets delta");

    panelB.onMessage.fire({ kind: "select_conversation", conversationId: "conv-5" });
    panelB.onMessage.fire({ kind: "sync", conversationId: "conv-5", afterSeq: 0 });
    await settle();

    panelA.received.length = 0;
    panelB.received.length = 0;
    for (let k = 0; k < 20; k += 1) {
      inproc.onMessage.fire({
        type: "agent_event",
        conversationId: "default",
        event: { kind: "text_delta", delta: `片-${k}` },
      } satisfies ServerMessage);
    }
    await settle();
    assert.equal(panelA.received.filter((m) => m.kind === "history").length, 20, "window 1 viewing default receives all 20 deltas");
    assert.equal(panelB.received.filter((m) => m.kind === "history").length, 0, "window 2 viewing conv-5 receives 0 wasted deltas from default");

    panelA.received.length = 0;
    panelB.received.length = 0;
    inproc.onMessage.fire({
      type: "conversation_updated",
      conversation: { ...conversations[0]!, state: "running", unread: true, updatedAt: 9_999 },
    } satisfies ServerMessage);
    await settle();
    assert.equal(panelA.received.filter((m) => m.kind === "server" && m.msg.type === "conversation_updated").length, 1);
    assert.equal(panelB.received.filter((m) => m.kind === "server" && m.msg.type === "conversation_updated").length, 1, "conversation_updated must still reach all panels globally");
    assert.equal(panelA.received.filter((m) => m.kind === "conversations").length, 0, "conversation_updated must not re-send full conversation array");

    panelB.received.length = 0;
    panelB.onMessage.fire({ kind: "select_conversation", conversationId: "default" });
    panelB.onMessage.fire({ kind: "sync", conversationId: "default", afterSeq: 0 });
    await settle();
    const replayed = panelB.received.find((m) => m.kind === "history" && m.replay === true);
    assert.ok(replayed && replayed.kind === "history" && replayed.entries.length >= 21, "switching window 2 back to default replays all missed streaming entries");

    // WHY: 后台重启后不认识空白新会话的编号；另一个侧栏在前台时，重连也要留在空白页并收到它的内容。
    panelA.onMessage.fire({ kind: "focus" });
    const panelC = makePanel();
    onConnect.fire(panelC);
    panelC.onMessage.fire({ kind: "sync", conversationId: "blank-1", afterSeq: 0, selection: 3, blank: true });
    await settle();
    const restored = panelC.received.filter((m) => m.kind === "conversations").at(-1);
    assert.equal(restored?.kind === "conversations" && restored.selectedConversationId, "blank-1", "重连后仍是空白新会话");
    assert.equal(restored?.kind === "conversations" && restored.selection, 3, "列表带回侧栏最近一次切换的编号");
    assert.ok(panelC.received.some((m) => m.kind === "history" && m.conversationId === "blank-1"), "空白页也要完成同步");
    panelC.disconnect();

    const sessionGetsBeforeTab = sessionGetCalls;
    for (let k = 0; k < 50; k += 1) {
      tabsOnUpdated.fire(101, { title: `T-${k}` }, mockTabs[0]);
    }
    await settle();
    assert.equal(sessionGetCalls, sessionGetsBeforeTab, "non-complete tabs.onUpdated must not scan control gates or workingTabs");

    const lost = { kind: "redeliver", seq: 90001, text:"恢复一次", conversationId:"default" };
    panelA.onMessage.fire(lost);
    panelA.onMessage.fire(lost);
    await settle();
    const retries = () => panelA.received.flatMap(m => m.kind === "delivery" && m.seq === lost.seq ? [m.reason] : []);
    assert.deepEqual(retries(), ["gone","gone"]);
    panelA.onMessage.fire({ kind: "client", msg: {type:"user_message", text:lost.text, conversationId:"default"} });
    await settle();
    panelA.onMessage.fire(lost);
    await settle();
    assert.equal(retries().at(-1), "resent");

    const contextUpdate = panelA.received.find(e=>e.kind==="turn_context");
    assert.ok(contextUpdate?.kind==="turn_context");
    panelA.received.length=0;
    panelA.onMessage.fire({kind:"sync",conversationId:"default",afterSeq:contextUpdate.seq});
    await settle();
    assert.ok(panelA.received.some(e=>e.kind==="turn_context" && e.seq===contextUpdate.seq));

    const task = (runId:string) => inproc.onMessage.fire({ type:"task_view", conversationId:"conv-5", view:{
      conversationId:"conv-5",runId,controlVersion:1,observedAt:Date.now(),state:"running",goal:"参考页的任务",
      revisions:[],page:{tabId:45,urlHash:"abc"},active:[],lastAction:null,waiting:null,results:[],outstanding:[],latestDelivery:null,resumable:false,
    }} satisfies ServerMessage);
    task("r1");
    await settle();
    const edge = (type: string, extra = {}) => new Promise<unknown>(done => {
      onMessage.fire({ type, ...extra }, { id:"ext-sim", tab:mockTabs[0], frameId:0 }, done);
    });
    const {task: shown} = await edge("EDGE_PILL_GET") as {task: { conversationId: string; runId: string }};
    assert.equal(shown.conversationId, "conv-5");
    assert.equal(shown.runId, "r1");
    const origin = {conversationId:shown.conversationId, runId:shown.runId};
    inprocSent = [];
    assert.deepEqual(await edge("EDGE_TASK_STEER", {...origin,text:"只读"}), {ok:true});
    assert.deepEqual(await edge("EDGE_TASK_ABORT", origin), {ok:true});
    const actions = inprocSent.filter((msg:any) => msg.type==="task_action").map((msg:any) => [msg.request.action,msg.request.conversationId,msg.request.expectedRunId]);
    assert.deepEqual(actions,[["steer","conv-5","r1"],["abort","conv-5","r1"]]);
    task("r2");
    await settle();
    assert.deepEqual(await edge("EDGE_TASK_ABORT", origin), {ok:false});

    const {Uplink} = await import("./uplink.js");
    const {INPROC_VOICE_KEY} = await import("../inproc/shared.js");
    localStore[INPROC_VOICE_KEY]="simulation";
    const phases:string[]=[];
    let wake!: (ready:boolean)=>void;
    t.mock.method(chrome.runtime,"sendMessage",async (msg:{phase:string;target:string})=>{
      if (msg.target==="inproc-ptt") phases.push(msg.phase);
      return {ok:true};
    });
    t.mock.method(Uplink.prototype,"ensureInprocPort",()=>new Promise<boolean>(done=>{wake=done;}));
    const start = edge("ptt",{phase:"start"});
    await settle();
    assert.ok(wake);
    await edge("ptt",{phase:"cancel"});
    wake(true);
    await start;
    assert.deepEqual(phases,["cancel"]);
    const next = edge("ptt",{phase:"start"});
    await edge("ptt",{phase:"cancel"});
    await settle();
    wake(true);
    await next;
    assert.deepEqual(phases,["cancel","cancel"]);

    const {LEAD_SESSION_ID} = await import("../../../shared/protocol.js");
    async function restoreHeld(id: string, phase: "user" | "draining") {
      sessionStore["controlGate:"+id] = { owner:"agent", generation:3,lastStatus:"running", sessions:{[LEAD_SESSION_ID]:"user"},
        team:{groupId:id, generation:1, phase,capturedAt:1000, members:[{sessionId:LEAD_SESSION_ID, role:"lead",phase, tabId:101}]} };
      panelA.onMessage.fire({kind:"select_conversation",conversationId:id});
      panelA.onMessage.fire({kind:"sync",conversationId:id,afterSeq:0});
      await settle();
    }
    await restoreHeld("conv-7","user");
    inproc.onMessage.fire({type:"status",sessionId:"worker-7",conversationId:"conv-7",state:"running"});
    await settle();
    inprocSent=[];
    panelA.onMessage.fire({kind:"control",action:"takeover",conversationId:"conv-7"});
    await settle();
    const takeover = inprocSent.find((v:any)=>v.type==="takeover") as {requestId:string;members?:{sessionId:string}[]} | undefined;
    assert.ok(takeover?.members?.some(m=>m.sessionId==="worker-7"),"从单页接管扩大到整项任务时必须包含其他成员");
    inproc.onMessage.fire({type:"control_result",requestId:takeover!.requestId,action:"takeover",ok:true,state:"user",conversationId:"conv-7"});
    await settle();
    const {PendingControlTimeout}=await import("./control-pending.js");
    const watch=t.mock.method(PendingControlTimeout.prototype,"arm");
    await restoreHeld("conv-8","draining");
    assert.ok(watch.mock.callCount() > 0,"恢复未完成的接管也要恢复超时");
    inproc.onMessage.fire({type:"conversation_updated", conversation:{...conversations[9]!,runId:"same-run", state:"user"}});
    await settle();
    await restoreHeld("conv-9","user");
    panelA.received.length=0;
    inprocSent=[];
    inproc.onMessage.fire({type:"task_control",requestId:"handback",conversationId:"conv-9",action:"resume",runId:"same-run"});
    await settle();
    assert.ok(inprocSent.some((m:any) => m.type==="handback"),"先请求交还");
    assert.ok(!panelA.received.some(m=>m.kind==="handoff_phase" && m.phase==="agent"),"确认之前不恢复助手态");
    inproc.onMessage.fire({type:"control_result",action:"handback",requestId:"handback",ok:false,state:"user",conversationId:"conv-9"});
    await settle();
    assert.ok(panelA.received.some(m=>m.kind==="handoff_phase" && m.phase==="user"));

    t.mock.timers.enable({apis:["setTimeout"]});
    panelA.received.length=0;
    inproc.onMessage.fire({type:"task_control",requestId:"resume-again",conversationId:"conv-9",action:"resume",runId:"same-run"});
    await settle();
    const returning = (phase: "restoring" | "restored") => ({
      groupId:"conv-9", generation:1, phase,capturedAt:1000, members:[{sessionId:LEAD_SESSION_ID, role:"lead" as const,phase,tabId:101}],
    });
    inproc.onMessage.fire({type:"control_result",action:"handback",requestId:"resume-again",ok:true,state:"user",conversationId:"conv-9",team:returning("restoring")});
    await settle();
    const recovered=()=>panelA.received.filter(m=>m.kind==="handoff_phase" && m.phase==="agent");
    assert.equal(recovered().length,0,"确认恢复中，仍未成功交还");
    t.mock.timers.tick(11_000);
    await settle();
    assert.equal(panelA.received.some(m=>m.kind==="handoff_phase" && m.phase==="user"),false,"主会话已确认恢复，11 秒时不能误报交还超时");
    inproc.onMessage.fire({type:"team_status",conversationId:"conv-9",team:{...returning("restored"),generation:2}});
    await settle();
    assert.equal(recovered().length,0,"忽略不属于本轮的恢复结果");
    const changedPage = returning("restored");
    changedPage.members[0]!.tabId=202;
    inproc.onMessage.fire({type:"team_status",conversationId:"conv-9",team:changedPage});
    await settle();
    assert.equal(recovered().length,0,"忽略来自其他页面的恢复结果");
    inproc.onMessage.fire({type:"team_status",conversationId:"conv-9",team:returning("restored")});
    await settle();
    assert.equal(recovered().length,1,"等待后续恢复成功消息再切回助手态");
    inproc.onMessage.fire({type:"team_status",conversationId:"conv-9",team:returning("restored")});
    await settle();
    assert.equal(recovered().length,1,"不重复恢复");
    const startRestore = async (n:number) => {
      const conversationId="conv-"+n, requestId="resume-"+n, runId="run-"+n;
      inproc.onMessage.fire({type:"conversation_updated", conversation:{...conversations[n]!,runId,state:"user"}});
      await settle();
      await restoreHeld(conversationId,"user");
      panelA.received.length=0;
      inprocSent=[];
      inproc.onMessage.fire({type:"task_control",requestId,conversationId,action:"resume",runId});
      await settle();
      assert.ok(inprocSent.some((m:any) => m.type==="handback" && m.requestId===requestId));
      return {
        acknowledge: () => inproc.onMessage.fire({type:"control_result",action:"handback",requestId,ok:true,state:"user",conversationId,runId,team:{...returning("restoring"),groupId:conversationId}}),
        restore: () => inproc.onMessage.fire({type:"team_status",conversationId,runId,team:{...returning("restored"),groupId:conversationId}}),
      };
    };
    const timedOut=()=>panelA.received.some(m=>m.kind==="handoff_phase" && m.phase==="user");
    const first=await startRestore(10);
    t.mock.timers.tick(9_999);
    assert.equal(timedOut(),false);
    t.mock.timers.tick(1);
    assert.equal(timedOut(),true,"首次确认仍限十秒");
    first.acknowledge(); first.restore();
    await settle();
    assert.equal(recovered().length,0,"首次确认超时后不能应用旧交还");
    const delayed=await startRestore(11);
    delayed.acknowledge();
    await settle();
    t.mock.timers.tick(29_999);
    assert.equal(timedOut(),false,"覆盖主会话的恢复时限");
    delayed.acknowledge();
    t.mock.timers.tick(5_000);
    await settle();
    assert.equal(timedOut(),false,"等待覆盖恢复与投递");
    t.mock.timers.tick(1);
    await settle();
    assert.equal(timedOut(),true,"重复确认不能无限推迟超时");
    const phase = () => (sessionStore["controlGate:conv-11"] as {team?:{phase?:string}}).team?.phase;
    assert.equal(phase(),"user","超时后允许手动重试，不能永久显示恢复中");
    delayed.restore();
    await settle();
    assert.equal(recovered().length,0,"恢复超时后不能应用旧结果");
    assert.equal(phase(),"user","迟到的成功状态不能更改过期交还的页面控制权");
    const old=await startRestore(12);
    old.acknowledge();
    await settle();
    inproc.onMessage.fire({type:"conversation_updated",conversation:{...conversations[12]!,runId:"new-run",state:"running"}});
    old.restore();
    t.mock.timers.tick(45_000);
    await settle();
    assert.equal(recovered().length,0,"新任务不接收旧交还结果");
    assert.equal(timedOut(),false,"新任务不接收旧超时提示");
    t.mock.timers.reset();

    // WHY: P0 regressions for PTT_WARM gating + 30s throttle, SW controllers LRU=2 eviction, and fast-sleep panel disconnect.
    const { PTT_WARM } = await import("../shared/ptt.js");
    const { PTT_LAB_KEY } = await import("../shared/voice-labs.js");
    const readySpy = t.mock.method(Uplink.prototype, "ready", async () => true);
    const warmMessages: string[] = [];
    const sendMessageSpy = t.mock.method(chrome.runtime, "sendMessage", async (msg: { target?: string; phase?: string }) => {
      if (msg?.target === "inproc-ptt" && msg.phase) warmMessages.push(msg.phase);
      return { ok: true };
    });
    inprocSent = [];
    localStore[INPROC_VOICE_KEY] = "dict-key";
    delete localStore[PTT_LAB_KEY];
    onMessage.fire({ type: PTT_WARM }, { id: "ext-sim", tab: mockTabs[0] }, () => {});
    await settle();
    assert.equal(readySpy.mock.callCount(), 0, "PTT_WARM with lab_ptt disabled must never call transport.ready()");

    localStore[PTT_LAB_KEY] = true;
    localStore[INPROC_VOICE_KEY] = "";
    onMessage.fire({ type: PTT_WARM }, { id: "ext-sim", tab: mockTabs[0] }, () => {});
    await settle();
    assert.equal(readySpy.mock.callCount(), 0, "PTT_WARM with empty dictation key must never call transport.ready()");

    let fakeNow = 500_000;
    const nowMock = t.mock.method(Date, "now", () => fakeNow);
    localStore[INPROC_VOICE_KEY] = "dict-key";
    onMessage.fire({ type: PTT_WARM }, { id: "ext-sim", tab: mockTabs[0] }, () => {});
    await settle();
    assert.equal(readySpy.mock.callCount(), 1, "PTT_WARM with lab_ptt=true and key must wake transport once");
    assert.equal(inprocSent.filter((m: any) => m.type === "warm_up").length, 1);
    assert.deepEqual(warmMessages, ["warm"]);

    fakeNow += 10_000;
    onMessage.fire({ type: PTT_WARM }, { id: "ext-sim", tab: mockTabs[0] }, () => {});
    await settle();
    assert.equal(readySpy.mock.callCount(), 1, "PTT_WARM must throttle repeat calls within 30s");

    fakeNow += 25_000;
    onMessage.fire({ type: PTT_WARM }, { id: "ext-sim", tab: mockTabs[0] }, () => {});
    await settle();
    assert.equal(readySpy.mock.callCount(), 2, "PTT_WARM may warm again after 30s");
    nowMock.mock.restore();
    readySpy.mock.restore();
    sendMessageSpy.mock.restore();

    for (const id of ["conv-20", "conv-21", "conv-22", "conv-23", "conv-24", "conv-25"]) {
      localStore[`history:${id}`] = {
        updatedAt: 10_000,
        entries: [{ seq: 1, item: { kind: "user", text: `历史-${id}` } }],
      };
    }
    const selectAndSync = async (panel: ReturnType<typeof makePanel>, id: string) => {
      panel.received.length = 0;
      panel.onMessage.fire({ kind: "select_conversation", conversationId: id });
      panel.onMessage.fire({ kind: "sync", conversationId: id, afterSeq: 0 });
      await settle();
    };
    await selectAndSync(panelA, "conv-25");
    inproc.onMessage.fire({ type: "status", conversationId: "conv-25", state: "running" } satisfies ServerMessage);
    await settle();
    for (const id of ["conv-20", "conv-21", "conv-22", "conv-23", "conv-24"]) {
      await selectAndSync(panelA, id);
    }

    // WHY: conv-22 and conv-23 are the 2 most recently used idle controllers, conv-25 is running (protected), and conv-20/conv-21 should be LRU-evicted.
    readHistoryIds.length = 0;
    await selectAndSync(panelA, "conv-25");
    assert.equal(readHistoryIds.includes("history:conv-25"), false, "running controller must never be evicted");
    inproc.onMessage.fire({ type: "status", conversationId: "conv-25", state: "idle" } satisfies ServerMessage);
    await settle();

    readHistoryIds.length = 0;
    await selectAndSync(panelA, "conv-23");
    assert.equal(readHistoryIds.includes("history:conv-23"), false, "recent idle controller within LRU=2 must stay resident");

    readHistoryIds.length = 0;
    await selectAndSync(panelA, "conv-20");
    assert.equal(readHistoryIds.includes("history:conv-20"), true, "evicted idle controller must reload persisted history on return");
    const rebuilt = panelA.received.find((m) => m.kind === "history" && m.replay === true && m.conversationId === "conv-20");
    assert.ok(rebuilt && rebuilt.kind === "history" && rebuilt.entries.some((e) => e.item.kind === "user" && e.item.text === "历史-conv-20"));

    inprocSent = [];
    panelA.onMessage.fire({ kind: "client", msg: { type: "conversation_rename", conversationId: "conv-21", title: "新标题" } });
    await settle();
    assert.ok(inprocSent.some((m: any) => m.type === "conversation_rename" && m.conversationId === "conv-21" && m.title === "新标题"));

    const touchSpy = t.mock.method(Uplink.prototype, "touch");
    const idleHintSpy = t.mock.method(Uplink.prototype, "noteIdleHint");
    panelA.disconnect();
    assert.equal(touchSpy.mock.callCount(), 0, "closing a sidepanel must not reset idle timer via transport.touch()");
    assert.equal(idleHintSpy.mock.callCount(), 0, "still one panel connected");
    panelB.disconnect();
    assert.equal(touchSpy.mock.callCount(), 0, "closing last sidepanel must not call transport.touch()");
    assert.equal(idleHintSpy.mock.callCount(), 1, "closing last sidepanel must trigger fast idle sleep probe");
    touchSpy.mock.restore();
    idleHintSpy.mock.restore();

    assert.ok(localGetNullCalls <= 4, `startup/background index must not call local.get(null) (only uplink reads; got ${localGetNullCalls})`);
  } finally {
    if (prevChrome === undefined) delete (globalThis as Record<string, unknown>).chrome;
    else (globalThis as Record<string, unknown>).chrome = prevChrome;
  }
});
