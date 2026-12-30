import assert from "node:assert/strict";
import { test } from "node:test";
import { loadBundled } from "../../scripts/checks/bundled.js";
import { makeLoop, makeModels } from "../../scripts/acceptance/fixtures/agent-session.js";
import { toolStartForUi } from "../../shared/tool-event-for-ui.js";
import { toolEndForUi } from "../../shared/user-facing.js";
import { projectTaskView } from "../../shared/task-view.js";
import type { AgentUiEvent, HeldReason } from "../../shared/protocol.js";
import { ToolRpc } from "./rpc.js";
import { TaskProgress } from "./task-progress.js";
import { TaskResultBook } from "./task-results.js";
import { createBrowserTools } from "./tools.js";

const { BrowserAgentSession } = await loadBundled<typeof import("./session.js")>("agent/src/session.ts");

type Args = Record<string, unknown>;
type Answer = { ok?: Args; held?: HeldReason; refused?: string; silent?: true };
type Path = "main" | "program" | "direct";
type ToolEnd = Extract<AgentUiEvent, { kind: "tool_end" }>;
const PATHS: Path[] = ["main", "program", "direct"];
const TAB = { id: 1, tabId: 1, url: "https://example.test/order", title: "订单", windowId: 1, active: true, working: true };
const METHOD: Record<string, string> = { click: "click", fill: "fill", type_text: "typeText", tabs: "tabs" };
// WHY: a program reports each step under the call it dispatched, not under the tool the model would name.
const STEP_NAME: Record<string, string> = { tabs: "close_tab" };

// WHY: only the extension is played here. Calls, forwarding and the event rewriting before the task sees them are the product's own.
function world() {
  const progress = new TaskProgress("c");
  progress.request("现在帮我把订单提交了", { tabId: 1, url: TAB.url, title: TAB.title });
  progress.observe({ type: "agent_event", event: { kind: "agent_start" } });
  const answers: Answer[] = [];
  const waiting: string[] = [];
  const ends: ToolEnd[] = [];
  const rpc = new ToolRpc(frame => {
    if (frame.type !== "tool_call") return;
    queueMicrotask(() => {
      if (frame.name === "list_tabs") return void rpc.handleResult(frame.id, true, { tabs: [TAB] }, undefined, "executed");
      if (frame.name === "snapshot") return void rpc.handleResult(frame.id, true, { ...TAB, text: "页面", totalChars: 2 }, undefined, "executed");
      const answer = answers.shift() ?? {};
      if (answer.silent) return void waiting.push(frame.id);
      if (answer.held) rpc.handleResult(frame.id, false, { heldReason: answer.held }, "没有执行", "not_executed");
      else if (answer.refused) rpc.handleResult(frame.id, false, undefined, answer.refused, "not_executed");
      else rpc.handleResult(frame.id, true, answer.ok ?? {}, undefined, "executed");
    });
  });
  let session: import("./session.js").BrowserAgentSession;
  const tools = createBrowserTools(rpc, undefined, undefined, { epoch: () => 0, canWrite: id => session.canWriteCurrentInput(id), onStep: step => session.observeProgramStep(step) });
  let notify: (event: unknown) => unknown = () => {};
  const loop = makeLoop({
    agent: { state: { messages: [], tools }, continue: async () => {}, waitForIdle: async () => {} },
    subscribe: (handler: typeof notify) => { notify = handler; return () => {}; },
    getActiveToolNames: () => tools.map(tool => tool.name),
  });
  const emit = (event: AgentUiEvent) => {
    if (event.kind === "tool_end") ends.push(event);
    progress.observe({ type: "agent_event", event: event.kind === "tool_start" ? toolStartForUi(event) : event.kind === "tool_end" ? toolEndForUi(event) : event });
  };
  session = new (BrowserAgentSession as unknown as new (...args: unknown[]) => typeof session)(loop, null, { emit, setStatus() {} }, makeModels(), 100, null, rpc);
  Object.assign(session, { conversationSnapshot: () => progress.snapshot() });
  (session as unknown as { subscribeEvents(): void }).subscribeEvents();
  let calls = 0;

  const main = async (name: string, args: Args) => {
    const toolCallId = "m" + ++calls;
    await notify({ type: "tool_execution_start", toolCallId, toolName: name, args });
    try {
      const result = await tools.find(tool => tool.name === name)!.execute(toolCallId, args as never, new AbortController().signal, undefined, undefined as never);
      await notify({ type: "tool_execution_end", toolCallId, toolName: name, result, isError: false });
    } catch (error) {
      await notify({ type: "tool_execution_end", toolCallId, toolName: name, result: { content: [{ type: "text", text: (error as Error).message }], details: {} }, isError: true });
    }
  };

  const run = async (path: Path, name: string, args: Args, answer: Answer = {}) => {
    answers.push(answer);
    const before = ends.length;
    if (path === "main") await main(name, args);
    else if (path === "program") await main("browser_run", { code: "await browser." + METHOD[name] + "(" + JSON.stringify(args) + ")" });
    else await session.executeRealtimeBrowserTool(name, args, new AbortController().signal).catch(() => {});
    const end = ends.slice(before).find(event => event.name === (path === "program" ? STEP_NAME[name] ?? name : name));
    assert.ok(end, path + " 没有报告 " + name);

    return end;
  };

  // WHY: the connection drops before the extension answers, so its outcome arrives as a late result.
  const late = async (name: string, args: Args, answer: Answer) => {
    answers.push({ silent: true });
    const done = main(name, args);
    while (!waiting.length) await new Promise(resolve => setImmediate(resolve));
    rpc.rejectAll(Object.assign(new Error("连接断开，结果未知。"), { executionFact: "unknown" as const }));
    await done;
    const id = waiting.shift()!;
    if (answer.silent) return;
    if (answer.held) rpc.handleResult(id, false, { heldReason: answer.held }, "没有执行", "not_executed");
    else if (answer.refused) rpc.handleResult(id, false, undefined, answer.refused, "not_executed");
    else rpc.handleResult(id, true, answer.ok ?? {}, undefined, "executed");
  };

  const reread = () => main("snapshot", {});
  const settle = () => { progress.observe({ type: "agent_event", event: { kind: "agent_end" } }); return { unrun: progress.snapshot().unrunAttempts ?? [], view: projectTaskView(progress.snapshot()) }; };

  return { run, late, reread, settle, progress };
}

