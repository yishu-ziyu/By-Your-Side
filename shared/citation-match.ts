const NUMBER_RE = /[+−-]?\d[\d,]*(?:\.\d+)?(?:%|％|M|B|K|万|亿|元|美元|USD|CNY|RMB)?/g; // WHY: hardcode-ok 数字后的数量级和货币单位是通用写法，用来完整截出数字
const BEFORE_FORBIDDEN = /[A-Za-z0-9_.:/@#]/;
const AFTER_FORBIDDEN = /[A-Za-z0-9_.:/]/;
const STRONG_MARKER = /[.%,％MBK万亿元]|USD|CNY|RMB/; // WHY: hardcode-ok 带数量级或货币单位的数字才足够独特，可用于核对
const WORD_CHAR = /[A-Za-z0-9]/;

const EN_MONTH = "(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t|tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)";
const EN_MONTH_BEFORE = new RegExp(`${EN_MONTH}\\.?\\s+$`, "i");
const EN_MONTH_AFTER = new RegExp(`^\\s+${EN_MONTH}\\b`, "i");
const ZH_DATE_AFTER = /^\s*[年月日号]/; // WHY: hardcode-ok 年月日是日期单位，用来把日期排除在数字核对之外
const ZH_DATE_BEFORE = /[年月]\s*$/; // WHY: hardcode-ok 年月日是日期单位，用来把日期排除在数字核对之外
const ZH_ORDINAL_BEFORE = /第\s*$/;
const ZH_ORDINAL_AFTER = /^\s*(?:稿|章|节|条|步|页|期|版|名|位|个|项|处|次|天|小时|分钟|秒|分多钟|届)/; // WHY: hardcode-ok 量词和时长单位表示序数或计数，不是要核对的数据
const ISO_DATE_BEFORE = /\d{4}[/-](?:\d{1,2}[/-])?$/;
const ISO_DATE_AFTER = /^[/-]\d{1,2}(?:[/-]\d{1,2})?(?!\d)/;
const LIST_HEAD_BEFORE = /(?:^|\n)\s*$/;
const LIST_HEAD_AFTER = /^\s*[.、)）]/;

const EN_STOPWORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "have", "will", "are", "was", "were",
  "not", "but", "can", "all", "its", "our", "you", "your", "his", "her", "they", "their",
  "about", "into", "more", "than", "also", "been", "has", "had", "still", "just", "very",
  "some", "when", "what", "how", "who", "why", "where", "which", "only", "most", "over",
]);

const ZH_STOP_CHARS = new Set([
  ..."的一是在不了有人这中大为上个国我以要他时来用们生到作地于出就分对成会可主发年动同工也能下过子说产种面而方后多定行学法所民得经十三之进着等部度家电力里如水化高自二理起小物现实加量都两体制机当使点从业本去把性好应开它合还因由其些然前外天政四日那社义事平形相全表间样与关各重新线内数正心反你明看原又么利比或但质气第向道命此变条只没结解问意建月公无系军很情者最立代想已通并提直题党程展五果料象员革位入常文总次品式活设及管特件长求老头基资边流路级少图山统接知较将组见计别她手角期根论运农指几九区强放决西被干做必战先回则任取据处队南给色光门即保治北造百规热领七海口东导器压志世金增争济阶油思术极交受联什认六共权收证改清己美再采转更单风切打白教速花带安场身车例真务具万每目至达走积示议声报斗完类八离华名确才科张信马节话米整空元况今集温传土许步群广石记需段研界拉林律叫且究观越织装影算低持音众书布复容儿须际商非验连断深难近矿千周委素技备半办青省列习响约支般史感劳便团往酸历市克何除消构府称太准精值号率族维划选标写存候毛亲快效斯院查江型眼王按格养易置派层片始却专状育厂京识适属圆包火住调满县局照参红细引听该铁价严",
]);

const ZH_FUNCTION_CHARS = new Set([..."的了是在有和与及就都也很把被将到说这那他她它我你为对中上下里个些会要可能让用从其并但而或则仍只已再还又最更很太已曾向往于自把被给跟同向"]);

export interface NumberSpan {
  raw: string;
  comparable: string;
  start: number;
  end: number;
  strong: boolean;
}

