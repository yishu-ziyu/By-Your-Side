import { wallTime, type SourcePage, type SourceRequest, type VisitResult } from "../shared/source-visit.js";
import { AnswerSourceTurns, capturedCite, capturedExcerpt, type AnswerSourceMap } from "../../../shared/answer-source.js";
import { isSourceName, sentenceAt, sentenceBefore, trailsStatement, WRAPPERS } from "../../../shared/cite-position.js";
import { extractClaimQuotes } from "../../../shared/citation-match.js";

export const sourceTurns = new AnswerSourceTurns();
const answerSources = new WeakMap<HTMLElement, AnswerSourceMap>();

export function sourcesForAnswer(answer: HTMLElement): AnswerSourceMap {
  const known = answerSources.get(answer);
  if (known) return known;
  answerSources.set(answer, sourceTurns.current);
  return sourceTurns.current;
}

import { isPopout, targetWindowId } from "./target-window.js";
import { isPageElementSource, type PageElementSource } from "../../../shared/protocol.js";
import { USER_DELIVERY_SOURCE_MAX, type UserDeliverySourceRef } from "../../../shared/voice.js";
import { sourceLabel } from "./delivery-presentation.js";
import { captureCitationContext, clearFailure, noteFailure, toast } from "./sonar-citations.js";
import { answerPanelSection, refreshAnswerPanel, siteGlyph } from "./answer-actions.js";
import { createElement as icon, ExternalLink } from "lucide";
import { bindMotionIcon } from "./motion-icon.js";

