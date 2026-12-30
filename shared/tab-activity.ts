import { redactUrlCredentials } from "./network.js";
import { redactCredentialText, wrapPageContent } from "./untrusted.js";

export const RETROACTIVE_GESTURE_GRACE_MS = 150;
export const USER_GESTURE_CAUSAL_WINDOW_MS = 2500;
export const LOAD_WITHOUT_DISPATCH_MS = 1500;
export const DEFAULT_POINTER_RADIUS_PX = 14;
export const DEFAULT_LEASE_TAIL_MS = 120;
export const LEASE_RETENTION_MS = 1500;
const LEASE_WALLTIME_LEAD_MS = 50;
export const MAX_LIVE_EVENTS = 8;
export const MAX_EVENT_LABEL_CHARS = 40;
export const MAX_EVENT_URL_CHARS = 500;
export const MAX_FIELD_SLOT_CHARS = 80;
const MAX_UNDONE_FIELDS = 32;
export const PENDING_GESTURE_LEAD_TOLERANCE_MS = 80;

const TRACKING_PARAMS = new Set([
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "utm_id",
  "fbclid",
  "gclid",
  "dclid",
  "msclkid",
  "yclid",
  "spm",
  "ref_src",
  "ref_url",
  "si",
  "igshid",
]);

export type LiveTabEvent =
  | { kind: "user_click"; rev: number; tabId: number; label?: string; role?: string; isSendLike?: true }
  | { kind: "user_edit"; rev: number; tabId: number; label?: string; fieldSlot?: string; state: "edited" | "cleared"; sensitive?: true }
  | { kind: "user_submit"; rev: number; tabId: number; via: "enter" | "click" | "form"; buttonLabel?: string; clearedFieldLabel?: string; fieldSlot?: string; sensitive?: true }
  | { kind: "user_navigate"; rev: number; tabId: number; via: "spa_push" | "traverse" | "load"; fromUrl: string; toUrl: string }
  | { kind: "fills_undone"; rev: number; tabId: number; fields: string[]; more?: number };

export interface LiveTabActivityPayload {
  tabId: number;
  tabRevision: number;
  events: LiveTabEvent[];
}

export interface PageRouteIdentity {
  documentId: string | null;
  baseRouteKey: string;
  fullRouteKey: string;
  userRouteEpoch: number;
}

export interface TrackedFieldWrite {
  writeId: string;
  conversationId: string;
  turnEpoch: number;
  tabId: number;
  baseRouteKey: string;
  fieldSlot: string;
  label: string;
  sensitive: boolean;
  writtenDigest: string;
  writtenEmpty: boolean;
  writtenAt: number;
  userTouched?: "edited" | "cleared" | "submitted";
  touchedTurnEpoch?: number;
}

export type DispatchLeaseKind = "pointer" | "keyboard" | "navigation" | "effect";

export interface DispatchLease {
  id: string;
  kind: DispatchLeaseKind;
  x?: number;
  y?: number;
  radius?: number;
  active: boolean;
  startedAt: number;
  expiresAt: number;
}

export type PageActivityInput =
  | { kind: "pointerdown"; x: number; y: number; wallTime: number }
  | { kind: "click"; x: number; y: number; wallTime: number; label?: string; role?: string; isSendLike?: boolean }
  | { kind: "keydown"; key: string; wallTime: number; isSubmitKey?: boolean; writeId?: string; fieldSlot?: string; label?: string; sensitive?: boolean; nonEmpty?: boolean }
  | { kind: "input"; wallTime: number; fromChange?: true; x?: number; y?: number; writeId?: string; fieldSlot?: string; label?: string; sensitive?: boolean; digest?: string; isEmpty?: boolean }
  | { kind: "submit_intent"; via: "enter" | "click" | "form"; wallTime: number; x?: number; y?: number; buttonLabel?: string; writeId?: string; fieldSlot?: string; fieldLabel?: string; sensitive?: boolean; hadContent?: boolean }
  | { kind: "field_state"; wallTime: number; writeId?: string; fieldSlot?: string; label?: string; sensitive?: boolean; digest?: string; isEmpty?: boolean; detached?: boolean; afterSubmit?: boolean }
  | { kind: "compose"; active: boolean; wallTime: number }
  | { kind: "spa_nav"; wallTime: number; navType: "push" | "replace" | "traverse" | "reload"; url: string };

export interface UserDiversionState {
  turnEpoch: number;
  fromUrl: string;
  fromBaseRouteKey: string;
  toUrl: string;
  toBaseRouteKey: string;
  atRev: number;
  observedAfterDivert: boolean;
}

interface PendingRouteChange {
  fromUrl: string;
  toUrl: string;
  fromBaseKey: string;
  toBaseKey: string;
  via: "spa_push" | "traverse" | "load";
  detectedAt: number;
  graceUntil: number;
  boundConversations: string[];
}

interface SessionTabState {
  diversion: UserDiversionState | null;
  events: LiveTabEvent[];
}

interface ConversationState {
  turnEpoch: number;
  activeRunId: string | null;
  workingTabId: number | null;
}

interface TabState {
  tabId: number;
  tabRevision: number;
  documentId: string | null;
  url: string;
  baseRouteKey: string;
  fullRouteKey: string;
  userRouteEpoch: number;
  lastRealUserGestureAt: number;
  lastAssistantDispatchEndAt: number;
  lastSubmitIntentAt: number;
  lastSubmitVia: "enter" | "click" | "form" | null;
  lastSubmitButtonLabel?: string;
  authorizedPhases: Set<string>;
  leases: Map<string, DispatchLease>;
  pendingRouteChange: PendingRouteChange | null;
  trackedWrites: Map<string, TrackedFieldWrite>;
  writeIdToKey: Map<string, string>;
  sessions: Map<string, SessionTabState>;
}

export interface IngestResult {
  attributed: "assistant" | "authorized" | "user";
  promotedDiversion: boolean;
  highPriority: Array<{ conversationId: string; payload: LiveTabActivityPayload }>;
}

export interface UrlObserveResult {
  routeChanged: boolean;
  clearPageChangesNow: boolean;
  divertedConversations: string[];
  highPriority: Array<{ conversationId: string; payload: LiveTabActivityPayload }>;
}

