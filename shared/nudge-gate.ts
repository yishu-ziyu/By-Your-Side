import type { NudgeContext, NudgeMemory } from "./nudge.js";

const EXCLUDED_PATH = /(?:^|\/)(?:login|signin|sign-in|sign_in|signup|sign-up|sign_up|register|oauth2?|auth|sso|logout|settings?|preferences?|account|accounts|profile\/edit|billing|checkout|cart|bag|pay|payment|order\/confirm|reset-password)(?:\/|$)/i;
const SEARCH_PATH = /^\/(?:search|results|find)\/?$/i;
const SHORT_SEARCH_PATH = /^\/s\/?$/i;
const SEARCH_QUERY_KEYS = new Set(["q", "query", "wd", "kw", "keyword", "search_query", "k"]);
const HOME_PATH = /^\/(?:home|feed|explore|discover|following|for-you|index\.html?)?\/?$/i;

const PRICE_SIGNAL = /(?:¥|￥|\$|€|£)\s*\d[\d,]*(?:\.\d{1,2})?|\d[\d,]*(?:\.\d{1,2})?\s*(?:元|美元|美金|USD|RMB|CNY)(?:\/[月年次]|起)?/iu; // WHY: hardcode-ok matches currency symbols/units to spot product/pricing pages before calling the LLM.
const CLAIM_SIGNAL = /\d+(?:\.\d+)?\s*(?:%|％|倍|万|亿|million|billion|trillion|percent|x\b)/iu; // WHY: hardcode-ok matches numeric claim indicators so short prose without claims skips the LLM.

const TOPIC_STOP_WORDS = new Set([
  "http", "https", "www", "html", "home", "page", "index", "with", "from", "that", "this", "have", "your", "about", "more", "what", "when", "into", "the", "and", "for", "are", "not", "you",
  "首页", "登录", "注册", "搜索", "文章", "视频", "网页", "页面", "内容", "详情", "点击", "查看", "关于", "更多", "我们", "你们", "他们", "时候", "什么", "怎么", "为什么", "公众号", "知乎", "专栏", "哔哩", // WHY: hardcode-ok filters generic UI labels and boilerplate words out of cross-page topic matching.
]);

export type NudgeGateSignal =
  | "selection"
  | "confirmed_method"
  | "foreign_long_page"
  | "recent_topic_overlap"
  | "price_or_product"
  | "substantial_article";

export type NudgeGateReject =
  | "non_http"
  | "excluded_page"
  | "search_page"
  | "home_page"
  | "too_short"
  | "no_signal";

export type NudgeGateVerdict =
  | { allow: true; signal: NudgeGateSignal }
  | { allow: false; reason: NudgeGateReject };

function parseHttpUrl(rawUrl: string): URL | null {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed : null;
  } catch {
    return null;
  }
}

function hasSearchParam(url: URL): boolean {
  return [...url.searchParams.keys()].some(key => SEARCH_QUERY_KEYS.has(key.toLowerCase()));
}

export function isExcludedNudgeUrl(rawUrl: string): boolean {
  const url = parseHttpUrl(rawUrl);
  if (!url) return true;
  if (EXCLUDED_PATH.test(url.pathname)) return true;
  if (SEARCH_PATH.test(url.pathname)) return true;
  if ((url.pathname === "/" || SHORT_SEARCH_PATH.test(url.pathname)) && hasSearchParam(url)) return true;
  return false;
}

function isForeignLongPage(text: string): boolean {
  if (text.length < 600) return false;
  const sample = text.slice(0, 2000);
  const letters = (sample.match(/\p{L}/gu) ?? []).length;
  if (letters < 180) return false;
  const kanaOrHangul = (sample.match(/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu) ?? []).length;
  if (kanaOrHangul >= 25) return true;
  const han = (sample.match(/\p{Script=Han}/gu) ?? []).length;
  return han / letters <= 0.15;
}

