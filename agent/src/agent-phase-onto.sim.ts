import assert from "node:assert/strict";
import { makeLoop, makeModels, type SessionModule as SessionConstructorModule } from "../../scripts/acceptance/fixtures/agent-session.js";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { UNSAVED_FIELDS_ALERT } from "../../shared/effect.js";
import * as effectPolicy from "../../shared/effect-policy.js";
import type { AgentLoop } from "./agent-loop.js";
import { ExploreLadderPolicy } from "./explore-ladder.js";
import { NoProgressPolicy } from "./no-progress-policy.js";
import { ToolRpc } from "./rpc.js";
import { unsavedFieldsSeenInMessages } from "./run-messages.js";
import { RepeatedToolFailurePolicy } from "./tool-failure-policy.js";
import { createBrowserTools } from "./tools.js";
import { loadBundled } from "../../scripts/checks/bundled.js";


type SessionModule = SessionConstructorModule & {
  createHostDirectCallId: () => string;
  isHostDirectCallId: (toolCallId: string | undefined) => boolean;
};

type ConversationManagerModule = {
  ConversationManager: {
    prototype: {
      resolveVoicePlanTargets: (
        id: string,
        steps: ReadonlyArray<{ action: string; text: string; target: string | null; targetConversationId?: string | null }>,
        catalog: ReadonlyArray<{ id: string; title: string; state: string; goal: string | null; runId: string | null }>,
      ) => string[] | { kind: string; message?: string };
    };
  };
};

function makeFakeLoop(messages: unknown[] = [], tools: Array<{ name: string }> = [{ name: "click" }, { name: "snapshot" }]): AgentLoop {
  return makeLoop({
    agent: { state: { messages, tools }, continue: async () => {}, waitForIdle: async () => {} },
    replaceHistory: async (turns: unknown[]) => { messages.splice(0, messages.length, ...turns); },
    getActiveToolNames: () => tools.map(tool => tool.name),
  });
}

function captureExtension(factory: ReturnType<ExploreLadderPolicy["extension"]> extends never ? never : (...args: never[]) => unknown) {
  const handlers = new Map<string, Array<(...args: unknown[]) => unknown>>();
  (factory as unknown as (pi: { on: (event: string, fn: (...args: unknown[]) => unknown) => void }) => void)({
    on(event, fn) {
      const list = handlers.get(event) ?? [];
      list.push(fn);
      handlers.set(event, list);
    },
  });
  return {
    emit(event: string, ...args: unknown[]) {
      let last: unknown;
      for (const fn of handlers.get(event) ?? []) last = fn(...args);
      return last;
    },
  };
}

test("IV-3a: BrowserAgentSession uses explicit RunPhase union without mutating wire tools", async () => {
  const mod = await loadBundled<SessionModule>("agent/src/session.ts");
  const tools = [{ name: "click" }, { name: "snapshot" }];
  const session = new mod.BrowserAgentSession(makeFakeLoop([], tools), null, { emit: () => {}, setStatus: () => {} }, makeModels(), 100);

  assert.deepEqual(session.runPhase, { kind: "normal" });

  const setSourcePreparation = session.setSourcePreparation as (active: boolean) => void;
  const enterTransientPhase = session.enterTransientPhase as (kind: "goal_repair" | "in_run_guard") => symbol;
  const exitTransientPhase = session.exitTransientPhase as (kind: "goal_repair" | "in_run_guard", token: symbol) => void;
  const assertGoalRepairTool = session.assertGoalRepairTool as (name: string, params: Record<string, unknown>) => void;

  setSourcePreparation.call(session, true);
  assert.deepEqual(session.runPhase, { kind: "source_preparation" });

  const repairToken = enterTransientPhase.call(session, "goal_repair");
  assert.equal((session.runPhase as { kind: string }).kind, "goal_repair");
  assert.throws(() => assertGoalRepairTool.call(session, "click", {}));
  assert.deepEqual(tools.map(t => t.name), ["click", "snapshot"]);

  exitTransientPhase.call(session, "goal_repair", repairToken);
  assert.deepEqual(session.runPhase, { kind: "source_preparation" });

  setSourcePreparation.call(session, false);
  assert.deepEqual(session.runPhase, { kind: "normal" });
});

