import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { Api, Model, Models } from "@earendil-works/pi-ai";
import { UNSAVED_FIELDS_ALERT } from "../../shared/effect.js";
import * as effectPolicy from "../../shared/effect-policy.js";
import type { AgentLoop, ModelPort } from "./agent-loop.js";
import { ExploreLadderPolicy } from "./explore-ladder.js";
import { NoProgressPolicy } from "./no-progress-policy.js";
import { GUIDE_STOPPED_TEXT, ToolRpc, guideResultForModel } from "./rpc.js";
import { RepeatedToolFailurePolicy } from "./tool-failure-policy.js";
import { createBrowserTools } from "./tools.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const { build } = createRequire(path.join(root, "extension/package.json"))("esbuild") as {
  build: (options: Record<string, unknown>) => Promise<{ outputFiles: Array<{ text: string }> }>;
};

async function loadBundledModule<T>(entryRel: string): Promise<T> {
  const pi = path.join(root, "node_modules/@earendil-works");
  const shims = path.join(root, "extension/src/inproc/shims");
  const out = await build({
    absWorkingDir: path.join(root, "extension"),
    entryPoints: [path.join(root, entryRel)],
    bundle: true,
    write: false,
    format: "esm",
    platform: "browser",
    target: "chrome120",
    define: { "process.env": "{}" },
    alias: {
      "@earendil-works/pi-ai": path.join(pi, "pi-ai/dist"),
      "@earendil-works/pi-agent-core": path.join(pi, "pi-agent-core/dist"),
      ws: path.join(shims, "ws.ts"),
      "node:crypto": path.join(shims, "node-crypto.ts"),
      "node:fs": path.join(shims, "node-fs.ts"),
      "node:fs/promises": path.join(shims, "node-fs.ts"),
      fs: path.join(shims, "node-fs.ts"),
      "fs/promises": path.join(shims, "node-fs.ts"),
      "node:path": path.join(shims, "node-path.ts"),
      "node:os": path.join(shims, "node-os.ts"),
      "node:http": path.join(shims, "node-http.ts"),
    },
  });
  const encoded = Buffer.from(out.outputFiles[0]!.text, "utf8").toString("base64");
  return import(`data:text/javascript;base64,${encoded}`) as Promise<T>;
}

const model: Model<Api> = {
  id: "fixture-model",
  name: "Fixture",
  api: "openai-completions",
  provider: "openai-codex",
  baseUrl: "https://example.invalid",
  reasoning: false,
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 128_000,
  maxTokens: 4_096,
};

const makeModels = (): ModelPort => {
  const pi = {
    getModel: (provider: string, id: string) => (provider === model.provider && id === model.id ? model : undefined),
    streamSimple: () => { throw new Error("unused"); },
    completeSimple: async () => { throw new Error("unused"); },
    getAvailable: () => [model],
  } as unknown as Models;
  return {
    pi,
    getModel: pi.getModel,
    getAvailable: async () => [model],
    streamSimple: pi.streamSimple,
    completeSimple: pi.completeSimple,
  };
};

type SessionModule = {
  BrowserAgentSession: new (
    session: AgentLoop | null,
    initError: string | null,
    callbacks: { emit: (event: unknown) => void; setStatus: (state: string) => void },
    models: ModelPort | null,
    handbackRestoreTimeoutMs?: number,
    memoryRuntime?: unknown,
    rpc?: ToolRpc | null,
  ) => Record<string, unknown>;
  createHostDirectCall?: (kind?: "display" | "peek", pageTranslationControl?: boolean) => { id: string; kind: string; pageTranslationControl: boolean };
  isHostDirectCallId?: (toolCallId: string | undefined) => boolean;
  unsavedFieldsSeenInMessages?: (messages: readonly { role: string; content?: unknown; details?: unknown }[]) => boolean;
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
  return {
    model,
    isStreaming: false,
    sessionId: "s-onto",
    systemPrompt: "",
    agent: { state: { messages, tools }, continue: async () => {}, waitForIdle: async () => {} },
    sessionManager: { appendCustomEntry: () => "id", getBranch: () => [] },
    subscribe: () => () => {},
    sendCustomMessage: async () => {},
    clearQueue: () => ({ steering: [], followUp: [] }),
    abort: async () => {},
    dispose: () => {},
    prompt: async () => {},
    steer: async () => "queued",
    setModel: async () => {},
    replaceHistory: async (turns: unknown[]) => { messages.splice(0, messages.length, ...turns); },
    getActiveToolNames: () => tools.map(tool => tool.name),
    getToolDefinition: () => undefined,
    setActiveToolsByName: () => {},
  } as unknown as AgentLoop;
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
  const mod = await loadBundledModule<SessionModule>("agent/src/session.ts");
  const tools = [{ name: "click" }, { name: "snapshot" }];
  const session = new mod.BrowserAgentSession(makeFakeLoop([], tools), null, { emit: () => {}, setStatus: () => {} }, makeModels(), 100);

  assert.equal("goalRepair" in session, false);
  assert.equal("inRunGuard" in session, false);
  assert.equal("sourcePreparationOnly" in session, false);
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
  const mod = await loadBundledModule<SessionModule>("agent/src/session.ts");
  assert.equal(typeof mod.createHostDirectCall, "function");
  assert.equal(typeof mod.isHostDirectCallId, "function");

  const registered = mod.createHostDirectCall!("display", true);
  assert.equal(mod.isHostDirectCallId!(registered.id), true);
  assert.equal(mod.isHostDirectCallId!("display-spoofed-by-model"), false);
  assert.equal(mod.isHostDirectCallId!(undefined), false);

  const session = new mod.BrowserAgentSession(makeFakeLoop(), null, { emit: () => {}, setStatus: () => {} }, makeModels(), 100);
  (session.bindConversationContext as (fn: () => unknown) => void)(() => ({
    goal: "test",
    state: "aborted",
    runId: "r1",
    controlVersion: 1,
    active: [],
    lastAction: null,
    results: [{ id: "res-1", description: "d", status: "pending", tool: "click", target: "#a" }],
    nextStep: { action: "stop", reason: "cancelled", allowWrites: false, delivery: "none", resultIds: [] },
  }));

  const assertTaskResultExecution = session.assertTaskResultExecution as (name: string, params: Record<string, unknown>, toolCallId?: string) => void;
  assert.throws(() => assertTaskResultExecution.call(session, "click", { target: "#a" }, "display-spoofed-by-model"));
  assert.doesNotThrow(() => assertTaskResultExecution.call(session, "click", { target: "#a" }, registered.id));

  const managerSource = readFileSync(path.join(root, "agent/src/conversation-manager.ts"), "utf8");
  assert.equal(managerSource.includes("startsWith('display-')"), false);
  assert.equal(managerSource.includes("isHostDirectCallId("), true);
});

