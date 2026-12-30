import {
  DEFAULT_LEASE_TAIL_MS,
  DEFAULT_POINTER_RADIUS_PX,
  TabActivityEngine,
  digestFieldValue,
  type DispatchLeaseKind,
  type LiveTabActivityPayload,
  type PageActivityInput,
  type PageRouteIdentity,
  type UserDiversionState,
} from "../../../shared/tab-activity.js";
import { isTabUserActivityMessage } from "../shared/user-activity.js";
import { invalidateAxOnRouteChange } from "./axstate.js";
import { clearLocatedNames } from "./located-names.js";
import { forgetPage, forgetPageLater } from "./page-changes.js";
import { parseExecutionKey } from "./tab-bindings.js";

type HighPrioritySink = (conversationId: string, payload: LiveTabActivityPayload) => void;
type UserTouchSink = (info: { tabId: number; event: PageActivityInput; activeConversations: string[] }) => void;

const engine = new TabActivityEngine();

function invalidateTabCaches(tabId: number, clearPageChangesNow: boolean): void {
  invalidateAxOnRouteChange(tabId);
  clearLocatedNames(tabId);

  if (clearPageChangesNow) forgetPage(tabId);
  else forgetPageLater(tabId);
}

export function installLiveTabActivity(onHighPriority: HighPrioritySink, onUserTouch?: UserTouchSink): void {
  const notifyHighPriority = (items: ReadonlyArray<{ conversationId: string; payload: LiveTabActivityPayload }>) => {
    for (const item of items) try { onHighPriority(item.conversationId, item.payload); } catch {  }
  };

  chrome.runtime.onMessage.addListener((message: unknown, sender) => {
    if (sender.id !== chrome.runtime.id || sender.frameId !== 0 || sender.tab?.id == null) return;

    if (!isTabUserActivityMessage(message)) return;
    const result = engine.ingestPageEvent(sender.tab.id, message.event);

    if (result.promotedDiversion) invalidateTabCaches(sender.tab.id, true);
    // WHY: background hidden tabs cannot receive physical user clicks or typing; only foreground active tabs should trigger soft-yield.
    if (result.attributed === "user" && onUserTouch && sender.tab.active !== false) {
      const activeConversations = engine.getActiveConversationsForTab(sender.tab.id);
      if (activeConversations.length) try { onUserTouch({ tabId: sender.tab.id, event: message.event, activeConversations }); } catch {  }
    }
    notifyHighPriority(result.highPriority);
  });

  chrome.tabs.onUpdated.addListener((tabId, info) => {
    if (typeof info.url === "string" && info.url) {
      const observed = engine.observeTabUrl(tabId, info.url, { via: info.status === "loading" ? "load" : "spa_push" });

      if (observed.routeChanged) invalidateTabCaches(tabId, observed.clearPageChangesNow);
      notifyHighPriority(observed.highPriority);
    }
  });

  chrome.tabs.onRemoved.addListener((tabId) => {
    engine.clearTab(tabId);
  });
}

export function conversationIdOfSession(sessionKey: string): string {
  return parseExecutionKey(sessionKey).conversationId;
}

export function setConversationRunActivity(conversationId: string, runId: string | null, workingTabId?: number | null): void {
  engine.setConversationRun(conversationId, runId, workingTabId);
}

export function bindConversationWorkingTab(sessionKey: string, tabId: number | null): void {
  engine.bindWorkingTab(conversationIdOfSession(sessionKey), tabId);
}

export function fillsUndoneActivity(tabId: number, fields: readonly string[]): LiveTabActivityPayload {
  return engine.noteFillsUndone(tabId, fields);
}

export function advanceConversationTurn(conversationId: string): number {
  return engine.advanceTurn(conversationId);
}

export function enterAuthorizedUserPhase(tabId: number, phaseKey: string): void {
  engine.enterAuthorizedUserPhase(tabId, phaseKey);
}

export function leaveAuthorizedUserPhase(tabId: number, phaseKey: string): void {
  engine.leaveAuthorizedUserPhase(tabId, phaseKey);
}

export function leaveAuthorizedUserPhaseEverywhere(phaseKey: string): void {
  engine.leaveAuthorizedUserPhaseEverywhere(phaseKey);
}

export async function withTabLease<T>(
  tabId: number,
  lease: { kind: DispatchLeaseKind; x?: number; y?: number; radius?: number; tailMs?: number },
  fn: () => Promise<T>,
): Promise<T> {
  const id = crypto.randomUUID();

  engine.beginLease(tabId, { id, kind: lease.kind, x: lease.x, y: lease.y, radius: lease.radius });

  try {
    return await fn();
  } finally {
    engine.endLease(tabId, id, lease.tailMs ?? DEFAULT_LEASE_TAIL_MS);
  }
}

