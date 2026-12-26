import { probeMemos } from "./site-fetchers/flomo-view.js";
import { probeZhihu } from "./site-fetchers/zhihu-view.js";
import { collectionPage, type CollectionKind, type CollectionRead, type ReadOptions, type SiteCollection } from "../../../../shared/site-collections.js";
import { probeBili } from "./site-fetchers/bilibili.js";
import { probeNotes } from "./site-fetchers/rednote.js";
import { probeRepository } from "./site-fetchers/github-view.js";
import { LEAD_SESSION_ID } from "../../../../shared/protocol.js";
import type { ToolContract } from "../../../../shared/protocol.js";
import { canUsePageIndex, sitePage, sitePreview, type SiteView } from "../../../../shared/site-views.js";
import { probeXThread } from "./site-fetchers/probes.js";
import { probeYouTube } from "./site-fetchers/youtube.js";
import { assertNoPendingDialog } from "../page-events.js";
import { resolveReadableTab } from "../state.js";
import { readPdfTab } from "./pdf-text.js";
import { trySiteFetchers } from "./site-fetchers/host.js";

async function readView(tabId: number, url: string, mode: CollectionRead = "read", pick: ReadOptions = {}): Promise<SiteView | null> {
  const kind = sitePage(url);
  if (!kind) return null;
  const target = { tabId };
  const page = collectionPage(new URL(url));
  if (page) {
    const func: (p: CollectionKind, mode: CollectionRead, pick: ReadOptions) => SiteCollection | null =
      page === "memos" ? probeMemos : page.startsWith("zh") ? probeZhihu : page.startsWith("bili") ? probeBili
      : page.startsWith("note") ? probeNotes : probeRepository;
    const [response] = await chrome.scripting.executeScript({ target, injectImmediately: true, world: "ISOLATED", func, args: [page, mode, pick] });
    return response?.result?.url === url && response.result.page === page ? response.result : null;
  }
  if (kind === "video" || kind === "videos") {
    const [result] = await chrome.scripting.executeScript({ target, injectImmediately: true, world: "ISOLATED", func: probeYouTube, args: [mode] });
    return result?.result?.url === url && result.result.kind === kind ? result.result : null;
  }
  const [result] = await chrome.scripting.executeScript({ target, injectImmediately: true, world: "ISOLATED", func: probeXThread, args: [mode] });
  const x = result?.result;
  if (!x || x.url !== url) return null;
  return { kind: "x", url, posts: x.tweets, nearby: x.nearby, ...(kind === "profile" && x.profile ? { profile: x.profile } : {}) };
}

export async function pageText(params: ToolContract["page_text"]["params"], sessionId: string = LEAD_SESSION_ID): Promise<ToolContract["page_text"]["data"]> {
  const tab = await resolveReadableTab(params.tabId, sessionId);

  if (tab.id == null) throw new Error("工作标签页无效");
  assertNoPendingDialog(tab.id);
  const max = params.max ?? 12_000;

  if (params.siteView && params.siteView !== "preview") {
    const empty = { text: "", totalChars: 0, tabId: tab.id, url: tab.url };
    if (!tab.url || (params.siteView === "index" && !canUsePageIndex(tab.url))) return empty;
    const view = await readView(tab.id, tab.url, params.siteView, params.pick).catch(() => null);
    if (!view || (await chrome.tabs.get(tab.id)).url !== tab.url) return empty;
    if (params.siteView === "index") return { ...empty, sitePreview: sitePreview(view) };
    return { ...empty, siteView: view };
  }
  const pdf = await readPdfTab(tab.id);

  if (pdf !== null) return { text: pdf.slice(0, max), totalChars: pdf.length, tabId: tab.id, url: tab.url, title: tab.title, source: "pdf" };

  const kind = tab.url && sitePage(tab.url);
  const withPreview = params.siteView === "preview" && tab.url && (kind === "video" || kind === "videos");
  const fetched = await trySiteFetchers(tab, max);

  if (fetched) {
    return {
      text: fetched.text,
      totalChars: fetched.totalChars,
      tabId: tab.id,
      url: fetched.url,
      title: fetched.title,
      ...(fetched.links?.length ? { links: fetched.links } : {}),
      source: "site-fetcher",
    };
  }

  const [[result], view] = await Promise.all([
    chrome.scripting.executeScript({ target: { tabId: tab.id }, injectImmediately: true, world: "ISOLATED", func: readMainText, args: [max] }),
    withPreview && tab.url ? readView(tab.id, tab.url).catch(() => null) : null,
  ]);
  const value = result?.result;

  if (!value) throw new Error("读不到这个页面的正文");

  const supplemental = view && view.url === value.url ? sitePreview(view) : "";
  return { ...value, tabId: tab.id, source: "dom", ...(supplemental ? { sitePreview: supplemental } : {}) };
}

