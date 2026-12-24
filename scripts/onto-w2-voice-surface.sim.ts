import assert from "node:assert/strict";
import { test } from "node:test";
import {
  commitVoiceInput,
  onVoiceContextSettled,
  receiveVoiceContext,
  voiceContextWaiterCount,
  type VoiceTurnInput,
} from "../agent/src/voice-turn.js";
import { RealtimeVoiceSession } from "../agent/src/realtime-voice-session.js";
import {
  createDraftRevisionGuard,
  createRevisionTracker,
  hasUnsavedDraft,
  type DraftCommitKind,
  type DraftEditorState,
} from "../extension/src/settings/draft-revision.js";
import {
  countMarkedLayerChildren,
  MARK_LAYER_ATTR,
  setPageNotesYielding,
  YIELD_ATTR,
  YIELD_EVENT,
} from "../extension/src/content/guide-canvas.js";
import { credentialContents } from "../extension/src/settings/connections.js";

const onUpdatedListeners: Array<(tabId: number, info: { status?: string }) => void> = [];
const onRemovedListeners: Array<(tabId: number) => void> = [];

(globalThis as unknown as { chrome: unknown }).chrome = {
  runtime: { id: "ext-test-id" },
  tabs: {
    onUpdated: { addListener: (fn: (tabId: number, info: { status?: string }) => void) => onUpdatedListeners.push(fn) },
    onRemoved: { addListener: (fn: (tabId: number) => void) => onRemovedListeners.push(fn) },
  },
};

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;

  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;

    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function runDraftModel(seed: number, guardRevision: boolean): { ok: true } | { ok: false; invariant: string; step: number; action: string } {
  const rng = mulberry32(seed);
  const guard = createDraftRevisionGuard({ guardRevision });
  const pending: Array<{ kind: DraftCommitKind; version: number }> = [];
  const validEditors = new Set<DraftEditorState>([
    "savedSelection",
    "customSelection",
    "editingCustomDraft",
    "savedSelectionWithDraft",
  ]);

  for (let step = 0; step < 30; step++) {
    const before = guard.snapshot();
    const pick = rng();

    if (pick < 0.18) {
      guard.openCustom();
    } else if (pick < 0.36) {
      guard.edit();
    } else if (pick < 0.6) {
      const kind: DraftCommitKind = rng() < 0.5 ? "preset" : "custom";
      pending.push({ kind, version: guard.beginSubmit() });
    } else if (pick < 0.85 && pending.length > 0) {
      const entry = pending.shift()!;
      const isLate = entry.version < before.revision;
      const result = guard.settleSuccess(entry.version, entry.kind);

      if (isLate && result.editor !== before.editor) {
        return { ok: false, invariant: "PreserveNewerEditor", step, action: `succeed(late ${entry.kind} v${entry.version} < r${before.revision})` };
      }

      if (entry.kind === "preset" && hasUnsavedDraft(before.editor) && !hasUnsavedDraft(result.editor)) {
        return { ok: false, invariant: "PreserveDraftOnPreset", step, action: `succeed(preset v${entry.version})` };
      }
    } else if (pending.length > 0) {
      const entry = pending.shift()!;
      const isLate = entry.version < before.revision;
      const result = guard.settleFailure(entry.version);

      if (isLate && result.editor !== before.editor) {
        return { ok: false, invariant: "PreserveNewerEditor", step, action: `fail(late v${entry.version})` };
      }
    }

    const after = guard.snapshot();

    if (!validEditors.has(after.editor) || after.commits < 0 || after.commits > after.revision) {
      return { ok: false, invariant: "TypeOK", step, action: `state=${JSON.stringify(after)}` };
    }
  }

  return { ok: true };
}