export type FenceDecision =
  | { allowed: true }
  | { allowed: false; code: "USER_CHANGED_FIELD" | "USER_DIVERTED_TAB"; reason: string; fieldSlot?: string; currentUrl?: string };

export function digestFieldValue(value: string): string {
  const normalized = value.replace(/\r\n/g, "\n");
  let hash = 2166136261;

  for (let i = 0; i < normalized.length; i++) {
    hash = Math.imul(hash ^ normalized.charCodeAt(i), 16777619);
  }

  return `${normalized.length}:${(hash >>> 0).toString(16)}`;
}

function cleanSpaHash(hash: string): string {
  if (!hash.startsWith("#/") && !hash.startsWith("#!")) return "";
  const queryStart = hash.indexOf("?");
  const base = queryStart >= 0 ? hash.slice(0, queryStart) : hash;

  return base.length > 2 ? base.replace(/\/+$/, "") : base;
}

export function normalizeBaseRouteUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();

  if (!trimmed || !/^(https?|file):/i.test(trimmed)) return trimmed;

  try {
    const parsed = new URL(trimmed);
    const pathname = parsed.pathname.length > 1 ? parsed.pathname.replace(/\/+$/, "") : parsed.pathname;
    const spaHash = cleanSpaHash(parsed.hash);

    return `${parsed.origin}${pathname}${spaHash}`;
  } catch {
    return trimmed;
  }
}

export function normalizeFullRouteUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();

  if (!trimmed || !/^(https?|file):/i.test(trimmed)) return trimmed;

  try {
    const parsed = new URL(trimmed);
    const pathname = parsed.pathname.length > 1 ? parsed.pathname.replace(/\/+$/, "") : parsed.pathname;
    const entries: Array<[string, string]> = [];

    for (const [k, v] of parsed.searchParams.entries()) {
      if (!TRACKING_PARAMS.has(k.toLowerCase())) entries.push([k, v]);
    }
    entries.sort((a, b) => (a[0] === b[0] ? a[1].localeCompare(b[1]) : a[0].localeCompare(b[0])));
    const query = entries.length ? `?${entries.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join("&")}` : "";
    const spaHash = cleanSpaHash(parsed.hash);

    return `${parsed.origin}${pathname}${query}${spaHash}`;
  } catch {
    return trimmed;
  }
}

function clipText(value: string | undefined, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const cleaned = value.replace(/\s+/g, " ").trim();

  if (!cleaned) return undefined;

  return cleaned.length > max ? cleaned.slice(0, max) : cleaned;
}

function safeUrl(rawUrl: string): string {
  return redactCredentialText(redactUrlCredentials(rawUrl)).slice(0, MAX_EVENT_URL_CHARS);
}

export function isFieldSlot(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_FIELD_SLOT_CHARS && !/[\x00-\x1f\x7f]/.test(value);
}

function validOptionalText(value: unknown, max: number): boolean {
  return value === undefined || (typeof value === "string" && value.length <= max);
}

export function isLiveTabEvent(value: unknown): value is LiveTabEvent {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;

  if (typeof item.rev !== "number" || !Number.isSafeInteger(item.rev) || item.rev < 0) return false;

  if (typeof item.tabId !== "number" || !Number.isSafeInteger(item.tabId) || item.tabId < 0) return false;

  if (item.kind === "user_click") {
    return validOptionalText(item.label, MAX_EVENT_LABEL_CHARS)
      && validOptionalText(item.role, 32)
      && (item.isSendLike === undefined || item.isSendLike === true);
  }

  if (item.kind === "user_edit") {
    return (item.state === "edited" || item.state === "cleared")
      && validOptionalText(item.label, MAX_EVENT_LABEL_CHARS)
      && (item.fieldSlot === undefined || isFieldSlot(item.fieldSlot))
      && (item.sensitive === undefined || item.sensitive === true);
  }

  if (item.kind === "user_submit") {
    return (item.via === "enter" || item.via === "click" || item.via === "form")
      && validOptionalText(item.buttonLabel, MAX_EVENT_LABEL_CHARS)
      && validOptionalText(item.clearedFieldLabel, MAX_EVENT_LABEL_CHARS)
      && (item.fieldSlot === undefined || isFieldSlot(item.fieldSlot))
      && (item.sensitive === undefined || item.sensitive === true);
  }

  if (item.kind === "fills_undone") {
    return Array.isArray(item.fields) && item.fields.length <= MAX_UNDONE_FIELDS && item.fields.every(field => typeof field === "string" && field.length <= MAX_EVENT_LABEL_CHARS)
      && (item.more === undefined || Number.isSafeInteger(item.more));
  }

  if (item.kind === "user_navigate") {
    return (item.via === "spa_push" || item.via === "traverse" || item.via === "load")
      && typeof item.fromUrl === "string" && item.fromUrl.length <= MAX_EVENT_URL_CHARS
      && typeof item.toUrl === "string" && item.toUrl.length <= MAX_EVENT_URL_CHARS;
  }

  return false;
}

export function isLiveTabActivityPayload(value: unknown): value is LiveTabActivityPayload {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;

  return typeof item.tabId === "number" && Number.isSafeInteger(item.tabId) && item.tabId >= 0
    && typeof item.tabRevision === "number" && Number.isSafeInteger(item.tabRevision) && item.tabRevision >= 0
    && Array.isArray(item.events) && item.events.length <= MAX_LIVE_EVENTS
    && item.events.every(isLiveTabEvent);
}

export function mergeLiveTabActivityPayloads(
  base: LiveTabActivityPayload | null,
  next: LiveTabActivityPayload | null,
): LiveTabActivityPayload | null {
  if (!next || next.events.length === 0) return base;

  if (!base) return { tabId: next.tabId, tabRevision: next.tabRevision, events: [...next.events].slice(-MAX_LIVE_EVENTS) };
  const merged = [...base.events];

  for (const event of next.events) appendCoalescedEvent(merged, event);

  return { tabId: next.tabId, tabRevision: Math.max(base.tabRevision, next.tabRevision), events: merged };
}

