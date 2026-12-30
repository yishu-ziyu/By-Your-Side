import assert from "node:assert/strict";
import { test } from "node:test";
import { runBrowserProgram } from "./browser-program.js";
import { TaskProgress } from "./task-progress.js";
import { projectTaskView } from "../../shared/task-view.js";
import { buildResumeSummary } from "../../extension/src/sidepanel/resume-entry.js";
import { ConversationManager } from "./conversation-manager.js";
import type { AgentUiEvent, HeldReason } from "../../shared/protocol.js";

function world() {
  const progress = new TaskProgress("c");
  const emit = (event: AgentUiEvent) => progress.observe({ type: "agent_event", event });
  progress.request("现在帮我把订单提交了", { tabId: 1, url: "https://example.test/order", title: "订单" });
  emit({ kind: "agent_start" });
  let calls = 0;

  const step = (name: string, params: Record<string, unknown>, not?: { held?: HeldReason }, extra: { sendConfirmed?: true } = {}) => {
    const toolCallId = `t${++calls}`;
    emit({ kind: "tool_start", toolCallId, name, params });
    emit({ kind: "tool_end", toolCallId, name, isError: !!not, executionFact: not ? "not_executed" : "executed", ...(not?.held ? { heldReason: not.held } : {}), ...extra });
  };
  const end = () => emit({ kind: "agent_end" });
  const view = () => projectTaskView(progress.snapshot());
  const resume = () => { progress.interrupt("manual_continuation"); progress.prepareResume(); emit({ kind: "agent_start" }); };

  return { progress, emit, step, end, view, resume, summary: () => buildResumeSummary(view()) };
}

function recorded(w: ReturnType<typeof world>) {
  const summary: { ending?: string } = {};
  let entry: { outcome: string; unfinished: string[] } | undefined;
  const manager = Object.assign(Object.create(ConversationManager.prototype), {
    progress: new Map([["c", w.progress]]), getTaskProgress: () => w.progress.snapshot(),
    entries: new Map([["c", { summary, runtime: { session: {} } }]]),
    saveCatalog() {}, emit() {},
    taskHistory: { record: async (value: typeof entry) => { entry = value; }, patchDate: async () => {}, patchLabel: async () => {}, patchDone: async () => {} },
  });
  manager.recordTaskHistory("c");

  return { ending: summary.ending ?? "", outcome: entry?.outcome, unfinished: entry?.unfinished ?? [] };
}

function assertNotDone(w: ReturnType<typeof world>): void {
  assert.equal(w.view().resumable, true, "能说继续接着做");
  assert.equal(recorded(w).outcome, "partial");
  assert.deepEqual(w.view().outstanding, [], "尝试不进事项清单");
  assert.doesNotMatch(w.summary().line, /没做成/);
}

test("付款没付就说继续：等待提示撤掉，仍记为没核实，不记做完", () => {
  const w = world();
  w.step("click", { target: "@5", label: "立即支付" }, { held: "pay" });
  w.end();
  assert.match(w.summary().line, /付款/);
  w.resume();
  w.step("snapshot", {});
  w.step("click", { target: "@9", label: "关闭弹窗" });
  w.end();
  assert.equal(w.view().waiting, null);
  assert.equal(w.summary().visible, false);
  assertNotDone(w);
  assert.match(recorded(w).unfinished.join(), /付款[^]*没法核实/);
});

test("接管后直接交还：同样只撤提示", () => {
  const w = world();
  w.step("click", { target: "@5" }, { held: "pay" });
  w.end();
  w.progress.releaseAfterHandback([]);
  assert.equal(w.view().waiting, null);
  assertNotDone(w);
});

test("改了要求也只撤提示；核对说做完了才清掉", () => {
  const w = world();
  w.step("click", { target: "@5" }, { held: "pay" });
  w.end();
  w.progress.reviseResults();
  assert.equal(w.view().waiting, null);
  assert.equal(w.view().resumable, true);
  w.emit({ kind: "goal_check", status: "done" });
  w.progress.recordRequirement("再看一眼订单号", { tabId: 1, url: "https://example.test/order", title: "订单" });
  assert.equal(w.view().resumable, false, "清掉后不会随新补充回来");
});