function topicTokens(text: string): Set<string> {
  const normalized = text.normalize("NFKC");
  const out = new Set<string>();
  for (const acr of normalized.match(/\b[A-Z][A-Z0-9]{1,5}\b/g) ?? []) {
    const lower = acr.toLowerCase();
    if (!TOPIC_STOP_WORDS.has(lower)) out.add(lower);
  }
  const lower = normalized.toLowerCase();
  for (const word of lower.match(/[a-z][a-z0-9_-]{2,24}/g) ?? []) {
    if (!TOPIC_STOP_WORDS.has(word)) out.add(word);
  }
  for (const run of lower.match(/\p{Script=Han}{2,}/gu) ?? []) {
    const cap = Math.min(run.length, 24);
    for (let i = 0; i + 2 <= cap; i += 2) {
      const gram = run.slice(i, i + 2);
      if (!TOPIC_STOP_WORDS.has(gram)) out.add(gram);
    }
  }
  return out;
}

function hasRecentTopicOverlap(context: NudgeContext): boolean {
  if (!context.recent.length) return false;
  const currentUrl = context.page.url.split("#")[0];
  const currentTokens = topicTokens(`${context.page.title} ${context.page.text.slice(0, 600)}`);
  if (!currentTokens.size) return false;

  for (const page of context.recent) {
    if (page.url.split("#")[0] === currentUrl) continue;
    const prior = topicTokens(`${page.title} ${page.excerpt.slice(0, 300)}`);
    let overlap = 0;
    for (const token of prior) {
      if (!currentTokens.has(token)) continue;
      overlap += 1;
      if (overlap >= 2) return true;
    }
  }
  return false;
}

function methodMatchesCurrentPage(
  context: NudgeContext,
  memories: readonly NudgeMemory[],
  hasSiteMethod: boolean,
): boolean {
  if (!memories.length) return false;
  const currentUrl = context.page.url.split("#")[0];
  const otherLinks = (context.page.links ?? []).filter(link => link.url.split("#")[0] !== currentUrl);
  if (!otherLinks.length) return false;
  if (hasSiteMethod) return true;

  const pageTokens = topicTokens(`${context.page.title} ${context.page.url} ${otherLinks.slice(0, 20).map(l => `${l.title} ${l.url}`).join(" ")}`);
  for (const memory of memories) {
    for (const token of topicTokens(memory.text)) {
      if (pageTokens.has(token)) return true;
    }
  }
  return false;
}

export function checkNudgeGate(
  context: NudgeContext,
  options: { memories?: readonly NudgeMemory[]; hasSiteMethod?: boolean; canTranslate?: boolean } = {},
): NudgeGateVerdict {
  const url = parseHttpUrl(context.page.url);
  if (!url) return { allow: false, reason: "non_http" };
  if (EXCLUDED_PATH.test(url.pathname)) return { allow: false, reason: "excluded_page" };
  if (SEARCH_PATH.test(url.pathname) || ((url.pathname === "/" || SHORT_SEARCH_PATH.test(url.pathname)) && hasSearchParam(url))) {
    return { allow: false, reason: "search_page" };
  }

  const selection = context.page.selection?.trim() ?? "";
  const hasSelection = selection.length >= 6;
  const hasMethod = methodMatchesCurrentPage(context, options.memories ?? [], options.hasSiteMethod === true);

  if (HOME_PATH.test(url.pathname) && !hasSelection && !hasMethod) {
    return { allow: false, reason: "home_page" };
  }

  if (hasSelection) return { allow: true, signal: "selection" };
  if (hasMethod) return { allow: true, signal: "confirmed_method" };

  const text = context.page.text.trim();
  if (text.length < 150) return { allow: false, reason: "too_short" };
  if (options.canTranslate !== false && isForeignLongPage(text)) return { allow: true, signal: "foreign_long_page" };
  if (hasRecentTopicOverlap(context)) return { allow: true, signal: "recent_topic_overlap" };
  if (PRICE_SIGNAL.test(text)) return { allow: true, signal: "price_or_product" };
  if (text.length >= 1200 || (text.length >= 220 && CLAIM_SIGNAL.test(text))) {
    return { allow: true, signal: "substantial_article" };
  }

  return { allow: false, reason: "no_signal" };
}