export function withPointerLease<T>(tabId: number, x: number, y: number, fn: () => Promise<T>): Promise<T> {
  return withTabLease(tabId, { kind: "pointer", x, y, radius: DEFAULT_POINTER_RADIUS_PX, tailMs: DEFAULT_LEASE_TAIL_MS }, fn);
}

export function withKeyboardLease<T>(tabId: number, fn: () => Promise<T>): Promise<T> {
  return withTabLease(tabId, { kind: "keyboard", tailMs: DEFAULT_LEASE_TAIL_MS }, fn);
}

export function withNavigationLease<T>(tabId: number, fn: () => Promise<T>): Promise<T> {
  return withTabLease(tabId, { kind: "navigation", tailMs: 250 }, fn);
}

export function withEffectLease<T>(tabId: number, fn: () => Promise<T>): Promise<T> {
  return withTabLease(tabId, { kind: "effect", tailMs: 200 }, fn);
}

export async function waitPendingRouteGrace(tabId: number): Promise<void> {
  const remaining = engine.pendingRouteGraceRemainingMs(tabId);

  if (remaining > 0) await new Promise<void>(resolve => setTimeout(resolve, remaining));
}

export function getTabRouteIdentity(tabId: number): PageRouteIdentity {
  return engine.getRouteIdentity(tabId);
}

export function getTabDiversion(sessionKey: string, tabId: number): UserDiversionState | null {
  return engine.getDiversion(conversationIdOfSession(sessionKey), tabId);
}

export function noteTabSnapshotObserved(sessionKey: string, tabId: number, url?: string, documentId?: string | null): void {
  engine.noteSnapshotObserved(conversationIdOfSession(sessionKey), tabId, url, documentId);
}

export function handleTabHandback(conversationId: string, tabId: number, url: string, documentId?: string | null): PageRouteIdentity {
  return engine.handleHandback(conversationId, tabId, url, documentId);
}

export function recordAssistantFieldWrite(input: {
  sessionKey: string;
  runId?: string;
  tabId: number;
  url: string;
  writeId: string;
  fieldSlot: string;
  label: string;
  sensitive: boolean;
  value?: string;
  isEmpty?: boolean;
}): void {
  const raw = input.value ?? "";
  const conversationId = conversationIdOfSession(input.sessionKey);

  engine.recordAssistantFieldWrite({
    conversationId,
    runId: input.runId ?? engine.getActiveRunId(conversationId) ?? "",
    tabId: input.tabId,
    url: input.url,
    writeId: input.writeId,
    fieldSlot: input.fieldSlot,
    label: input.label,
    sensitive: input.sensitive,
    digest: digestFieldValue(raw),
    isEmpty: input.isEmpty ?? raw.trim().length === 0,
  });
}

export async function assertWriteAllowedByActivity(
  sessionKey: string,
  tabId: number,
  url?: string,
  fieldSlot?: string,
  liveValue?: { value?: string; isEmpty?: boolean; sensitive?: boolean },
): Promise<void> {
  await waitPendingRouteGrace(tabId);
  const conversationId = conversationIdOfSession(sessionKey);
  const diverted = engine.checkDivertedTabWriteFence(conversationId, tabId);

  if (!diverted.allowed) {
    throw Object.assign(new Error(diverted.reason), { executionFact: "not_executed" as const, code: diverted.code });
  }

  if (fieldSlot) {
    const liveState = liveValue
      ? {
          digest: digestFieldValue(liveValue.value ?? ""),
          isEmpty: liveValue.isEmpty ?? (liveValue.value ?? "").trim().length === 0,
          sensitive: liveValue.sensitive,
        }
      : undefined;
    const fieldCheck = engine.checkFieldWriteCas(conversationId, tabId, url ?? "", fieldSlot, liveState);

    if (!fieldCheck.allowed) {
      throw Object.assign(new Error(fieldCheck.reason), { executionFact: "not_executed" as const, code: fieldCheck.code });
    }
  }
}

export async function assertNavigateAllowedByActivity(
  sessionKey: string,
  tabId: number,
  active: boolean,
  targetUrl: string,
): Promise<void> {
  await waitPendingRouteGrace(tabId);
  const decision = engine.checkDivertedTabNavigateFence(conversationIdOfSession(sessionKey), tabId, active, targetUrl);

  if (!decision.allowed) {
    throw Object.assign(new Error(decision.reason), { executionFact: "not_executed" as const, code: decision.code });
  }
}

export function drainConversationTabActivity(conversationId: string, tabId?: number): LiveTabActivityPayload | null {
  return engine.drainEvents(conversationId, tabId);
}

export function clearConversationTabActivity(conversationId: string): void {
  engine.clearConversation(conversationId);
}