test("V-3: declarative abortable user-wait tool capability replaces hardcoded guide_step checks", async () => {
  const trait = effectPolicy as unknown as {
    isAbortableUserWaitTool?: (name: string) => boolean;
    USER_WAIT_ABORTED_RESULT_TEXT?: string;
  };
  assert.equal(typeof trait.isAbortableUserWaitTool, "function");
  assert.equal(trait.isAbortableUserWaitTool!("guide_step"), true);
  assert.equal(trait.isAbortableUserWaitTool!("click"), false);
  assert.equal(trait.USER_WAIT_ABORTED_RESULT_TEXT, GUIDE_STOPPED_TEXT);

  const rewritten = guideResultForModel({
    role: "toolResult",
    toolCallId: "g1",
    toolName: "guide_step",
    content: [{ type: "text", text: "<harness>\n[error] Tool guide_step was aborted\n</harness>" }],
    isError: true,
    timestamp: 1,
  });
  assert.equal((rewritten.content[0] as { text: string }).text, trait.USER_WAIT_ABORTED_RESULT_TEXT);

  let cancelSent = false;
  const rpc = new ToolRpc(frame => {
    if (frame.type === "tool_cancel") cancelSent = true;
  });
  const ac = new AbortController();
  const promise = rpc.call("guide_step", { target: "#x", say: "click", step: 1 }, 5_000, undefined, undefined, undefined, "g2", ac.signal);
  ac.abort();
  await assert.rejects(promise, (err: Error & { executionFact?: string }) => {
    assert.equal(err.message, trait.USER_WAIT_ABORTED_RESULT_TEXT);
    assert.equal(err.executionFact, "not_executed");
    return true;
  });
  assert.equal(cancelSent, true);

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

  const toolsSource = readFileSync(path.join(root, "agent/src/tools.ts"), "utf8");
  const rpcSource = readFileSync(path.join(root, "agent/src/rpc.ts"), "utf8");
  const loopSource = readFileSync(path.join(root, "agent/src/durable-loop.ts"), "utf8");
  assert.equal(toolsSource.includes('name === "guide_step"'), false);
  assert.equal(rpcSource.includes('name === "guide_step"'), false);
  assert.equal(rpcSource.includes('toolName !== "guide_step"'), false);
  assert.equal(loopSource.includes('toolName === "guide_step"'), false);
});

test("III-3: structured unsavedFieldsAlerted avoids JSON.stringify and ignores assistant/user echoes", async () => {
  const mod = await loadBundledModule<SessionModule>("agent/src/session.ts");
  assert.equal(typeof mod.unsavedFieldsSeenInMessages, "function");

  assert.equal(mod.unsavedFieldsSeenInMessages!([
    { role: "user", content: "save it" },
    { role: "assistant", content: [{ type: "text", text: `Note: ${UNSAVED_FIELDS_ALERT}` }] },
  ]), false);

  assert.equal(mod.unsavedFieldsSeenInMessages!([
    { role: "user", content: "save it" },
    { role: "toolResult", content: [{ type: "text", text: `alert: ${UNSAVED_FIELDS_ALERT}` }] },
  ]), true);

  assert.equal(mod.unsavedFieldsSeenInMessages!([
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
  const alerted = session.unsavedFieldsAlerted as Set<string> | undefined;
  assert.ok(alerted instanceof Set);
  assert.equal(alerted!.has("run-unsaved"), true);

  const sessionSource = readFileSync(path.join(root, "agent/src/session.ts"), "utf8");
  assert.equal(sessionSource.includes("JSON.stringify(messages.slice("), false);
});

test("III-4: observation SHA-256 digest tracking hydrates once on cold restore and resets on replaceHistory", async () => {
  const mod = await loadBundledModule<SessionModule>("agent/src/session.ts");
  const context = { tabId: 7, url: "https://example.com/a", title: "Alpha" };
  const messages: Array<{ role: string; content: string }> = [];
  const fakeLoop = makeFakeLoop(messages);
  const rpc = {
    addLateResultListener: () => () => {},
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
  assert.ok(digests instanceof Set);
  assert.equal(digests!.has(createHash("sha256").update(first!).digest("hex")), true);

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

  const sessionSource = readFileSync(path.join(root, "agent/src/session.ts"), "utf8");
  assert.equal(sessionSource.includes(".includes(observation)"), false);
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
  const mod = await loadBundledModule<ConversationManagerModule>("agent/src/conversation-manager.ts");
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