function sameCoalesceTarget(a: LiveTabEvent, b: LiveTabEvent): boolean {
  if (a.kind !== b.kind || a.tabId !== b.tabId) return false;

  if (a.kind === "user_edit" && b.kind === "user_edit") return a.fieldSlot === b.fieldSlot && a.label === b.label;

  if (a.kind === "user_click" && b.kind === "user_click") return a.label === b.label && a.role === b.role;

  if (a.kind === "user_submit" && b.kind === "user_submit") return a.fieldSlot === b.fieldSlot && a.buttonLabel === b.buttonLabel;

  if (a.kind === "user_navigate" && b.kind === "user_navigate") return a.toUrl === b.toUrl;

  return false;
}

function appendCoalescedEvent(list: LiveTabEvent[], event: LiveTabEvent): void {
  const prev = list.at(-1);

  if (prev && sameCoalesceTarget(prev, event)) list[list.length - 1] = event;
  else list.push(event);

  if (list.length > MAX_LIVE_EVENTS) list.splice(0, list.length - MAX_LIVE_EVENTS);
}

function leaseCovers(lease: DispatchLease, now: number, wallTime?: number): boolean {
  if (lease.active || lease.expiresAt >= now) return true;

  if (wallTime !== undefined && Number.isFinite(wallTime) && wallTime >= now - LEASE_RETENTION_MS && wallTime <= now + LEASE_WALLTIME_LEAD_MS) {
    return wallTime >= lease.startedAt - LEASE_WALLTIME_LEAD_MS && wallTime <= lease.expiresAt;
  }

  return false;
}

export function matchesPointerLease(leases: Iterable<DispatchLease>, x: number, y: number, now: number, wallTime?: number): boolean {
  for (const lease of leases) {
    if (lease.kind !== "pointer") continue;

    if (!leaseCovers(lease, now, wallTime)) continue;

    if (lease.x === undefined || lease.y === undefined) return true;
    const radius = lease.radius ?? DEFAULT_POINTER_RADIUS_PX;

    if (Math.abs(x - lease.x) <= radius && Math.abs(y - lease.y) <= radius) return true;
  }

  return false;
}

export function matchesKeyboardLease(leases: Iterable<DispatchLease>, now: number, wallTime?: number): boolean {
  for (const lease of leases) {
    if (lease.kind !== "keyboard") continue;

    if (leaseCovers(lease, now, wallTime)) return true;
  }

  return false;
}

function matchesInputSideEffectLease(leases: Iterable<DispatchLease>, now: number, wallTime?: number): boolean {
  for (const lease of leases) {
    if (lease.kind !== "pointer" && lease.kind !== "effect") continue;

    if (leaseCovers(lease, now, wallTime)) return true;
  }

  return false;
}

export function hasActiveNavOrEffectLease(leases: Iterable<DispatchLease>, now: number): boolean {
  for (const lease of leases) {
    if (lease.kind !== "navigation" && lease.kind !== "effect") continue;

    if (lease.active || lease.expiresAt >= now) return true;
  }

  return false;
}

function wrapUntrustedLabel(label: string | undefined, tabId: number): string {
  const clean = clipText(redactCredentialText(label ?? ""), MAX_EVENT_LABEL_CHARS);

  return clean ? wrapPageContent(clean, { tabId }) : "(unlabeled)";
}

function formatSingleEvent(event: LiveTabEvent): string {
  if (event.kind === "fills_undone") {
    return `- User undid your fills with the side panel's restore button; these now hold what they held before you filled them: ${event.fields.map(field => wrapUntrustedLabel(field, event.tabId)).join(", ")}${event.more ? ` and ${event.more} more not listed here` : ""}`;
  }

  if (event.kind === "user_navigate") {
    return `- User navigated tab ${event.tabId} (${event.via}) from ${safeUrl(event.fromUrl)} to ${safeUrl(event.toUrl)}`;
  }

  if (event.kind === "user_submit") {
    const fieldPart = event.sensitive
      ? "a sensitive field"
      : event.clearedFieldLabel
      ? `field ${wrapUntrustedLabel(event.clearedFieldLabel, event.tabId)}`
      : "a previously filled field";
    const buttonPart = event.buttonLabel ? ` via ${wrapUntrustedLabel(event.buttonLabel, event.tabId)}` : ` via ${event.via}`;

    return `- User submitted or cleared ${fieldPart}${buttonPart} (do not refill the old draft in this turn)`;
  }

  if (event.kind === "user_edit") {
    const target = event.sensitive ? "a sensitive field" : `field ${wrapUntrustedLabel(event.label, event.tabId)}`;

    return `- User ${event.state} ${target} (do not overwrite user edits in this turn)`;
  }

  const sendHint = event.isSendLike ? " [send/submit control]" : "";

  return `- User clicked ${wrapUntrustedLabel(event.label, event.tabId)}${sendHint}`;
}

export function formatLiveTabActivityForModel(payload: LiveTabActivityPayload | null): string {
  if (!payload || payload.events.length === 0) return "";
  const tabs = [...new Set(payload.events.map((event) => event.tabId))];
  const lines = payload.events.map((event) => tabs.length > 1 ? formatSingleEvent(event).replace("- ", `- [tab ${event.tabId}] `) : formatSingleEvent(event));
  const where = tabs.length > 1 ? `tabs ${tabs.join(", ")}` : `tab ${tabs[0]} (rev ${payload.tabRevision})`;

  return `\n[Live user activity observed on ${where}]\n${lines.join("\n")}\nAccount for what the user already did before deciding the next step.`;
}

function trackedKey(conversationId: string, baseRouteKey: string, fieldSlot: string): string {
  return `${conversationId}\u0000${baseRouteKey}\u0000${fieldSlot}`;
}

export class TabActivityEngine {
  private readonly tabs = new Map<number, TabState>();
  private readonly conversations = new Map<string, ConversationState>();

  constructor(private readonly clock: () => number = () => Date.now()) {}