test("VoiceTurnInput 与 waitForInput 在收到上下文后立即唤醒且无 waiter 泄漏", async () => {
  const session = new RealtimeVoiceSession({ getSnapshot: () => null, emit: () => {} }) as unknown as {
    input: VoiceTurnInput;
    waitForInput: (origin: VoiceTurnInput) => Promise<void>;
    command: (cmd: unknown) => void;
    close: (emit?: boolean) => void;
  };
  const origin = session.input;
  let timerFired = false;
  const timer = setTimeout(() => { timerFired = true; }, 0);
  const waitA = session.waitForInput(origin);
  const waitB = session.waitForInput(origin);

  assert.equal(voiceContextWaiterCount(origin), 2);
  queueMicrotask(() => {
    session.command({
      kind: "input_context",
      turn: origin.turn,
      input: { context: { tabId: 1, url: "https://example.com" } },
    });
  });

  await Promise.all([waitA, waitB]);
  clearTimeout(timer);

  assert.equal(timerFired, false, "收到上下文后应立即唤醒，不能等到下一次定时器");
  assert.equal(voiceContextWaiterCount(origin), 0);

  const commitTurn: VoiceTurnInput = { turn: 2, snapshot: null, context: { phase: "pending" } };
  let woke = 0;
  onVoiceContextSettled(commitTurn, () => { woke++; });
  commitVoiceInput(commitTurn, { context: { tabId: 1, url: "https://example.com" } }, false);
  assert.equal(woke, 1);
  assert.equal(voiceContextWaiterCount(commitTurn), 0);

  let closeTimerFired = false;
  const closeTimer = setTimeout(() => { closeTimerFired = true; }, 0);
  const closingSession = new RealtimeVoiceSession({ getSnapshot: () => null, emit: () => {} }) as unknown as {
    input: VoiceTurnInput;
    waitForInput: (origin: VoiceTurnInput) => Promise<void>;
    close: (emit?: boolean) => void;
  };
  const closingOrigin = closingSession.input;
  const closingWait = closingSession.waitForInput(closingOrigin);

  queueMicrotask(() => closingSession.close(false));
  await assert.rejects(closingWait, /页面资料没有及时到达/);
  clearTimeout(closeTimer);
  assert.equal(closeTimerFired, false, "关闭会话应立即结束等待");
  assert.equal(voiceContextWaiterCount(closingOrigin), 0);
});

test("waitForInput 收到错误立即抛错且超时后清理 waiter 无泄漏", async (t) => {
  const errTurn: VoiceTurnInput = { turn: 9, snapshot: null, context: { phase: "pending" } };
  let errWoke = 0;
  onVoiceContextSettled(errTurn, () => { errWoke++; });
  receiveVoiceContext(errTurn, undefined, "上下文读取失败");
  assert.equal(errWoke, 1);
  assert.equal(errTurn.context.phase, "failed");
  assert.equal(voiceContextWaiterCount(errTurn), 0);

  t.mock.timers.enable({ apis: ["setTimeout"] });
  const session = new RealtimeVoiceSession({ getSnapshot: () => null, emit: () => {} }) as unknown as {
    input: VoiceTurnInput;
    waitForInput: (origin: VoiceTurnInput) => Promise<void>;
  };
  const origin = session.input;
  const waiting = session.waitForInput(origin);

  assert.equal(voiceContextWaiterCount(origin), 1);
  t.mock.timers.tick(5000);
  await assert.rejects(waiting, /页面资料没有及时到达/);
  assert.equal(voiceContextWaiterCount(origin), 0);
});

test("draft-revision 在 200 组随机并发序列下满足 SettingsDraft.tla 不变量且关闭守卫时必败", () => {
  for (let seed = 1; seed <= 200; seed++) {
    const result = runDraftModel(seed, true);

    assert.equal(result.ok, true, result.ok ? "" : `seed=${seed} violated ${result.invariant} at step ${result.step}: ${result.action}`);
  }

  let negativeViolations = 0;

  for (let seed = 1; seed <= 200; seed++) {
    const result = runDraftModel(seed, false);

    if (!result.ok && result.invariant === "PreserveNewerEditor") negativeViolations++;
  }

  assert.ok(negativeViolations > 0, "关闭版本守卫后 PreserveNewerEditor 必须出现反例");

  const tracker = createRevisionTracker();
  const v0 = tracker.current();

  assert.equal(tracker.markVerified(v0), true);
  assert.equal(tracker.isVerified(), true);
  const v1 = tracker.advance();

  assert.equal(tracker.isCurrent(v0), false);
  assert.equal(tracker.isVerified(), false);
  assert.equal(tracker.markVerified(v0), false);
  assert.equal(tracker.markVerified(v1), true);
  assert.equal(tracker.isVerified(), true);
});

