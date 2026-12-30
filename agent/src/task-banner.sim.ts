import assert from "node:assert/strict";
import { test } from "node:test";
import { runBrowserProgram } from "./browser-program.js";
import { loadBundled } from "../../scripts/checks/bundled.js";
import { TaskProgress } from "./task-progress.js";
import type { AgentUiEvent } from "../../shared/protocol.js";
import { projectTaskView } from "../../shared/task-view.js";
import { plainToolError } from "../../shared/user-facing.js";
import { buildResumeSummary } from "../../extension/src/sidepanel/resume-entry.js";
import { ConversationManager } from "./conversation-manager.js";
import type { HeldReason } from "../../shared/protocol.js";

const YIELD = "你刚才手动操作了这一页，已暂停原定操作以便按最新页面状态继续。";
const ORDER = "现在帮我把订单提交了";

type Fact = "not_executed" | "executed" | "unknown";

const { BrowserAgentSession } = await loadBundled<typeof import("./session.js")>("agent/src/session.ts");

function world() {
  const progress = new TaskProgress("c");
  const emit = (event: AgentUiEvent) => progress.observe({ type: "agent_event", event });
  progress.request(ORDER, { tabId: 1, url: "https://httpbin.org/forms/post", title: "form" });
  emit({ kind: "agent_start" });
  let calls = 0;

  const step = (name: string, params: Record<string, unknown>, failure?: { error: string; fact: Fact; held?: HeldReason }) => {
    const toolCallId = `t${++calls}`;
    emit({ kind: "tool_start", toolCallId, name, params });
    const reason = failure && !failure.held ? plainToolError(failure.error) : "";
    emit({ kind: "tool_end", toolCallId, name, isError: !!failure, executionFact: failure?.fact ?? "executed", ...(reason ? { reason } : {}), ...(failure?.held ? { heldReason: failure.held } : {}) });
  };

  // WHY: a real browser program, so the steps reach the task through the session's own forwarding.
  const program = async (code: string, refuse: (name: string, params: Record<string, unknown>) => { error: string; fact: Fact } | undefined) => {
    const id = `run${++calls}`;
    const facts = new Map<string, Fact>();
    let ran = false;
    const session = {
      goalLedger: { observeProgramStep() {} }, noteTyped() {}, emitReadObservation() {}, callbacks: { emit },
      rpc: { getExecutionFact: (stepId: string) => facts.get(stepId), heldReason: () => undefined },
    };
    emit({ kind: "tool_start", toolCallId: id, name: "browser_run", params: { code } });
    let error = "";

    try {
      await runBrowserProgram({
        code, id,
        call: async (name, params, stepId) => {
          const failure = refuse(name, params as Record<string, unknown>);
          facts.set(stepId!, failure?.fact ?? "executed");
          if (failure) throw Object.assign(new Error(failure.error), { executionFact: failure.fact });
          ran = true;
          return {};
        },
        onStep: (programStep) => BrowserAgentSession.prototype.observeProgramStep.call(session as never, programStep),
      });
    } catch (thrown) {
      error = (thrown as Error).message;
    }

    const reason = error ? plainToolError(error) : "";
    emit({ kind: "tool_end", toolCallId: id, name: "browser_run", isError: !!error, executionFact: ran ? "executed" : "not_executed", ...(reason ? { reason } : {}) });
  };

  const deliver = (unfinished: string[]) => emit({ kind: "user_delivery", delivery: { id: `d${++calls}`, runId: progress.currentRunId()!, conversationId: "c", kind: "finding", text: "做了一部分", composedAt: Date.now(), status: "composed", unfinished } });
  const end = () => emit({ kind: "agent_end" });
  const view = () => projectTaskView(progress.snapshot());
  const summary = () => buildResumeSummary(view());

  return { progress, emit, step, program, deliver, end, view, summary };
}

function assertNotCalledFailure(w: ReturnType<typeof world>): void {
  const summary = w.summary();

  if (summary.visible) assert.doesNotMatch(summary.line, /没做成/);
  assert.doesNotMatch(w.view().waiting?.text ?? "", /没做成/);
}

const yieldOn = (target: string) => (_name: string, params: Record<string, unknown>) => params.target === target ? { error: YIELD, fact: "not_executed" as const } : undefined;

const FORM = `await browser.fill({target:"@3",value:"a"}); await browser.fill({target:"@4",value:"b"}); await browser.click({target:"@9"}); await browser.click({target:"@10"});`;

