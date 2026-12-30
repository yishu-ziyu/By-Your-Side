import assert from "node:assert/strict";
import { idleSession } from "../../scripts/acceptance/fixtures/agent-session.js";
import { test } from "node:test";
import type { ConversationSummary, ServerMessage } from "../../shared/protocol.js";
import type { TaskProgressSnapshot } from "../../shared/voice.js";
import type { ConversationPersistence } from "./conversation-persistence.js";
import { ConversationManager } from "./conversation-manager.js";
import { TaskProgress } from "./task-progress.js";
import { TaskDispatcher, TaskActionRejected } from "./task-dispatcher.js";
import { TaskQueue, type QueuedTask } from "./task-queue.js";
import { MemoryRuntime } from "./memory-runtime.js";
import { MemoryStore } from "./memory-store.js";
import { ExtensionHost } from "./extension-host.js";
import { GoalLedger } from "./goal-ledger.js";
import { seenThisRun } from "./fact-check.js";
import { extractInterestTopic, matchSavedOpenEntry, normalizeInterestTopic, normalizeTriggerKey, reconcileSavedOpenQuote } from "./saved-opens.js";
import { memoryDocument } from "../../scripts/acceptance/fixtures/memory-document.js";

function createManagerHarness(initial: ConversationSummary[] = []) {
  let summaries: ConversationSummary[] = structuredClone(initial);
  const emitted: ServerMessage[] = [];
  const pumps = new Map<string, (msg: ServerMessage) => void>();
  const streaming = new Map<string, boolean>();
  const held = new Map<string, boolean>();
  const persistence: ConversationPersistence = {
    load: () => structuredClone(summaries),
    save: (next) => { summaries = structuredClone(next); },
    saveReading: () => {},
  };

  const makeManager = () => new ConversationManager(
    async (id, emit) => {
      pumps.set(id, emit);
      const session = {
        modelName: () => "custom/fixture",
        available: true,
        isStreaming: () => streaming.get(id) ?? false,
        isHeld: () => held.get(id) ?? false,
        ...idleSession,
        abort: () => { streaming.set(id, false); held.set(id, false); },
        settleAnswerGate: () => {},
        prepareVoiceTurn: async ({ text }: { text: string }) => ({ replyText: null, protocol: "plan", plan: { steps: [{ action: "start", target: null, text }] } }),
        startTask: () => {
          streaming.set(id, true);
          emit({ type: "status", state: "running" });
          emit({ type: "agent_event", event: { kind: "agent_start" } });
        },
        dispose: () => {},
      };
      return {
        session,
        rpc: { rejectAll: () => {} },
        control: { setTabCoordinator: () => {}, setIdleOwnerCheck: () => {}, isGroupHeld: () => false, abortTeam: () => {} },
        onHandToUser: () => {},
        onWaitForCondition: () => {},
        handleMessage: () => {},
        dispose: () => {},
      } as never;
    },
    (msg) => emitted.push(msg),
    persistence,
  );

  return {
    makeManager,
    emitted,
    getSummaries: () => structuredClone(summaries),
    emitFrom: (id: string, msg: ServerMessage) => pumps.get(id)?.(msg),
    setStreaming: (id: string, value: boolean) => streaming.set(id, value),
    setHeld: (id: string, value: boolean) => held.set(id, value),
  };
}

test("Track B-1a: 手动命名为「新会话」且 isUntitled:false 后首条消息不覆盖标题，未命名会话仍自动命名", async () => {
  const harness = createManagerHarness([
    {
      id: "renamed",
      title: "新会话",
      createdAt: 1000,
      updatedAt: 1000,
      state: "idle",
      mode: "act",
      isUntitled: false,
    },
  ]);
  const manager = harness.makeManager();
  await manager.ensureDefault();

  await manager.handleMessage({
    type: "user_message",
    conversationId: "renamed",
    text: "帮我查明天的天气",
  });
  await manager.handleMessage({
    type: "user_message",
    conversationId: "default",
    text: "帮我整理周报",
  });

  const renamed = manager.list().find((item) => item.id === "renamed");
  const fresh = manager.list().find((item) => item.id === "default");
  assert.equal(renamed?.title, "新会话");
  assert.equal(renamed?.isUntitled, false);
  assert.equal(fresh?.title, "帮我整理周报");
  assert.equal(fresh?.isUntitled, false);
  manager.dispose();
});