function readMainText(max: number): { text: string; totalChars: number; url: string; title: string; links?: Array<{ text: string; href: string }> } {
  const SKIP = new Set(["NAV", "HEADER", "FOOTER", "ASIDE", "SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "svg", "CANVAS", "IFRAME", "BUTTON", "SELECT", "FORM"]);
  // WHY: CSS display:contents elements generate no layout box so checkVisibility() returns false even when their descendants are visible (e.g. Substack article wrappers).
  const isDisplayContents = (el: Element, cs: CSSStyleDeclaration = getComputedStyle(el)): boolean => {
    if (cs.display !== "contents" || cs.visibility === "hidden" || cs.visibility === "collapse") return false;
    for (let parent = el.parentElement; parent; parent = parent.parentElement) if (getComputedStyle(parent).display === "none") return false;
    return true;
  };
  const visible = (el: Element) => el.checkVisibility() || isDisplayContents(el);
  const visibleDescendant = (el: Element): boolean => {
    if (el.checkVisibility()) return true;
    const cs = getComputedStyle(el);

    return cs.display === "contents" && cs.visibility !== "hidden" && cs.visibility !== "collapse";
  };
  const visibleLabel = (el: Element): string => {
    let text = "";
    for (const node of el.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) text += node.textContent ?? "";
      else if (node.nodeType === Node.ELEMENT_NODE) {
        const child = node as Element;
        if (!SKIP.has(child.tagName) && child.getAttribute("aria-hidden") !== "true" && visibleDescendant(child)) text += visibleLabel(child);
      }
    }
    return text;
  };
  const candidates = [...document.querySelectorAll<HTMLElement>("main, article, [role=main]")].filter(visible);
  let root: HTMLElement | null = document.body;
  if (candidates.length === 1) root = candidates[0]!;
  else if (candidates.length > 1) {
    let bestLen = -1;
    for (const candidate of candidates) {
      const len = candidate.innerText.length;
      if (len > bestLen) { bestLen = len; root = candidate; }
    }
  }
  const out: string[] = [];
  const externalLinks: Array<{ text: string; href: string }> = [];
  const internalLinks: Array<{ text: string; href: string }> = [];
  const seenHref = new Set<string>();
  const pageKey = `${location.origin}${location.pathname}${location.search}`;
  const collectLink = (el: Element): void => {
    const raw = el.getAttribute("href")?.trim();
    if (!raw || raw.startsWith("#")) return;
    let parsed: URL;
    try { parsed = new URL(raw, location.href); } catch { return; }
    if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || `${parsed.origin}${parsed.pathname}${parsed.search}` === pageKey) return;
    if (parsed.href.length > 240) return;
    const href = parsed.href;
    const label = visibleLabel(el).replace(/\s+/g, " ").trim().slice(0, 80);
    if (label.length < 2 || seenHref.has(href)) return;
    seenHref.add(href);
    const bucket = parsed.hostname === location.hostname ? internalLinks : externalLinks;
    if (bucket.length < 20) bucket.push({ text: label, href });
  };

  const walk = (el: Element, inCell: boolean): void => {
    if (SKIP.has(el.tagName) || el.getAttribute("aria-hidden") === "true" || el.getAttribute("role") === "navigation") return;
    const cs = getComputedStyle(el);
    const contents = cs.display === "contents";
    if (contents ? cs.visibility === "hidden" || cs.visibility === "collapse" : !el.checkVisibility()) return;
    if (el.tagName === "A") collectLink(el);
    if (el.tagName === "BR") { out.push("\n"); return; }
    const cell = cs.display === "table-cell";
    const block = !contents && !cell && !inCell && !cs.display.startsWith("inline");
    const level = /^H([1-6])$/.exec(el.tagName)?.[1];

    out.push(cell ? " " : block ? "\n" : "");

    if (level) out.push(`${"#".repeat(Number(level))} `);

    for (const node of el.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) out.push(node.textContent ?? "");
      else if (node.nodeType === Node.ELEMENT_NODE) walk(node as Element, inCell || cell);
    }

    out.push(cell ? " " : block ? "\n" : "");
  };

  if (root) {
    walk(root, false);
    if (!out.join("").trim()) {
      SKIP.delete("FORM");
      walk(root, false);
    }
  }
  const text = out.join("").replace(/[ \t\u00A0]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  const links = [...externalLinks, ...internalLinks].slice(0, 20);

  return { text: text.slice(0, max), totalChars: text.length, url: location.href, title: document.title, ...(links.length ? { links } : {}) };
}
