import { OVERLAY_ATTR, OVERLAY_KIND_SEND_CONFIRM } from "../shared/overlay.js";
import type { CommitKind } from "../shared/commit-label.js";
import { sendLabelKind } from "../shared/mark-actions.js";
import { readCurrentDocument } from "./exec/page-readiness.js";
import { bringForwardForUser } from "./foreground.js";
import { enterAuthorizedUserPhase, leaveAuthorizedUserPhase } from "./live-tab-activity.js";
import { SEND_CONFIRM_PANEL_PORT } from "../relay.js";
import type { GuideWait, HeldReason, SendConfirmView } from "../../../shared/protocol.js";
import { classifyRequest } from "../../../shared/request-confirm.js";
import { SEND_CONFIRM_MS } from "../../../shared/timeouts.js";
import { isPanelUrl } from "./target-window.js";

const PORT_PREFIX = "send-confirm:";

const SHOW_MS = 5_000;

const POLL_MS = 150;

export interface SendGuard {
  inProgram: boolean;
  task: string | undefined;
  cancelled(): boolean;
  programExpired?(): boolean;
  waiting(on: boolean, guide?: GuideWait, send?: SendConfirmView): void;
}

export function readRecipientInPage(x: number | null, y: number | null, maxLength = 40, target?: Element | null): string | null {
  const at = target ?? (x === null || y === null ? document.activeElement : document.elementFromPoint(x, y));
  const scope = at?.closest("form,[role=dialog],[role=form],main") ?? document;
  const clip = (t: string | null | undefined) => { const v = (t ?? "").replace(/\s+/g, " ").trim(); return v ? (v.length > maxLength ? v.slice(0, maxLength) + "…" : v) : null; };
  for (const el of scope.querySelectorAll<HTMLInputElement>("input,[contenteditable=true]")) {
    const name = [el.name, el.id, el.getAttribute("aria-label"), el.labels?.[0]?.textContent, el.placeholder].join(" ");
    if (/(^|\s)(to|recipients?|收件人|发给)\b/i.test(name) || /收件人|发给/.test(name)) { const v = clip(el.value ?? el.textContent); if (v) return v; }
  }
  const who = (t: string | null) => t?.replace(/^(?:和|与|跟|同)\s*(.+?)\s*的(?:对话|聊天|私信|会话)$/, "$1").replace(/^(?:chat|conversation)\s+with\s+/i, "") ?? null;
  const onlyForScreenReader = (el: Element, st: CSSStyleDeclaration) => {
    const r = el.getBoundingClientRect();
    return /^(absolute|fixed)$/.test(st.position) && ((r.width <= 1 && r.height <= 1) || /^rect\(0(px)?[, ]/.test(st.clip) || /^inset\((50|100)%/.test(st.clipPath));
  };
  const shownText = (el: Element): string => {
    const st = getComputedStyle(el);
    if (st.visibility !== "visible" || (st.display !== "contents" && !el.checkVisibility({ checkOpacity: true })) || onlyForScreenReader(el, st)) return "";
    return [...el.childNodes].map(node => node.nodeType === 3 ? node.textContent ?? "" : node.nodeType === 1 ? shownText(node as Element) : "").join("");
  };
  // WHY: 导航、侧栏里的标题和聊天记录里的小标题都不是对话对象；但输入框自己就在那块区域里时，那里的标题才是。
  const ELSEWHERE = 'nav,aside,[role="navigation"],[role="complementary"],[id*="sidebar" i],article,[role="article"],[role="log"],[role="feed"]';
  const elsewhere = (heading: Element) => {
    for (let part = heading.closest(ELSEWHERE); part; part = part.parentElement?.closest(ELSEWHERE) ?? null) if (!at || !part.contains(at)) return true;
    return false;
  };
  const titleIn = (area: ParentNode): string | null => {
    for (const heading of area.querySelectorAll("h1,h2")) {
      const r = heading.getBoundingClientRect();
      if (r.width <= 1 || r.height <= 1 || r.right + scrollX <= 0 || r.bottom + scrollY <= 0 || elsewhere(heading)) continue;
      const text = clip(shownText(heading));
      if (text) return text;
    }
    return null;
  };
  const AREA = "form,[role=dialog],[role=form],main,[role=main],aside,[role=complementary]";
  const areas: Element[] = [];
  for (let area = at?.closest(AREA); area; area = area.parentElement?.closest(AREA)) areas.push(area);
  let heading: string | null = null;
  for (const area of [...(areas.length ? areas : [document.querySelector("main,[role=main]")]), document]) if (area && (heading = titleIn(area))) break;
  const name = who(heading);
  const where = clip(document.title)?.replace(/^(?:和|与|跟|同)\s*(.+?)\s*的(?:对话|聊天|私信|会话)$/, "") || null;
  if (!name) return clip(document.title);
  return where && where !== name && !where.includes(name) ? `${name}（${where}）` : name;
}

export interface SendDetails {
  content?: string;
  fields?: SendConfirmView["fields"];
  recipient?: string;
  binding?: string;
  rect?: { left: number; top: number; width: number; height: number };
  route?: SendConfirmView["route"];
  host?: string;
  kind?: SendConfirmView["kind"];
  path?: string;
  method?: string;
  body?: string;
}

type Outcome = NonNullable<SendConfirmView["outcome"]>;

const NO_OTHER_WAY = "不要换别的办法发出去：不要按回车，不要点别的按钮，也不要用脚本。";

const TEXT: Record<Exclude<Outcome, "send">, string> = {
  decline: `用户拒绝发送（选了「先不发」）：没有点「发送」，草稿还留在页面上。这一轮之后的发送都会被拦下，不会再问。不要再试，${NO_OTHER_WAY}现在就收尾：告诉用户没有发送，或者问用户要不要发。`,
  stopped: `用户停下了任务或接管了页面：没有点「发送」，草稿还留在页面上。${NO_OTHER_WAY}`,
  left: `用户离开或关掉了这个网页：没有点「发送」。${NO_OTHER_WAY}在回复里告诉用户没有发送。`,
  timeout: `用户 2 分钟内没有确认：没有点「发送」，草稿还留在页面上。这一轮不会再问。${NO_OTHER_WAY}现在就收尾：在回复里告诉用户还没发送，等用户自己决定。`,
};

const NO_OTHER_COMMIT = "不要换别的办法做同一件事：不要按回车，不要点别的按钮，也不要用脚本。";

const commitTexts = (label: string): Record<Exclude<Outcome, "send">, string> => ({
  decline: `用户没有同意点「${label}」（选了「先不要」）：没有点，页面保持原样。这一轮不会再问。${NO_OTHER_COMMIT}现在就收尾：告诉用户这一步没有做，或者问用户要不要做。`,
  stopped: `用户停下了任务或接管了页面：没有点「${label}」。${NO_OTHER_COMMIT}`,
  left: `用户离开或关掉了这个网页：没有点「${label}」。${NO_OTHER_COMMIT}在回复里告诉用户这一步没有做。`,
  timeout: `用户 2 分钟内没有确认：没有点「${label}」。这一轮不会再问。${NO_OTHER_COMMIT}现在就收尾：在回复里告诉用户这一步还没做，等用户自己决定。`,
});
interface CommitAsk { texts: ReturnType<typeof commitTexts>; key: string | null }
const COMMIT_HELD: Record<Exclude<Outcome, "send">, HeldReason> = { decline: "commit_declined", stopped: "commit_stopped", left: "commit_left", timeout: "commit_timeout" };
const DIALOG_FOLLOWS_MS = 60_000;
const deleteAgreed = new Map<number, { task: string; page: string; until: number; binding: string }>();

const REPEAT_TEXT = `用户这一轮已经拒绝发送（选了「先不发」）：这一轮所有发送都已拦下，不会再问，这次也没有发出去。不要再试任何办法发送（点按钮、回车、提交表单、requestSubmit、脚本都一样会被拦）。现在就收尾：告诉用户没有发送，或者问用户要不要发。`;

const BUSY_TEXT = `这个网页上已经有一个「发送」在等用户确认：这次没有点，也没有再出确认框。等那个确认有了结果再说。${NO_OTHER_WAY}`;

function notSent(message: string, heldReason?: HeldReason): Error {
  return Object.assign(new Error(message), { executionFact: "not_executed" as const }, heldReason ? { heldReason } : {});
}

// WHY: told in words not to try another way, the assistant still pressed Enter instead and asked an absent user again; how a question ended is kept for the rest of the turn.
const closed = new Map<string, "decline" | "timeout">();
const approvedNetworkOrigins = new Map<string, Set<string>>();
const declinedNetworkOrigins = new Map<string, Set<string>>();
const directPublicHosts = new Map<string, Set<string>>();
// WHY: kept apart from what the user allowed. It only spares a second card when something is then submitted there; a site that later turns out to lead home is still asked about.
const readNetworkOrigins = new Map<string, Set<string>>();

function addScopedOrigin(store: Map<string, Set<string>>, scopeKey: string, origin: string): void {
  let set = store.get(scopeKey);

  if (!set) {
    if (store.size >= 200) store.delete(store.keys().next().value!);
    set = new Set();
    store.set(scopeKey, set);
  }

  if (set.size >= 64) set.delete(set.values().next().value!);
  set.add(origin);
}

export function isNetworkOriginApproved(scopeKey: string, origin: string): boolean {
  return approvedNetworkOrigins.get(scopeKey)?.has(origin) === true;
}

export function approveNetworkOrigin(scopeKey: string, origin: string): void {
  addScopedOrigin(approvedNetworkOrigins, scopeKey, origin);
}

export function markNetworkOriginRead(scopeKey: string, origin: string): void {
  addScopedOrigin(readNetworkOrigins, scopeKey, origin);
}

export function isNetworkOriginRead(scopeKey: string, origin: string): boolean {
  return readNetworkOrigins.get(scopeKey)?.has(origin) === true;
}

export function markDirectPublicHost(scopeKey: string, hostname: string): void {
  addScopedOrigin(directPublicHosts, scopeKey, hostname.toLowerCase());
}

export function isDirectPublicHost(scopeKey: string, hostname: string): boolean {
  return directPublicHosts.get(scopeKey)?.has(hostname.toLowerCase()) === true;
}

type Confirmation =
  | { phase: "preparing" | "opening" | "checking_outcome" }
  | { phase: "connecting"; tabId: number; portName: string; take(port: chrome.runtime.Port): void }
  | { phase: "waiting"; id: string; answer(choice: "send" | "decline"): void };
const confirmations = new Map<string, Confirmation>();

function isTabId(tabId: number): boolean {
  return Number.isInteger(tabId) && tabId > 0;
}

function confirmLockKey(tabId: number, scope: string | undefined): string {
  return isTabId(tabId) ? `tab:${tabId}` : `task:${scope ?? crypto.randomUUID()}`;
}

chrome.runtime.onConnect.addListener(port => {
  if (!port.name.startsWith(PORT_PREFIX)) return;
  const tabId = port.sender?.tab?.id;
  const hit = tabId === undefined ? undefined : [...confirmations.entries()].find(([, entry]) => entry.phase === "connecting" && entry.tabId === tabId && entry.portName === port.name);
  if (!hit || port.sender?.id !== chrome.runtime.id || port.sender.frameId !== 0) { port.disconnect(); return; }
  const [lockKey, waiting] = hit;
  if (waiting.phase !== "connecting") { port.disconnect(); return; }
  confirmations.set(lockKey, { phase: "opening" });
  waiting.take(port);
});

function waitingConfirmations() {
  return [...confirmations.values()].filter(c => c.phase === "waiting");
}

const panelPorts = new Set<chrome.runtime.Port>();

const confirmedViews = new WeakMap<SendGuard, SendConfirmView[]>();
const confirmedChecks = new WeakMap<SendGuard, () => Promise<void>>();

export async function recheckConfirmedSend(guard: SendGuard): Promise<void> {
  const check = () => { if (guard.cancelled()) throw notSent(stoppedText(guard), "stopped"); };
  check();
  await confirmedChecks.get(guard)?.();
  check();
}

function stoppedText(guard: SendGuard): string {
  return guard.programExpired?.() ? `网页程序已超时：没有点「发送」，草稿还留在页面上。${NO_OTHER_WAY}` : TEXT.stopped;
}

export async function reportSendClick<T extends { sendConfirmed?: true; heldReason?: HeldReason }>(guard: SendGuard, run: Promise<T>): Promise<T> {
  const report = (clicked: NonNullable<SendConfirmView["clicked"]>) => {
    confirmedChecks.delete(guard);
    const views = confirmedViews.get(guard);

    if (!views?.length) return;
    confirmedViews.delete(guard);

    for (const view of views) guard.waiting(false, undefined, { ...view, clicked });
  };

  try {
    const result = await run;
    report(result?.sendConfirmed ? "yes" : result?.heldReason === "send_changed" ? "changed" : result?.heldReason === "send_unverified" ? "unverified" : "unknown");

    return result;
  } catch (error) {
    const fact = error as { sendConfirmed?: unknown; executionFact?: unknown; heldReason?: HeldReason };
    report(fact?.sendConfirmed === true ? "yes" : fact?.heldReason === "send_changed" ? "changed" : fact?.heldReason === "send_unverified" ? "unverified" : fact?.executionFact === "not_executed" ? "no" : "unknown");
    throw error;
  }
}

function publishPending(): void {
  const pending = waitingConfirmations().map(c => c.id);

  for (const port of panelPorts) port.postMessage({ pending });
}

chrome.runtime.onConnect.addListener(port => {
  if (port.name !== SEND_CONFIRM_PANEL_PORT) return;

  if (port.sender?.id !== chrome.runtime.id || !isPanelUrl(port.sender.url)) { port.disconnect(); return; }
  panelPorts.add(port);
  port.onDisconnect.addListener(() => { panelPorts.delete(port); });
  port.onMessage.addListener((message: { id?: unknown; choice?: unknown }) => {
    if (typeof message?.id !== "string" || (message.choice !== "send" && message.choice !== "decline")) return;
    waitingConfirmations().find(c => c.id === message.id)?.answer(message.choice);
  });
  port.postMessage({ pending: waitingConfirmations().map(c => c.id) });
});

function hostOf(url: string | undefined): string {
  try { return url ? new URL(url).host : ""; } catch { return ""; }
}

function showSendConfirm(attr: string, kind: string, portName: string, rect: { left: number; top: number; width: number; height: number } | null): void {
  document.querySelectorAll(`[${attr}="${kind}"]`).forEach(node => node.remove());
  const up = (el: Element): Element | null => { const root = el.getRootNode(); return el.parentElement ?? (root instanceof ShadowRoot ? root.host : null); };
  const isTarget = (el: Element) => { const r = el.getBoundingClientRect(); return !!rect && [r.left - rect.left, r.top - rect.top, r.width - rect.width, r.height - rect.height].every(gap => Math.abs(gap) <= 1); };
  const findTarget = (): Element | null => {
    if (!rect) return null;
    const left = Math.max(0, rect.left), top = Math.max(0, rect.top), right = Math.min(innerWidth, rect.left + rect.width), bottom = Math.min(innerHeight, rect.top + rect.height);
    if (right <= left || bottom <= top) return null;
    const spots = [0.5, 0.25, 0.75, 0.05, 0.95];
    for (const fy of spots) for (const fx of spots) {
      const x = left + (right - left) * fx, y = top + (bottom - top) * fy;
      let el = document.elementFromPoint(x, y);
      while (el?.shadowRoot) { const inner = el.shadowRoot.elementFromPoint(x, y); if (!inner || inner === el) break; el = inner; }
      for (; el; el = up(el)) if (isTarget(el)) return el;
    }
    return null;
  };
  const target = findTarget();
  let moved = false;
  const visiblePart = (): { left: number; top: number; right: number; bottom: number } | null => {
    if (!rect || (target ? !target.isConnected : moved)) return null;
    const r = target?.getBoundingClientRect() ?? rect;
    let left = Math.max(0, r.left), top = Math.max(0, r.top), right = Math.min(innerWidth, r.left + r.width), bottom = Math.min(innerHeight, r.top + r.height);
    if (target && getComputedStyle(target).position !== "fixed") for (let el = up(target); el && el !== document.body && el !== document.documentElement; el = up(el)) {
      const st = getComputedStyle(el);
      if (st.display === "contents") continue;
      const box = el.getBoundingClientRect(), clips = /^(auto|scroll|hidden|clip)$/;
      if (clips.test(st.overflowX)) { left = Math.max(left, box.left); right = Math.min(right, box.right); }
      if (clips.test(st.overflowY)) { top = Math.max(top, box.top); bottom = Math.min(bottom, box.bottom); }
      if (st.position === "fixed") break;
    }
    return right > left && bottom > top ? { left, top, right, bottom } : null;
  };
  const ring = document.createElement("div");
  ring.setAttribute(attr, kind);
  const host = document.createElement("div");
  host.setAttribute(attr, kind);
  host.setAttribute("role", "status");
  host.textContent = "等你在侧栏确认";
  const ringBase = "all:initial;box-sizing:border-box;position:fixed;z-index:2147483646;pointer-events:none;border:3px solid #ff9f0a;border-radius:10px;box-shadow:0 0 0 4px rgba(255,159,10,.25)";
  const base = "all:initial;display:block;position:fixed;z-index:2147483647;pointer-events:none;padding:4px 10px;border-radius:99px;background:#ff9f0a;color:#1a1a1a;font:600 13px/1.4 -apple-system,BlinkMacSystemFont,'PingFang SC','Microsoft YaHei',sans-serif;white-space:nowrap;box-shadow:0 2px 8px rgba(0,0,0,.25)";
  host.style.cssText = base + ";visibility:hidden";
  let placed = "";
  const place = () => {
    const part = visiblePart(), w = host.offsetWidth, h = host.offsetHeight, vw = innerWidth, vh = innerHeight;
    const key = JSON.stringify([part, w, h, vw, vh]);
    if (key === placed) return;
    placed = key;
    if (part) {
      const left = Math.max(0, part.left - 7), top = Math.max(0, part.top - 7);
      ring.style.cssText = `${ringBase};left:${left}px;top:${top}px;width:${Math.min(vw, part.right + 7) - left}px;height:${Math.min(vh, part.bottom + 7) - top}px`;
    } else ring.style.cssText = "display:none";
    let left = part ? part.left : (vw - w) / 2, top = part ? part.bottom + 13 : vh - h - 24;
    if (part && top + h > vh - 8) top = part.top - h - 13;
    left = Math.max(8, Math.min(left, vw - w - 8));
    top = Math.max(8, Math.min(top, vh - h - 8));
    host.style.cssText = `${base};left:${left}px;top:${top}px`;
  };
  const onLayout = () => { moved = true; place(); };
  const port = chrome.runtime.connect({ name: portName });
  // WHY: 网页自己收起侧栏、输入框变高时没有 resize 或 scroll 事件，靠低频核对跟上。
  const follow = setInterval(place, 250);
  const close = () => {
    host.remove();
    ring.remove();
    clearInterval(follow);
    window.removeEventListener("keydown", onKey, true);
    window.removeEventListener("resize", onLayout);
    window.removeEventListener("scroll", onLayout, true);
  };
  const onKey = (event: KeyboardEvent) => { if (event.isTrusted && event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); port.postMessage({ choice: "decline" }); } };
  window.addEventListener("keydown", onKey, true);
  window.addEventListener("resize", onLayout);
  window.addEventListener("scroll", onLayout, true);
  port.onDisconnect.addListener(close);

  (document.body ?? document.documentElement).appendChild(host);
  if (rect) (document.body ?? document.documentElement).appendChild(ring);
  place();
}

export async function confirmSendIfNeeded(tabId: number, label: string, guard: SendGuard | undefined, readContent: () => Promise<string | SendDetails | undefined>): Promise<boolean> {
  const kind = sendLabelKind(label);

  if (!guard || !kind) return false;

  if (kind === "send") return confirmSend(tabId, label, guard, readContent);
  const read = await readContent().catch(() => undefined);

  if (!(typeof read === "string" ? read : read?.content)) return false;

  return confirmSend(tabId, label, guard, readContent);
}

const pageOf = (tabId: number) => chrome.tabs.get(tabId).then(tab => tab.url, () => undefined);

// SAFETY: Only a dialog observed immediately after the approved click can inherit that approval.
export async function rememberDeleteDialog(tabId: number, guard: SendGuard, binding: string): Promise<void> {
  const page = await pageOf(tabId);
  if (!page || !guard.task || guard.cancelled() || !binding || binding === "unavailable") return;
  deleteAgreed.set(tabId, { task: guard.task, page, until: Date.now() + DIALOG_FOLLOWS_MS, binding });
}

export async function takeDeleteAgreement(tabId: number, guard: SendGuard | undefined): Promise<string | false> {
  const agreed = deleteAgreed.get(tabId);
  deleteAgreed.delete(tabId);
  if (!agreed || !guard?.task || agreed.task !== guard.task || Date.now() >= agreed.until || agreed.page !== await pageOf(tabId)) return false;
  return agreed.binding;
}

export async function confirmCommit(tabId: number, commit: { kind: CommitKind; label: string; dialog: boolean }, followsDelete: string | false, guard: SendGuard, readContent: () => Promise<SendDetails>): Promise<boolean> {
  const { kind, label, dialog } = commit;
  const task = guard.task === undefined ? null : `${guard.task}:${kind}`;

  const before = task && closed.get(task);

  if (before) throw notSent(commitTexts(label)[before], COMMIT_HELD[before]);
  if (kind === "delete" && dialog && followsDelete && (await readContent().catch(() => null))?.binding === followsDelete) {
    confirmedChecks.set(guard, async () => {
      if ((await readContent().catch(() => null))?.binding !== followsDelete) throw notSent("删除目标已变化，未执行。", "send_changed");
    });
    return true;
  }
  return confirmSend(tabId, label, guard, readContent, undefined, { texts: commitTexts(label), key: task });
}

export async function confirmPageTransfer(tabId: number, guard: SendGuard, read: () => Promise<SendDetails & { label: string }>): Promise<void> {
  const initial = await read();
  if (!initial.binding || initial.binding === "unavailable") throw notSent("无法确认跨站填写目标，未填写。","send_unverified");
  const key = guard.task ? guard.task + ":transfer" : null;
  const texts = {
    decline: "用户没有同意这次跨站填写。不要重试或换其他方式填写。",
    stopped: "已中止跨站填写。", left: "你已离开页面，没有填写。", timeout: "未收到确认，没有跨站填写。",
  };
  const readBound = async (): Promise<SendDetails> => {
    const state = await read().catch(() => undefined);
    if (!state || state.binding !== initial.binding) return {binding:"unavailable",kind:"fill"};
    return { ...state, kind: "fill" };
  };
  await confirmSend(tabId, initial.label, guard, readBound, undefined, {key, texts});
  await recheckConfirmedSend(guard);
}

export async function confirmSend(tabId: number, label: string, guard: SendGuard, readContent: () => Promise<string | SendDetails | undefined>, lockScope?: string, commit?: CommitAsk): Promise<boolean> {

  const key = commit ? commit.key : guard.task === undefined ? null : guard.task;

  const before = key && closed.get(key);

  if (before) throw before === "decline" ? notSent(REPEAT_TEXT, "repeat") : notSent(TEXT.timeout, "timeout");

  const lockKey = confirmLockKey(tabId, lockScope ?? guard.task);

  if (confirmations.has(lockKey)) throw notSent(BUSY_TEXT, "busy");
  confirmations.set(lockKey, { phase: "preparing" });
  const phaseKey = `confirm:${lockKey}`;
  if (isTabId(tabId)) enterAuthorizedUserPhase(tabId, phaseKey);

  try {
    if (isTabId(tabId)) await bringForwardForUser(tabId, "send_confirm");

    const read = await readContent().catch(() => undefined);
    const original = typeof read === "string" ? { content: read } : read ?? {};
    if (original.binding === "unavailable") throw notSent(original.kind === "fill" ? "无法核对来源内容或目标，未填写。" : "无法核对发送内容：没有发送。请检查网页后重试。", "send_unverified");
    const approved = await askUser(tabId, guard, key, label, original, lockKey, commit);
    if (approved && original.binding !== undefined) {
      const recheck = async () => {
        const next = await readContent().catch(() => undefined);
        if (!next || typeof next === "string" || next.binding !== original.binding || next.recipient !== original.recipient) {
          throw notSent(original.kind === "fill" ? "确认期间来源内容或填写位置发生变化，未填写。" : "确认期间发送内容、收件人或目标发生变化，或无法重新核对：没有发送。请重新检查后确认。", "send_changed");
        }
      };
      await recheck();
      confirmedChecks.set(guard, recheck);
    }
    return approved;
  } finally {
    if (isTabId(tabId)) leaveAuthorizedUserPhase(tabId, phaseKey);
    confirmations.delete(lockKey);
  }
}

function secretField(name: string): boolean {
  const words = name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

  return words.some((word, i) => /^(?:pass|passwd|password|passcode|pwd|token|secret|otp|cvv|cvc|cvn|pin|auth|authorization|session|sessionid|cookie|credentials?|signature|apikey|accesskey|privatekey|secretkey|cardnumber|cardno|jwt|bearer|csrf|xsrf|nonce)\d*$/.test(word)
    || (word === "key" && /^(?:api|access|private|secret|client|app|signing)$/.test(words[i - 1] ?? ""))
    || (word === "card" && /^(?:number|no|num|nr)$/.test(words[i + 1] ?? "")));
}

const INLINE_SECRET = /(pass(?:word|wd|code)?|pwd|token|secret|authorization|api[_-]?key)\d*["']?\s*[:=]/i;

export function requestSummary(body: string | undefined): string | undefined {
  if (!body?.trim()) return undefined;
  const scrub = (value: unknown, path = ""): unknown => secretField(path) ? "••••"
    : Array.isArray(value) ? value.map(item => scrub(item, path))
      : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, scrub(item, path + "." + key)]))
        : typeof value === "string" && INLINE_SECRET.test(value) ? "••••" : value;
  let text: string | undefined;

  try { text = JSON.stringify(scrub(JSON.parse(body))); } catch {
    if (/^[^=&\s]+=[^&]*(?:&[^=&\s]+=[^&]*)*$/.test(body.trim())) text = [...new URLSearchParams(body.trim())].map(([key, value]) => `${key}=${secretField(key) ? "••••" : value}`).join("&");
  }

  return text?.replace(/\s+/g, " ").trim().slice(0, 120) || undefined;
}