test("markLayerCount 只统计直属 data-bys-mark 节点且 guide yield 不篡改内联 opacity", () => {
  const makeNode = (markValue?: string, nestedMark = false) => ({
    getAttribute: (name: string) => (name === MARK_LAYER_ATTR ? markValue ?? null : null),
    nestedMark,
  });
  const direct = [
    makeNode("1"),
    makeNode(undefined),
    makeNode("1"),
    makeNode(undefined, true),
    makeNode("0"),
  ];
  let capturedSelector = "";
  const mockLayer = {
    querySelectorAll: (selector: string) => {
      capturedSelector = selector;

      return direct.filter(node => node.getAttribute(MARK_LAYER_ATTR) === "1");
    },
  } as unknown as Element;

  assert.equal(countMarkedLayerChildren(mockLayer), 2);
  assert.equal(capturedSelector, `:scope > [${MARK_LAYER_ATTR}="1"]`);
  assert.equal(countMarkedLayerChildren(null), 0);

  const attrs = new Map<string, string>();
  const events: Array<{ type: string; yielding: boolean }> = [];
  const fakeHost = {
    style: { opacity: "0.72", transition: "transform 100ms ease" },
    hasAttribute: (k: string) => attrs.has(k),
    getAttribute: (k: string) => attrs.get(k) ?? null,
    setAttribute: (k: string, v: string) => { attrs.set(k, v); },
    removeAttribute: (k: string) => { attrs.delete(k); },
    dispatchEvent: (ev: Event) => {
      events.push({ type: ev.type, yielding: Boolean((ev as CustomEvent<{ yielding: boolean }>).detail?.yielding) });

      return true;
    },
  };
  const previousDoc = (globalThis as { document?: unknown }).document;
  (globalThis as { document?: unknown }).document = {
    querySelectorAll: () => [fakeHost],
  };

  try {
    setPageNotesYielding(true);
    setPageNotesYielding(true);
    assert.equal(attrs.get(YIELD_ATTR), "1");
    assert.equal(fakeHost.style.opacity, "0.72");
    assert.equal(fakeHost.style.transition, "transform 100ms ease");
    assert.deepEqual(events, [{ type: YIELD_EVENT, yielding: true }]);

    setPageNotesYielding(false);
    setPageNotesYielding(false);
    assert.equal(attrs.has(YIELD_ATTR), false);
    assert.equal(fakeHost.style.opacity, "0.72");
    assert.equal(fakeHost.style.transition, "transform 100ms ease");
    assert.deepEqual(events, [
      { type: YIELD_EVENT, yielding: true },
      { type: YIELD_EVENT, yielding: false },
    ]);
  } finally {
    (globalThis as { document?: unknown }).document = previousDoc;
  }
});

test("axstate 单调快照代数在 AX 与 DOM 切换及导航后保持确定性", async () => {
  const {
    addAxRefs,
    axBackendNodeFor,
    axRefState,
    clearAxSnapshot,
    moveAxRef,
    recordAxSnapshot,
    snapshotGeneration,
    snapshotRefKind,
  } = await import("../extension/src/background/axstate.js");
  const tabA = 701;
  const tabB = 702;

  assert.equal(snapshotGeneration(tabA), 0);
  recordAxSnapshot(tabA, [11, 22]);
  const gen1 = snapshotGeneration(tabA);

  assert.equal(gen1, 1);
  assert.equal(snapshotRefKind(tabA), "ax");
  moveAxRef(tabA, 11, 111);
  assert.deepEqual(axRefState(tabA, 11, gen1), { status: "valid", backendNodeId: 111, generation: gen1 });
  assert.equal(axBackendNodeFor(tabA, 11, gen1), 111);

  addAxRefs(tabA, [33]);
  assert.equal(snapshotGeneration(tabA), gen1);
  recordAxSnapshot(tabB, [99]);
  assert.deepEqual(axRefState(tabA, 99), { status: "other_tab", ownerTabId: tabB });

  clearAxSnapshot(tabA);
  const gen2 = snapshotGeneration(tabA);

  assert.ok(gen2 > gen1);
  assert.equal(snapshotRefKind(tabA), "dom");
  assert.deepEqual(axRefState(tabA, 11), { status: "switched_to_dom", generation: gen2, previousAxGeneration: gen1 });
  assert.deepEqual(axRefState(tabA, 999), { status: "missing", generation: gen2, kind: "dom" });
  assert.equal(axBackendNodeFor(tabA, 11), undefined);
  assert.throws(
    () => axBackendNodeFor(tabA, 11, gen1),
    (err: unknown) => (err as { code?: string; executionFact?: string }).code === "STALE_SNAPSHOT_GENERATION"
      && (err as { executionFact?: string }).executionFact === "not_executed",
  );

  addAxRefs(tabA, [44]);
  const gen3 = snapshotGeneration(tabA);

  assert.ok(gen3 > gen2);
  assert.equal(snapshotRefKind(tabA), "ax");

  for (const listener of onUpdatedListeners) listener(tabA, { status: "loading" });
  const gen4 = snapshotGeneration(tabA);

  assert.ok(gen4 > gen3);
  assert.equal(snapshotRefKind(tabA), undefined);
  assert.deepEqual(axRefState(tabA, 44, gen3), {
    status: "stale_generation",
    expectedGeneration: gen3,
    currentGeneration: gen4,
    kind: undefined,
  });

  for (const listener of onRemovedListeners) {
    listener(tabA);
    listener(tabB);
  }
});

