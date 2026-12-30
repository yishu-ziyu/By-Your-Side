import { AnswerSourceTurns, capturedCite, type AnswerSourceMap } from "../../../shared/answer-source.js";
import { canonicalPageKey, extractClaimQuotes } from "../../../shared/citation-match.js";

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

async function bringSourceTab(url: string): Promise<{ tab: chrome.tabs.Tab; reused: boolean } | null> {
  const key = canonicalPageKey(url);
  if (!key) return null;
  const targetWindow = await targetWindowId();
  const tabs = await chrome.tabs.query({});
  const open = tabs.filter(tab => tab.id && tab.url && canonicalPageKey(tab.url) === key);
  const reuse = open.find(tab => tab.active && tab.windowId === targetWindow) ?? open.find(tab => tab.windowId === targetWindow) ?? open[0];

  if (reuse?.id) {
    const tab = await chrome.tabs.update(reuse.id, { active: true });

    if (reuse.windowId !== targetWindow || isPopout) await chrome.windows.update(reuse.windowId, { focused: true }).catch(() => undefined);

    return tab ? { tab, reused: true } : null;
  }

  const [active] = await chrome.tabs.query({ active: true, windowId: targetWindow ?? chrome.windows.WINDOW_ID_CURRENT });
  const created: chrome.tabs.CreateProperties = { url, active: true };

  if (targetWindow) created.windowId = targetWindow;

  if (active) created.index = active.index + 1;
  const tab = await chrome.tabs.create(created);

  return { tab, reused: false };
}

async function waitForLoad(tabId: number, expectedUrl: string, timeoutMs = 10_000): Promise<chrome.tabs.Tab | null> {
  const expected = canonicalPageKey(expectedUrl);
  const matches = (tab: chrome.tabs.Tab | null) => expected && tab?.url && canonicalPageKey(tab.url) === expected ? tab : null;
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const tab = await chrome.tabs.get(tabId).catch(() => null);

    if (!tab) return null;

    if (tab.status === "complete" && tab.url) return matches(tab);
    await new Promise(resolve => setTimeout(resolve, 200));
  }

  return matches(await chrome.tabs.get(tabId).catch(() => null));
}