for (const path of PATHS) {
  for (const held of ["send_unverified", "send_changed", "commit_declined"] as const) {
    test(`被拦下（${held}）后换了编号、用户确认发出：${path} 路径清掉旧记录`, async () => {
      const w = world();
      await w.run(path, "click", { target: "@e12", label: "发送" }, { held });
      await w.reread();
      await w.run(path, "click", { target: "@e31", label: "发送" }, { ok: { sendConfirmed: true } });
      const { unrun, view } = w.settle();
      assert.deepEqual(unrun, [], "已经发出去了，不能还写着没发");
      assert.equal(view.resumable, false);
    });
  }

  test(`付款被拦下后点了别的按钮：${path} 路径仍停在付款前`, async () => {
    const w = world();
    await w.run(path, "click", { target: "@5", label: "立即支付" }, { held: "pay" });
    await w.reread();
    await w.run(path, "click", { target: "@9", label: "关闭弹窗" });
    const { unrun, view } = w.settle();
    assert.deepEqual(unrun.map(attempt => attempt.heldReason), ["pay"]);
    assert.equal(view.resumable, true);
  });
}

const OUTCOMES: Array<[string, string, Args, Answer]> = [
  ["付款闸门", "click", { target: "@5" }, { held: "pay" }],
  ["确认后发出", "click", { target: "@5" }, { ok: { sendConfirmed: true } }],
  ["填完按了回车", "fill", { target: "@3", value: "a", submit: true }, { ok: { filled: true, submit: { pressed: true } } }],
  ["读回对不上", "fill", { target: "@3", value: "a" }, { ok: { filled: true, readback: { name: "备注", match: "different", requested: "a", observed: "b" } } }],
  ["普通拒绝", "click", { target: "@5" }, { refused: "目标不在页面上，本次没有执行。" }],
  ["关掉标签页", "tabs", { action: "close", tabId: 1 }, { ok: { closed: true, tabId: 1 } }],
];

for (const [title, name, args, answer] of OUTCOMES) {
  test(`同一结果三条路径带的事实一致：${title}`, async () => {
    const facts = async (path: Path) => {
      const { heldReason, sendConfirmed, submitPressed, readback, reason, closedTabId, executionFact } = await world().run(path, name, args, answer);

      return { heldReason, sendConfirmed, submitPressed, readback, reason, closedTabId, executionFact };
    };
    const expected = await facts("main");
    assert.deepEqual(await facts("program"), expected, "程序步骤");
    assert.deepEqual(await facts("direct"), expected, "面板和语音直调");
  });
}

test("超时后迟到的结果说停在付款前：仍按付款记", async () => {
  const w = world();
  await w.late("click", { target: "@5", label: "立即支付" }, { held: "pay" });
  assert.deepEqual(w.settle().unrun.map(attempt => attempt.heldReason), ["pay"]);
});

test("超时后迟到的结果说用户确认后发出了：之前没发的记录一起清掉", async () => {
  const w = world();
  await w.run("main", "click", { target: "@e12", label: "发送" }, { held: "send_unverified" });
  await w.reread();
  await w.late("click", { target: "@e31", label: "发送" }, { ok: { sendConfirmed: true } });
  assert.deepEqual(w.settle().unrun, []);
});

const DIFFERS = "「同意」在助手上次填写后被改过，和当时写的不一样，本次写入未生效。只有用户在消息里要求改这一栏时才改：那就照原样再写一次。";
const BARE: Array<[string, string, Args, Args]> = [
  ["按坐标点击", "click", { point: [812, 640] }, { point: [30, 40] }],
  ["往当前焦点输入", "type_text", { text: "张三" }, { text: "李四" }],
];