test("Track B-1b: 后台非活动会话完成任务后持久化 unread:true，重启恢复仍保留", async () => {
  const harness = createManagerHarness();
  const manager = harness.makeManager();
  await manager.ensureDefault();
  await manager.handleMessage({ type: "conversation_create", requestId: "req-bg", title: "后台调研" });
  const bg = manager.list().find((item) => item.id !== "default");
  assert.ok(bg);

  harness.emitFrom(bg.id, { type: "status", state: "running" });
  harness.emitFrom(bg.id, { type: "status", state: "idle" });

  const saved = harness.getSummaries().find((item) => item.id === bg.id);
  assert.equal(saved?.unread, true);

  const restarted = harness.makeManager();
  await restarted.ensureDefault();
  const restoredBg = restarted.catalog().find((item) => item.id === bg.id);
  assert.equal(restoredBg?.unread, true);

  await restarted.handleMessage({ type: "task_view_query", conversationId: bg.id, requestId: "rv-open-bg" });
  assert.equal(restarted.list().find((item) => item.id === bg.id)?.unread, false);
  assert.equal(harness.getSummaries().find((item) => item.id === bg.id)?.unread, false);

  harness.emitFrom(bg.id, { type: "status", state: "running" });
  harness.emitFrom(bg.id, { type: "status", state: "idle" });
  assert.notEqual(harness.getSummaries().find((item) => item.id === bg.id)?.unread, true, "当前正在打开的会话完成任务不应误写 unread:true");

  const thirdBoot = harness.makeManager();
  await thirdBoot.ensureDefault();
  assert.equal(thirdBoot.catalog().find((item) => item.id === bg.id)?.unread, false);

  harness.emitFrom("default", { type: "status", state: "running" });
  harness.emitFrom("default", { type: "status", state: "idle" });
  assert.equal(harness.getSummaries().find((item) => item.id === "default")?.unread, true);
  await thirdBoot.handleMessage({ type: "user_message", conversationId: "default", text: "接着聊" });
  assert.equal(harness.getSummaries().find((item) => item.id === "default")?.unread, false);

  await thirdBoot.handleMessage({ type: "task_view_query", conversationId: "default", requestId: "rv-default" });
  await thirdBoot.clearAll();
  harness.emitFrom("default", { type: "status", state: "running" });
  harness.emitFrom("default", { type: "status", state: "idle" });
  assert.equal(harness.getSummaries().find((item) => item.id === "default")?.unread, true, "clearAll 后应重置 selectedConversationId");

  manager.dispose();
  restarted.dispose();
  thirdBoot.dispose();
});

test("Track B-1c: conversation_create 显式命名「新会话」置 isUntitled:false", async () => {
  const harness = createManagerHarness();
  const manager = harness.makeManager();
  await manager.ensureDefault();
  assert.equal(manager.list().find((item) => item.id === "default")?.isUntitled, true);

  await manager.handleMessage({ type: "conversation_create", requestId: "req-explicit", title: "新会话" });
  const explicit = manager.list().find((item) => item.id !== "default");
  assert.ok(explicit);
  assert.equal(explicit.isUntitled, false);
  await manager.handleMessage({ type: "user_message", conversationId: explicit.id, text: "不应覆盖显式标题" });
  assert.equal(manager.list().find((item) => item.id === explicit.id)?.title, "新会话");

  manager.dispose();
});

test("Track B-2: user_message 立即登记 TaskRecord，TaskProgress 通过原生 onUpdate 通知", async () => {
  const updates: string[] = [];
  const progress = new TaskProgress("c-obs");
  (progress as TaskProgress & { onUpdate?: () => void }).onUpdate = () => updates.push("updated");
  progress.request("测试观察者回调");
  progress.abort();
  assert.ok(updates.length >= 2, "TaskProgress 状态变更应通过原生 onUpdate 触发回调");

  const harness = createManagerHarness();
  const manager = harness.makeManager();
  await manager.ensureDefault();
  await manager.handleMessage({ type: "user_message", conversationId: "default", text: "检查账单明细" });
  const runId = manager.getTaskProgress("default")?.runId ?? null;
  assert.ok(runId);
  const record = await manager.taskRecords.findExecution("default", runId);
  assert.ok(record, "user_message 启动后应立即存在正式 TaskRecord");
  assert.equal(record?.goal, "检查账单明细");
  manager.dispose();
});