test("IV-3b: HostDirectCall registry rejects spoofed display- prefixes and allows registered calls", async () => {
  const mod = await loadBundled<SessionModule>("agent/src/session.ts");
  const registered = mod.createHostDirectCallId();
  assert.equal(mod.isHostDirectCallId(registered), true);
  assert.equal(mod.isHostDirectCallId("display-spoofed-by-model"), false);
  assert.equal(mod.isHostDirectCallId(undefined), false);

  const session = new mod.BrowserAgentSession(makeFakeLoop(), null, { emit: () => {}, setStatus: () => {} }, makeModels(), 100);
  (session.bindConversationContext as (fn: () => unknown) => void)(() => ({
    goal: "test",
    state: "cancelled",
    runId: "r1",
    controlVersion: 1,
    active: [],
    lastAction: null,
    results: [{ id: "res-1", description: "d", status: "pending", tool: "click", target: "#a" }],
    nextStep: { action: "stop", reason: "cancelled", allowWrites: false, delivery: "none", resultIds: [] },
  }));

  const assertTaskResultExecution = session.assertTaskResultExecution as (name: string, params: Record<string, unknown>, toolCallId?: string) => void;
  assert.throws(() => assertTaskResultExecution.call(session, "click", { target: "#a" }, "display-spoofed-by-model"));
  assert.doesNotThrow(() => assertTaskResultExecution.call(session, "click", { target: "#a" }, registered));
});

test("V-3: declarative abortable user-wait tool capability replaces hardcoded guide_step checks", async () => {
  assert.equal(effectPolicy.isAbortableUserWaitTool("guide_step"), true);
  assert.equal(effectPolicy.isAbortableUserWaitTool("click"), false);
  const signals: Array<{ name: string; hasSignal: boolean }> = [];
  const fakeRpc = {
    resolvePageParams: (_name: string, params: Record<string, unknown>) => params,
    call: async (name: string, _params: Record<string, unknown>, _timeout?: number, _sessionId?: string, _programId?: string, _epoch?: number, _sdkId?: string, signal?: AbortSignal) => {
      signals.push({ name, hasSignal: signal !== undefined });
      if (name === "guide_step") return { changed: "click", misses: 0, noChangeClicks: 0 };
      return { ok: true };
    },
  } as unknown as ToolRpc;
  const tools = createBrowserTools(fakeRpc, undefined, undefined, {
    epoch: () => 0,
    canWrite: () => true,
  });
  const guideTool = tools.find(tool => tool.name === "guide_step")!;
  const clickTool = tools.find(tool => tool.name === "click")!;
  await guideTool.execute("g3", { target: "#x", say: "click", step: 1 }, new AbortController().signal, undefined, undefined as never);
  await clickTool.execute("c1", { target: "#x" }, new AbortController().signal, undefined, undefined as never);
  assert.deepEqual(signals, [
    { name: "guide_step", hasSignal: true },
    { name: "click", hasSignal: false },
  ]);
});

test("III-3: structured unsavedFieldsAlerted avoids JSON.stringify and ignores assistant/user echoes", async () => {
  const mod = await loadBundled<SessionModule>("agent/src/session.ts");
  assert.equal(unsavedFieldsSeenInMessages([
    { role: "user", content: "save it" },
    { role: "assistant", content: [{ type: "text", text: `Note: ${UNSAVED_FIELDS_ALERT}` }] },
  ]), false);

  assert.equal(unsavedFieldsSeenInMessages([
    { role: "user", content: "save it" },
    { role: "toolResult", content: [{ type: "text", text: `alert: ${UNSAVED_FIELDS_ALERT}` }] },
  ]), true);

  assert.equal(unsavedFieldsSeenInMessages([
    { role: "user", content: "save it" },
    { role: "toolResult", content: [{ type: "text", text: "ok" }], details: { effect: { alerts: [UNSAVED_FIELDS_ALERT] } } },
  ]), true);

  let listener: ((event: unknown) => void) | null = null;
  const fakeLoop = makeFakeLoop();
  (fakeLoop as unknown as { subscribe: (fn: (event: unknown) => void) => () => void }).subscribe = (fn: (event: unknown) => void) => { listener = fn; return () => { listener = null; }; };
  const session = new mod.BrowserAgentSession(fakeLoop, null, { emit: () => {}, setStatus: () => {} }, makeModels(), 100);
  (session.bindDeliveryRun as (fn: () => string | null) => void)(() => "run-unsaved");
  (session.subscribeEvents as () => void)();
  listener!({
    type: "tool_execution_end",
    toolCallId: "t1",
    toolName: "click",
    isError: false,
    result: { content: [{ type: "text", text: "ok" }], details: { effect: { alerts: [`field ${UNSAVED_FIELDS_ALERT}`] } } },
  });
  const alerted = (session.answerCheck as { unsavedSeen?: Set<string> }).unsavedSeen;
  assert.equal(alerted?.has("run-unsaved"), true);
});