test("tool-page 单一标题定位逻辑在插入新节后准确校验指纹并拒绝歧义错位", async () => {
  const { pageSectionsInDocument } = await import("../extension/src/background/tool-page.js");
  const makeHeading = (tagName: string, text: string, visible = true) => {
    let scrolled = 0;

    return {
      tagName,
      innerText: text,
      getClientRects: () => (visible ? [{}] : []),
      scrollIntoView: () => { scrolled++; },
      scrolled: () => scrolled,
    };
  };
  const h1 = makeHeading("H1", "简介");
  const h2 = makeHeading("H2", "安装");
  const hidden = makeHeading("H2", "隐藏节", false);
  const inserted = makeHeading("H2", "新公告");
  const duplicate = makeHeading("H2", "安装");
  let headings = [h1, hidden, h2];
  const previousDoc = (globalThis as { document?: unknown }).document;
  (globalThis as { document?: unknown }).document = {
    title: "文档",
    body: { innerText: "正文" },
    querySelectorAll: () => headings,
  };

  try {
    const read = pageSectionsInDocument("h1, h2, h3, h4", "read", 2000, 50, 0, null);

    assert.equal(read.ok, true);
    assert.ok("sections" in read);
    assert.deepEqual(read.sections, [
      { index: 0, level: 1, text: "简介" },
      { index: 1, level: 2, text: "安装" },
    ]);

    headings = [inserted, h1, h2];
    const shiftedUnique = pageSectionsInDocument("h1, h2, h3, h4", "jump", 2000, 50, 1, { level: 2, text: "安装" });

    assert.deepEqual(shiftedUnique, { ok: true, matched: true });
    assert.equal(h1.scrolled(), 0);
    assert.equal(h2.scrolled(), 1);

    headings = [inserted, h1, h2, duplicate];
    const ambiguous = pageSectionsInDocument("h1, h2, h3, h4", "jump", 2000, 50, 1, { level: 2, text: "安装" });

    assert.deepEqual(ambiguous, { ok: false, reason: "shifted" });
    assert.equal(h1.scrolled(), 0);

    const missing = pageSectionsInDocument("h1, h2, h3, h4", "jump", 2000, 50, 9, { level: 2, text: "不存在" });

    assert.deepEqual(missing, { ok: false, reason: "missing" });
  } finally {
    (globalThis as { document?: unknown }).document = previousDoc;
  }
});

test("credentialContents 剥离任意层级的验证元数据并保持字段序无关", () => {
  const a = {
    type: "api_key",
    key: "k1",
    settingsVerificationId: "v-1",
    meta: { z: 1, a: 2, settingsVerificationId: "nested-1" },
    items: [{ b: 2, a: 1, settingsVerificationId: "item-1" }],
  };
  const b = {
    items: [{ a: 1, b: 2, settingsVerificationId: "item-2" }],
    meta: { a: 2, z: 1, settingsVerificationId: "nested-2" },
    key: "k1",
    settingsVerificationId: "v-2",
    type: "api_key",
  };

  assert.equal(credentialContents(a), credentialContents(b));
  assert.equal(credentialContents(["not-an-object"]), "");
  assert.equal(
    credentialContents({ type: "oauth", accountId: "acc-1", accessToken: "t1" }, true),
    credentialContents({ type: "oauth", accountId: "acc-1", accessToken: "t2" }, true),
  );
});