test("Track B-3a: TaskDispatcher 忙冲突写出 busyConflict:true，且语音路由按结构化字段识别而不依赖文案", async () => {
  const dispatcher = new TaskDispatcher();
  const rejected = await dispatcher.dispatch(
    {
      requestId: "r-busy",
      conversationId: "default",
      source: "voice",
      action: "start",
      expectedRunId: null,
      text: "查另一个网页",
    },
    "默认",
    async () => {
      throw new TaskActionRejected("忙着呢，先等当前事做完", "new_conversation");
    },
  );
  assert.equal(rejected.busyConflict, true);

  const harness = createManagerHarness();
  const manager = harness.makeManager();
  await manager.ensureDefault();
  await manager.dispatcher.dispatch(
    {
      expectedControlVersion: 0,
      requestId: "vr-busy",
      conversationId: "default",
      source: "voice",
      action: "start",
      expectedRunId: null,
      text: "打开第二个网站",
    },
    "新会话",
    async () => ({ status: "rejected", runId: null, busyConflict: true, message: "当前占着，稍后再试" }),
  );
  const routeResult = await manager.routeVoiceInput("default", "打开第二个网站", () => true, {
    requestId: "vr-busy",
    voiceId: "v-1",
    turn: 1,
    runId: null,
    targets: [{ id: "default", title: "新会话", runId: null, controlVersion: 0 }],
    controlVersion: 0,
    onInputDecision: () => {},
  });
  assert.equal(routeResult.kind, "clarify");
  manager.dispose();
});

test("Track B-3b: TaskQueue.restore 优先按 receipt.separatePhase 恢复，不受文案改写影响", () => {
  const persisted: QueuedTask[] = [
    {
      request: { requestId: "q-1", conversationId: "sep-merged", originConversationId: "default", source: "text", action: "start", expectedRunId: null, text: "A" },
      title: "A",
      state: "cancelled",
      receipt: { requestId: "q-1", conversationId: "sep-merged", originConversationId: "default", source: "text", action: "start", runId: null, text: "A", targetTitle: "A", status: "applied", separatePhase: "merged", message: "改写后的合并文案", updatedAt: 10 },
    },
    {
      request: { requestId: "q-2", conversationId: "sep-stopped", originConversationId: "default", source: "text", action: "start", expectedRunId: null, text: "B" },
      title: "B",
      state: "unknown",
      receipt: { requestId: "q-2", conversationId: "sep-stopped", originConversationId: "default", source: "text", action: "start", runId: null, text: "B", targetTitle: "B", status: "unknown", separatePhase: "stopped", message: "改写后的停止文案", updatedAt: 20 },
    },
  ];
  const queue = new TaskQueue({
    persist: { load: () => persisted, save: () => {} },
    maxRunning: 2,
    maxWaiting: 8,
    running: () => 0,
    blocked: () => false,
    execute: async () => { throw new Error("unused"); },
    changed: () => {},
  });
  assert.equal(queue.get("sep-merged")?.separatePhase, "merged");
  assert.equal(queue.get("sep-stopped")?.separatePhase, "interrupted");

  queue.add({ requestId: "q-3", conversationId: "sep-live", originConversationId: "default", source: "text", action: "start", expectedRunId: null, text: "C" }, "C");
  assert.equal(queue.get("sep-live")?.receipt.separatePhase, "active");
  queue.settleSeparate("sep-live", { merged: true });
  assert.equal(queue.get("sep-live")?.receipt.separatePhase, "merged");
  const activeOverridesLegacyText = new TaskQueue({
    persist: {
      load: () => [{
        request: { requestId: "q-4", conversationId: "sep-active", originConversationId: "default", source: "text", action: "start", expectedRunId: null, text: "D" },
        title: "D",
        state: "cancelled",
        receipt: { requestId: "q-4", conversationId: "sep-active", originConversationId: "default", source: "text", action: "start", runId: null, text: "D", targetTitle: "D", status: "applied", separatePhase: "active", message: "已并回上一件", updatedAt: 30 },
      } satisfies QueuedTask],
      save: () => {},
    },
    maxRunning: 2,
    maxWaiting: 8,
    running: () => 0,
    blocked: () => false,
    execute: async () => { throw new Error("unused"); },
    changed: () => {},
  });
  assert.equal(activeOverridesLegacyText.get("sep-active")?.separatePhase, "open");
});