for (const path of PATHS) {
  for (const [title, name, args, other] of BARE) {
    test(`${title}被拒后照原样重试做成，没重读页面：${path} 路径不再记着没做`, async () => {
      const w = world();
      await w.run(path, name, args, { refused: DIFFERS });
      await w.run(path, name, args);
      const { unrun, view } = w.settle();
      assert.deepEqual(unrun, []);
      assert.equal(view.resumable, false, "已经做完的不能再让人接着做");
    });

    test(`${title}被拒后换了内容做成，没重读页面：${path} 路径原来那次仍记着`, async () => {
      const w = world();
      await w.run(path, name, args, { refused: DIFFERS });
      await w.run(path, name, other);
      assert.equal(w.settle().unrun.length, 1);
    });

    for (const held of ["pay", "commit_declined", "send_unverified"] as const) {
      test(`${title}停下等用户（${held}）后照原样再来一次：${path} 路径仍记着`, async () => {
        const w = world();
        await w.run(path, name, args, { held });
        await w.run(path, name, args);
        assert.deepEqual(w.settle().unrun.map(attempt => attempt.heldReason), [held]);
      });
    }
  }
}

test("换一条路径照原样重试也算同一次，记下的标记不含填过的字", async () => {
  const w = world();
  await w.run("program", "type_text", { text: "只在这一次里出现的内容" }, { refused: DIFFERS });
  assert.doesNotMatch(JSON.stringify(w.progress.snapshot()), /只在这一次里出现的内容/);
  await w.run("main", "type_text", { text: "只在这一次里出现的内容" });
  assert.deepEqual(w.settle().unrun, []);
});

test("超时后迟到的结果说没执行，照原样重试做成：记录清掉", async () => {
  const w = world();
  await w.late("click", { point: [812, 640] }, { refused: DIFFERS });
  assert.equal(w.settle().unrun.length, 1);
  await w.run("main", "click", { point: [812, 640] });
  assert.deepEqual(w.settle().unrun, []);
});

test("结果不明后再试一次，迟到的结果说这次没执行：上一次仍记着结果不明", async () => {
  const w = world();
  await w.late("click", { target: "@5", label: "发送" }, { silent: true });
  const before = w.progress.snapshot().results!;
  assert.deepEqual(before.map(item => item.status), ["unknown"]);
  await w.reread();
  await w.late("click", { target: "@5", label: "发送" }, { refused: "目标不在页面上，本次没有执行。" });
  assert.deepEqual(w.progress.snapshot().results, before, "第一次可能已经发出去了，不能跟着这次重试一起抹掉");
});

test("翻译失败后再试时停了回音，迟到的结果说没执行：原来的失败照旧记着", async () => {
  const results = new TaskResultBook(() => 1);
  const call = { name: "page_translation", target: null, member: "main", runId: "r", effectful: true };
  const attempt = (toolCallId: string, executionFact: "executed" | "unknown") => {
    results.noteStart({ ...call, toolCallId });
    results.noteEnd({ ...call, toolCallId, failed: true, executionFact, reason: "页面没有反应" });
  };
  attempt("a", "executed");
  const failed = results.list();
  assert.deepEqual(failed.map(item => item.status), ["blocked"]);
  attempt("b", "unknown");
  assert.deepEqual(results.list().map(item => item.status), ["unknown"]);
  results.resolveLateResult({ toolCallId: "b", runId: "r", ok: false, executionFact: "not_executed" });
  assert.deepEqual(results.list(), failed);
});

test("结果不明的重试还没回音时点了继续，迟到的结果说没执行：上一次仍记着", () => {
  const results = new TaskResultBook(() => 1);
  const call = { name: "click", target: "@5", member: "main", runId: "r" };
  const attempt = (toolCallId: string) => {
    results.noteStart({ ...call, toolCallId });
    results.noteEnd({ ...call, toolCallId, failed: true, executionFact: "unknown", reason: "连接断开" });
  };
  attempt("a");
  const first = results.list();
  attempt("b");
  results.restore({ results: results.list(), runId: "r" });
  results.resolveLateResult({ toolCallId: "b", runId: "r", ok: false, executionFact: "not_executed" });
  assert.deepEqual(results.list(), first);
});

test("只有一次尝试时点了继续，迟到的结果说没执行：照旧撤掉", () => {
  const results = new TaskResultBook(() => 1);
  const call = { name: "click", target: "@5", member: "main", runId: "r", toolCallId: "a" };
  results.noteStart(call);
  results.noteEnd({ ...call, failed: true, executionFact: "unknown", reason: "连接断开" });
  results.restore({ results: results.list(), runId: "r" });
  results.resolveLateResult({ toolCallId: "a", runId: "r", ok: false, executionFact: "not_executed" });
  assert.deepEqual(results.list(), []);
  assert.equal(results.unrunAttempts().length, 1);
});