test("III-4: observation SHA-256 digest tracking hydrates once on cold restore and resets on replaceHistory", async () => {
  const mod = await loadBundled<SessionModule>("agent/src/session.ts");
  const context = { tabId: 7, url: "https://example.com/a", title: "Alpha" };
  const messages: Array<{ role: string; content: string }> = [];
  const fakeLoop = makeFakeLoop(messages);
  const rpc = {
    call: async (name: string) => {
      if (name === "page_text") return { text: "Hello body", totalChars: 10, url: context.url };
      if (name === "snapshot") return { text: "ref=1 Hello body", url: context.url };
      return {};
    },
  } as unknown as ToolRpc;

  const session = new mod.BrowserAgentSession(fakeLoop, null, { emit: () => {}, setStatus: () => {} }, makeModels(), 100, null, rpc);
  const readUserPageForPrompt = session.readUserPageForPrompt as (ctx: typeof context, phase: "task" | "steer") => Promise<string | null>;

  const first = await readUserPageForPrompt.call(session, context, "task");
  assert.ok(first && first.includes("Hello body"));

  const digests = session.deliveredObservationDigests as Set<string> | undefined;
  assert.equal(digests?.has(createHash("sha256").update(first!).digest("hex")), true);

  const second = await readUserPageForPrompt.call(session, context, "task");
  assert.ok(second && second.includes("is unchanged since your earlier observation"));

  const coldMessages = [{ role: "user", content: `task\n\n${first}\n[tail note]` }];
  const coldSession = new mod.BrowserAgentSession(makeFakeLoop(coldMessages), null, { emit: () => {}, setStatus: () => {} }, makeModels(), 100, null, rpc);
  const coldRead = coldSession.readUserPageForPrompt as (ctx: typeof context, phase: "task" | "steer") => Promise<string | null>;
  const coldRepeat = await coldRead.call(coldSession, context, "task");
  assert.ok(coldRepeat && coldRepeat.includes("is unchanged since your earlier observation"));

  await (coldSession.replaceHistory as (turns: unknown[]) => Promise<void>)([]);
  const afterClear = await coldRead.call(coldSession, context, "task");
  assert.ok(afterClear && afterClear.includes("Hello body"));
});

