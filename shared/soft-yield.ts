import type { PageActivityInput } from "./tab-activity.js";

export const SOFT_YIELD_IDLE_MS = 2500;

// WHY: the model repeats a refusal to the user, so it states only what happened to this step and what to do next; yielding never pauses the task.
export const YIELD_USER_TOUCHED_REFUSAL = "这一步没有执行：页面刚有人工操作。任务没有暂停，重新读取这一页后按最新内容接着做，不用让用户说继续。";
export const YIELD_STEER_REFUSAL = "这一步没有执行：刚收到新的补充要求。任务没有暂停，重新读取这一页后按新要求接着做。";

export type SoftYieldResumeReason = "auto_idle" | "manual_resume" | "steer" | "cancelled" | "tab_closed";

export interface SoftYieldSnapshot {
  tabId: number;
  active: boolean;
  composing: boolean;
  resumeAt: number | null;
}

export interface SoftYieldWaitResult {
  waited: boolean;
  reason: SoftYieldResumeReason;
  userTouched: boolean;
}

interface TimerHandle {
  clear(): void;
}

interface SoftYieldDeps {
  clock?: () => number;
  idleMs?: number;
  schedule?: (fn: () => void, ms: number) => TimerHandle;
  onTabState?: (snapshot: SoftYieldSnapshot) => void;
}

interface Waiter {
  resolve: (result: SoftYieldWaitResult) => void;
  cleanup?: () => void;
}

interface YieldEntry {
  conversationId: string;
  tabId: number;
  active: boolean;
  composing: boolean;
  touchedSeq: number;
  resumeAt: number | null;
  timer: TimerHandle | null;
  waiters: Set<Waiter>;
}

const IGNORED_KEYS = new Set(["Shift", "Control", "Alt", "Meta", "CapsLock", "Escape", "Dead", "Process"]);

function defaultSchedule(fn: () => void, ms: number): TimerHandle {
  const id = setTimeout(fn, ms);

  return { clear: () => clearTimeout(id) };
}

function keyOf(conversationId: string, tabId: number): string {
  return `${conversationId}\0${tabId}`;
}

export function isSoftYieldTriggerEvent(event: PageActivityInput): boolean {
  if (event.kind === "input") {
    // WHY: blurring a previously filled input (e.g., when clicking our edge Stop button or the side panel) fires a bare trusted change event without any new user edit.
    return event.fromChange !== true;
  }

  if (event.kind === "pointerdown" || event.kind === "click" || event.kind === "submit_intent" || event.kind === "compose") {
    return true;
  }

  if (event.kind === "keydown") {
    return !IGNORED_KEYS.has(event.key);
  }

  return false;
}

export class SoftYieldController {
  private readonly clock: () => number;
  private readonly idleMs: number;
  private readonly schedule: (fn: () => void, ms: number) => TimerHandle;
  private readonly onTabState?: (snapshot: SoftYieldSnapshot) => void;
  // WHY: The idle timer hides the pill. Only a successful observation after the last touch makes a new write safe.
  private readonly touches = new Map<string, { conversationId: string; tabId: number; observed: boolean }>();
  private readonly entries = new Map<string, YieldEntry>();
  private readonly tabSnapshots = new Map<number, { active: boolean; composing: boolean; resumeAt: number | null }>();

  constructor(deps: SoftYieldDeps = {}) {
    this.clock = deps.clock ?? (() => Date.now());
    this.idleMs = Math.max(200, deps.idleMs ?? SOFT_YIELD_IDLE_MS);
    this.schedule = deps.schedule ?? defaultSchedule;
    this.onTabState = deps.onTabState;
  }

  private emitTab(tabId: number): void {
    let active = false;
    let composing = false;
    let resumeAt: number | null = null;

    for (const entry of this.entries.values()) {
      if (entry.tabId !== tabId || !entry.active) continue;
      active = true;
      if (entry.composing) composing = true;
      if (entry.resumeAt !== null) resumeAt = resumeAt === null ? entry.resumeAt : Math.max(resumeAt, entry.resumeAt);
    }

    if (composing) resumeAt = null;
    const prev = this.tabSnapshots.get(tabId);
    const same = prev ? prev.active === active && prev.composing === composing && prev.resumeAt === resumeAt : !active;

    if (same) return;
    if (active) this.tabSnapshots.set(tabId, { active, composing, resumeAt });
    else this.tabSnapshots.delete(tabId);
    this.onTabState?.({ tabId, active, composing, resumeAt });
  }

  private armTimer(entry: YieldEntry): void {
    entry.timer?.clear();
    entry.timer = null;

    if (!entry.active || entry.composing) {
      entry.resumeAt = null;

      return;
    }

    entry.resumeAt = this.clock() + this.idleMs;
    entry.timer = this.schedule(() => {
      if (this.entries.get(keyOf(entry.conversationId, entry.tabId)) !== entry || !entry.active || entry.composing) return;
      this.finishEntry(entry, "auto_idle");
    }, this.idleMs);
  }

