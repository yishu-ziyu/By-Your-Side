// WHY: The amount of metadata available and permission to inspect prose are independent.
export const MAX_MEMO_ROWS = 20;

function count(value: string): number | undefined {
  if (/^\d+$/.test(value)) return Number(value);
  const digit = (c: string) => "零一二三四五六七八九".indexOf(c.replace("两","二"));
  if (value.length === 1 && value !== "十") return digit(value);
  const tens = /^([一二三四五六七八九]?)十([一二三四五六七八九]?)$/.exec(value); // WHY: hardcode-ok Only decode a numeric range, never a memo identifier.
  if (!tens) return;
  return (tens[1] ? digit(tens[1]) : 1) * 10 + (tens[2] ? digit(tens[2]) : 0);
}

export function memoRange(text: string): number | undefined {
  const ranges = /(?:最近|最新|前)\s*([0-9]+|[一二三四五六七八九十两]+)\s*(?:条|篇|个)/gu; // WHY: hardcode-ok Only read explicit ranges, never incidental numbers or memo identifiers.
  const match = [...text.normalize("NFKC").matchAll(ranges)].at(-1);
  if (!match) return;
  const n = count(match[1]!);
  return n && n > 0 ? Math.min(n, MAX_MEMO_ROWS) : undefined;
}

export function memoReviewRows(text: string): number | undefined {
  const rows = memoRange(text);
  const clause = /(?:勿|不|别|无需|禁止|避免|不必|无须)[^，。！？；\n]{0,18}(?:正文|原文|笔记内容)|(?:正文|原文|笔记内容)[^，。！？；\n]{0,6}(?:勿|不|别|无需)|(?:do not|don't|without|never|avoid|skip)[^.!?\n]{0,28}(?:bod(?:y|ies)|contents?|note text)/iu; // WHY: hardcode-ok A no-prose constraint still applies without a recognized numeric limit.
  const counts = /(?:图片|链接|加粗|配图|附件).{0,6}(?:数|几|序号)|(?:哪些|几条|有没有).{0,12}(?:链接|图片|加粗|配图|附件)/u; // WHY: hardcode-ok Checking whether a field exists doesn't require the text it contains.
  return clause.test(text) || (rows && counts.test(text)) ? rows ?? 5 : undefined;
}