test("IV-4b: policies prefer structured event.details and tools emit structured details", async () => {
  const ladder = new ExploreLadderPolicy();
  const ladderExt = captureExtension(ladder.extension());
  const hinted = ladderExt.emit("tool_result", {
    toolName: "click",
    toolCallId: "e1",
    input: { target: "#missing" },
    content: [{ type: "text", text: "generic error" }],
    details: { targetNotFound: true },
    isError: true,
  }) as { content: Array<{ text: string }> } | undefined;
  assert.ok(hinted?.content.some(part => part.text.includes("[Next step]")));

  const suppressed = ladderExt.emit("tool_result", {
    toolName: "click",
    toolCallId: "e2",
    input: { target: "#x" },
    content: [{ type: "text", text: "未找到目标" }],
    details: { targetNotFound: false },
    isError: true,
  });
  assert.equal(suppressed, undefined);

  ladder.reset();
  ladderExt.emit("tool_result", { toolName: "click", toolCallId: "m1", input: { target: "#a" }, content: [{ type: "text", text: "ok" }], details: { menuOpened: true, menuExpanded: true }, isError: false });
  ladderExt.emit("tool_result", { toolName: "click", toolCallId: "m2", input: { target: "#b" }, content: [{ type: "text", text: "ok" }], details: { menuOpened: true, menuExpanded: true }, isError: false });
  const held = ladderExt.emit("tool_call", { toolName: "send_user_message", input: { outcome: "partial" } }) as { block?: boolean } | undefined;
  assert.equal(held?.block, true);

  ladder.reset();
  ladderExt.emit("tool_result", { toolName: "click", toolCallId: "m3", input: { target: "#a" }, content: [{ type: "text", text: "expanded false → true" }], details: { menuOpened: false, menuExpanded: false }, isError: false });
  ladderExt.emit("tool_result", { toolName: "click", toolCallId: "m4", input: { target: "#b" }, content: [{ type: "text", text: "expanded false → true" }], details: { menuOpened: false, menuExpanded: false }, isError: false });
  const notHeld = ladderExt.emit("tool_call", { toolName: "send_user_message", input: { outcome: "partial" } });
  assert.equal(notHeld, undefined);

  let stopped = false;
  const noProgress = new NoProgressPolicy(() => { stopped = true; });
  const npExt = captureExtension(noProgress.extension());
  npExt.emit("agent_start");
  for (let i = 0; i < 14; i += 1) {
    npExt.emit("tool_result", { toolName: "snapshot", toolCallId: `s-${i}`, input: {}, content: [{ type: "text", text: "same" }], isError: false }, { abort: () => {} });
  }
  npExt.emit("tool_result", { toolName: "js", toolCallId: "save-1", input: {}, content: [{ type: "text", text: "same" }], details: { savedArtifact: true }, isError: false }, { abort: () => {} });
  npExt.emit("tool_result", { toolName: "snapshot", toolCallId: "s-last", input: {}, content: [{ type: "text", text: "same" }], isError: false }, { abort: () => {} });
  assert.equal(stopped, false);

  noProgress.reset();
  noProgress.seedObserved('{"filename":"a.txt","chars":10}');
  npExt.emit("agent_start");
  for (let i = 0; i < 15; i += 1) {
    npExt.emit("tool_result", {
      toolName: "js",
      toolCallId: `ns-${i}`,
      input: {},
      content: [{ type: "text", text: '{"filename":"a.txt","chars":10}' }],
      details: { savedArtifact: false },
      isError: false,
    }, { abort: () => {} });
  }
  assert.equal(stopped, true);

  let repeats = 0;
  const failurePolicy = new RepeatedToolFailurePolicy(() => { repeats += 1; });
  const fpExt = captureExtension(failurePolicy.extension());
  fpExt.emit("tool_result", { toolName: "browser_run", toolCallId: "f1", input: { code: "x" }, content: [{ type: "text", text: "body one" }], details: { comparableError: "boom" }, isError: true });
  fpExt.emit("tool_result", { toolName: "browser_run", toolCallId: "f2", input: { code: "x" }, content: [{ type: "text", text: "body two" }], details: { comparableError: "boom" }, isError: true });
  assert.equal(repeats, 1);

  failurePolicy.reset();
  fpExt.emit("tool_result", { toolName: "browser_run", toolCallId: "f3", input: { code: "y" }, content: [{ type: "text", text: "same error" }], details: { comparableError: "cause-a" }, isError: true });
  fpExt.emit("tool_result", { toolName: "browser_run", toolCallId: "f4", input: { code: "y" }, content: [{ type: "text", text: "same error" }], details: { comparableError: "cause-b" }, isError: true });
  assert.equal(repeats, 1);

  const files = new Map<string, string>();
  const store = {
    save: (name: string, content: string, deliver: boolean) => {
      const overwritten = files.has(name);
      files.set(name, content);
      return { overwritten, shown: deliver };
    },
    list: () => [],
    read: (name: string) => files.get(name),
    isImage: () => false,
    flush: async () => {},
  };
  const toolRpc = {
    resolvePageParams: (_name: string, params: Record<string, unknown>) => params,
    call: async (name: string) => {
      if (name === "js") return { value: "hello" };
      if (name === "click") return { effect: { changed: true, evidence: ["expanded false → true"], weak: [], volatile: false, alerts: [] } };
      if (name === "double_click") throw new Error("未找到目标 #missing");
      if (name === "list_tabs") return { tabs: [{ id: 1, url: "https://example.com/", title: "Ex", working: true }] };
      return {};
    },
  } as unknown as ToolRpc;
  const tools = createBrowserTools(toolRpc, undefined, undefined, {
    epoch: () => 0,
    canWrite: () => true,
    files: () => store as never,
  });
  const jsTool = tools.find(tool => tool.name === "js")!;
  const clickTool = tools.find(tool => tool.name === "click")!;
  const doubleClickTool = tools.find(tool => tool.name === "double_click")!;
  const browserRunTool = tools.find(tool => tool.name === "browser_run")!;
  const jsOut = await jsTool.execute("js-save", { code: "(() => 'hello')()", saveAs: "out.txt" }, undefined, undefined, undefined as never);
  assert.equal((jsOut.details as { savedArtifact?: boolean }).savedArtifact, true);
  const clickOut = await clickTool.execute("click-menu", { target: "#menu" }, undefined, undefined, undefined as never);
  assert.equal((clickOut.details as { menuOpened?: boolean; menuExpanded?: boolean }).menuOpened, true);
  assert.equal((clickOut.details as { menuOpened?: boolean; menuExpanded?: boolean }).menuExpanded, true);
  await assert.rejects(
    doubleClickTool.execute("dc-miss", { target: "#missing" }, undefined, undefined, undefined as never),
    (err: Error & { targetNotFound?: boolean; comparableError?: string }) => {
      assert.equal(err.targetNotFound, true);
      assert.equal(err.comparableError, "未找到目标 #missing");
      return true;
    },
  );
  const runOut = await browserRunTool.execute("run-save", { code: 'await browser.saveFile({ filename: "saved.txt", content: "data" }); return "ok";' }, undefined, undefined, undefined as never);
  assert.equal((runOut.details as { savedArtifact?: boolean }).savedArtifact, true);
  await assert.rejects(
    browserRunTool.execute("run-fail", { code: 'throw new Error("raw failure");' }, undefined, undefined, undefined as never),
    (err: Error & { comparableError?: string }) => {
      assert.match(err.comparableError ?? "", /raw failure/);
      assert.equal((err.comparableError ?? "").includes("[After this program"), false);
      return true;
    },
  );
});