export async function confirmUnverifiedNetwork(
  tabId: number,
  request: Readonly<{ url: string; origin: string; host: string; method: string; path: string }>,
  guard: SendGuard,
  scopeKey: string,
): Promise<void> {
  if (isNetworkOriginApproved(scopeKey, request.origin)) return;
  const taskKey = guard.task;

  if (taskKey && declinedNetworkOrigins.get(taskKey)?.has(request.origin)) {
    throw notSent(`用户这一轮已经拒绝后台访问 ${request.host}：请求未发出，不再重复询问。不要再重试后台读取；如确需查看，请改用可见标签页打开或向用户说明。`, "repeat");
  }

  const lockKey = confirmLockKey(tabId, guard.task ?? scopeKey);

  if (confirmations.has(lockKey)) throw notSent(BUSY_TEXT, "busy");
  confirmations.set(lockKey, { phase: "preparing" });

  const phaseKey = `confirm:${lockKey}`;
  if (isTabId(tabId)) enterAuthorizedUserPhase(tabId, phaseKey);
  try {
    if (isTabId(tabId)) await bringForwardForUser(tabId, "send_confirm");
    await askUser(tabId, guard, null, `${request.method} ${request.path}`.slice(0, 60), {
      host: request.host,
      route: "request",
      kind: "network",
      path: request.path,
      method: request.method,
    }, lockKey);
  } catch (error) {
    const reason = (error as { heldReason?: HeldReason } | null)?.heldReason;

    if (reason === "declined") {
      if (taskKey) addScopedOrigin(declinedNetworkOrigins, taskKey, request.origin);
      throw notSent(`用户拒绝在无法核验公网地址的情况下后台访问 ${request.host}：请求未发出。不要再重试后台读取；如确需查看，请改用可见标签页打开或向用户说明。`, "declined");
    }

    if (reason === "stopped" || reason === "left" || reason === "timeout") {
      throw notSent(`未获得后台访问 ${request.host} 的确认：请求未发出。`, reason);
    }

    throw error;
  } finally {
    if (isTabId(tabId)) leaveAuthorizedUserPhase(tabId, phaseKey);
    confirmations.delete(lockKey);
  }
}

