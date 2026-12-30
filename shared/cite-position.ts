// WHY: 出处标记放在哪、指哪一句，只按位置判断，不看模型写的字。正文引用、来源链接、核对用的句子和复制朗读都用这一套，才不会一处当正文、另一处当标签。
const CLOSERS = /[”’」』）)\]】"'*_~]+$/;
const ABBREVIATION = /(?:^|[^A-Za-z])(?:e\.g|i\.e|etc|vs|cf|Mr|Mrs|Ms|Dr|Prof|No|Fig|approx|St|Inc|Ltd|Co|(?:[A-Za-z]\.)+[A-Za-z]|[A-Z])\.$/;
const LINE_PREFIX = /^[ \t]*(?:(?:[-+*>]|#{1,6}|\d{1,9}[.)])[ \t]+)*/;
const LIST_NUMBER = /(?:^|\n)[ \t>]*\d{1,9}\.$/;
const OPENED: Record<string, string> = { "“": "”", "「": "」", "『": "』" };

export const WRAPPERS: Record<string, string> = { "（": "）", "(": ")", "【": "】", "[": "]" };
export const CITE_GAP = /^[ \t]*[、，,;；]?[ \t]*$/;

function endsAt(text: string, at: number): boolean {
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

// WHY: 只有跟在句末标点后、后面这一行再没有别的字，才算另起的出处。后面还接着字（含它自己的句号）时它可能是句子开头的值，宁可照原样留着。
export function trailsSentence(before: string, after: string): boolean {
  return endsSentence(before.replace(/[ \t]*(?:\r?\n)?[ \t]*$/, ""))
    && /^[ \t]*[”’」』"'*_~]*[ \t]*(?:$|[\r\n|])/.test(after);
}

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
    while (ch !== "\n" && /[。！？!?”’」』）)\]]/.test(text[end] ?? "")) end += 1;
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