  private ensureTab(tabId: number): TabState {
    let state = this.tabs.get(tabId);

    if (!state) {
      state = {
        tabId,
        tabRevision: 0,
        documentId: null,
        url: "",
        baseRouteKey: "",
        fullRouteKey: "",
        userRouteEpoch: 0,
        lastRealUserGestureAt: 0,
        lastAssistantDispatchEndAt: 0,
        lastSubmitIntentAt: 0,
        lastSubmitVia: null,
        authorizedPhases: new Set(),
        leases: new Map(),
        pendingRouteChange: null,
        trackedWrites: new Map(),
        writeIdToKey: new Map(),
        sessions: new Map(),
      };
      this.tabs.set(tabId, state);
    }

    return state;
  }

  private ensureConversation(conversationId: string): ConversationState {
    let state = this.conversations.get(conversationId);

    if (!state) {
      state = { turnEpoch: 0, activeRunId: null, workingTabId: null };
      this.conversations.set(conversationId, state);
    }

    return state;
  }

  private ensureSessionTab(tab: TabState, conversationId: string): SessionTabState {
    let session = tab.sessions.get(conversationId);

    if (!session) {
      session = { diversion: null, events: [] };
      tab.sessions.set(conversationId, session);
    }

    return session;
  }

  private pruneExpiredLeases(tab: TabState, now: number): void {
    for (const [id, lease] of tab.leases) {
      if (!lease.active && lease.expiresAt + LEASE_RETENTION_MS < now) tab.leases.delete(id);
    }
  }

  private activeConversationsForTab(tabId: number): string[] {
    const matched: string[] = [];

    for (const [conversationId, conv] of this.conversations) {
      if (conv.activeRunId && conv.workingTabId === tabId) matched.push(conversationId);
    }

    return matched;
  }

  private pushEventForConversations(
    tab: TabState,
    conversationIds: readonly string[],
    event: LiveTabEvent,
    highPriority: boolean,
  ): Array<{ conversationId: string; payload: LiveTabActivityPayload }> {
    const pushed: Array<{ conversationId: string; payload: LiveTabActivityPayload }> = [];

    for (const conversationId of conversationIds) {
      const conv = this.conversations.get(conversationId);

      if (!conv?.activeRunId) continue;
      const session = this.ensureSessionTab(tab, conversationId);

      appendCoalescedEvent(session.events, event);

      if (highPriority) {
        pushed.push({ conversationId, payload: { tabId: tab.tabId, tabRevision: tab.tabRevision, events: [...session.events] } });
      }
    }

    return pushed;
  }

  setConversationRun(conversationId: string, runId: string | null, workingTabId?: number | null): void {
    const conv = this.ensureConversation(conversationId);
    const changedRun = runId !== null && conv.activeRunId !== runId;

    conv.activeRunId = runId;

    if (workingTabId !== undefined) conv.workingTabId = workingTabId;

    if (changedRun) {
      this.clearDiversionAndEvents(conversationId);
    }
  }

  bindWorkingTab(conversationId: string, tabId: number | null): void {
    this.ensureConversation(conversationId).workingTabId = tabId;
  }

  noteFillsUndone(tabId: number, fields: readonly string[]): LiveTabActivityPayload {
    const tab = this.ensureTab(tabId);
    tab.tabRevision += 1;
    const names = fields.slice(0, MAX_UNDONE_FIELDS).map(field => clipText(redactCredentialText(field), MAX_EVENT_LABEL_CHARS) ?? "");

    const more = fields.length - names.length;

    return { tabId, tabRevision: tab.tabRevision, events: [{ kind: "fills_undone", rev: tab.tabRevision, tabId, fields: names, ...(more ? { more } : {}) }] };
  }

  advanceTurn(conversationId: string): number {
    const conv = this.ensureConversation(conversationId);

    conv.turnEpoch += 1;
    this.clearDiversionAndEvents(conversationId);

    return conv.turnEpoch;
  }

  getTurnEpoch(conversationId: string): number {
    return this.conversations.get(conversationId)?.turnEpoch ?? 0;
  }

  getActiveRunId(conversationId: string): string | null {
    return this.conversations.get(conversationId)?.activeRunId ?? null;
  }

  enterAuthorizedUserPhase(tabId: number, phaseKey: string): void {
    this.ensureTab(tabId).authorizedPhases.add(phaseKey);
  }

  leaveAuthorizedUserPhase(tabId: number, phaseKey: string): void {
    this.tabs.get(tabId)?.authorizedPhases.delete(phaseKey);
  }

  leaveAuthorizedUserPhaseEverywhere(phaseKey: string): void {
    for (const tab of this.tabs.values()) tab.authorizedPhases.delete(phaseKey);
  }

  beginLease(tabId: number, lease: { id: string; kind: DispatchLeaseKind; x?: number; y?: number; radius?: number }): void {
    const tab = this.ensureTab(tabId);
    const now = this.clock();

    this.pruneExpiredLeases(tab, now);
    tab.leases.set(lease.id, { ...lease, active: true, startedAt: now, expiresAt: Number.POSITIVE_INFINITY });
  }

  endLease(tabId: number, leaseId: string, tailMs = DEFAULT_LEASE_TAIL_MS): void {
    const tab = this.tabs.get(tabId);

    if (!tab) return;
    const now = this.clock();
    const lease = tab.leases.get(leaseId);

    if (lease) {
      lease.active = false;
      lease.expiresAt = now + Math.max(0, tailMs);
    }

    tab.lastAssistantDispatchEndAt = Math.max(tab.lastAssistantDispatchEndAt, now);
  }

  getRouteIdentity(tabId: number): PageRouteIdentity {
    const tab = this.tabs.get(tabId);

    if (!tab) return { documentId: null, baseRouteKey: "", fullRouteKey: "", userRouteEpoch: 0 };

    return { documentId: tab.documentId, baseRouteKey: tab.baseRouteKey, fullRouteKey: tab.fullRouteKey, userRouteEpoch: tab.userRouteEpoch };
  }

  getActiveConversationsForTab(tabId: number): string[] {
    return this.activeConversationsForTab(tabId);
  }

  getTabRevision(tabId: number): number {
    return this.tabs.get(tabId)?.tabRevision ?? 0;
  }