export async function confirmRequest(tabId: number, request: Readonly<{ url: string; method: string; headers: Readonly<Record<string, string>>; body?: string }>, guard: SendGuard, lockScope?: string): Promise<void> {
  const classified = classifyRequest(request);
  if (!classified.confirm) return;
  const { host } = classified, path = classified.path || request.url;
  const content = requestSummary(request.body);
  await confirmSend(tabId, `${classified.method} ${path}`.slice(0, 60), guard, async () => ({
    binding: JSON.stringify([request.method, request.url, Object.entries(request.headers).sort(([a], [b]) => a.localeCompare(b)), request.body ?? null]),
    ...(content ? { content } : {}),
    ...(host ? { host } : {}),
    route: "request",
    kind: classified.intent === "search" ? "search" : "request",
    path,
    method: classified.method,
    ...(content ? { body: content } : {}),
  }), lockScope);
}

async function askUser(tabId: number, guard: SendGuard, key: string | null, label: string, details: SendDetails, lockKey: string, commit?: CommitAsk): Promise<boolean> {
  const { content, fields, recipient, rect, route } = details;
  const hasTab = isTabId(tabId);
  let host = details.host ?? "";
  if (!host && hasTab) try { host = hostOf((await chrome.tabs.get(tabId)).url); } catch {  }
  let shown: chrome.runtime.Port | null = null;

  if (hasTab) {
    const portName = `${PORT_PREFIX}${crypto.randomUUID()}`;
    const connected = new Promise<chrome.runtime.Port>(take => confirmations.set(lockKey, { phase: "connecting", tabId, portName, take }));
    let showTimer: ReturnType<typeof setTimeout> | undefined;

    try {
      await chrome.scripting.executeScript({ injectImmediately: true, target: { tabId, frameIds: [0] }, world: "ISOLATED", func: showSendConfirm, args: [OVERLAY_ATTR, OVERLAY_KIND_SEND_CONFIRM, portName, rect ?? null] });
      shown = await Promise.race([connected, new Promise<null>(done => { showTimer = setTimeout(() => done(null), SHOW_MS); })]);
    } catch {
    } finally {
      if (showTimer !== undefined) clearTimeout(showTimer);
      const current = confirmations.get(lockKey);
      if (!shown && current?.phase === "connecting" && current.portName === portName) {
        confirmations.set(lockKey, { phase: "preparing" });
      }
    }
  }

  if (guard.cancelled()) {
    shown?.disconnect();
    throw notSent(stoppedText(guard), "stopped");
  }

  const now = Date.now();
  const view: SendConfirmView = {
    id: crypto.randomUUID(),
    host: details.host ?? (shown ? hostOf(shown.sender?.url) : host),
    label: label.trim(),
    ...(content ? { content } : {}),
    ...(fields ? { fields } : {}),
    ...(recipient ? { recipient } : {}),
    ...(route ? { route } : {}),
    ...(details.kind ? { kind: details.kind } : {}),
    ...(details.path ? { path: details.path } : {}),
    ...(details.method ? { method: details.method } : {}),
    ...(details.body ? { body: details.body } : {}),
    startedAt: now,
    expiresAt: now + SEND_CONFIRM_MS,
  };
  const cleanups: Array<() => void> = [];

  const outcome = await new Promise<Outcome>(finish => {
    confirmations.set(lockKey, { phase: "waiting", id: view.id, answer: finish });
    publishPending();
    guard.waiting(true, undefined, view);
    if (guard.cancelled()) { finish("stopped"); return; }
    if (shown) {
      const pagePort = shown;
      pagePort.onMessage.addListener((message: { choice?: unknown }) => {
        if (message?.choice === "send" || message?.choice === "decline") finish(message.choice);
      });
      pagePort.onDisconnect.addListener(() => finish("left"));
      const removed = (closed: number) => { if (closed === tabId) finish("left"); };
      const updated = (changed: number, info: { url?: string; status?: string }) => {
        if (changed !== tabId || (info.url === undefined && info.status !== "loading")) return;
        void readCurrentDocument(tabId).then(now => { if (now && now.documentId !== pagePort.sender?.documentId) finish("left"); });
      };
      chrome.tabs.onRemoved.addListener(removed);
      chrome.tabs.onUpdated.addListener(updated);
      cleanups.push(() => { chrome.tabs.onRemoved.removeListener(removed); chrome.tabs.onUpdated.removeListener(updated); });
    }
    const poll = setInterval(() => { if (guard.cancelled()) finish("stopped"); }, POLL_MS);
    const timer = setTimeout(() => finish("timeout"), SEND_CONFIRM_MS);
    cleanups.push(() => { clearInterval(poll); clearTimeout(timer); });
  });

  for (const cleanup of cleanups) cleanup();
  confirmations.set(lockKey, { phase: "checking_outcome" });
  publishPending();
  shown?.disconnect();
  const final: Outcome = outcome === "send" && guard.cancelled() ? "stopped" : outcome;
  const { content: _draft, fields: _filled, ...withoutDraft } = view;
  guard.waiting(false, undefined, { ...withoutDraft, outcome: final });

  if (final === "send") {
    const list = confirmedViews.get(guard) ?? [];
    list.push({ ...withoutDraft, outcome: final });
    confirmedViews.set(guard, list);
  }

  if (outcome === "send" && final === "stopped") throw commit ? notSent(commit.texts.stopped, "commit_stopped") : notSent(stoppedText(guard), "stopped");

  if (outcome === "send") return true;

  if ((outcome === "decline" || outcome === "timeout") && key) {
    if (closed.size >= 200) closed.delete(closed.keys().next().value!);
    closed.set(key, outcome);
  }

  if (commit) throw notSent(commit.texts[outcome], COMMIT_HELD[outcome]);

  throw notSent(outcome === "stopped" ? stoppedText(guard) : TEXT[outcome], outcome === "decline" ? "declined" : outcome);
}
