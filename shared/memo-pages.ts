import type { PageContext } from "./protocol.js";

export type Companion = "article" | "form";
type Identity = Pick<PageContext, "tabId" | "url">;
type Page = Pick<PageContext, "tabId" | "url" | "title">;
export type TitleLimit = boolean | { title: Identity; read: Identity };

// WHY: Match only the page identities supplied with the task. A headline or query string mentioning a form cannot grant normal reads.
export function companion(page: Page): Companion | undefined {
  if (!URL.canParse(page.url) || !Number.isSafeInteger(page.tabId)) return;
  const url = new URL(page.url);
  if (url.protocol !== "https:" && url.protocol !== "http:") return;
  const parts = url.pathname.split("/").map(value => value.toLowerCase());
  const article = parts.some(part => /^(?:articles?|posts?|stories|story)$/u.test(part));
  const form = parts.some(part => /^(?:forms?|surveys?|questionnaires?)$/u.test(part));
  if (article === form) return;
  const conflict = article ? /表单|问卷|\bforms?\b/iu : /文章|专栏|\barticles?\b/iu; // WHY: hardcode-ok Ambiguous labels must not identify a more permissive page.
  if (!conflict.test(page.title)) return article ? "article" : "form";
}

export function bindTitleLimit(limited: ReadonlySet<string>, requested: ReadonlySet<string>, pages: readonly Page[]): TitleLimit {
  if (!limited.size) return false;
  if (limited.size !== 1 || !requested.has("form") || !requested.has("article")) return true;
  const title = limited.has("article") ? "article" : limited.has("form") ? "form" : undefined;
  if (!title) return true;
  const targets = new Map<Companion, Identity>();
  for (const page of pages) {
    const kind = companion(page);
    if (!kind) continue;
    const previous = targets.get(kind);
    if (previous && (previous.tabId !== page.tabId || previous.url !== page.url)) return true;
    targets.set(kind, {tabId:page.tabId, url:page.url});
  }
  const a = targets.get(title), b = targets.get(title === "article" ? "form" : "article");
  return a && b && a.tabId !== b.tabId && a.url !== b.url ? {title:a, read:b} : true;
}

export function titleOnlyFor(rule: TitleLimit, tabId: number | undefined, url: string): boolean {
  if (typeof rule === "boolean") return rule;
  return tabId === rule.title.tabId || url === rule.title.url || tabId !== rule.read.tabId || url !== rule.read.url;
}