test("没带原因的拒写不丢：放弃后仍记没做完，能继续，不挂提示", () => {
  for (const [name, params] of [["click", { target: "#submit" }], ["fill", { target: "@3", value: "a" }]] as const) {
    const w = world();
    w.step(name, params, {});
    w.end();
    assert.equal(w.summary().visible, false);
    assert.equal(w.view().waiting, null);
    assertNotDone(w);
  }
});

test("重读后换了编号做成同类写入：清掉；没重读、或不同类的写入不算", () => {
  const done = world();
  done.step("click", { target: "e12" }, {});
  done.step("snapshot", {});
  done.step("click", { target: "e47" });
  done.end();
  assert.equal(recorded(done).outcome, "complete");

  const sameRead = world();
  sameRead.step("click", { target: "e12" }, {});
  sameRead.step("click", { target: "e13" });
  sameRead.end();
  assertNotDone(sameRead);

  const other = world();
  other.step("click", { target: "e12" }, {});
  other.step("snapshot", {});
  other.step("fill", { target: "e47", value: "a" });
  other.end();
  assertNotDone(other);
});

test("等确认发送的那一步，只由同一步或确认过的发送清掉", () => {
  const w = world();
  w.step("click", { target: "e12" }, { held: "commit_declined" });
  w.step("snapshot", {});
  w.step("click", { target: "e20", label: "存草稿" });
  w.end();
  assertNotDone(w);
  w.resume();
  w.step("snapshot", {});
  w.step("click", { target: "e31" }, undefined, { sendConfirmed: true });
  w.end();
  assert.equal(w.view().resumable, false);
});

test("没执行的读和无害动作不算欠账", () => {
  const w = world();
  w.step("read_element", { target: "#no" }, {});
  w.step("scroll", { y: 100 }, {});
  w.end();
  assert.equal(w.view().resumable, false);
});

test("迟到结果说没执行：留下没做的记录", () => {
  const w = world();
  w.emit({ kind: "tool_start", toolCallId: "late", name: "click", params: { target: "#submit" } });
  w.emit({ kind: "tool_end", toolCallId: "late", name: "click", isError: true, executionFact: "unknown" });
  w.emit({ kind: "tool_late_result", toolCallId: "late", name: "click", ok: false, executionFact: "not_executed" } as AgentUiEvent);
  w.end();
  assert.deepEqual(w.view().outstanding, []);
  assert.equal(w.view().resumable, true);
  assert.equal(w.progress.snapshot().unrunAttempts?.length, 1);
});

test("重启恢复后，撤掉的提示不回来，没做的记录还在", () => {
  const w = world();
  w.step("click", { target: "@5" }, { held: "pay" });
  w.end();
  w.progress.releaseAfterHandback([]);
  const restored = new TaskProgress("c");
  restored.restoreResults(structuredClone(w.progress.snapshot()));
  const view = projectTaskView(restored.snapshot());
  assert.equal(view.waiting, null);
  assert.equal(view.resumable, true);
});

test("程序里被拒的那一步之后不能在同一段程序里重试", async () => {
  const sent: string[] = [];
  await assert.rejects(runBrowserProgram({
    code: `try { await browser.fill({target:"@3",value:"a"}); } catch {} await browser.fill({target:"@3",value:"a"});`,
    id: "run",
    call: async (name) => { sent.push(name); throw Object.assign(new Error("本次写入未生效"), { executionFact: "not_executed" }); },
    onStep() {},
  }), /本次写入未生效/);
  assert.deepEqual(sent, ["fill"]);
});

for (const held of ["pay", "commit_declined", "send_unverified"] as const) {
  test(`按坐标被拦下（${held}）后又按坐标点了别处：仍记没做完`, () => {
    const w = world();
    w.step("click", { point: [812, 640] }, { held });
    w.step("click", { point: [30, 40] });
    w.end();
    assertNotDone(w);
  });
}

test("两次点击名字相同也不能顶掉等付款的记录", () => {
  const w = world();
  w.step("click", { target: "@5", label: "确认订单" }, { held: "pay" });
  w.step("click", { target: "@8", label: "确认订单" }, {});
  w.step("click", { target: "@9", label: "确认订单" });
  w.end();
  assertNotDone(w);
  assert.match(recorded(w).unfinished.join(), /付款[^]*没法核实/);
});