export interface GroundedNumberCandidate {
  value: string;
  comparable: string;
  start: number;
  end: number;
  context: string[];
  strong: boolean;
}

export function normalizeComparableNumber(text: string): string {
  return text.replace(/\s+/g, " ").trim().replace(/[,，]/g, "").replace(/％/g, "%").replace(/−/g, "-").replace(/^\+/, "");
}

export function isStrongNumber(raw: string): boolean {
  if (STRONG_MARKER.test(raw)) return true;
  const digits = raw.replace(/[^0-9]/g, "");
  return digits.length >= 4;
}

export function isDateOrOrdinalSpan(text: string, start: number, end: number): boolean {
  const before = text.slice(Math.max(0, start - 20), start);
  const after = text.slice(end, Math.min(text.length, end + 20));
  const raw = text.slice(start, end);
  if (ZH_DATE_AFTER.test(after) || ZH_DATE_BEFORE.test(before)) return true;
  if (EN_MONTH_BEFORE.test(before) || EN_MONTH_AFTER.test(after)) return true;
  if (ISO_DATE_BEFORE.test(before) || ISO_DATE_AFTER.test(after)) return true;
  if (ZH_ORDINAL_BEFORE.test(before) || ZH_ORDINAL_AFTER.test(after)) return true;
  if (LIST_HEAD_BEFORE.test(before) && LIST_HEAD_AFTER.test(after)) return true;
  if (/^[-−]\d{1,2}$/.test(raw) && /\d{2,4}$/.test(before)) return true;
  return false;
}

export function extractStrictNumberSpans(text: string, options: { skipDates?: boolean } = {}): NumberSpan[] {
  const out: NumberSpan[] = [];
  for (const match of text.matchAll(NUMBER_RE)) {
    const raw = match[0];
    const start = match.index;
    const end = start + raw.length;
    const prev = start > 0 ? text[start - 1]! : "";
    const next = end < text.length ? text[end]! : "";
    if (prev && BEFORE_FORBIDDEN.test(prev)) continue;
    if (next && AFTER_FORBIDDEN.test(next)) continue;
    if (raw.startsWith("-") && prev && /\d/.test(prev)) continue;
    if (options.skipDates && isDateOrOrdinalSpan(text, start, end)) continue;
    const comparable = normalizeComparableNumber(raw);
    if (!comparable) continue;
    out.push({ raw, comparable, start, end, strong: isStrongNumber(raw) });
  }
  return out;
}

export function extractContextTokens(text: string): string[] {
  const tokens: string[] = [];
  const seen = new Set<string>();
  const push = (token: string) => {
    if (token.length < 2 || token.length > 40 || seen.has(token)) return;
    seen.add(token);
    tokens.push(token);
  };

  for (const match of text.toLowerCase().matchAll(/[a-z][a-z0-9_-]{1,39}/g)) {
    const word = match[0];
    if (!EN_STOPWORDS.has(word)) push(word);
  }

  for (const match of text.matchAll(/[\u4e00-\u9fff]{2,}/g)) {
    const run = match[0];
    for (let i = 0; i < run.length - 1; i += 1) {
      const a = run[i]!;
      const b = run[i + 1]!;
      if (ZH_FUNCTION_CHARS.has(a) && ZH_FUNCTION_CHARS.has(b)) continue;
      if (ZH_FUNCTION_CHARS.has(a) || ZH_FUNCTION_CHARS.has(b)) {
        if (run.length <= 2) continue;
        if (ZH_STOP_CHARS.has(a) && ZH_STOP_CHARS.has(b)) continue;
      }
      push(a + b);
      if (tokens.length >= 24) break;
    }
  }

  return tokens.slice(0, 16);
}

export function hasContextOverlap(queryContext: readonly string[], candidateText: string): boolean {
  if (!queryContext.length || !candidateText) return false;
  const candidateTokens = new Set(extractContextTokens(candidateText));
  const lower = candidateText.toLowerCase();
  for (const token of queryContext) {
    if (candidateTokens.has(token)) return true;
    if (/^[\u4e00-\u9fff]{2,}$/.test(token) && candidateText.includes(token)) return true;
    if (/^[a-z0-9_-]{3,}$/.test(token) && new RegExp(`(?<![a-z0-9_])${token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![a-z0-9_])`).test(lower)) return true;
  }
  return false;
}