test("II-6: resolveVoicePlanTargets routes identically titled conversations by explicit targetConversationId", async () => {
  const mod = await loadBundled<ConversationManagerModule>("agent/src/conversation-manager.ts");
  const resolve = mod.ConversationManager.prototype.resolveVoicePlanTargets.bind(Object.create(mod.ConversationManager.prototype));
  const catalog = [
    { id: "conv-1", title: "调研", state: "running", goal: "A", runId: "r1" },
    { id: "conv-2", title: "调研", state: "running", goal: "B", runId: "r2" },
  ];

  const ambiguous = resolve("conv-1", [{ action: "pause", text: "暂停调研", target: "调研" }], catalog);
  assert.ok(!Array.isArray(ambiguous) && ambiguous.kind === "clarify");

  const byExplicitId = resolve("conv-1", [{ action: "pause", text: "暂停调研", target: "调研", targetConversationId: "conv-2" }], catalog);
  assert.deepEqual(byExplicitId, ["conv-2"]);

  const missingId = resolve("conv-1", [{ action: "pause", text: "暂停调研", target: "调研", targetConversationId: "conv-missing" }], catalog);
  assert.ok(!Array.isArray(missingId) && missingId.kind === "clarify");

  const byTargetId = resolve("conv-1", [{ action: "pause", text: "暂停", target: "conv-2" }], catalog);
  assert.deepEqual(byTargetId, ["conv-2"]);
});