  getDiversion(conversationId: string, tabId: number): UserDiversionState | null {
    const tab = this.tabs.get(tabId);
    const conv = this.conversations.get(conversationId);
    const diversion = tab?.sessions.get(conversationId)?.diversion ?? null;

    if (!diversion || !conv) return null;

    return diversion.turnEpoch === conv.turnEpoch ? diversion : null;
  }

  pendingRouteGraceRemainingMs(tabId: number): number {
    const pending = this.tabs.get(tabId)?.pendingRouteChange;

    if (!pending) return 0;
    const left = pending.graceUntil - this.clock();

    if (left <= 0) {
      this.tabs.get(tabId)!.pendingRouteChange = null;

      return 0;
    }

    return left;
  }

  recordAssistantFieldWrite(input: {
    conversationId: string;
    runId: string;
    tabId: number;
    url: string;
    writeId: string;
    fieldSlot: string;
    label: string;
    sensitive: boolean;
    digest: string;
    isEmpty: boolean;
  }): void {
    const tab = this.ensureTab(input.tabId);
    const conv = this.ensureConversation(input.conversationId);
    const baseRouteKey = normalizeBaseRouteUrl(input.url || tab.url);

    if (input.url && !tab.url) {
      tab.url = input.url;
      tab.baseRouteKey = baseRouteKey;
      tab.fullRouteKey = normalizeFullRouteUrl(input.url);
    }

    const key = trackedKey(input.conversationId, baseRouteKey, input.fieldSlot);
    const entry: TrackedFieldWrite = {
      writeId: input.writeId,
      conversationId: input.conversationId,
      turnEpoch: conv.turnEpoch,
      tabId: input.tabId,
      baseRouteKey,
      fieldSlot: input.fieldSlot,
      label: input.sensitive ? "" : clipText(redactCredentialText(input.label), MAX_EVENT_LABEL_CHARS) ?? "",
      sensitive: input.sensitive,
      writtenDigest: input.digest,
      writtenEmpty: input.isEmpty,
      writtenAt: this.clock(),
    };

    const previous = tab.trackedWrites.get(key);
    if (previous) tab.writeIdToKey.delete(previous.writeId);
    tab.trackedWrites.set(key, entry);
    tab.writeIdToKey.set(input.writeId, key);

    if (tab.trackedWrites.size > 128) {
      const oldestKey = tab.trackedWrites.keys().next().value;

      if (oldestKey) {
        const oldest = tab.trackedWrites.get(oldestKey);

        tab.trackedWrites.delete(oldestKey);

        if (oldest) tab.writeIdToKey.delete(oldest.writeId);
      }
    }
  }

  private findTrackedWrites(tab: TabState, writeId?: string, fieldSlot?: string): TrackedFieldWrite[] {
    if (writeId) {
      const key = tab.writeIdToKey.get(writeId);
      const found = key ? tab.trackedWrites.get(key) : undefined;

      return found?.writeId === writeId ? [found] : [];
    }

    const matched: TrackedFieldWrite[] = [];

    for (const entry of tab.trackedWrites.values()) {
      if (entry.baseRouteKey && tab.baseRouteKey && entry.baseRouteKey !== tab.baseRouteKey) continue;

      if (fieldSlot && entry.fieldSlot === fieldSlot) matched.push(entry);
    }

    return matched;
  }

  private activeNonEmptyTrackedWrites(tab: TabState): TrackedFieldWrite[] {
    const matched: TrackedFieldWrite[] = [];

    for (const entry of tab.trackedWrites.values()) {
      if (entry.baseRouteKey && tab.baseRouteKey && entry.baseRouteKey !== tab.baseRouteKey) continue;

      if (!entry.writtenEmpty && entry.userTouched !== "submitted") matched.push(entry);
    }

    return matched;
  }

  private promotePendingRouteChange(tab: TabState, gestureTime: number): { promoted: boolean; highPriority: Array<{ conversationId: string; payload: LiveTabActivityPayload }> } {
    const pending = tab.pendingRouteChange;

    if (!pending) return { promoted: false, highPriority: [] };
    const now = this.clock();

    if (now > pending.graceUntil) {
      tab.pendingRouteChange = null;

      return { promoted: false, highPriority: [] };
    }

    const inWindow = gestureTime >= pending.detectedAt - USER_GESTURE_CAUSAL_WINDOW_MS
      && gestureTime <= pending.detectedAt + PENDING_GESTURE_LEAD_TOLERANCE_MS;

    if (!inWindow) return { promoted: false, highPriority: [] };
    tab.pendingRouteChange = null;

    return this.applyUserNavigation(tab, pending.fromUrl, pending.toUrl, pending.fromBaseKey, pending.toBaseKey, pending.via, pending.boundConversations);
  }

  private applyUserNavigation(
    tab: TabState,
    fromUrl: string,
    toUrl: string,
    fromBaseKey: string,
    toBaseKey: string,
    via: "spa_push" | "traverse" | "load",
    boundConversations: readonly string[],
  ): { promoted: boolean; highPriority: Array<{ conversationId: string; payload: LiveTabActivityPayload }> } {
    tab.tabRevision += 1;
    tab.userRouteEpoch += 1;
    const targets = boundConversations.length ? boundConversations : this.activeConversationsForTab(tab.tabId);

    for (const conversationId of targets) {
      const conv = this.conversations.get(conversationId);

      if (!conv?.activeRunId) continue;
      const session = this.ensureSessionTab(tab, conversationId);

      if (session.diversion && session.diversion.fromBaseRouteKey === toBaseKey) {
        session.diversion = null;
      } else {
        session.diversion = {
          turnEpoch: conv.turnEpoch,
          fromUrl: session.diversion?.fromUrl ?? fromUrl,
          fromBaseRouteKey: session.diversion?.fromBaseRouteKey ?? fromBaseKey,
          toUrl,
          toBaseRouteKey: toBaseKey,
          atRev: tab.tabRevision,
          observedAfterDivert: false,
        };
      }
    }

    const event: LiveTabEvent = {
      kind: "user_navigate",
      rev: tab.tabRevision,
      tabId: tab.tabId,
      via,
      fromUrl: safeUrl(fromUrl),
      toUrl: safeUrl(toUrl),
    };

    return { promoted: true, highPriority: this.pushEventForConversations(tab, targets, event, true) };
  }