function localSentenceWindow(text: string, start: number, end: number): string {
  const beforeBound = Math.max(0, start - 48);
  const afterBound = Math.min(text.length, end + 48);
  const left = text.slice(beforeBound, start);
  const right = text.slice(end, afterBound);
  const leftCut = Math.max(left.lastIndexOf("\n"), left.lastIndexOf("。"), left.lastIndexOf("！"), left.lastIndexOf("？"), left.lastIndexOf(";"), left.lastIndexOf("；"));
  const rightCutMatch = /[\n。！？;；]/.exec(right);
  const cleanLeft = leftCut >= 0 ? left.slice(leftCut + 1) : left;
  const cleanRight = rightCutMatch ? right.slice(0, rightCutMatch.index) : right;
  return `${cleanLeft} ${cleanRight}`.trim();
}

export function extractGroundedNumberCandidates(text: string): GroundedNumberCandidate[] {
  const spans = extractStrictNumberSpans(text, { skipDates: true }).filter(span => span.raw.length >= 2);
  const seen = new Set<string>();
  const out: GroundedNumberCandidate[] = [];
  for (const span of spans) {
    if (seen.has(span.raw)) continue;
    seen.add(span.raw);
    const context = extractContextTokens(localSentenceWindow(text, span.start, span.end));
    out.push({ value: span.raw, comparable: span.comparable, start: span.start, end: span.end, context, strong: span.strong });
    if (out.length >= 8) break;
  }
  return out;
}

export function extractClaimQuotes(claim: string): string[] {
  const quotes: string[] = [];
  const seen = new Set<string>();
  for (const match of claim.matchAll(/["“「]([^"”」\n]{4,140})["”」]/g)) {
    const quote = match[1]!.trim();
    const han = quote.match(/\p{Unified_Ideograph}/gu)?.length ?? 0;
    if (quote.length < 10 && han < 5) continue;
    if (seen.has(quote)) continue;
    seen.add(quote);
    quotes.push(quote);
  }
  return quotes.sort((a, b) => b.length - a.length).slice(0, 4);
}

export function isWordBoundarySplit(needle: string, charBefore: string, charAfter: string): boolean {
  if (!needle) return true;
  if (WORD_CHAR.test(needle[0]!) && WORD_CHAR.test(charBefore)) return true;
  if (WORD_CHAR.test(needle[needle.length - 1]!) && WORD_CHAR.test(charAfter)) return true;
  return false;
}

export interface PhraseCandidate {
  start: number;
  extraContextScore: number;
}

export function scorePhraseCandidate(page: string, start: number, needle: string, lead: string, context: string): number {
  let after = 0;
  while (needle.length + after < context.length && page[start + needle.length + after] === context[needle.length + after]) after += 1;
  let back = 0;
  while (back < lead.length && start > back && page[start - 1 - back] === lead[lead.length - 1 - back]) back += 1;
  return after + back;
}

export function selectDisambiguatedPhrase(
  candidates: readonly PhraseCandidate[],
  needleLength: number,
  hasProvidedContext: boolean,
): number | null {
  if (!candidates.length) return null;
  if (candidates.length === 1) {
    const only = candidates[0]!;
    if (hasProvidedContext && needleLength < 10 && only.extraContextScore < 2) return null;
    return only.start;
  }
  if (!hasProvidedContext) return null;
  const sorted = [...candidates].sort((a, b) => b.extraContextScore - a.extraContextScore);
  const top = sorted[0]!;
  const second = sorted[1]!;
  if (top.extraContextScore < 3 || top.extraContextScore === second.extraContextScore) return null;
  return top.start;
}

export function canonicalPageKey(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}${parsed.search}${/^#[/!]/.test(parsed.hash) ? parsed.hash : ""}`;
  } catch {
    return null;
  }
}

export function isSinglePageCitationScope(
  contextUrl: string,
  deliveredUrls: readonly string[],
  linkUrls: readonly string[],
): boolean {
  const baseKey = canonicalPageKey(contextUrl);
  if (!baseKey) return false;
  for (const url of deliveredUrls) {
    const key = canonicalPageKey(url);
    if (key && key !== baseKey) return false;
  }
  for (const url of linkUrls) {
    const key = canonicalPageKey(url);
    if (key && key !== baseKey) return false;
  }
  return true;
}
