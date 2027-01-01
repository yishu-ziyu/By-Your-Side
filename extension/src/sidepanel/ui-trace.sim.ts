import assert from "node:assert/strict";
import { test } from "node:test";
import {
  classifyAbortReason,
  detectTrafficSource,
  makeAbortReason,
  TraceRecorder,
} from "../../../shared/run-trace-core.js";
import { receiveCoreSettings } from "../shared/core-settings.js";
import { SELF_USE_KEY } from "../shared/self-use.js";
import {
  createAnswerSeenObserver,
  createUiRunTracker,
  resolveUiTrafficSource,
  setUiRecorderForTest,
  setUiRunSource,
  setUiSelfUse,
  uiEvent,
} from "./ui-trace.js";

test("uiRunTracker 区分 activeRunId 与 lastRunId，进入终态后不再污染旧 runId", async (t) => {
  const entries: string[] = [];
  const recorder = new TraceRecorder(
    () => ({ prepare: async () => {}, append: async (line) => { entries.push(line); } }),
    { trafficSource: "user" },
  );
  setUiRecorderForTest(recorder);
  const tracker = createUiRunTracker();
  setUiRunSource(() => tracker.activeRunId());
  t.after(() => {
    setUiRecorderForTest(null);
    setUiRunSource(() => null);
  });

  // WHY: opening on an already-idle conversation with a historical runId must not tag panel events with that stale runId.
  tracker.syncConversation({ state: "idle", runId: "run-old" });
  assert.equal(tracker.activeRunId(), null);
  assert.equal(tracker.lastRunId(), "run-old");
  uiEvent("ui_panel_open");

  tracker.onRunStart("run-live-1");
  assert.equal(tracker.activeRunId(), "run-live-1");
  assert.equal(tracker.lastRunId(), "run-live-1");
  uiEvent("ui_panel_hidden");

  tracker.onRunEnd("run-live-1");
  assert.equal(tracker.activeRunId(), null);
  assert.equal(tracker.lastRunId(), "run-live-1");
  uiEvent("ui_panel_visible");

  // WHY: conversation_updated reporting idle/done/failed/cancelled must also clear activeRunId immediately.
  for (const terminal of ["idle", "done", "failed", "cancelled", "interrupted", "none"]) {
    tracker.syncConversation({ state: "running", runId: `run-${terminal}` });
    assert.equal(tracker.activeRunId(), `run-${terminal}`);
    tracker.syncConversation({ state: terminal, runId: `run-${terminal}` });
    assert.equal(tracker.activeRunId(), null);
    assert.equal(tracker.lastRunId(), `run-${terminal}`);
  }

  // WHY: switching conversations updates activeRunId strictly from the target conversation state.
  tracker.onConversationSwitch({ state: "running", runId: "run-b" });
  assert.equal(tracker.activeRunId(), "run-b");
  tracker.onSessionState("idle", false, "run-b");
  assert.equal(tracker.activeRunId(), null);
  tracker.onConversationSwitch({ state: "idle", runId: "run-c" });
  assert.equal(tracker.activeRunId(), null);
  assert.equal(tracker.lastRunId(), "run-c");

  await recorder.flush();
  const parsed = entries.map((line) => JSON.parse(line) as { type: string; runId: string | null; trafficSource: string });
  assert.deepEqual(
    parsed.map((item) => [item.type, item.runId, item.trafficSource]),
    [
      ["ui_panel_open", null, "user"],
      ["ui_panel_hidden", "run-live-1", "user"],
      ["ui_panel_visible", null, "user"],
    ],
  );
});

test("createAnswerSeenObserver 要求连续 500ms 视口可见才记一次 ui_answer_seen 并按 runId 去重", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  let hidden = false;
  let ioCallback!: (entries: ReadonlyArray<{ target: Element; isIntersecting: boolean }>) => void;
  const observed = new Set<Element>();
  const seen: Array<{ runId: string; elapsedSinceDoneMs: number; deliveryId?: string; kind?: string }> = [];

  const observer = createAnswerSeenObserver({
    root: null,
    isDocumentHidden: () => hidden,
    dwellMs: 500,
    onSeen: (payload) => seen.push(payload),
    createObserver: (cb) => {
      ioCallback = cb;
      return {
        observe: (el) => { observed.add(el); },
        unobserve: (el) => { observed.delete(el); },
        disconnect: () => { observed.clear(); },
      };
    },
  });

  const el1 = {} as Element;
  const doneAt = Date.now();
  observer.observe(el1, { runId: "run-seen-1", doneAt, deliveryId: "del-1", kind: "reply" });
  assert.equal(observed.has(el1), true);

  // WHY: visible for only 300ms then hidden must cancel the timer and not emit at 500ms.
  ioCallback([{ target: el1, isIntersecting: true }]);
  t.mock.timers.tick(300);
  hidden = true;
  observer.onVisibilityChange(true);
  t.mock.timers.tick(400);
  assert.equal(seen.length, 0);

  // WHY: re-showing starts a fresh 500ms dwell; scrolling out before 500ms also cancels.
  hidden = false;
  observer.onVisibilityChange(false);
  t.mock.timers.tick(250);
  ioCallback([{ target: el1, isIntersecting: false }]);
  t.mock.timers.tick(500);
  assert.equal(seen.length, 0);

  // WHY: continuous 500ms visibility emits ui_answer_seen exactly once with accurate elapsedSinceDoneMs.
  ioCallback([{ target: el1, isIntersecting: true }]);
  t.mock.timers.tick(499);
  assert.equal(seen.length, 0);
  t.mock.timers.tick(1);
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0], {
    runId: "run-seen-1",
    elapsedSinceDoneMs: 1950,
    deliveryId: "del-1",
    kind: "reply",
  });
  assert.equal(observed.has(el1), false);

  // WHY: same runId must never fire a second time even after clearPending() and re-observing.
  observer.clearPending();
  const el1Again = {} as Element;
  observer.observe(el1Again, { runId: "run-seen-1", doneAt: Date.now(), deliveryId: "del-1", kind: "reply" });
  assert.equal(observed.has(el1Again), false);
  t.mock.timers.tick(1000);
  assert.equal(seen.length, 1);

  // WHY: switching conversations cancels pending timers cleanly without emitting.
  const el2 = {} as Element;
  observer.observe(el2, { runId: "run-seen-2", doneAt: Date.now(), kind: "finding" });
  ioCallback([{ target: el2, isIntersecting: true }]);
  t.mock.timers.tick(200);
  observer.clearPending();
  t.mock.timers.tick(500);
  assert.equal(seen.length, 1);

  observer.dispose();
});