function quoteLocatorsFor(url: string, claim: string, sources: AnswerSourceMap): Array<{ query: string; before: string; near: string }> {
  const targetKey = canonicalPageKey(url);
  const quotes = extractClaimQuotes(claim);
  if (!quotes.length) return [];
  const matchingSources = [...sources.values()].filter(source => canonicalPageKey(source.from) === targetKey);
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

async function pinpointClaim(tabId: number, url: string, claim: string, from: Element): Promise<PageElementSource | null> {
  const answer = from.closest<HTMLElement>(".msg.assistant");
  const locators = quoteLocatorsFor(url, claim, answer ? sourcesForAnswer(answer) : sourceTurns.current);

  if (!locators.length) return null;
  let context = await captureCitationContext({ tabId, url });

  if (!context) { await new Promise(resolve => setTimeout(resolve, 400)); context = await captureCitationContext({ tabId, url }); }

  if (!context) return null;

  for (const locator of locators) {
    const found = await chrome.runtime.sendMessage({ type: "PINPOINT_DOM_TARGET", action: "resolve", ...locator, ...context }).catch(() => null);

    if (!found?.ok || !isPageElementSource(found.source)) continue;
    const shown = await chrome.runtime.sendMessage({ type: "PINPOINT_DOM_TARGET", action: "reveal", source: found.source, tabId }).catch(() => null);

    if (shown?.ok) return found.source;
  }

  return null;
}

async function openAnswerSource(from: Element, source: UserDeliverySourceRef, claim: string | null): Promise<void> {
  let opened: Awaited<ReturnType<typeof bringSourceTab>>;

  try { opened = await bringSourceTab(source.url); } catch { opened = null; }

  if (!opened?.tab.id) { noteFailure(from, "来源页打不开");

 return; }

  clearFailure(from);
  const tabId = opened.tab.id;
  const tab = await waitForLoad(tabId, source.url);
  if (!tab) { toast("来源页已变化，未定位原文"); return; }
  const passage = claim && tab?.url ? await pinpointClaim(tabId, tab.url, claim, from) : null;

  if (!passage) {
    if (opened.reused) await chrome.scripting.executeScript({ target: { tabId }, func: () => window.scrollTo({ top: 0 }) }).catch(() => undefined);
    toast("已打开来源页");
  }
}

let citeJump = 0;

export async function openCitedSource(from: Element, cite: { url: string; anchor: string; before: string; near: string }): Promise<void> {
  const jump = ++citeJump;
  const opened = await bringSourceTab(cite.url).catch(() => null);

  if (jump !== citeJump) return;

  if (!opened?.tab.id) { noteFailure(from, "来源页打不开");

 return; }

  const tabId = opened.tab.id;
  const tab = await waitForLoad(tabId, cite.url);
  if (jump !== citeJump) return;
  if (!tab) { toast("来源页已变化，未定位原文"); return; }

  for (let left = opened.reused ? 2 : 8; left > 0 && tab?.url; left -= 1) {
    const context = await captureCitationContext({ tabId, url: tab.url });
    const found = context && await chrome.runtime.sendMessage({ type: "PINPOINT_DOM_TARGET", action: "resolve", query: cite.anchor, before: cite.before, near: cite.near, ...context }).catch(() => null);

    if (jump !== citeJump) return;

    if (found?.ok && isPageElementSource(found.source)) {
      const shown = await chrome.runtime.sendMessage({ type: "PINPOINT_DOM_TARGET", action: "reveal", source: found.source, tabId }).catch(() => null);

      if (jump !== citeJump) return;
      if (shown?.ok) { clearFailure(from);

 return; }
    }
    await new Promise(resolve => setTimeout(resolve, 400));

    if (jump !== citeJump) return;
  }

  toast("已打开来源页，没找到这句原文");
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
      if (gen !== citePeekGen || !active?.id || !active.url || canonicalPageKey(active.url) !== canonicalPageKey(cite.url)) return;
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

function claimOf(link: HTMLElement): string {
  const block = (link.closest("p,li,td,th,blockquote") ?? link).cloneNode(true) as HTMLElement;
  block.querySelectorAll(".source-fav").forEach(node => node.remove());

  return block.textContent ?? "";
}

export function attachAnswerSources(answer: HTMLElement, sources: readonly UserDeliverySourceRef[] | undefined): void {
  answer.querySelectorAll(".answer-sources,.source-fav").forEach(node => node.remove());
  refreshAnswerPanel(answer);

  if (!sources?.length) return;
  const keyed = new Map<string, { source: UserDeliverySourceRef; label: string; host: string; index: number }>();

  for (const source of sources) {
    const key = canonicalPageKey(source.url);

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

    button.onclick = () => void openAnswerSource(button, source, null);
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
        const title = tabs.find((tab) => tab.url && tab.title?.trim() && canonicalPageKey(tab.url) === row.key)?.title?.trim();

        if (!title) continue;
        row.text.textContent = title;
        row.where.closest(".answer-source")?.classList.remove("untitled");
      }
    }).catch(() => undefined);
  }

  for (const link of answer.querySelectorAll<HTMLAnchorElement>("a[href]")) {
    const entry = keyed.get(canonicalPageKey(link.href) ?? "");

    if (!entry) continue;
    link.onclick = (ev) => { ev.preventDefault(); void openAnswerSource(link, entry.source, claimOf(link)); };

    const glyph = siteGlyph(entry.source.url, entry.host);
    glyph.classList.add("source-fav");
    link.prepend(glyph);
    link.title = `${entry.label} · ${entry.host}（点开回原页核对）`;
  }
}
