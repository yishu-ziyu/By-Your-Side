// WHY: 出处标记放在哪、指哪一句、上面的字算不算出处名，只在这里判断。正文引用、来源链接、核对用的句子和复制朗读都用这一套，才不会一处当正文、另一处当标签。
const CLOSERS = /[”’」』）)\]】"'*_~]+$/;
const ABBREVIATION = /(?:^|[^A-Za-z])(?:e\.g|i\.e|etc|vs|cf|Mr|Mrs|Ms|Dr|Prof|Sen|Rep|Gov|Gen|Col|Lt|Sgt|Rev|Mt|No|Fig|approx|ca|St|Inc|Ltd|Co|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec|ft|lb|oz|(?:[A-Za-z]\.)+[A-Za-z]|[A-Z])\.$/;
const LINE_PREFIX = /^[ \t]*(?:(?:[-+*>]|#{1,6}|\d{1,9}[.)])[ \t]+)*/;
const LIST_NUMBER = /(?:^|\n)[ \t>]*\d{1,9}\.$/;
const OPENED: Record<string, string> = { "“": "”", "「": "」", "『": "』" };

export const WRAPPERS: Record<string, string> = { "（": "）", "(": ")", "【": "】", "[": "]" };
export const CITE_GAP = /^[ \t]*[、，,;；]?[ \t]*$/;

export function endsAt(text: string, at: number): boolean {
  const ch = text[at]!;
  if ("。！？!?".includes(ch)) return true;
  if (ch !== "." || !/\S/.test(text[at - 1] ?? "") || !/^(?:$|[\s”’」』）)\]"'*_~<])/.test(text.slice(at + 1, at + 2))) return false;
  const head = text.slice(Math.max(0, at - 12), at + 1);
  return !ABBREVIATION.test(head) && !LIST_NUMBER.test(head);
}

export function endsSentence(before: string): boolean {
  const text = before.replace(CLOSERS, "");
  return !!text && endsAt(text, text.length - 1);
}

// WHY: 只有同一行里紧跟陈述句、后面这一行再没有别的字，才可能是另起的出处名。另起一行的字和问句后面的字常常是值或答案，后面还接着字时它是句子开头。
export function trailsStatement(before: string, after: string): boolean {
  const line = before.slice(before.lastIndexOf("\n") + 1).trimEnd();
  return endsSentence(line) && !/[？?]$/.test(line.replace(CLOSERS, ""))
    && /^[ \t]*[”’」』"'*_~]*[ \t]*(?:$|[\r\n|])/.test(after);
}

// WHY: 换掉的必须确实是出处名。带数目的、出自锚定原句的字是句子要说的值，只看位置会把它删掉。
export function isSourceName(words: string, anchor = ""): boolean {
  const key = (text: string) => text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  const name = key(words);
  return !/[\p{N}〇零一二两三四五六七八九十百千万亿]/u.test(words) && (!name || !key(anchor).includes(name)); // WHY: hardcode-ok 中文数字是通用的数目写法，不是网站名或用户原句
}

const isClosingQuote = (text: string, start: number, end: number): boolean => {
  const ch = text[end];
  if (ch !== '"' && ch !== "'") return false;
  if (/[\p{L}\p{N}]/u.test(text[end + 1] ?? "")) return false;
  const body = text.slice(start, end);
  return ch === '"' ? (body.split('"').length - 1) % 2 === 1 : /(?:^|[^\p{L}\p{N}])'/u.test(body);
};

// WHY: 引号里的句号不断句，否则一句引语会被拆成两半去核对。
function sentences(text: string): string[] {
  const out: string[] = [];
  const open: string[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (ch === "\n") open.length = 0;
    else if (OPENED[ch]) open.push(OPENED[ch]!);
    else if (ch === open.at(-1)) open.pop();
    if (ch !== "\n" && (open.length || !endsAt(text, i))) continue;
    let end = i + 1;
    while (ch !== "\n" && (/[。！？!?”’」』）)\]】]/.test(text[end] ?? "") || isClosingQuote(text, start, end))) end += 1;
    out.push(text.slice(start, end));
    start = end;
    i = end - 1;
  }
  if (start < text.length) out.push(text.slice(start));
  return out;
}

const bare = (sentence: string) => sentence.replace(LINE_PREFIX, "").replace(/\s+/g, " ").trim();

export function sentenceBefore(before: string): string {
  return sentences(before).map(bare).filter((item) => /[\p{L}\p{N}]/u.test(item)).at(-1)?.slice(-220) ?? "";
}

export function sentenceAt(before: string, inside: string, after: string): string {
  const head = before.slice(-90);
  const whole = head + inside + after.slice(0, 90);
  let end = 0;
  for (const sentence of sentences(whole)) {
    end += sentence.length;
    if (end > head.length) return bare(sentence).slice(0, 220);
  }
  return bare(inside).slice(0, 220);
}