test("程序里一步让步、之后点提交被用户拒绝：提示条和等待原因都不说没做成", async () => {
  const w = world();
  await w.program(`await browser.read_element({target:"@3"});`, () => ({ error: "NOT_READY: 条件未满足：@3 的 value 当前为 \"\"", fact: "not_executed" }));
  await w.program(FORM, yieldOn("@10"));
  w.deliver([ORDER]);
  w.end();
  assert.equal(w.summary().line, `还没做：${ORDER}`);
  assertNotCalledFailure(w);

  w.progress.interrupt("manual_continuation");
  w.progress.prepareResume();
  w.emit({ kind: "agent_start" });
  w.emit({ kind: "tool_start", toolCallId: "submit", name: "click", params: { target: "@76", label: "按当前表单提交并查看回执" } });
  w.emit({ kind: "tool_end", toolCallId: "submit", name: "click", isError: true, executionFact: "not_executed", heldReason: "commit_declined" });
  w.end();
  assert.equal(w.summary().visible, false);
  assert.deepEqual(w.view().outstanding, []);
  assertNotCalledFailure(w);
});

test("没执行的尝试不是还没办的事：没有声明时不挂提示条，也不能续做", async () => {
  const w = world();
  await w.program(FORM, yieldOn("@10"));
  w.step("click", { target: "@76", label: "提交" }, { error: "你选择先不要", fact: "not_executed" });
  w.end();
  assert.deepEqual(w.view().outstanding, []);
  assert.equal(w.view().resumable, false);
  assert.equal(w.summary().visible, false);
  assert.equal(w.view().waiting, null);
});

test("换定位做成后不再挂提示条", () => {
  const w = world();
  w.step("click", { target: "@10" }, { error: YIELD, fact: "not_executed" });
  w.step("snapshot", {});
  w.step("click", { target: "input[value=bacon]" });
  w.end();
  assert.equal(w.summary().visible, false);
});

test("整个程序一步都没执行成，也只是一次尝试", async () => {
  const w = world();
  await w.program(`await browser.click({target:"@10"});`, yieldOn("@10"));
  w.end();
  assert.equal(w.summary().visible, false);
  assert.equal(w.view().waiting, null);
});

test("用户改了要求后，没执行的尝试不会变成待办", () => {
  const w = world();
  w.step("click", { target: "@10" }, { error: YIELD, fact: "not_executed" });
  w.progress.reviseResults();
  assert.deepEqual(w.view().outstanding, []);
});

test("真的执行失败且没有声明：直说一句，不带选择器，不重复动词", () => {
  const w = world();
  w.step("snapshot", {}, { error: "something odd happened", fact: "unknown" });
  w.end();
  assert.equal(w.summary().line, "有一步没做成");
});

test("程序里真的失败过一步，外层不再另记，提示仍在", async () => {
  const w = world();
  await w.program(`await browser.snapshot({});`, () => ({ error: "页面文档已变化", fact: "unknown" }));
  w.end();
  assert.equal(w.summary().line, "有一步没做成：页面变了");
});