test("Track B-4: MemoryRuntime.selectContext 无并发写入时只读一次 store.list()，有 forget 并发写入时拦截幽灵", async () => {
  const store = new MemoryStore(memoryDocument());
  const entry = (await store.applyDecision({ action: "save", text: "用户的默认城市是上海", evidence: "用户的默认城市是上海", scope: { kind: "all" }, targets: [], taskRequested: false, about: { longTerm: true, date: null, onlyThisTask: false, explicitRequest: true, dateIsTheTask: false } }, "用户的默认城市是上海", "prev", () => true))[0]!;
  let listCalls = 0;
  const origList = store.list.bind(store);
  store.list = async () => { listCalls += 1; return origList(); };

  let beforeUse: (() => Promise<void>) | null = null;
  const markUsed = store.markUsed.bind(store);
  store.markUsed = async picked => { await beforeUse?.(); return markUsed(picked); };

  const runtime = new MemoryRuntime(store, "cur", () => {});
  const host = new ExtensionHost({ factories: [runtime.extension()], allTools: () => [], activeToolNames: () => [], abort: () => {} });
  const page = { tabId: 1, title: "Home", url: "https://travel.example/" };

  runtime.beginUserTurn("看一下上海天气", page);
  const first = await host.beforeAgentStart("看一下上海天气", "base");
  assert.ok(first.context.join("\n").includes("上海"));
  assert.equal(listCalls, 1, `无并发写入时 store.list() 应仅读取 1 次，实际 ${listCalls} 次`);

  listCalls = 0;
  beforeUse = async () => { await store.forget({ id: entry.id, expectedVersion: entry.version }); };
  runtime.beginUserTurn("再看一下上海天气", page);
  const second = await host.beforeAgentStart("再看一下上海天气", "base");
  assert.ok(!second.context.join("\n").includes("上海"), "检索期间 forget 后不能复活已遗忘记忆");
  assert.equal(listCalls, 2, `检索期间有 forget 写入时应重读 1 次，实际 ${listCalls} 次`);
  runtime.invalidateUserTurn();
});

test("Track B-5: GoalLedger.restore 不把宿主控制帧英文指令写入 readWords", () => {
  const ledger = new GoalLedger();
  ledger.restore([
    { role: "user", content: "[RESTART CONTINUATION]\nThe local host restarted while active." },
    { role: "user", content: "[CONDITION CONTINUATION]\nResume the authorized goal independently." },
    { role: "user", content: "[TASK CONTINUATION]\nKeep working toward original objective." },
    { role: "user", content: "[HANDOFF BOUNDARY]\nRestores the original task captured." },
    { role: "user", content: "[GOAL CHECK] Review your previous result." },
    { role: "toolResult", content: "Confirmed observation from Alpha Bravo page." },
  ]);
  const snapshot: TaskProgressSnapshot = new TaskProgress("c-gl").snapshot();
  const pairs = ledger.input({
    snapshot,
    goal: "check",
    requestStartedAt: 0,
    copies: undefined,
    files: undefined,
    lastReply: "",
    tabId: 1,
    page: null,
    userTookOver: false,
  }).readWords?.pairs ?? new Set<string>();

  assert.equal(pairs.has("local host"), false);
  assert.equal(pairs.has("authorized goal"), false);
  assert.equal(pairs.has("original objective"), false);
  assert.equal(pairs.has("original task"), false);
  assert.equal(pairs.has("previous result"), false);
  assert.equal(pairs.has("alpha bravo"), true);

  const seen = seenThisRun([
    { role: "user", content: "对比两家店的价格" },
    { role: "toolResult", content: "OLD_STORE_RESULT" },
    { role: "user", content: "[CONDITION CONTINUATION] 对比两家店的价格" },
    { role: "user", content: "[RESTART CONTINUATION] 对比两家店的价格" },
    { role: "user", content: "[TASK CONTINUATION] 对比两家店的价格" },
    { role: "user", content: "[HANDOFF BOUNDARY] 对比两家店的价格" },
  ], "对比两家店的价格");
  assert.ok(seen.text.includes("OLD_STORE_RESULT"));
});

