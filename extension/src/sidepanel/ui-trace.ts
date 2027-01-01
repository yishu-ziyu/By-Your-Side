import { detectTrafficSource, TraceRecorder, type TrafficSource } from "../../../shared/run-trace-core.js";
import { createTraceSink } from "../shared/trace-store.js";

type UiEventData = Record<string, string | number | boolean | null | undefined>;

const ACTIVE_RUN_STATES = new Set(["running", "user", "paused"]);
const SEEN_RUN_CAP = 200;
const DEFAULT_ANSWER_SEEN_DWELL_MS = 500;

let recorder: TraceRecorder | null = null;
let currentRunId: () => string | null = () => null;
let selfUseMode = false;

export function resolveUiTrafficSource(): TrafficSource {
  return selfUseMode ? "automation" : detectTrafficSource();
}

export function setUiSelfUse(active: boolean): void {
  selfUseMode = active;
}

export function setUiRunSource(source: () => string | null): void {
  currentRunId = source;
}

export function setUiRecorderForTest(custom: TraceRecorder | null): void {
  recorder = custom;
}

export function uiEvent(type: `ui_${string}`, data: UiEventData = {}, runId: string | null = currentRunId()): void {
  try {
    recorder ??= new TraceRecorder(createTraceSink, { trafficSource: resolveUiTrafficSource });
    recorder.setRun(runId);
    recorder.record(type, data);
  } catch {  }
}

function normalizeRunId(runId: string | null | undefined): string | null {
  return typeof runId === "string" && runId.trim() ? runId : null;
}

export interface UiRunConversationSnapshot {
  state?: string | null;
  runId?: string | null;
}

export interface UiRunTracker {
  activeRunId(): string | null;
  lastRunId(): string | null;
  onRunStart(runId: string | null | undefined): void;
  onRunEnd(runId?: string | null): void;
  syncConversation(conv: UiRunConversationSnapshot | null | undefined): void;
  onSessionState(state: string, live: boolean, fallbackRunId?: string | null): void;
  onConversationSwitch(conv: UiRunConversationSnapshot | null | undefined): void;
}

// WHY: separate activeRunId from lastRunId so panel visibility events after a run enters idle never pollute the completed runId.
export function createUiRunTracker(): UiRunTracker {
  let active: string | null = null;
  let last: string | null = null;

  const syncConversation = (conv: UiRunConversationSnapshot | null | undefined): void => {
    if (!conv) {
      active = null;
      last = null;
      return;
    }
    const id = normalizeRunId(conv.runId);
    if (id) last = id;
    active = conv.state && ACTIVE_RUN_STATES.has(conv.state) ? id : null;
  };

  return {
    activeRunId: () => active,
    lastRunId: () => last,
    onRunStart(runId) {
      const id = normalizeRunId(runId);
      if (!id) return;
      active = id;
      last = id;
    },
    onRunEnd(runId) {
      const id = normalizeRunId(runId);
      if (id) last = id;
      if (!id || active === id) active = null;
    },
    syncConversation,
    onSessionState(state, live, fallbackRunId) {
      if (!live || !ACTIVE_RUN_STATES.has(state)) {
        active = null;
        return;
      }
      if (!active) {
        const id = normalizeRunId(fallbackRunId);
        if (id) {
          active = id;
          last = id;
        }
      }
    },
    onConversationSwitch(conv) {
      active = null;
      last = null;
      syncConversation(conv);
    },
  };
}

export interface AnswerSeenTarget {
  runId: string;
  doneAt: number;
  deliveryId?: string;
  kind?: string;
}

export interface AnswerSeenPayload {
  runId: string;
  elapsedSinceDoneMs: number;
  deliveryId?: string;
  kind?: string;
}

export interface AnswerSeenObserverLike {
  observe(target: Element): void;
  unobserve(target: Element): void;
  disconnect(): void;
}

export interface AnswerSeenObserverOptions {
  root: Element | null;
  isDocumentHidden: () => boolean;
  dwellMs?: number;
  now?: () => number;
  onSeen: (payload: AnswerSeenPayload) => void;
  createObserver?: (
    callback: (entries: ReadonlyArray<{ target: Element; isIntersecting: boolean }>) => void,
    init: IntersectionObserverInit,
  ) => AnswerSeenObserverLike;
}