test("trafficSource 统一识别 user / automation 并写入普通、截断和 trace_limit 记录", async (t) => {
  const savedSource = process.env.SIDEAGENT_TRAFFIC_SOURCE;
  const savedSmoke = process.env.SIDEAGENT_SMOKE;
  const savedCi = process.env.CI;
  const savedNav = Object.getOwnPropertyDescriptor(globalThis, "navigator");

  t.after(() => {
    if (savedSource === undefined) delete process.env.SIDEAGENT_TRAFFIC_SOURCE;
    else process.env.SIDEAGENT_TRAFFIC_SOURCE = savedSource;
    if (savedSmoke === undefined) delete process.env.SIDEAGENT_SMOKE;
    else process.env.SIDEAGENT_SMOKE = savedSmoke;
    if (savedCi === undefined) delete process.env.CI;
    else process.env.CI = savedCi;
    if (savedNav) Object.defineProperty(globalThis, "navigator", savedNav);
    else Reflect.deleteProperty(globalThis, "navigator");
    setUiSelfUse(false);
    receiveCoreSettings({});
  });

  delete process.env.SIDEAGENT_TRAFFIC_SOURCE;
  delete process.env.SIDEAGENT_SMOKE;
  delete process.env.CI;
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { webdriver: false } });
  setUiSelfUse(false);

  assert.equal(detectTrafficSource(), "user");
  assert.equal(resolveUiTrafficSource(), "user");

  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { webdriver: true } });
  assert.equal(detectTrafficSource(), "automation");

  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { webdriver: false } });
  process.env.SIDEAGENT_SMOKE = "1";
  assert.equal(detectTrafficSource(), "automation");

  process.env.SIDEAGENT_TRAFFIC_SOURCE = "user";
  assert.equal(detectTrafficSource(), "user");

  process.env.SIDEAGENT_TRAFFIC_SOURCE = "automation";
  assert.equal(detectTrafficSource(), "automation");

  delete process.env.SIDEAGENT_TRAFFIC_SOURCE;
  delete process.env.SIDEAGENT_SMOKE;
  setUiSelfUse(true);
  assert.equal(resolveUiTrafficSource(), "automation");
  setUiSelfUse(false);

  receiveCoreSettings({ [SELF_USE_KEY]: { until: Date.now() + 60_000 } });
  const lines: string[] = [];
  const recorder = new TraceRecorder(
    () => ({ prepare: async () => {}, append: async (line) => { lines.push(line); } }),
    { maxBytes: 1_200, trafficSource: () => "automation" },
  );
  recorder.record("normal_event", { ok: true });
  // WHY: 3-byte UTF-8 characters stay inside sanitizeTraceForStore's char budget while exceeding LINE_MAX_BYTES (256 KiB) to trigger record-level truncation.
  recorder.record("oversized_event", {
    a: "中".repeat(50_000),
    b: "中".repeat(50_000),
    toolCallId: "tc-1",
  });
  recorder.record("triggers_limit", { payload: "y".repeat(2_000) });
  await recorder.flush();

  const parsed = lines.map((line) => JSON.parse(line) as { type: string; trafficSource?: string; truncated?: boolean });
  assert.equal(parsed.length, 3);
  assert.equal(parsed[0]?.trafficSource, "automation");
  assert.equal(parsed[1]?.truncated, true);
  assert.equal(parsed[1]?.trafficSource, "automation");
  assert.equal(parsed[2]?.type, "trace_limit");
  assert.equal(parsed[2]?.trafficSource, "automation");

  // WHY: classifyAbortReason handles tagged reasons, TimeoutError DOMException, unlabelled AbortError, and provider-side aborts.
  const hedgeCtl = new AbortController();
  hedgeCtl.abort(makeAbortReason("hedge_loser"));
  assert.equal(classifyAbortReason(hedgeCtl.signal), "hedge_loser");

  const supersededCtl = new AbortController();
  supersededCtl.abort(makeAbortReason("superseded"));
  assert.equal(classifyAbortReason(supersededCtl.signal), "superseded");

  const userCtl = new AbortController();
  userCtl.abort();
  assert.equal(classifyAbortReason(userCtl.signal), "user_cancel");

  const timeoutCtl = new AbortController();
  timeoutCtl.abort(new DOMException("The operation timed out", "TimeoutError"));
  assert.equal(classifyAbortReason(timeoutCtl.signal), "timeout");

  assert.equal(classifyAbortReason(undefined, "provider closed stream"), "error");
});