test("Track B-4b: saved-opens 统一口令归一化、条目匹配与兴趣解析纯函数", () => {
  assert.equal(normalizeTriggerKey("ＡＢＣ－工作！"), "abc工作");
  assert.equal(normalizeInterestTopic("用户对 Rust 编程 感兴趣"), "Rust 编程");
  assert.equal(extractInterestTopic("对Rust 编程感兴趣"), "Rust 编程");
  const entry = {
    status: "active",
    kind: "method",
    sourceQuote: "我说上班时就打开 https://mail.example/ 和 https://docs.example/",
  };
  assert.equal(matchSavedOpenEntry(entry, "上班")?.urls.length, 2);
  assert.equal(matchSavedOpenEntry({ ...entry, status: "replaced" }, "上班"), null);
  assert.equal(reconcileSavedOpenQuote(entry.sourceQuote, entry.sourceQuote, "普通备注", 200), undefined);
  assert.equal(reconcileSavedOpenQuote(entry.sourceQuote, entry.sourceQuote, "我说晨会时打开 https://cal.example/", 200), "我说晨会时打开 https://cal.example/");
});

test("保存打开口令时忽略网址后的中文标点", () => {
  const entry={status:"active",kind:"method",sourceQuote:"我说上班时打开 https://mail.example/a！"};
  assert.deepEqual(matchSavedOpenEntry(entry,"上班")?.urls,["https://mail.example/a"]);
});

test("接管中的原任务仍可收补充，独立任务未确认停下时不能标记合并", async () => {
  for(const status of ["rejected","unknown","failed","applied"]) {
    const actions:string[]=[];
    let merged=false;
    const manager=Object.assign(Object.create(ConversationManager.prototype),{
      taskQueue:{get:()=>({request:{originConversationId:"origin",source:"text",text:"补充"},receipt:{},state:"running"}),settleSeparate:()=>{merged=true;}},
      entries:new Map([["origin",{runtime:{session:{isStreaming:()=>true,isHeld:()=>true}}}],["other",{}]]),
      merging:new Set(),getTaskProgress:()=>({runId:"r"}),emit(){},emitReceipt(){},
      dispatchTaskAction:async ({action}:{action:string})=>{actions.push(action);return {status:action==="abort"?status:"accepted"};},
    });
    await manager.mergeSeparateAsk("other");
    assert.equal(merged,status==="applied");
    assert.deepEqual(actions,["steer","abort"]);
  }
});

test("当前任务结束后既保存结局，也清掉前一轮的旧站点",()=>{
  let saved=false;
  const summary={site:"previous.example"};
  const progress=new TaskProgress("c");
  progress.request("整理说明");
  const snap={...progress.snapshot(),state:"idle",goalCheck:{status:"done"}};
  const manager=Object.assign(Object.create(ConversationManager.prototype),{
    taskHistory:{}, progress:new Map([["c",progress]]),getTaskProgress:()=>snap,
    entries:new Map([["c",{summary,runtime:{session:{}}}]]),saveCatalog:()=>{saved=true;},emit(){},
  });
  manager.recordTaskHistory("c");
  assert.equal(summary.site,undefined);
  assert.ok(saved);
});

test("重新编辑可恢复网址口令，过长的地址不能截断后自动打开",()=>{
  const text="我说上班时打开 https://example.com/";
  assert.equal(reconcileSavedOpenQuote(undefined,"普通备注",text,100),text);
  assert.equal(reconcileSavedOpenQuote(text,text,text+"a".repeat(100),50),undefined);
});

test("语音接着追问过往任务时使用实际结果",async()=>{
  const manager=Object.assign(Object.create(ConversationManager.prototype),{answerSourcedChat:async()=>({kind:"grounded"})});
  const result=await manager.tryExecuteSingleVoiceStep("c","那个活动叫什么？",{plan:{steps:[{action:"chat"}]}},false,"req",
    {conversationContext:{latestDelivery:{kind:"finding",text:"活动名称"}}},new Map(),{},()=>true,{nativeChat:true});
  assert.equal(result.kind,"grounded");
});

test("运行中重复相同补充时仍处理满账本",()=>{
  const progress=new TaskProgress("c");
  progress.request("继续");
  Object.assign(progress,{currentState:()=>"running"});
  progress.recordRequirement("继续");
  assert.equal(progress.snapshot().interjections,1);
});

test("导航附带的快照也会更新恢复页",()=>{
  const progress=new TaskProgress("c");
  progress.request("打开官网",{tabId:1,title:"start",url:"https://a.example/"});
  const send=(event:import("../../shared/protocol.js").AgentUiEvent)=>progress.observe({type:"agent_event",event});
  send({kind:"tool_start",name:"navigate",toolCallId:"t",params:{url:"https://b.example/"}});
  send({kind:"tool_end",name:"navigate",toolCallId:"t",resultText:"done",isError:false});
  send({kind:"tool_observation",name:"snapshot",toolCallId:"t",workingTab:true,tabId:2,url:"https://b.example/",text:"内容",target:null,truncated:false});
  assert.equal(progress.snapshot().recoveryInput?.page?.tabId,2);
});

