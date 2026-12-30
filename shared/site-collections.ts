import { MAX_MEMO_ROWS } from "./memo-scope.js";

export type CollectionRead = "index" | "read" | "discussion";

export interface ReadOptions {
  cardRows?: number[];
  nextPart?: boolean;
  seenIds?: string[];
  section?: "text" | "bold" | "tags" | "links";
  query?: string;
  position?: number;
  memoId?: string;
  offset?: number;
  tag?: string;
  from?: string;
  until?: string;
  memoRows?: number;
}

export type CollectionKind =
  | "memos" | "zhSearch" | "zhQuestion" | "zhAnswer" | "zhArticle"
  | "biliVideo" | "biliList" | "biliSpace" | "biliFavorites"
  | "repository" | "releases" | "issue" | "code" | "repoSearch"
  | "note" | "notes" | "notebook";

export interface SiteItem {
  id: string;
  position?: number;
  title: string;
  url?: string;
  author?: string;
  duration?: string;
  date?: string;
  metric?: string;
  nextOffset?: number;
  active?: boolean;
  requestedRow?: number;
  label?: string;
}

export interface SiteCollection {
  memoRows?: number;
  kind: "collection";
  page: CollectionKind;
  url: string;
  heading: string;
  facts: Record<string, string | number>;
  items: SiteItem[];
  comments?: SiteItem[];
  danmaku?: string[];
  excerpt?: string;
  nextOffset?: number;
  scope: string;
}

export function collectionPage(url: URL): CollectionKind | null {
  const host = url.hostname;
  const path = url.pathname;
  if (host === "v.flomoapp.com" && /^\/mine(?:\/|$)/.test(path)) return "memos"; // WHY: hardcode-ok Only Flomo's own notes app has the saved-memo list.
  if (host === "www.zhihu.com" || host === "zhihu.com") { // WHY: hardcode-ok Bind question and answer selectors to their actual site.
    if (/^\/question\/\d+\/answer\/\d+\/?$/.test(path)) return "zhAnswer";
    if (/^\/question\/\d+\/?$/.test(path)) return "zhQuestion";
    if (path === "/search") return "zhSearch";
  }
  if (host === "zhuanlan.zhihu.com" && /^\/p\/\d+\/?$/.test(path)) return "zhArticle"; // WHY: hardcode-ok Column articles have a separate origin and DOM.
  const bili = path.replace(/^\/(?:zh-(?:Hans|Hant)|en)(?=\/)/i, "");
  if (host === "www.bilibili.com" || host === "m.bilibili.com") { // WHY: hardcode-ok These video routes belong to the Bilibili desktop and mobile web players.
    if (/^\/video\/(?:BV[\w]+|av\d+)(?:\/|$)/i.test(bili)) return "biliVideo";
    if (/^\/v\//.test(bili)) return "biliList";
  }
  if (host === "search.bilibili.com" && /^\/(all|video)\/?$/.test(bili)) return "biliList"; // WHY: hardcode-ok Distinguish video cards from non-video search categories.
  if (host === "space.bilibili.com" && /^\/\d+(?:\/|$)/.test(bili)) return bili.includes("/favlist") ? "biliFavorites" : "biliSpace"; // WHY: hardcode-ok The same Bilibili host serves creator and favorites pages.
  if (host === "github.com") { // WHY: hardcode-ok Repository routes must be on GitHub itself, never a user pages host.
    if (path === "/search" && (!url.searchParams.has("type") || url.searchParams.get("type") === "repositories")) return "repoSearch";
    const match = /^\/([\w.-]+)\/([\w.-]+)(?:\/(.*))?$/.exec(path);
    if (!match || ["settings","orgs","users","marketplace","topics","features","login","notifications","sponsors","collections"].includes(match[1]!)) return null;
    const rest = match[3] || "";
    if (!rest) return "repository";
    if (/^releases(?:\/?$|\/tag\/|\/latest\/?$)/.test(rest)) return "releases";
    if (/^(?:pull|issues)\/\d+(?:\/|$)/.test(rest)) return "issue";
    if (/^(?:blob|tree)\//.test(rest)) return "code";
  }
  if (host === "www.xiaohongshu.com" || host === "xiaohongshu.com") { // WHY: hardcode-ok Rednote detail modals and result feeds share a path prefix.
    if (/^\/(?:explore|search_result|discovery\/item)\/[\da-f]{24}\/?$/i.test(path)) return "note";
    if (/^\/user\/profile\/[\da-f]{24}\/?$/i.test(path)) return "notebook";
    if (/^\/(?:explore|search_result)\/?$/.test(path)) return "notes";
  }
  return null;
}

// WHY: File contents, discussions and individual release notes already have a purpose-built reader.
export function canIndex(value: string): boolean {
  let url: URL;
  try { url = new URL(value); } catch { return false; }
  if (url.protocol !== "https:" && url.protocol !== "http:") return false;
  const page = collectionPage(url);
  if (!page || page === "code" || page === "issue") return false;
  return page !== "releases" || /\/releases\/?$/.test(url.pathname);
}

export function collectionPreview(view: SiteCollection): string {
  const facts = Object.entries(view.facts).filter(([key]) => key !== "noteId").map(([k,v]) => k + ": " + v);
  const heading = [view.heading, ...facts].join("\n");
  if ((view.page === "zhAnswer" || view.page === "zhArticle") && view.excerpt && heading.length + view.excerpt.length <= 4900) {
    return heading + "\nCurrent item: rendered text only. Counts belong to this item, not the question.\n" + view.excerpt;
  }
  if (view.page === "note") return heading + "\nOnly distinct carousel slides, excluding duplicates and comment photos. No comments or image contents read.";
  // WHY: A bounded episode/release directory is cheaper than another model turn. Open feeds have no natural end.
  const directory = view.page === "zhAnswer" || view.page === "zhArticle" || view.page === "biliVideo" || view.page === "releases" || view.page === "repository";
  const limit = directory ? 24 : view.page === "memos" && Number.isInteger(view.memoRows) ? Math.min(MAX_MEMO_ROWS, Math.max(1, Number(view.memoRows))) : 5;
  const chosen = view.items.slice(0, limit);
  const active = view.items.find(item => item.active);
  let text = heading + "\n" + view.scope;
  let shortened = view.items.length > chosen.length || (view.page === "memos" && Number(view.facts.loaded) > chosen.length);
  const line = (item: SiteItem) => view.page === "repository" && item.url ? item.url : [
      item.active ? "Current" : "",
      view.page === "memos" ? [item.position, "memoId=" + item.id].join(" | ")
        : view.page === "notes" || view.page === "notebook" ? "" : item.id,
      item.title, item.author, item.date, item.duration, item.metric, item.label, item.url,
    ].filter(Boolean).join(" | ");
  const activeLine = active ? line(active) : "";
  let included = false;
  const shown = new Set<SiteItem>();
  for (const item of chosen) {
    const label = line(item);
    const reserve = !included && active !== item ? activeLine.length + 1 : 0;
    if (text.length + label.length + reserve > 2200) { shortened = true; break; }
    text += "\n" + label;
    shown.add(item);
    if (item === active) included = true;
  }
  if (!included && activeLine) text += "\n" + activeLine;
  if (shortened || view.page === "repository") text += "\n[preview shortened]";
  for (const item of view.items) {
    if (!item.requestedRow || shown.has(item) || item === active) continue;
    const label = view.page === "biliVideo" ? "Verified episode" : "Loaded card #" + item.requestedRow;
    const extra = "\n" + label + ": " + line(item);
    if (text.length + extra.length <= 5400) text += extra;
  }
  return text;
}