test("结果未知的写入之后又被拒绝重试：仍然说结果未知", () => {
  const w = world();
  w.step("click", { target: "#submit" }, { error: "结果未知", fact: "unknown" });
  w.step("click", { target: "#submit" }, { error: "这一步的结果还没确认，没有重复执行", fact: "not_executed" });
  w.end();
  assert.match(w.summary().line, /^结果未知：/);
  assert.doesNotMatch(w.summary().line, /#submit/);
});

// WHY: the session list line and the task record come from the manager, so they are read from there.
function recorded(w: ReturnType<typeof world>): { ending: string; outcome: string | null } {
  const summary: { ending?: string } = {};
  let outcome: string | null = null;
  const manager = Object.assign(Object.create(ConversationManager.prototype), {
    progress: new Map([["c", w.progress]]), getTaskProgress: () => w.progress.snapshot(),
    entries: new Map([["c", { summary, runtime: { session: {} } }]]),
    saveCatalog() {}, emit() {},
    taskHistory: { record: async (entry: { outcome: string }) => { outcome = entry.outcome; }, patchDate: async () => {}, patchLabel: async () => {}, patchDone: async () => {} },
  });
  manager.recordTaskHistory("c");

  return { ending: summary.ending ?? "", outcome };
}

const notRun = (held?: HeldReason) => ({ error: "这一步没有做", fact: "not_executed" as const, ...(held ? { held } : {}) });

test("登记过的待办试了一次没做成：仍在清单里，之后做成了才消掉", () => {
  const w = world();
  w.progress.registerResults([{ id: "submit", description: "提交订单", tool: "click", target: null }, { id: "verify", description: "核对订单号", tool: "read_element", target: "#no" }]);
  w.step("click", { target: "@10" }, { error: YIELD, fact: "not_executed" });
  w.step("read_element", { target: "#no" }, { error: "NOT_READY: 条件未满足", fact: "not_executed" });
  w.end();
  assert.deepEqual(w.view().outstanding.map(item => item.description), ["提交订单", "核对订单号"]);
  assert.equal(w.view().resumable, true);
  assert.match(w.summary().line, /^还没做：提交订单/);
  assert.equal(recorded(w).outcome, "partial");

  w.step("click", { target: "@11" });
  w.step("read_element", { target: "#no" });
  assert.deepEqual(w.view().outstanding, []);
});

for (const [held, wording] of [["pay", /付款/], ["commit_timeout", /还没做/], ["commit_left", /还没做/], ["timeout", /还没发/]] as const) {
  test(`停下等用户（${held}）：仍可继续，照实说在等什么，不记成做完`, () => {
    const w = world();
    w.step("click", { target: "@5", label: "立即支付" }, notRun(held));
    w.end();
    assert.deepEqual(w.view().outstanding, []);
    assert.equal(w.view().resumable, true);
    assert.equal(w.summary().visible, true);
    assert.match(w.summary().line, wording);
    assert.doesNotMatch(w.summary().line, /没做成|立即支付/);
    assert.deepEqual(recorded(w), { ending: "上次没做完", outcome: "partial" });

    const restored = new TaskProgress("c");
    restored.restoreResults(structuredClone(w.progress.snapshot()));
    assert.match(buildResumeSummary(projectTaskView(restored.snapshot())).line, wording);
  });
}

test("用户选了先不要：不挂提示条，也不记成做完", () => {
  const w = world();
  w.step("click", { target: "@76", label: "提交" }, notRun("commit_declined"));
  w.end();
  assert.equal(w.summary().visible, false);
  assert.deepEqual(recorded(w), { ending: "上次没做完", outcome: "partial" });
});

test("没执行的那一步后来做成了，或核对说做完了：记成做完", () => {
  const retried = world();
  retried.step("click", { target: "#pay" }, notRun("pay"));
  retried.step("click", { target: "#pay" });
  retried.end();
  assert.equal(retried.summary().visible, false);
  assert.equal(recorded(retried).ending, "做完了");

  const checked = world();
  checked.step("click", { target: "#pay" }, notRun("pay"));
  checked.end();
  checked.emit({ kind: "goal_check", status: "done" });
  assert.equal(checked.summary().visible, false);
  assert.equal(recorded(checked).ending, "做完了");
});

test("没执行的尝试换了定位做成后：记成做完，不留半截状态", () => {
  const w = world();
  w.step("click", { target: "e12" }, { error: YIELD, fact: "not_executed" });
  w.step("snapshot", {});
  w.step("click", { target: "e47" });
  w.end();
  assert.equal(w.view().resumable, false);
  assert.deepEqual(recorded(w), { ending: "做完了", outcome: "complete" });
});

test("记成没做完的，一定能说继续接着做", () => {
  for (const held of ["pay", "commit_declined", undefined] as const) {
    const w = world();
    w.step("click", { target: "@5" }, notRun(held));
    w.end();
    assert.equal(recorded(w).outcome === "partial", w.view().resumable, String(held));
  }
});

test("停在付款前，用户付完说继续：等待提示和续做入口不再留着", () => {
  const w = world();
  w.step("click", { target: "@5", label: "立即支付" }, notRun("pay"));
  w.end();
  w.progress.interrupt("manual_continuation");
  w.progress.prepareResume();
  w.emit({ kind: "agent_start" });
  w.step("snapshot", {});
  w.end();
  assert.equal(w.summary().visible, false);
  assert.equal(w.view().resumable, false);
  assert.equal(recorded(w).ending, "做完了");
});

test("接管中付完款再交还：等待提示不再留着", () => {
  const w = world();
  w.step("click", { target: "@5", label: "立即支付" }, notRun("pay"));
  w.emit({ kind: "agent_end" });
  w.progress.releaseAfterHandback([]);
  assert.equal(w.view().waiting, null);
  assert.equal(w.view().resumable, false);
});

test("逐项目标没做成时说出事项名", () => {
  const w = world();
  w.end();
  const goal = { id: "g", description: "提交订单", status: "blocked" as const };
  const summary = buildResumeSummary({ ...w.view(), goalsListed: true, results: [goal], outstanding: [goal] });
  assert.match(summary.line, /提交订单/);
});