test("交还页面没恢复成功：待核实的步骤还在；接管时补发的文件交还后读得到", async () => {
  const mod = await loadBundled<SessionModule>("agent/src/session.ts");
  const { TaskResultBook } = await import("./task-results.js");
  const make = (prompt: () => Promise<void>) => {
    const session = new mod.BrowserAgentSession({ ...makeFakeLoop(), prompt } as never, null, { emit: () => {}, setStatus: () => {} }, makeModels(), 100) as unknown as import("./session.js").BrowserAgentSession;
    const book = new TaskResultBook();
    (book as unknown as { items: unknown[] }).items = [{ id: "s1", description: "点提交", status: "unknown", tool: "click", evidence: null }];
    session.bindTaskResults({ getSnapshot: () => ({ results: book.list() }), register: () => {}, releasableAfterHandback: () => book.releasableAfterHandback(), releaseAfterHandback: (ids: string[]) => book.releaseAfterHandback(ids) } as never);
    session.holdForUser();
    return { session, book };
  };
  const { session, book } = make(async () => { throw new Error("模型没有回应"); });
  (session as unknown as { userAttachments(): unknown[] }).userAttachments();
  session.queueSteerForResume("再看看这份", undefined, [{ type: "file", id: "f1", name: "later.txt", mimeType: "text/plain", size: 3, sha256: "a".repeat(64), format: "text", text: "全文" }] as never);
  assert.equal(book.list().length, 1);
  assert.equal(await session.continueAfterHandback({ tabId: 1, title: "", url: "https://a.example/" }, "快照"), false);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(book.list().map(item => [item.id, item.status]), [["s1", "unknown"]]);
  assert.deepEqual((session as unknown as { userAttachments(): Array<{ name: string }> }).userAttachments().map(file => file.name), ["later.txt"]);
});

test("补充没送到：那份文件读不到；之前已经收下的同一份还在", async () => {
  const mod = await loadBundled<SessionModule>("agent/src/session.ts");
  const file = (id: string) => ({ type: "file", id, name: `${id}.txt`, mimeType: "text/plain", size: 3, sha256: "a".repeat(64), format: "text", text: "全文" });
  let broken = false;
  const session = new mod.BrowserAgentSession({ ...makeFakeLoop(), isStreaming: true, steer: async () => { if (broken) throw new Error("队列坏了"); return "queued"; } } as never, null, { emit: () => {}, setStatus: () => {} }, makeModels(), 100) as unknown as import("./session.js").BrowserAgentSession;
  await session.steerCurrentTask("增加一列", undefined, [file("a")] as never);
  broken = true;
  await assert.rejects(session.steerCurrentTask("换成英文", undefined, [file("a"), file("b")] as never), /没有送到/);
  assert.deepEqual(session.userAttachments().map(item => item.id), ["a"]);
  broken = false;
  const many = Array.from({ length: 15 }, (_, i) => file(`m${i}`));
  await session.steerCurrentTask("都看看", undefined, many as never);
  broken = true;
  await assert.rejects(session.steerCurrentTask("还有一份", undefined, [file("z")] as never), /没有送到/);
  assert.deepEqual(session.userAttachments().map(item => item.id), ["a", ...many.map(item => item.id)]);
});

test("交还期间才核实到的步骤，交还成功后不会被一起放掉", async () => {
  const { TaskResultBook } = await import("./task-results.js");
  const book = new TaskResultBook();
  const step = (id: string) => ({ id, description: id, status: "unknown", tool: "click", evidence: { toolCallId: id, tool: "click", target: null, member: "default", runId: "r1", observedAt: 1 } });
  (book as unknown as { items: unknown[] }).items = [step("s1"), step("s2")];
  const ids = book.releasableAfterHandback().map(item => item.id);
  book.resolveLateResult({ toolCallId: "s2", runId: "r1", ok: true });
  book.releaseAfterHandback(ids);
  assert.deepEqual(book.list().map(item => [item.id, item.status]), [["s2", "satisfied"]]);
});

test("页面同址刷新后不把两个文档拼在一起；用户中止可取消快照",async()=>{
  const mod=await loadBundled<SessionModule>("agent/src/session.ts");
  const context={tabId:7,url:"https://example.com/a",title:"Alpha"};
  let signal:AbortSignal|undefined;
  const rpc={
    call:async(name:string,...args:unknown[])=>{
      if (name==="snapshot") {signal=args[6] as AbortSignal;return {text:"当前状态",url:context.url,documentId:"new"};}
      return {text:"旧正文",totalChars:3,url:context.url,documentId:"old"};
    },drainTabActivity(){},
  } as unknown as ToolRpc;
  const session=new mod.BrowserAgentSession(makeFakeLoop(),null,{emit(){},setStatus(){}},makeModels(),100,null,rpc);
  const read=session.readUserPageForPrompt as (ctx:typeof context,phase:"task")=>Promise<string|null>;
  const result=await read.call(session,context,"task");
  assert.ok(!result?.includes("旧正文"));
  assert.ok(signal);
});