  private finishEntry(entry: YieldEntry, reason: SoftYieldResumeReason): void {
    const k = keyOf(entry.conversationId, entry.tabId);
    const wasActive = entry.active;
    entry.active = false;
    entry.composing = false;
    entry.resumeAt = null;
    entry.timer?.clear();
    entry.timer = null;
    this.entries.delete(k);

    const waiters = [...entry.waiters];
    entry.waiters.clear();

    for (const waiter of waiters) {
      waiter.cleanup?.();
      waiter.resolve({ waited: true, reason, userTouched: entry.touchedSeq > 0 });
    }

    if (wasActive) this.emitTab(entry.tabId);
  }

  onUserActivity(
    tabId: number,
    event: PageActivityInput,
    activeConversationIds: readonly string[],
    isUserHeld: (conversationId: string) => boolean,
  ): boolean {
    if (!isSoftYieldTriggerEvent(event) || activeConversationIds.length === 0) return false;

    let changed = false;

    for (const conversationId of activeConversationIds) {
      if (isUserHeld(conversationId)) continue;
      const k = keyOf(conversationId, tabId);
      let entry = this.entries.get(k);

      if (event.kind === "compose" && !entry && !event.active) continue;
      this.touches.set(k, { conversationId, tabId, observed: false });

      if (event.kind === "compose") {
        if (!entry) {
          entry = { conversationId, tabId, active: true, composing: true, touchedSeq: 1, resumeAt: null, timer: null, waiters: new Set() };
          this.entries.set(k, entry);
        } else {
          entry.active = true;
          entry.composing = event.active;
          entry.touchedSeq += 1;
        }
        this.armTimer(entry);
        changed = true;
        continue;
      }

      if (!entry) {
        entry = { conversationId, tabId, active: true, composing: false, touchedSeq: 1, resumeAt: null, timer: null, waiters: new Set() };
        this.entries.set(k, entry);
      } else {
        entry.active = true;
        entry.touchedSeq += 1;
      }

      this.armTimer(entry);
      changed = true;
    }

    if (changed) this.emitTab(tabId);

    return changed;
  }

  pageState(conversationId: string, tabId: number) {
    const key = keyOf(conversationId, tabId);
    const atStart = this.touches.get(key);
    return {
      canWrite: () => this.touches.get(key) === atStart && (!atStart || atStart.observed) && !this.isYielding(conversationId, tabId),
      observed: (tool: string, result: unknown) => {
        if (!atStart || !result || typeof result !== "object" || this.isYielding(conversationId, tabId)) return;
        if ("tabId" in result && result.tabId != null && result.tabId !== tabId) return;
        if (tool === "page_text" && !hasPageContent(result)) return;
        atStart.observed = true;
      },
    };
  }

  isYielding(conversationId: string, tabId: number): boolean {
    return this.entries.get(keyOf(conversationId, tabId))?.active === true;
  }

  tabSnapshot(tabId: number): SoftYieldSnapshot {
    const current = this.tabSnapshots.get(tabId);

    return current ? { tabId, ...current } : { tabId, active: false, composing: false, resumeAt: null };
  }

  waitUntilResumed(conversationId: string, tabId: number, signal?: AbortSignal): Promise<SoftYieldWaitResult> {
    const entry = this.entries.get(keyOf(conversationId, tabId));

    if (!entry?.active) {
      return Promise.resolve({ waited: false, reason: "auto_idle", userTouched: false });
    }

    if (signal?.aborted) {
      return Promise.resolve({ waited: true, reason: "cancelled", userTouched: entry.touchedSeq > 0 });
    }

    return new Promise<SoftYieldWaitResult>((resolve) => {
      const waiter: Waiter = { resolve };

      if (signal) {
        const onAbort = () => {
          entry.waiters.delete(waiter);
          resolve({ waited: true, reason: "cancelled", userTouched: entry.touchedSeq > 0 });
        };
        signal.addEventListener("abort", onAbort, { once: true });
        waiter.cleanup = () => signal.removeEventListener("abort", onAbort);
      }

      entry.waiters.add(waiter);
    });
  }

  resumeConversation(conversationId: string, reason: Exclude<SoftYieldResumeReason, "auto_idle" | "tab_closed">, tabId?: number): boolean {
    let resumed = false;

    for (const entry of [...this.entries.values()]) {
      if (entry.conversationId !== conversationId) continue;
      if (tabId !== undefined && entry.tabId !== tabId) continue;
      this.finishEntry(entry, reason);
      resumed = true;
    }

    return resumed;
  }

  resumeTab(tabId: number, reason: Exclude<SoftYieldResumeReason, "auto_idle">): boolean {
    let resumed = false;

    for (const entry of [...this.entries.values()]) {
      if (entry.tabId !== tabId) continue;
      this.finishEntry(entry, reason);
      resumed = true;
    }

    return resumed;
  }

  clearTab(tabId: number): void {
    this.resumeTab(tabId, "tab_closed");
    for (const [key, touch] of this.touches) if (touch.tabId === tabId) this.touches.delete(key);
  }

  clearConversation(conversationId: string): void {
    this.resumeConversation(conversationId, "cancelled");
    for (const [key, touch] of this.touches) if (touch.conversationId === conversationId) this.touches.delete(key);
  }
}

function hasPageContent(result: object): boolean {
  const page = result as {text?: unknown; sitePreview?: unknown; siteView?: unknown};
  return !!(page.siteView || page.sitePreview || typeof page.text === "string" && page.text.trim());
}
