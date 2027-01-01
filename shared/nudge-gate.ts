import type { NudgeContext, NudgeMemory } from "./nudge.js";

const EXCLUDED_PATH = /^\/(?:login|signin|sign-in|signup|sign-up|register|oauth2?|auth|sso|logout|settings?|preferences?|account|profile\/edit|billing|checkout|cart|bag|pay|payment|order\/confirm|reset-password)(?:\/|$)/i;
const SEARCH_PATH = /^\/(?:search|results|s|find)\/?$/i;
const SEARCH_QUERY_KEYS = new Set(["q", "query", "wd", "kw", "keyword", "search_query", "k"]);
const HOME_PATH = /^\/(?:home|feed|explore|discover|following|for-you|index\.html?)?\/?$/i;

const PRICE_SIGNAL = /(?:¥|￥|\$|€|£)\s*\d[\d,]*(?:\.\d{1,2})?|\d[\d,]*(?:\.\d{1,2})?\s*(?:元|美元|美金|USD|RMB|CNY)(?:\/[月年次]|起)?/iu; // WHY: hardcode-ok matches currency symbols/units to spot product/pricing pages before calling the LLM.
const CLAIM_SIGNAL = /\d+(?:\.\d+)?\s*(?:%|％|倍|万|亿|million|billion|trillion|percent|x\b)/iu; // WHY: hardcode-ok matches numeric claim indicators so short prose without claims skips the LLM.

const TOPIC_STOP_WORDS = new Set([
  "http", "https", "www", "html", "home", "page", "index", "with", "from", "that", "this", "have", "your", "about", "more", "what", "when", "into",
  "首页", "登录", "注册", "搜索", "文章", "视频", "网页", "页面", "内容", "详情", "点击", "查看", "关于", "更多", "我们", "你们", "他们", // WHY: hardcode-ok filters generic UI labels out of cross-page topic matching.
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

export function isExcludedNudgeUrl(rawUrl: string): boolean {
  const url = parseHttpUrl(rawUrl);
  if (!url) return true;
  if (EXCLUDED_PATH.test(url.pathname)) return true;
  if (SEARCH_PATH.test(url.pathname)) return true;
  if (url.pathname === "/" && [...url.searchParams.keys()].some(key => SEARCH_QUERY_KEYS.has(key.toLowerCase()))) return true;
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
  return (letters - han) / letters >= 0.55 && han / letters <= 0.15;
}

function topicTokens(text: string): Set<string> {
  const normalized = text.normalize("NFKC").toLowerCase();
  const out = new Set<string>();
  for (const word of normalized.match(/[a-z][a-z0-9_-]{3,24}/g) ?? []) {
    if (!TOPIC_STOP_WORDS.has(word)) out.add(word);
  }
  for (const run of normalized.match(/\p{Script=Han}{2,}/gu) ?? []) {
    const cap = Math.min(run.length, 24);
    for (let size = 2; size <= Math.min(3, cap); size += 1) {
      for (let i = 0; i + size <= cap; i += 1) {
        const gram = run.slice(i, i + size);
        if (!TOPIC_STOP_WORDS.has(gram)) out.add(gram);
      }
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

export function checkNudgeGate(
  context: NudgeContext,
  options: { memories?: readonly NudgeMemory[]; canTranslate?: boolean } = {},
): NudgeGateVerdict {
  const url = parseHttpUrl(context.page.url);
  if (!url) return { allow: false, reason: "non_http" };
  if (EXCLUDED_PATH.test(url.pathname)) return { allow: false, reason: "excluded_page" };
  if (SEARCH_PATH.test(url.pathname) || (url.pathname === "/" && [...url.searchParams.keys()].some(key => SEARCH_QUERY_KEYS.has(key.toLowerCase())))) {
    return { allow: false, reason: "search_page" };
  }

  const selection = context.page.selection?.trim() ?? "";
  const hasMethod = (options.memories?.length ?? 0) > 0 && (context.page.links?.length ?? 0) > 0;
  if (HOME_PATH.test(url.pathname) && !selection && !hasMethod) {
    return { allow: false, reason: "home_page" };
  }

  if (selection.length >= 6) return { allow: true, signal: "selection" };
  if (hasMethod) return { allow: true, signal: "confirmed_method" };

  const text = context.page.text.trim();
  if (text.length < 150) return { allow: false, reason: "too_short" };
  if (options.canTranslate !== false && isForeignLongPage(text)) return { allow: true, signal: "foreign_long_page" };
  if (hasRecentTopicOverlap(context)) return { allow: true, signal: "recent_topic_overlap" };
  if (PRICE_SIGNAL.test(text)) return { allow: true, signal: "price_or_product" };
  if (text.length >= 1200 || (text.length >= 500 && CLAIM_SIGNAL.test(text))) {
    return { allow: true, signal: "substantial_article" };
  }

  return { allow: false, reason: "no_signal" };
}