// WHY: 复用标签必须是同一地址。末尾斜杠可能区分两个文档，普通章节片段才可忽略。
function sourcePageKey(url: string): string | null {
  if (!URL.canParse(url)) return null;
  const page = new URL(url);
  if (!["http:", "https:"].includes(page.protocol) || page.username || page.password) return null;
  if (!/^#[/!]/.test(page.hash)) page.hash = "";
  return page.href;
}

interface SourceJump {
  id: string;
  order: number;
  previousJump?: string;
  tabId?: number;
  windowId?: number;
  documentId?: string;
}

let citeJump: SourceJump | undefined;
let retryNotice: HTMLElement | undefined;

async function ownership(jump: SourceJump, action: SourceRequest["action"]): Promise<boolean> {
  const { windowId, id, order } = jump;
  if (!windowId) return false;
  const reply = await chrome.runtime.sendMessage({ type: "SOURCE_REQUEST", action, windowId, id, order } satisfies SourceRequest).catch(() => null);
  return reply?.ok === true && jump === citeJump;
}

function cancelJump(jump?: SourceJump): void {
  if (jump) void ownership(jump, "cancel");
}

export function clearSourceJump(): void {
  cancelJump(citeJump);
  citeJump = undefined;
  retryNotice?.remove();
  retryNotice = undefined;
}

async function nextJump(event: Event): Promise<SourceJump | null> {
  // WHY: 面板忙时，网页可能在点击已经发生但处理函数尚未运行时收到用户输入。
  const clicked = wallTime(event.timeStamp);
  if (citeJump && clicked < citeJump.order) return null;
  const order = Math.max((citeJump?.order ?? 0) + 0.001, clicked);
  // WHY: 连点时中间一次可能还在查找标签，只有已向页面发出登记的请求才可能改过地址。
  const previousJump = citeJump?.tabId ? citeJump.id : citeJump?.previousJump;
  clearSourceJump();
  const jump: SourceJump = { id: crypto.randomUUID(), order, previousJump };
  citeJump = jump;
  jump.windowId = await targetWindowId();
  if (jump !== citeJump || !await ownership(jump, "claim")) return null;
  return jump;
}

function visitFeedback(result: VisitResult, from: Element, jump: SourceJump, retry: (event: Event) => void): void {
  if (jump !== citeJump || !from.isConnected) return;
  if (result === "intervened") { toast("已保留你的阅读位置"); return; }
  if (result === "located") { toast("已打开来源页"); return; }
  if (result !== "unknown" && result !== "missing") return;
  const note = document.createElement("div");
  note.className = "source-retry";
  note.setAttribute("role", "status");
  note.textContent = result === "missing" ? "暂时没找到目标章节" : "已暂停自动跳转，保留当前位置";
  const go = document.createElement("button");
  go.type = "button";
  go.textContent = "定位到原文";
  const dismiss = document.createElement("button");
  dismiss.type = "button";
  dismiss.textContent = "关闭";
  dismiss.onclick = () => {
    if (jump === citeJump) clearSourceJump();
    note.remove();
    if (from instanceof HTMLElement) from.focus({ preventScroll: true });
  };
  go.onclick = event => {
    note.remove();
    if (jump === citeJump && from.isConnected) retry(event);
  };
  note.append(go, dismiss);
  retryNotice?.remove();
  retryNotice = note;
  document.body.append(note);
}

async function bringSourceTab(url: string, jump: SourceJump, retry?: SourceJump): Promise<{ tab: chrome.tabs.Tab; reused: boolean } | null> {
  const key = sourcePageKey(url);
  if (!key) return null;
  const targetWindow = jump.windowId;
  const tabs = await chrome.tabs.query({});
  if (jump !== citeJump) return null;
  const open = tabs.filter(tab => tab.id && tab.url && sourcePageKey(tab.url) === key);
  const reuse = retry ? open.find(tab => tab.id === retry.tabId) : open.find(tab => tab.active && tab.windowId === targetWindow) ?? open.find(tab => tab.windowId === targetWindow) ?? open[0];

  if (retry) {
    if (!reuse?.id || !retry.documentId) return null;
    const [match] = await chrome.scripting.executeScript({
      target: { tabId: reuse.id, documentIds: [retry.documentId] }, injectImmediately: true, func: () => location.href,
    }).catch(() => []);
    if (match?.result !== reuse.url) return null;
    jump.documentId = retry.documentId;
  }

  if (reuse?.id) {
    if (!await ownership(jump, "check")) return null;
    const tab = reuse.active ? reuse : await chrome.tabs.update(reuse.id, { active: true });

    if (jump !== citeJump || !tab?.url || sourcePageKey(tab.url) !== key) return null;
    if (reuse.windowId !== targetWindow || isPopout) await chrome.windows.update(reuse.windowId, { focused: true }).catch(() => undefined);

    return { tab: reuse, reused: true };
  }

  const [active] = await chrome.tabs.query({ active: true, windowId: targetWindow ?? chrome.windows.WINDOW_ID_CURRENT });
  if (jump !== citeJump || !await ownership(jump, "check")) return null;
  const created: chrome.tabs.CreateProperties = { url, active: true };

  if (targetWindow) created.windowId = targetWindow;

  if (active) created.index = active.index + 1;
  const tab = await chrome.tabs.create(created);

  return { tab, reused: false };
}

// WHY: 页面预先登记本次请求；迟到的脚本只能检查登记结果，不能在抵达时重开一次监听。
function checkSourceVisit(expected: string, id: string, registered: boolean): VisitResult {
  if (document.hidden || location.href !== expected) return "stale";
  const visit = (globalThis as SourcePage).bysSourceVisit;
  if (!registered || !visit) return "unknown";
  return visit.id === id ? visit.check() : "stale";
}

async function waitForLoad(tabId: number, expectedUrl: string, jump: SourceJump, original?: chrome.tabs.Tab, timeoutMs = 10_000): Promise<chrome.tabs.Tab | null | VisitResult> {
  const expected = sourcePageKey(expectedUrl);
  const deadline = Date.now() + timeoutMs;
  // WHY: 新标签刚创建时可能仍是空白文档，只在请求的页面真正出现后绑定这次点击。
  // WHY: 连点时第二次复用的标签可能还在加载，这时网页里还没有能登记的脚本。
  if (!original || original.status === "loading") {
    const wanted = original?.url || expectedUrl;
    while (jump === citeJump) {
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      if (!tab?.active || jump !== citeJump) return null;
      if (tab.url === wanted) {
        if (tab.status === "complete" || Date.now() >= deadline) break;
      } else if (tab.status !== "loading" || tab.pendingUrl !== wanted || Date.now() >= deadline) return null;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
  if (jump !== citeJump) return null;
  let url = original?.url ?? expectedUrl;
  jump.tabId = tabId;
  const registered = await chrome.runtime.sendMessage({
    type: "PINPOINT_DOM_TARGET", action: "prepare", tabId, url, sourceJump: jump.id, order: jump.order, previousJump: jump.previousJump, documentId: jump.documentId,
  }).catch(() => null);
  if (jump !== citeJump || registered?.cancelled || registered?.state === "stale") return "stale";
  if (registered?.ok && registered.url && sourcePageKey(registered.url) === expected) url = registered.url;
  const [visit] = await chrome.scripting.executeScript({
    target: { tabId, ...(jump.documentId && { documentIds: [jump.documentId] }) }, injectImmediately: true, func: checkSourceVisit,
    args: [url, jump.id, registered?.ok === true],
  }).catch(() => []);
  jump.documentId = visit?.documentId;
  if (visit?.result !== "ready") return visit?.result ?? "unknown";

  while (jump === citeJump) {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (jump !== citeJump || !tab?.active || tab.url !== url) return null;
    if ((tab.status === "complete" && tab.url) || Date.now() >= deadline) {
      return expected && tab.url && sourcePageKey(tab.url) === expected ? tab : null;
    }
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  return null;
}

function quoteLocatorsFor(url: string, claim: string, sources: AnswerSourceMap): Array<{ query: string; before: string; near: string }> {
  const targetKey = sourcePageKey(url);
  const quotes = extractClaimQuotes(claim);
  if (!quotes.length) return [];
  const matchingSources = [...sources.values()].filter(source => sourcePageKey(source.from) === targetKey);
  const out: Array<{ query: string; before: string; near: string }> = [];

  for (const quote of quotes) {
    let matched = false;
    for (const source of matchingSources) {
      const hit = capturedCite({ source: source.id, anchor: quote }, new Map([[source.id, source]]));
      if (!hit) continue;
      out.push({
        query: source.text.slice(hit.start, hit.end),
        before: source.text.slice(Math.max(0, hit.start - 160), hit.start),
        near: source.text.slice(hit.start, hit.start + 160),
      });
      matched = true;
      break;
    }
    if (!matched) out.push({ query: quote, before: "", near: quote });
  }

  return out;
}

async function pinpointClaim(tabId: number, url: string, claim: string, jump: SourceJump, from: Element): Promise<PageElementSource | "cancelled" | null> {
  const answer = from.closest<HTMLElement>(".msg.assistant");
  const locators = quoteLocatorsFor(url, claim, answer ? sourcesForAnswer(answer) : sourceTurns.current);

  if (!locators.length) return null;
  let context = await captureCitationContext({ tabId, url });

  if (!context) { await new Promise(resolve => setTimeout(resolve, 400)); context = await captureCitationContext({ tabId, url }); }

  if (!context) return null;

  for (const locator of locators) {
    const found = await chrome.runtime.sendMessage({ type: "PINPOINT_DOM_TARGET", action: "resolve", ...locator, ...context }).catch(() => null);

    if (jump !== citeJump) return null;
    if (!found?.ok || !isPageElementSource(found.source)) continue;
    const shown = await chrome.runtime.sendMessage({ type: "PINPOINT_DOM_TARGET", action: "reveal", source: found.source, tabId, sourceJump: jump.id }).catch(() => null);

    if (shown?.cancelled) return "cancelled";
    if (shown?.ok) return found.source;
  }

  return null;
}

// WHY: 数字与表格引用已经绑定具体标签，不能换成另一张同网址的标签。
export async function revealKnownSource(from: HTMLElement, source: PageElementSource, tabId: number, event: Event): Promise<void> {
  const jump = await nextJump(event);
  if (!jump) return;
  const current = () => jump === citeJump && from.isConnected;
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!current()) return;
  if (tab?.url !== source.url) { noteFailure(from, "原页面已变化，请重新核对。"); return; }
  if (!tab.active) {
    const identity = await captureCitationContext({ tabId, url: source.url });
    if (!current()) return;
    if (identity?.document !== source.document) { noteFailure(from, "原页面已变化，请重新核对。"); return; }
    if (!await ownership(jump, "check")) return;
    await chrome.tabs.update(tabId, { active: true }).catch(() => null);
  }
  const owner = jump.windowId;
  if (!current() || !await ownership(jump, "check")) return;
  if (tab.windowId !== owner || isPopout) await chrome.windows.update(tab.windowId, { focused: true }).catch(() => undefined);
  const ready = await waitForLoad(tabId, source.url, jump, tab);
  if (!current()) return;
  if (typeof ready === "string") return visitFeedback(ready, from, jump, e => void revealKnownSource(from, source, tabId, e));
  if (!ready) { noteFailure(from, "原页面已变化，请重新核对。"); return; }
  const shown = await chrome.runtime.sendMessage({ type: "PINPOINT_DOM_TARGET", action: "reveal", source, tabId, sourceJump: jump.id }).catch(() => null);
  if (!current() || shown?.cancelled) return;
  if (shown?.ok) clearFailure(from);
  else { cancelJump(jump); noteFailure(from, shown?.error ?? "未能定位原文。"); }
}

function openSourceFragment(expected: string, hash: string, reused: boolean, id: string): Promise<VisitResult> | VisitResult {
  const visit = (globalThis as SourcePage).bysSourceVisit;
  if (document.hidden || location.href !== expected || visit?.id !== id) return "stale";
  return visit.fragment(hash, reused);
}

async function openAnswerSource(from: Element, source: UserDeliverySourceRef, claim: string | null, event: Event, retry?: SourceJump): Promise<void> {
  const jump = await nextJump(event);
  if (!jump) return;
  let opened: Awaited<ReturnType<typeof bringSourceTab>>;
  // WHY: 同页来源共用一条记录，但正文里每个链接可能指向不同章节。
  const target = new URL(source.url);
  if (from instanceof HTMLAnchorElement) target.hash = from.hash;

  try { opened = await bringSourceTab(target.href, jump, retry); } catch { opened = null; }
  if (jump !== citeJump || !from.isConnected) return;

  if (!opened?.tab.id) { noteFailure(from, retry ? "原页面已变化，请重新核对。" : "来源页打不开");

 return; }

  clearFailure(from);
  const tabId = opened.tab.id;
  const tab = await waitForLoad(tabId, target.href, jump, opened.reused ? opened.tab : undefined);
  if (jump !== citeJump || !from.isConnected) return;
  if (typeof tab === "string") {
    if (tab === "unknown" && !opened.reused && !extractClaimQuotes(claim ?? "").length) {
      const [visible] = await chrome.scripting.executeScript({
        target: { tabId }, args: [target.href],
        func: expected => {
          if (document.hidden || location.href !== expected) return false;
          if (!location.hash) return true;
          const box = document.querySelector(":target")?.getBoundingClientRect();
          return !!box && box.width > 0 && box.height > 0 && box.top >= 0 && box.top < innerHeight;
        },
      }).catch(() => []);
      if (visible?.result) return visitFeedback("located", from, jump, () => {});
    }
    return visitFeedback(tab, from, jump, e => void openAnswerSource(from, source, claim, e, jump));
  }
  if (!tab) { toast("来源页已变化，未定位原文"); return; }
  const passage = claim && tab?.url ? await pinpointClaim(tabId, tab.url, claim, jump, from) : null;
  if (jump !== citeJump || !from.isConnected) return;

  if (passage === "cancelled") return;
  if (!passage) {
    if (!tab.url) return;
    const [navigation] = await chrome.scripting.executeScript({
      target: { tabId, ...(jump.documentId && { documentIds: [jump.documentId] }) },
      args: [tab.url, target.hash, opened.reused, jump.id],
      func: openSourceFragment,
    }).catch(() => []);
    visitFeedback(navigation?.result ?? "unknown", from, jump, e => void openAnswerSource(from, source, claim, e, jump));
  }
}

export async function openCitedSource(from: Element, cite: { url: string; anchor: string; before: string; near: string }, event: Event, retry?: SourceJump): Promise<void> {
  const jump = await nextJump(event);
  if (!jump) return;
  const opened = await bringSourceTab(cite.url, jump, retry).catch(() => null);

  if (jump !== citeJump || !from.isConnected) return;

  if (!opened?.tab.id) { noteFailure(from, retry ? "原页面已变化，请重新核对。" : "来源页打不开");

 return; }

  const tabId = opened.tab.id;
  const tab = await waitForLoad(tabId, cite.url, jump, opened.reused ? opened.tab : undefined);
  if (jump !== citeJump || !from.isConnected) return;
  if (typeof tab === "string") return visitFeedback(tab, from, jump, e => void openCitedSource(from, cite, e, jump));
  if (!tab) { toast("来源页已变化，未定位原文"); return; }

  for (let left = opened.reused ? 2 : 8; left > 0 && tab?.url; left -= 1) {
    const context = await captureCitationContext({ tabId, url: tab.url });
    if (jump !== citeJump || !from.isConnected) return;
    const found = context && await chrome.runtime.sendMessage({ type: "PINPOINT_DOM_TARGET", action: "resolve", query: cite.anchor, before: cite.before, near: cite.near, ...context }).catch(() => null);

    if (jump !== citeJump) return;

    if (found?.ok && isPageElementSource(found.source)) {
      const shown = await chrome.runtime.sendMessage({ type: "PINPOINT_DOM_TARGET", action: "reveal", source: found.source, tabId, sourceJump: jump.id }).catch(() => null);

      if (jump !== citeJump || shown?.cancelled) return;
      if (shown?.ok) { clearFailure(from);

 return; }
    }
    await new Promise(resolve => setTimeout(resolve, 400));

    if (jump !== citeJump) return;
  }

  cancelJump(jump);
  if (jump === citeJump) toast("已打开来源页，没找到这句原文");
}

let citePeekTimer: ReturnType<typeof setTimeout> | undefined;
let citePeekTab: number | null = null;
let citePeekGen = 0;

export function peekCitedSource(cite: { url: string; anchor: string; before: string; near: string } | null): void {
  clearTimeout(citePeekTimer);
  const gen = ++citePeekGen;
  if (!cite) {
    if (citePeekTab === null) return;
    const tabId = citePeekTab;
    citePeekTab = null;
    void chrome.runtime.sendMessage({ type: "PINPOINT_DOM_TARGET", action: "peek", source: null, tabId }).catch(() => undefined);
    return;
  }
  citePeekTimer = setTimeout(() => {
    void (async () => {
      const targetWindow = await targetWindowId();
      const [active] = await chrome.tabs.query({ active: true, windowId: targetWindow ?? chrome.windows.WINDOW_ID_CURRENT });
      if (gen !== citePeekGen || !active?.id || !active.url || sourcePageKey(active.url) !== sourcePageKey(cite.url)) return;
      const context = await captureCitationContext({ tabId: active.id, url: active.url });
      if (gen !== citePeekGen || !context) return;
      const found = await chrome.runtime.sendMessage({ type: "PINPOINT_DOM_TARGET", action: "resolve", query: cite.anchor, before: cite.before, near: cite.near, ...context }).catch(() => null);
      if (gen !== citePeekGen || !found?.ok || !isPageElementSource(found.source)) return;
      citePeekTab = active.id;
      void chrome.runtime.sendMessage({ type: "PINPOINT_DOM_TARGET", action: "peek", source: found.source, tabId: active.id }).catch(() => undefined);
    })();
  }, 120);
}

function hostOf(url: string): string {
  try { return new URL(url).host.replace(/^www\./, ""); } catch { return sourceLabel(url); }
}

// WHY: 链接前后的字按和正文出处同一套规则读；同段别的来源链接和图标不算正文。
function textAround(link: Element, others: ReadonlySet<Element> = new Set()): { before: string; after: string } {
  const block = link.closest("p,li,td,th,blockquote,h1,h2,h3,h4,h5,h6") ?? link.parentElement ?? link;
  const read = (place: (range: Range) => void): string => {
    const range = document.createRange();
    range.selectNodeContents(block);
    place(range);
    const piece = document.createElement("div");
    piece.append(range.cloneContents());
    piece.querySelectorAll(".source-fav").forEach(node => node.remove());
    piece.querySelectorAll("br").forEach(node => node.replaceWith("\n"));
    for (const node of piece.querySelectorAll<HTMLAnchorElement>("a[href]")) {
      if ([...others].some(other => other.getAttribute("href") === node.getAttribute("href") && other.textContent === node.textContent)) node.remove();
    }
    return piece.textContent ?? "";
  };

  return { before: read(range => range.setEndBefore(link)), after: read(range => range.setStartAfter(link)) };
}

// WHY: 和正文出处同一判定；地址本身当链接字时要让用户看见地址。
function isTrailingSource(link: HTMLAnchorElement, others: ReadonlySet<Element>): boolean {
  if (link.classList.contains("cite-mark")) return true;
  const name = link.textContent?.trim() ?? "";
  if (!name || name.includes("://") || !isSourceName(name)) return false;
  let { before, after } = textAround(link, others);
  before = before.replace(/[、，,;； \t]+$/, "");
  after = after.replace(/^[、，,;； \t]+/, "");
  const closer = WRAPPERS[before.at(-1) ?? ""];
  if (closer && after.startsWith(closer)) { before = before.slice(0, -1); after = after.slice(1); }

  return trailsStatement(before, after);
}

// WHY: 来源链接只能按它所在那一句里的引语找原句，不能从整段里挑一句当成链接名指的地方。
function claimOf(link: HTMLElement): string {
  const { before, after } = textAround(link);

  return link.classList.contains("cite-mark") ? sentenceBefore(before) : sentenceAt(before, link.textContent ?? "", after);
}

function markHover(claim: string, url: string, sources: AnswerSourceMap, fallback: string): string {
  for (const quote of extractClaimQuotes(claim)) {
    for (const source of sources.values()) {
      if (sourcePageKey(source.from) !== sourcePageKey(url)) continue;
      const match = capturedCite({ source: source.id, anchor: quote }, sources);
      if (match) return `回原页核对：${capturedExcerpt(match).text}`;
    }
  }

  return `回原页核对：${fallback}`;
}

function showAsMark(link: HTMLAnchorElement, hover: string): void {
  const prev = link.previousSibling;
  const next = link.nextSibling;
  if (prev instanceof Text && next instanceof Text) {
    const closer = WRAPPERS[prev.data.trimEnd().at(-1) ?? ""];
    if (closer && next.data.startsWith(closer)) { prev.data = prev.data.trimEnd().slice(0, -1); next.data = next.data.slice(1); }
  }
  if (prev instanceof Text) prev.data = prev.data.trimEnd();
  link.classList.add("prose-cite", "cite-mark");
  link.replaceChildren();
  link.title = hover;
  link.setAttribute("aria-label", hover);
}

export function attachAnswerSources(answer: HTMLElement, sources: readonly UserDeliverySourceRef[] | undefined): void {
  answer.querySelectorAll(".answer-sources,.source-fav").forEach(node => node.remove());
  refreshAnswerPanel(answer);

  if (!sources?.length) return;
  const keyed = new Map<string, { source: UserDeliverySourceRef; label: string; host: string; index: number }>();

  for (const source of sources) {
    const key = sourcePageKey(source.url);

    if (key && !keyed.has(key)) keyed.set(key, { source, label: source.title?.trim() || sourceLabel(source.url), host: hostOf(source.url), index: keyed.size + 1 });
  }

  if (!keyed.size) return;
  const list = document.createElement("ol");
  list.className = "answer-sources";

  const untitled: Array<{ key: string; text: HTMLElement; where: HTMLElement }> = [];

  for (const [key, { source, label, host, index }] of keyed) {
    const item = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.className = "answer-source";
    button.title = source.url;
    const number = document.createElement("span");
    number.className = "answer-source-index";
    number.textContent = String(index);
    const glyph = siteGlyph(source.url, host);
    const text = document.createElement("span");
    text.className = "answer-source-label";
    text.textContent = label;
    const where = document.createElement("span");
    where.className = "answer-source-host";
    where.dataset.hover = "在旁边打开";
    const hostText = document.createElement("span");
    hostText.className = "answer-source-host-text";
    hostText.textContent = host;
    where.append(hostText);
    const external = icon(ExternalLink, { width: 12, height: 12, "stroke-width": 1.8, "aria-hidden": "true" });
    external.classList.add("answer-source-external");
    where.append(external);
    button.append(number, glyph, text, where);
    bindMotionIcon(button, "external-link");

    if (!source.title?.trim()) { button.classList.add("untitled"); untitled.push({ key, text, where }); }

    button.onclick = e => void openAnswerSource(button, source, null, e);
    item.append(button);
    list.append(item);
  }

  if (sources.length >= USER_DELIVERY_SOURCE_MAX) {
    const more = document.createElement("li");
    more.className = "answer-sources-capped";
    more.textContent = "可能还读过别的页面，这里最多列这么多";
    list.append(more);
  }

  const slot = answerPanelSection(answer, "sources");
  slot?.replaceChildren(list);
  refreshAnswerPanel(answer);

  if (untitled.length && chrome.tabs?.query) {
    void chrome.tabs.query({}).then((tabs) => {
      for (const row of untitled) {
        const title = tabs.find((tab) => tab.url && tab.title?.trim() && sourcePageKey(tab.url) === row.key)?.title?.trim();

        if (!title) continue;
        row.text.textContent = title;
        row.where.closest(".answer-source")?.classList.remove("untitled");
      }
    }).catch(() => undefined);
  }

  const linked = [...answer.querySelectorAll<HTMLAnchorElement>("a[href]")].flatMap(link => {
    const entry = keyed.get(sourcePageKey(link.href) ?? "");
    return entry ? [{ link, entry }] : [];
  });
  const links = new Set<Element>(linked.map(item => item.link));
  const trailing = new Set(linked.filter(({ link }) => isTrailingSource(link, links)).map(item => item.link));

  for (const { link, entry } of linked) {
    link.onclick = (ev) => { ev.preventDefault(); void openAnswerSource(link, entry.source, claimOf(link), ev); };

    if (trailing.has(link)) {
      if (link.classList.contains("cite-mark")) continue;
      const claim = sentenceBefore(textAround(link, links).before);
      showAsMark(link, markHover(claim, entry.source.url, sourcesForAnswer(answer), `${entry.label} · ${entry.host}`));
      continue;
    }

    const glyph = siteGlyph(entry.source.url, entry.host);
    glyph.classList.add("source-fav");
    link.prepend(glyph);
    link.title = `${entry.label} · ${entry.host}（点开回原页核对）`;
  }
}