test("正文提取器为空时提供完整且未截断的无障碍正文",async()=>{
  const mod=await loadBundled<SessionModule>("agent/src/session.ts");
  const context={tabId:7,url:"https://example.com/a",title:"Alpha"};
  const text="正文".repeat(900)+"末尾原文";
  const rpc={call:async(name:string)=>name==="snapshot"?
    {text:"tree head",url:context.url,textEvidence:{truncated:false,fragments:[{id:"1",kind:"text",text}]}}:
    {text:"",totalChars:0,url:context.url}} as unknown as ToolRpc;
  const session=new mod.BrowserAgentSession(makeFakeLoop(),null,{emit(){},setStatus(){}},makeModels(),100,null,rpc);
  const read=session.readUserPageForPrompt as (ctx:typeof context,phase:"task")=>Promise<string|null>;
  assert.match(await read.call(session,context,"task")??"",/末尾原文/);
});

test("跨三页后重返未变化的页面，核对仍能读到其正文",async()=>{
  const mod=await loadBundled<SessionModule>("agent/src/session.ts");
  const context={tabId:7,url:"https://example.com/a",title:"Alpha"};
  const rpc={call:async()=>({text:"销量 4700",totalChars:7,url:context.url})} as unknown as ToolRpc;
  const session=new mod.BrowserAgentSession(makeFakeLoop(),null,{emit(){},setStatus(){}},makeModels(),100,null,rpc);
  const read=session.readUserPageForPrompt as (ctx:typeof context,phase:"task")=>Promise<string|null>;
  const ledger=session.goalLedger as import("./goal-ledger.js").GoalLedger;
  ledger.record("page_at_start",await read.call(session,context,"task")??"");
  ledger.record("page_at_start","第二页");ledger.record("page_at_start","第三页");
  ledger.record("page_at_start",await read.call(session,context,"task")??"");
  const data=ledger.input({snapshot:null,goal:"销量",requestStartedAt:0,copies:[],files:[],lastReply:"4700",tabId:7,page:null,userTookOver:false});
  assert.ok(data.observations?.some(o=>o.text.includes("4700")));
});

test("预读取消时原生快照调用也被取消",async()=>{
  const mod=await loadBundled<SessionModule>("agent/src/session.ts");
  let signal:AbortSignal|undefined,done!:(value:null)=>void;
  const rpc={drainTabActivity(){},call:async(name:string,...args:unknown[])=>{
    if(name!=="snapshot")return null;
    signal=args[6] as AbortSignal;
    return new Promise<null>(resolve=>{done=resolve;});
  }} as unknown as ToolRpc;
  const session=new mod.BrowserAgentSession(makeFakeLoop(),null,{emit(){},setStatus(){}},makeModels(),100,null,rpc);
  const read=(session.readUserPageForPrompt as Function).call(session,{url:"https://example.org/",tabId:5,title:"Doc"},"task");
  (session.abort as Function).call(session);
  done(null);
  await read;
  assert.equal(signal?.aborted,true);
});

test("冷启动按已写下的上下文去重，未写入的补充仍在下次提供",async()=>{
  const {ProductContext}=await import("./product-context.js");
  const {RUN_CONTEXT_HEADER}=await import("./context-fit.js");
  const previous={role:"user",text:"整理文件"},later={role:"user",text:"只看日期"};
  const message={role:"user",content:RUN_CONTEXT_HEADER+"\n"+JSON.stringify({task:{runId:"r",goal:"整理文件"},conversationHistory:[previous]})};
  const product=Object.assign(new ProductContext(),{history:()=>[message]});
  const get=Reflect.get(product,"newTurns").bind(product);
  assert.deepEqual(get([previous,later]),[later]);
  assert.deepEqual(get([previous,later]),[later]);
});