  private handleFieldTouch(
    tab: TabState,
    writes: readonly TrackedFieldWrite[],
    touch: "edited" | "cleared" | "submitted",
    emitEvents: boolean,
    submitMeta?: { via: "enter" | "click" | "form"; buttonLabel?: string },
  ): Array<{ conversationId: string; payload: LiveTabActivityPayload }> {
    const highPriority: Array<{ conversationId: string; payload: LiveTabActivityPayload }> = [];

    for (const write of writes) {
      const conv = this.conversations.get(write.conversationId);

      if (!conv) continue;
      tab.tabRevision += 1;
      write.userTouched = touch;
      write.touchedTurnEpoch = conv.turnEpoch;

      if (!emitEvents || !conv.activeRunId) continue;
      const event: LiveTabEvent = touch === "submitted"
        ? {
            kind: "user_submit",
            rev: tab.tabRevision,
            tabId: tab.tabId,
            via: submitMeta?.via ?? "click",
            ...(submitMeta?.buttonLabel ? { buttonLabel: clipText(redactCredentialText(submitMeta.buttonLabel), MAX_EVENT_LABEL_CHARS) } : {}),
            ...(!write.sensitive && write.label ? { clearedFieldLabel: write.label } : {}),
            ...(isFieldSlot(write.fieldSlot) ? { fieldSlot: write.fieldSlot } : {}),
            ...(write.sensitive ? { sensitive: true as const } : {}),
          }
        : {
            kind: "user_edit",
            rev: tab.tabRevision,
            tabId: tab.tabId,
            state: touch,
            ...(!write.sensitive && write.label ? { label: write.label } : {}),
            ...(isFieldSlot(write.fieldSlot) ? { fieldSlot: write.fieldSlot } : {}),
            ...(write.sensitive ? { sensitive: true as const } : {}),
          };

      highPriority.push(...this.pushEventForConversations(tab, [write.conversationId], event, touch === "submitted"));
    }

    return highPriority;
  }

  private matchesAssistantLease(tab: TabState, input: PageActivityInput, now: number): boolean {
    const wallTime = input.wallTime;
    // WHY: input and submit carry x,y when a pointer activation produced them, so they get the same verdict as that click.
    // WHY: Enter in a form makes the browser click its submit button itself, at 0,0; that click belongs to the key press.
    if ("x" in input && input.x !== undefined && input.y !== undefined && (input.x || input.y)) {
      const pointed = matchesPointerLease(tab.leases.values(), input.x, input.y, now, wallTime);

      // WHY: a hidden tab delays the timer that ends an activation, so the x,y on an input may be stale: they add attribution and never take away what the keyboard lease says.
      if (pointed || input.kind !== "input") return pointed;
    }

    // WHY: a submit event does not say who caused it: it belongs to whoever pressed or clicked last, and to no user when none has touched the page lately.
    if (input.kind === "submit_intent" && input.via === "form") {
      const user = tab.lastRealUserGestureAt;

      return now - user > USER_GESTURE_CAUSAL_WINDOW_MS
        || [...tab.leases.values()].some(lease => (lease.kind === "keyboard" || lease.kind === "pointer") && leaseCovers(lease, now, wallTime) && lease.startedAt > user);
    }

    // WHY: clicking a button blurs the previously filled input, firing a trusted change event (emitted as input) under the pointer/effect lease rather than a keyboard lease.
    if (input.kind === "input") {
      return matchesKeyboardLease(tab.leases.values(), now, wallTime) || (input.fromChange === true && matchesInputSideEffectLease(tab.leases.values(), now, wallTime));
    }

    return input.kind !== "field_state" && input.kind !== "spa_nav" && input.kind !== "compose" && matchesKeyboardLease(tab.leases.values(), now, wallTime);
  }

  // WHY: sites empty or rebuild a field on their own after a submit or a reload; only a gesture on the page after the write shows that the user did it.
  private userActedSince(tab: TabState, write: TrackedFieldWrite): boolean {
    return tab.lastRealUserGestureAt >= write.writtenAt;
  }

  private handleUserFieldEvent(
    tab: TabState,
    input: Extract<PageActivityInput, { kind: "input" | "field_state" }>,
    now: number,
  ): Array<{ conversationId: string; payload: LiveTabActivityPayload }> {
    const highPriority: Array<{ conversationId: string; payload: LiveTabActivityPayload }> = [];
    const writes = this.findTrackedWrites(tab, input.writeId, input.fieldSlot);
    const recentSubmit = (input.kind === "field_state" && input.afterSubmit) || (now - tab.lastSubmitIntentAt <= 1000);

    for (const write of writes) {
      const isCleared = input.isEmpty === true || (input.kind === "field_state" && input.detached === true);
      const isChanged = isCleared ? !write.writtenEmpty : (input.digest !== undefined && input.digest !== write.writtenDigest);

      if (!isChanged || input.kind === "field_state" && !this.userActedSince(tab, write)) continue;
      const touch: "edited" | "cleared" | "submitted" = isCleared && recentSubmit ? "submitted" : isCleared ? "cleared" : "edited";
      const submitMeta = touch === "submitted" ? { via: tab.lastSubmitVia ?? "click", buttonLabel: tab.lastSubmitButtonLabel } : undefined;

      highPriority.push(...this.handleFieldTouch(tab, [write], touch, true, submitMeta));
    }

    return highPriority;
  }

