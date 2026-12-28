export interface SavedOpen { trigger: string; urls: string[] }

const TRIGGER = /(?:我说|说到|提到|听到|一说|说起)\s*[“"「『]?([^“”"「」『』，,。；;\n]{2,24}?)[”"」』]?\s*(?:的时候|时|，|,|就|你就)/u;

const URL = /https?:\/\/[^\s"'<>，。；、！？）)\]」”]+/gu;

export function normalizeTriggerKey(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "");
}

export function normalizeInterestTopic(raw: string): string {
  const text = raw.trim();

  return (/^(?:用户)?对(.+)感兴趣$/su.exec(text)?.[1] ?? text.replace(/^用户对|感兴趣$/gu, "")).trim(); // WHY: hardcode-ok 与既有 interestText 存储格式「对<topic>感兴趣」保持一致；「对象存储」开头的「对」是主题的一部分
}

export function extractInterestTopic(text: string): string | null {
  return /^对(.+)感兴趣$/su.exec(text)?.[1] ?? null; // WHY: hardcode-ok 兼容既有 MemoryEntry 中 interestText 的存储格式
}

export function parseSavedOpen(quote: string): SavedOpen | null {
  if (!/打开|open/i.test(quote) || /不要|别|不用|除了|除外|不包括|不含|except|don'?t|not\b/i.test(quote)) return null;
  const trigger = TRIGGER.exec(quote)?.[1]?.trim();
  const urls = [...new Set((quote.match(URL) ?? []).map(url => url.replace(/[.,]+$/, "")))].slice(0, 8);
  if (!trigger || normalizeTriggerKey(trigger).length < 2 || !urls.length) return null;
  return { trigger, urls };
}

const FILLER = /听说|据说|好像|似乎|刚刚|刚才|今天|又|了|啊|呀|哦|噢|吧|嗯|诶|欸|哇|对了|好的|好|ok|okay/gu;

export function matchesSavedOpen(message: string, saved: SavedOpen): boolean {
  if (/https?:\/\//.test(message) || /记住|以后/.test(message)) return false;
  const said = normalizeTriggerKey(message), trigger = normalizeTriggerKey(saved.trigger);
  const at = said.indexOf(trigger);
  return at >= 0 && (said.slice(0, at) + said.slice(at + trigger.length)).replace(FILLER, "") === "";
}

export function matchSavedOpenEntry(
  entry: { status: string; experience?: unknown; sourceQuote?: string; kind: string },
  message: string,
): SavedOpen | null {
  if (entry.status !== "active" || entry.experience || !entry.sourceQuote || (entry.kind !== "profile" && entry.kind !== "method")) {
    return null;
  }
  const saved = parseSavedOpen(entry.sourceQuote);
  return saved && matchesSavedOpen(message, saved) ? saved : null;
}

export function reconcileSavedOpenQuote(
  currentQuote: string | undefined,
  previousText: string,
  nextText: string,
  maxChars: number,
): string | undefined {
  if (nextText === previousText) return currentQuote;
  if (parseSavedOpen(nextText)) return nextText.length <= maxChars ? nextText : undefined;
  return currentQuote && parseSavedOpen(currentQuote) ? undefined : currentQuote;
}