export interface AnswerSeenObserver {
  observe(el: Element, target: AnswerSeenTarget): void;
  onVisibilityChange(hidden: boolean): void;
  clearPending(): void;
  dispose(): void;
}

// WHY: emit ui_answer_seen only after an answer remains visible inside the sidepanel viewport continuously for dwellMs, closing the generate-to-seen funnel once per runId.
export function createAnswerSeenObserver(options: AnswerSeenObserverOptions): AnswerSeenObserver {
  const dwellMs = options.dwellMs ?? DEFAULT_ANSWER_SEEN_DWELL_MS;
  const now = options.now ?? (() => Date.now());
  const seenRuns = new Set<string>();
  const pending = new Map<Element, { meta: AnswerSeenTarget; intersecting: boolean; timer: ReturnType<typeof setTimeout> | null }>();
  let observer: AnswerSeenObserverLike | null = null;

  const rememberSeen = (runId: string) => {
    if (seenRuns.size >= SEEN_RUN_CAP) {
      const oldest = seenRuns.values().next().value;
      if (oldest !== undefined) seenRuns.delete(oldest);
    }
    seenRuns.add(runId);
  };

  const cancelTimer = (entry: { timer: ReturnType<typeof setTimeout> | null }) => {
    if (entry.timer === null) return;
    clearTimeout(entry.timer);
    entry.timer = null;
  };

  const dropElement = (el: Element) => {
    const entry = pending.get(el);
    if (!entry) return;
    cancelTimer(entry);
    pending.delete(el);
    observer?.unobserve(el);
  };

  const syncTimer = (el: Element, entry: { meta: AnswerSeenTarget; intersecting: boolean; timer: ReturnType<typeof setTimeout> | null }) => {
    const visible = entry.intersecting && !options.isDocumentHidden() && !seenRuns.has(entry.meta.runId);
    if (!visible) {
      cancelTimer(entry);
      return;
    }
    if (entry.timer !== null) return;
    entry.timer = setTimeout(() => {
      entry.timer = null;
      if (pending.get(el) !== entry || !entry.intersecting || options.isDocumentHidden() || seenRuns.has(entry.meta.runId)) return;
      rememberSeen(entry.meta.runId);
      pending.delete(el);
      observer?.unobserve(el);
      options.onSeen({
        runId: entry.meta.runId,
        elapsedSinceDoneMs: Math.max(0, now() - entry.meta.doneAt),
        ...(entry.meta.deliveryId ? { deliveryId: entry.meta.deliveryId } : {}),
        ...(entry.meta.kind ? { kind: entry.meta.kind } : {}),
      });
    }, dwellMs);
  };

  const ensureObserver = (): AnswerSeenObserverLike | null => {
    if (observer) return observer;
    const onEntries = (entries: ReadonlyArray<{ target: Element; isIntersecting: boolean }>) => {
      for (const item of entries) {
        const entry = pending.get(item.target);
        if (!entry) continue;
        entry.intersecting = item.isIntersecting;
        syncTimer(item.target, entry);
      }
    };
    const init: IntersectionObserverInit = { root: options.root, threshold: 0.1 };
    if (options.createObserver) {
      observer = options.createObserver(onEntries, init);
      return observer;
    }
    if (typeof IntersectionObserver !== "function") return null;
    observer = new IntersectionObserver(onEntries, init);
    return observer;
  };

  const clearPending = () => {
    for (const [el, entry] of pending) {
      cancelTimer(entry);
      observer?.unobserve(el);
    }
    pending.clear();
  };

  return {
    observe(el, target) {
      if (!target.runId || seenRuns.has(target.runId)) return;
      for (const [otherEl, otherEntry] of pending) {
        if (otherEl === el || otherEntry.meta.runId === target.runId) dropElement(otherEl);
      }
      const io = ensureObserver();
      if (!io) return;
      pending.set(el, { meta: target, intersecting: false, timer: null });
      io.observe(el);
    },
    onVisibilityChange(hidden) {
      for (const [el, entry] of pending) {
        if (hidden) cancelTimer(entry);
        else syncTimer(el, entry);
      }
    },
    clearPending,
    dispose() {
      clearPending();
      observer?.disconnect();
      observer = null;
    },
  };
}