  ingestPageEvent(tabId: number, input: PageActivityInput): IngestResult {
    const tab = this.ensureTab(tabId);
    const now = this.clock();

    this.pruneExpiredLeases(tab, now);

    if (this.matchesAssistantLease(tab, input, now)) {
      return { attributed: "assistant", promotedDiversion: false, highPriority: [] };
    }

    const gestureTime = Number.isFinite(input.wallTime) && input.wallTime > 0 ? Math.min(input.wallTime, now + 500) : now;

    if (tab.authorizedPhases.size > 0) {
      if (input.kind === "input" || input.kind === "field_state") {
        const writes = this.findTrackedWrites(tab, input.writeId, input.fieldSlot);
        const changed = writes.filter(w => input.isEmpty ? !w.writtenEmpty : (input.digest !== undefined && input.digest !== w.writtenDigest));

        if (changed.length) this.handleFieldTouch(tab, changed, input.isEmpty ? "cleared" : "edited", false);
      }

      return { attributed: "authorized", promotedDiversion: false, highPriority: [] };
    }

    if (input.kind === "compose") {
      tab.lastRealUserGestureAt = Math.max(tab.lastRealUserGestureAt, now, gestureTime);

      return { attributed: "user", promotedDiversion: false, highPriority: [] };
    }

    if (input.kind === "pointerdown" || input.kind === "click" || input.kind === "keydown" || input.kind === "submit_intent") {
      tab.lastRealUserGestureAt = Math.max(tab.lastRealUserGestureAt, now, gestureTime);
    }

    const promo = this.promotePendingRouteChange(tab, gestureTime);
    const highPriority = [...promo.highPriority];
    const activeConvs = this.activeConversationsForTab(tabId);

    if (input.kind === "click") {
      tab.tabRevision += 1;
      const label = clipText(redactCredentialText(input.label ?? ""), MAX_EVENT_LABEL_CHARS);
      const role = clipText(input.role, 32);

      if (label || input.isSendLike) {
        this.pushEventForConversations(tab, activeConvs, {
          kind: "user_click",
          rev: tab.tabRevision,
          tabId,
          ...(label ? { label } : {}),
          ...(role ? { role } : {}),
          ...(input.isSendLike ? { isSendLike: true as const } : {}),
        }, false);
      }
    } else if (input.kind === "submit_intent") {
      tab.lastSubmitIntentAt = now;
      tab.lastSubmitVia = input.via;
      tab.lastSubmitButtonLabel = input.buttonLabel;
      const matched = this.findTrackedWrites(tab, input.writeId, input.fieldSlot);
      // WHY: Enter has an originating editor. A different draft on the same page is not evidence of submission.
      const targets = matched.length || input.writeId || input.via === "enter" ? matched : this.activeNonEmptyTrackedWrites(tab);

      if (targets.length && input.hadContent !== false) {
        highPriority.push(...this.handleFieldTouch(tab, targets, "submitted", true, { via: input.via, buttonLabel: input.buttonLabel }));
      }
    } else if (input.kind === "input" || input.kind === "field_state") {
      highPriority.push(...this.handleUserFieldEvent(tab, input, now));
    } else if (input.kind === "spa_nav" && input.navType !== "replace") {
      const observed = this.observeTabUrl(tabId, input.url, { via: input.navType === "traverse" ? "traverse" : "spa_push" });

      highPriority.push(...observed.highPriority);

      return { attributed: "user", promotedDiversion: promo.promoted || observed.divertedConversations.length > 0, highPriority };
    }

    return { attributed: "user", promotedDiversion: promo.promoted, highPriority };
  }

  observeTabUrl(
    tabId: number,
    rawUrl: string,
    opts: { via: "spa_push" | "traverse" | "load" },
  ): UrlObserveResult {
    const tab = this.ensureTab(tabId);
    const now = this.clock();

    this.pruneExpiredLeases(tab, now);
    const nextBase = normalizeBaseRouteUrl(rawUrl);
    const nextFull = normalizeFullRouteUrl(rawUrl);

    if (!tab.url) {
      tab.url = rawUrl;
      tab.baseRouteKey = nextBase;
      tab.fullRouteKey = nextFull;

      return { routeChanged: false, clearPageChangesNow: false, divertedConversations: [], highPriority: [] };
    }

    const baseChanged = nextBase !== tab.baseRouteKey;
    const fullChanged = nextFull !== tab.fullRouteKey;

    if (!baseChanged && !fullChanged) {
      tab.url = rawUrl;

      return { routeChanged: false, clearPageChangesNow: false, divertedConversations: [], highPriority: [] };
    }

    const prevUrl = tab.url;
    const prevBase = tab.baseRouteKey;

    tab.url = rawUrl;
    tab.baseRouteKey = nextBase;
    tab.fullRouteKey = nextFull;

    const recentGesture = tab.lastRealUserGestureAt > tab.lastAssistantDispatchEndAt
      && now - tab.lastRealUserGestureAt <= USER_GESTURE_CAUSAL_WINDOW_MS;
    const liveNavLease = [...tab.leases.values()].some(l => (l.kind === "navigation" || l.kind === "effect") && l.active);
    const tailNavLease = !liveNavLease && hasActiveNavOrEffectLease(tab.leases.values(), now);
    const assistantOwned = liveNavLease || (tailNavLease && !recentGesture);

    if (assistantOwned) {
      tab.pendingRouteChange = null;

      return { routeChanged: baseChanged, clearPageChangesNow: false, divertedConversations: [], highPriority: [] };
    }

    if (tab.authorizedPhases.size > 0) {
      tab.pendingRouteChange = null;

      return { routeChanged: baseChanged, clearPageChangesNow: baseChanged, divertedConversations: [], highPriority: [] };
    }

    const activeConvs = this.activeConversationsForTab(tabId);
    const userLoad = opts.via === "load" && (now - tab.lastAssistantDispatchEndAt > LOAD_WITHOUT_DISPATCH_MS);
    const causalUser = recentGesture || opts.via === "traverse" || userLoad;

    if (causalUser) {
      tab.pendingRouteChange = null;
      const applied = this.applyUserNavigation(tab, prevUrl, rawUrl, prevBase, nextBase, opts.via, activeConvs);

      return {
        routeChanged: true,
        clearPageChangesNow: true,
        divertedConversations: activeConvs.filter(c => this.getDiversion(c, tabId) !== null),
        highPriority: applied.highPriority,
      };
    }

    if (baseChanged) {
      tab.pendingRouteChange = {
        fromUrl: prevUrl,
        toUrl: rawUrl,
        fromBaseKey: prevBase,
        toBaseKey: nextBase,
        via: opts.via,
        detectedAt: now,
        graceUntil: now + RETROACTIVE_GESTURE_GRACE_MS,
        boundConversations: activeConvs,
      };
    }

    return { routeChanged: baseChanged, clearPageChangesNow: baseChanged, divertedConversations: [], highPriority: [] };
  }