test("开始读页时先到的补充与原请求一起送出",async()=>{
  const mod=await loadBundled<SessionModule>("agent/src/session.ts");
  const sent:string[]=[];
  const loop=Object.assign(makeFakeLoop(),{prompt:async(text:string)=>{sent.push(text);},steer:async()=>{throw Error("不应单独启动");}});
  const session=new mod.BrowserAgentSession(loop,null,{emit(){},setStatus(){}},makeModels(),100);
  let ready!:()=>void;
  const pending=new Promise<void>(resolve=>{ready=resolve;});
  Object.assign(session,{
    readInitialPage:async()=>null,readOpenTabsForPrompt:async()=>null,openSavedPages:async()=>null,
    isDirectWholePageTranslation:()=>false,mentionedPagesText:(pages:unknown[])=>pages?pending.then(()=>"指定页面"):Promise.resolve(""),
  });
  const launch=(session.promptWithFreshPageObservation as Function).call(session,loop,"整理清单",undefined,[]);
  const extra=(session.steerCurrentTask as Function).call(session,"只保留第一列",undefined,undefined,{pages:[{tabId:1,title:"产品",url:"https://example.org/"}]});
  await new Promise(done=>setImmediate(done));
  const premature=sent.length;
  ready();
  await Promise.allSettled([launch,extra]);
  assert.equal(premature,0);
  assert.equal(sent.length,1);
  assert.match(sent[0]!,/整理清单[\s\S]*只保留第一列[\s\S]*指定页面/);
});

test("反复找不到控件时，普通回复和部分交付都等核对",async()=>{
  const mod=await loadBundled<SessionModule>("agent/src/session.ts");
  const ladder=new ExploreLadderPolicy(),ext=captureExtension(ladder.extension());
  const session=new mod.BrowserAgentSession(makeFakeLoop(),null,{emit(){},setStatus(){}},makeModels(),100);
  session.exploreLadder=ladder;
  const holds=(event:object)=>(session.holdsAnswer as Function).call(session,event);
  assert.equal(holds({kind:"text_delta"}),false);
  for(const target of ["a","b"]) ext.emit("tool_result",{toolName:"click",input:{target},content:[],details:{menuOpened:true,menuExpanded:true},isError:false});
  assert.ok(holds({kind:"text_delta"}));
  assert.ok(holds({kind:"user_delivery",delivery:{kind:"finding"}}));
  assert.equal(holds({kind:"user_delivery",delivery:{kind:"ack"}}),false);
});

test("恢复等待正文的任务时，仅看到导航栏不能解除限制",async()=>{
  const mod=await loadBundled<SessionModule>("agent/src/session.ts");
  const context={tabId:1,title:"文章",url:"https://example.org/article"};
  const rpc={setPageTarget(){},call:async(name:string)=>name==="page_text"?{...context,text:"",totalChars:0}:{...context,text:"导航栏"}} as unknown as ToolRpc;
  const loop=makeFakeLoop();
  const session=new mod.BrowserAgentSession(loop,null,{emit(){},setStatus(){}},makeModels(),100,null,rpc);
  (session.setSourcePreparation as Function).call(session,true);
  await (session.resumeInterruptedTask as Function).call(session,{state:"interrupted",runId:"r",goal:"总结全文"},context);
  assert.equal(session.isSourcePreparationOnly,true);
});

test("探索后完成填写，稍后生成的结论不能越过此前暂存的文字", async () => {
  const mod = await loadBundled<SessionModule>("agent/src/session.ts");
  const ladder = new ExploreLadderPolicy();
  const ext = captureExtension(ladder.extension());
  const visible:string[] = [];
  const session = new mod.BrowserAgentSession(makeFakeLoop(), null, {emit(){},setStatus(){}},makeModels(),100);
  session.exploreLadder = ladder;
  session.passVoiceGate = (event:{delta:string}) => visible.push(event.delta);
  const gate = session.answerGate as {runStarted():void; settle():void};
  const emit = (delta:string) => (session.emitGatedUiEvent as Function).call(session,{kind:"text_delta",delta});
  gate.runStarted();
  for (const target of ["a","b"]) ext.emit("tool_result",{toolName:"click",input:{target},content:[],details:{menuOpened:true,menuExpanded:true},isError:false});
  emit("正在查找。");
  ladder.completed("fill");
  emit("填好了。");
  gate.settle();
  assert.deepEqual(visible,["正在查找。","填好了。"]);
  gate.runStarted();
  emit("新回答");
  assert.equal(visible.at(-1),"新回答");
});