test("给任务起名时页面已经换掉，旧名称不能发布",async()=>{
  let pages=[{url:"https://first.example/"}],count=0;
  const summary={title:"原名"};
  const manager=Object.assign(Object.create(ConversationManager.prototype),{
    taskNames:new Map(),entries:new Map([["c",{summary,runtime:{session:{nameTask:async()=>++count===1?"旧页面":null}}}]]),
    progress:new Map([["c",{visitedPages:()=>pages,snapshot:()=>({runId:"run",goal:"看网页"})}]]),saveCatalog(){},emit(){},
  });
  manager.nameTask("c",{runId:"run",goal:"看网页"},pages);
  pages=[{url:"https://next.example/"}];
  await new Promise(done=>setImmediate(done));
  assert.equal(summary.title,"原名");
  assert.equal(count,2);
});

test("同一网站内切页也要重试尚未完成的自动起名",async()=>{
  let pages=[{url:"https://first.example/"}],count=0;
  const summary={title:"原名"};
  const manager=Object.assign(Object.create(ConversationManager.prototype),{
    taskNames:new Map(),entries:new Map([["c",{summary,runtime:{session:{nameTask:async()=>++count===1?"旧页面":"新页面"}}}]]),
    progress:new Map([["c",{visitedPages:()=>pages,snapshot:()=>({runId:"run",goal:"看网页"})}]]),saveCatalog(){},emit(){},
  });
  manager.nameTask("c",{runId:"run",goal:"看网页"},pages);
  pages=[{url:"https://first.example/detail"}];
  await new Promise(done=>setImmediate(done));
  assert.equal(summary.title,"新页面");
  assert.equal(count,2);
});

test("未返回结果的纯读取任务不声称修改过页面",async()=>{
  let message="";
  const manager=Object.assign(Object.create(ConversationManager.prototype),{
    progress:new Map([["c",{hasFinding:()=>false}]]),entries:new Map(),makeupFacts:()=>({}),
    getTaskProgress:()=>({runId:"r",state:"idle",nextStep:{delivery:"partial"},results:[{tool:"snapshot",status:"satisfied"}]}),
    publishDelivery:(_id:string,_kind:string,text:string)=>{message=text;},
  });
  await manager.fulfillOwedDelivery("c");
  assert.doesNotMatch(message,/改了一部分/);
});

test("补充要求点名的网站由最新输入决定",async()=>{
  const {ProductContext}=await import("./product-context.js");
  const context=new ProductContext();
  const urls:Array<string|null>=[];
  context.siteNotes=async url=>{urls.push(url);return null;};
  context.bind(()=>({goal:"先总结",recoveryInput:{requirements:["先总结","把这些记进 flomo"]}}) as never);
  let before!:(event:unknown)=>Promise<unknown>;
  await context.extension()({getActiveTools:()=>[],getAllTools:()=>[],on:(name:string,fn:typeof before)=>{if(name==="before_agent_start")before=fn;}} as never);
  await before({systemPrompt:""});
  assert.ok(urls.some(url=>url?.includes("flomo")));
});

test("排队的语音开始后仍带有当时的语音指代上下文，不写入任务标题",async()=>{
  const harness=createManagerHarness();
  const manager=harness.makeManager();
  await manager.ensureDefault();
  const context=[{role:"user",text:"刚说过的那项技术是量子计算"}];
  let options:unknown;
  Object.assign(manager, {dispatchTaskAction:async(r:{conversationId:string;text:string},_still:unknown,opts:unknown)=>{
    options=opts;
    return {status:"accepted",runId:"r",conversationId:r.conversationId,text:r.text};
  }});
  const receipts:Array<{text:string}>=[];
  await Reflect.get(manager,"enqueueBusyVoiceStart").call(manager,"default",{text:"另开一件查这个技术"},0,1,"request",receipts,[{}],()=>{},()=>true,
    {nativeChat:true,recentTurns:context});
  assert.deepEqual((options as {voiceHistory?:unknown})?.voiceHistory,context);
  assert.equal(receipts[0]?.text,"另开一件查这个技术");
  manager.dispose();
});