  private noteTabPage(tabId: number, url: string | undefined, documentId: string | null | undefined): TabState {
    const tab = this.ensureTab(tabId);

    if (url) {
      tab.url = url;
      tab.baseRouteKey = normalizeBaseRouteUrl(url);
      tab.fullRouteKey = normalizeFullRouteUrl(url);
    }

    if (documentId !== undefined) tab.documentId = documentId;

    return tab;
  }

  noteSnapshotObserved(conversationId: string, tabId: number, url?: string, documentId?: string | null): void {
    const tab = this.noteTabPage(tabId, url, documentId);
    const diversion = tab.sessions.get(conversationId)?.diversion;

    if (diversion) diversion.observedAfterDivert = true;
  }

  handleHandback(conversationId: string, tabId: number, url: string, documentId?: string | null): PageRouteIdentity {
    const tab = this.noteTabPage(tabId, url, documentId);
    tab.pendingRouteChange = null;
    const session = tab.sessions.get(conversationId);

    if (session) {
      session.diversion = null;
      session.events = [];
    }

    return this.getRouteIdentity(tabId);
  }

  checkFieldWriteCas(
    conversationId: string,
    tabId: number,
    url: string,
    fieldSlot: string,
    liveState?: { digest: string; isEmpty: boolean; sensitive?: boolean },
  ): FenceDecision {
    const tab = this.tabs.get(tabId);
    const conv = this.conversations.get(conversationId);

    if (!tab || !conv || !fieldSlot) return { allowed: true };
    const baseRouteKey = normalizeBaseRouteUrl(url || tab.url);
    const entry = tab.trackedWrites.get(trackedKey(conversationId, baseRouteKey, fieldSlot));

    if (!entry) return { allowed: true };
    let touch = entry.userTouched && entry.touchedTurnEpoch === conv.turnEpoch ? entry.userTouched : undefined;

    if (!touch && entry.turnEpoch === conv.turnEpoch && liveState && !entry.sensitive && !liveState.sensitive && this.userActedSince(tab, entry)) {
      if (liveState.isEmpty !== entry.writtenEmpty || liveState.digest !== entry.writtenDigest) {
        touch = liveState.isEmpty && !entry.writtenEmpty ? "cleared" : "edited";
        entry.userTouched = touch;
        entry.touchedTurnEpoch = conv.turnEpoch;
        tab.tabRevision += 1;
      }
    }

    if (!touch) return { allowed: true };
    const label = entry.sensitive ? "该敏感栏" : (entry.label ? `「${entry.label}」` : "该输入框");
    const verb = touch === "submitted" ? "手动提交并清空" : touch === "cleared" ? "手动清空" : "手动修改";

    return {
      allowed: false,
      code: "USER_CHANGED_FIELD",
      fieldSlot,
      reason: `用户本轮已经${verb}了${label}，本次写入未执行（禁止重填旧草稿）。请结合页面实时状态直接收尾，或等用户的新指令。`,
    };
  }

  checkDivertedTabWriteFence(conversationId: string, tabId: number): FenceDecision {
    const diversion = this.getDiversion(conversationId, tabId);

    if (!diversion || diversion.observedAfterDivert) return { allowed: true };

    return {
      allowed: false,
      code: "USER_DIVERTED_TAB",
      currentUrl: diversion.toUrl,
      reason: `用户刚才已将当前页切到 ${safeUrl(diversion.toUrl)}，原页面操作未执行。请先核对实时用户活动或重新 snapshot 当前页面。`,
    };
  }

  checkDivertedTabNavigateFence(conversationId: string, tabId: number, active: boolean, targetUrl: string): FenceDecision {
    if (!active) return { allowed: true };
    const diversion = this.getDiversion(conversationId, tabId);

    if (!diversion) return { allowed: true };
    const tab = this.tabs.get(tabId);
    const currentFull = normalizeFullRouteUrl(tab?.url || diversion.toUrl);
    const targetFull = normalizeFullRouteUrl(targetUrl);

    if (currentFull === targetFull) return { allowed: true };

    return {
      allowed: false,
      code: "USER_DIVERTED_TAB",
      currentUrl: tab?.url || diversion.toUrl,
      reason: `用户刚才已将当前活动页切到 ${safeUrl(tab?.url || diversion.toUrl)}，未原地覆盖用户正在浏览的页面。请先核对实时动态：若用户已代为完成操作请直接收尾；若剩余已授权工作确需后台打开目标页，请显式调用 tabs({ action: "open", url })。`,
    };
  }

  drainEvents(conversationId: string, tabId?: number): LiveTabActivityPayload | null {
    let combined: LiveTabActivityPayload | null = null;

    for (const tab of this.tabs.values()) {
      if (tabId !== undefined && tab.tabId !== tabId) continue;
      const session = tab.sessions.get(conversationId);

      if (!session || session.events.length === 0) continue;
      const chunk: LiveTabActivityPayload = { tabId: tab.tabId, tabRevision: tab.tabRevision, events: session.events };

      session.events = [];
      combined = mergeLiveTabActivityPayloads(combined, chunk);
    }

    return combined;
  }

  clearDiversionAndEvents(conversationId: string): void {
    for (const tab of this.tabs.values()) {
      const session = tab.sessions.get(conversationId);

      if (session) { session.diversion = null; session.events = []; }
    }
  }

  clearTab(tabId: number): void {
    this.tabs.delete(tabId);
  }

  clearConversation(conversationId: string): void {
    this.conversations.delete(conversationId);

    for (const tab of this.tabs.values()) {
      tab.sessions.delete(conversationId);

      for (const [key, entry] of [...tab.trackedWrites]) {
        if (entry.conversationId === conversationId) {
          tab.trackedWrites.delete(key);
          tab.writeIdToKey.delete(entry.writeId);
        }
      }
    }
  }
}
