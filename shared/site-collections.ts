export type CollectionKind =
  | "biliVideo" | "biliList" | "biliSpace" | "biliFavorites"
  | "repository" | "releases" | "issue" | "code" | "repoSearch"
  | "note" | "notes" | "notebook";

export interface SiteItem {
  id: string;
  title: string;
  url?: string;
  author?: string;
  duration?: string;
  date?: string;
  metric?: string;
  active?: boolean;
  label?: string;
}

export interface SiteCollection {
  kind: "collection";
  page: CollectionKind;
  url: string;
  heading: string;
  facts: Record<string, string | number>;
  items: SiteItem[];
  comments?: SiteItem[];
  danmaku?: string[];
  excerpt?: string;
  scope: string;
}

export function collectionPage(url: URL): CollectionKind | null {
  const host = url.hostname;
  const path = url.pathname;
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

export function collectionPreview(view: SiteCollection): string {
  const header = [view.heading, view.scope, ...Object.entries(view.facts).map(([k,v]) => k + ": " + v)];
  const limit = view.page === "biliVideo" ? 48 : view.page === "repository" ? 35 : 12;
  const chosen = view.items.slice(0, limit);
  const active = view.items.find(item => item.active);
  if (active && !chosen.includes(active)) chosen.push(active);
  const lines = chosen.map(item => [
    item.active ? "Current" : "", item.id.startsWith("/") && item.url ? "" : item.id,
    item.title, item.author, item.date, item.duration, item.metric, item.label, item.url,
  ].filter(Boolean).join(" | "));
  let text = header.join("\n");
  let shortened = view.items.length > chosen.length;
  for (const line of lines) {
    if (text.length + line.length > 5100) { shortened = true; break; }
    text += "\n" + line;
  }
  if (shortened) text += "\n[preview shortened]";
  return text;
}
