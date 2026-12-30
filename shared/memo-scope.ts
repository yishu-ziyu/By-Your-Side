import { bindTitleLimit, type TitleLimit } from "./memo-pages.js";
import type { PageContext } from "./protocol.js";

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

// WHY: Attach a number to its object before applying corrections. An unqualified revision inherits the last subject, not every prior task.
type Subject = "memo" | "article" | "form" | "other";

function sourceTable(text: string, offset: number): boolean {
  const before = text.slice(0,offset).trimEnd(), after = text.slice(offset+2).trimStart();
  // WHY: Treat a table as a source only with a reading target or rows. A requested output format cannot switch the active page.
  return /(?:核对|检查|读取|查看|打开|切到|查|从|现有|这张|那张|第[一二三四五六七八九十\d]+张|标签页的?)$/u.test(before) || /^(?:中|里|内|上)?的?(?:前|第|最近|最新|记录|字段|数据|行号|列名|单元格)/u.test(after); // WHY: hardcode-ok A format such as 整理成表格 has no input rows of its own.
}

function subject(text: string): Subject | undefined {
  const objects = /(?<memo>笔记|浮墨|flomo|memos?)|(?<form>表单|(?<table>表格)|问卷)|(?<article>文章|专栏)|订单|发票|邮件|消息|评论|搜索结果|另(?:外)?一?(?:个?标签页?|[个项]?任务|页)|another tab/giu; // WHY: hardcode-ok Lists may share ordinal syntax while requiring different evidence.
  let found: Subject | undefined;
  for (const m of text.matchAll(objects)) {
    if (m.groups?.table && !sourceTable(text,m.index)) continue;
    found = m.groups?.memo ? "memo" : m.groups?.form ? "form" : m.groups?.article ? "article" : "other";
  }
  return found;
}

export function memoRange(text: string): number | undefined {
  const ranges = /(?:最近|最新|前)\s*([0-9]+|[一二三四五六七八九十两]+)\s*(?:条|篇|个)/gu; // WHY: hardcode-ok Only read explicit ranges, never incidental numbers or memo identifiers.
  const input = text.normalize("NFKC");
  let current: ReturnType<typeof subject>, selected: number | undefined;
  let cursor = 0;
  for (const range of input.matchAll(ranges)) {
    const before = input.slice(cursor, range.index);
    cursor = range.index + range[0].length;
    const after = input.slice(cursor);
    const following = after.match(/^[^\S\n]*(?:已保存的?|保存的)?[^\S\n]*(笔记|memos?|表单|表格|订单|邮件|消息|评论|文章)/iu); // WHY: hardcode-ok An immediately following noun binds more tightly than the previous clause.
    const clause = before.split(/[。;!?，,\n]/u).at(-1)!.trim();
    const explicit = subject(following?.[1] ?? "") ?? subject(clause);
    if (following) cursor += following[0].length;
    current = explicit ?? subject(before) ?? current;
    // WHY: A range on its own can revise the active list. A range introducing a local instruction only describes that subset.
    const suffix = input.slice(cursor).split(/[。;!?，,\n]/u, 1)[0]!.trim();
    const standalone = /^(?:那|就|那就)?$/u.test(clause) && /^(?:吧|就好|就行|即可)?$/u.test(suffix); // WHY: hardcode-ok Only conversational endings may follow a bare correction.
    const revision = /(?:改成|改为|换成|换为|更正为|调整到|只(?:看|要|查|列)|还是)\s*$/u.test(clause); // WHY: hardcode-ok Explicit changes may also restate constraints.
    const subset = /其中|当中/u.test(clause) || /^(?:用|按|标出|标记|高亮|突出)/u.test(suffix); // WHY: hardcode-ok Formatting a subset does not replace the parent scope.
    if ((current && current !== "memo") || (selected !== undefined && !revision && (subset || (!explicit && !standalone)))) continue;
    const n = count(range[1]!);
    if (n && n > 0) selected = Math.min(n, MAX_MEMO_ROWS);
  }
  return selected;
}

const noProse = /(?:勿|不|别|无需|禁止|避免|不必|无须|忽略|跳过)[^，。！？；\n]{0,18}(?:正文|原文|笔记内容)|(?:正文|原文|笔记内容)[^，。！？；\n]{0,6}(?:勿|不|别|无需)|(?:do not|don't|without|never|avoid|skip)[^.!?\n]{0,28}(?:bod(?:y|ies)|contents?|note text)/iu; // WHY: hardcode-ok A no-prose constraint still applies without a recognized numeric limit.
const counts = /(?:图片|链接|加粗|配图|附件).{0,6}(?:数|几|序号)|(?:哪些|几条|有没有).{0,12}(?:链接|图片|加粗|配图|附件)/u; // WHY: hardcode-ok Checking whether a field exists doesn't require the text it contains.
const prose = /正文|原文|内容|摘要|标题|总结|概括|复述|引用|摘录|主题|要点|[写说]了什么|链接地址|网址|全文|原句|summari[sz]e|\b(?:body|contents?|summary|quotes?|urls?)\b/iu; // WHY: hardcode-ok Retain ordinary verification when structural and textual outputs are both requested.

// WHY: Granting access after a prohibition needs an affirmative request associated with the notes. A reference or hypothetical must not lift it.
function permitsProse(part: string): boolean {
  const read = /^(?:现在|这次|改为|改成|接下来|笔记|这些笔记){0,2}(?:允许你?|同意|可以|请你?|需要)?(?:读取?|看|查看|阅读)(?:(?:这[一二三四五六七八九十两\d]+条)?(?:笔记|文章|表单)的?)?(?:正文|原文|笔记内容)(?:了|吧|并(?:逐条)?(?:总结|提取|概括|整理)[^?]*)?$/u; // WHY: hardcode-ok Direct requests may explicitly reinstate prose after a count-only turn.
  return read.test(part.replace(/\s/gu, "")) || /^(?:please |now |you (?:may|can) )+read (?:the )?(?:memo |note )?(?:body|bodies|text|content)(?: and [^?]*)?\.?$/iu.test(part);
}

interface ReviewScope { rows?: number; otherTitle: TitleLimit }

export function memoReviewScope(input: string | readonly string[], pages: readonly PageContext[] = []): ReviewScope {
  const turns = typeof input === "string" ? input.split("\n") : input;
  const text = turns.join("\n");
  const rows = memoRange(text);
  let active: ReturnType<typeof subject>, access: "index" | "prose" | undefined;
  const requested = new Set<Subject>(), titles = new Set<Subject>();
  let otherSeen = false, memoSeen = false;
  const memo: string[] = [];
  for (const turn of turns) {
    const direct = !/[“”「」『』"`]|如果|假设|假如|示例|例如|比如|\b(?:if|example)\b/iu.test(turn); // WHY: hardcode-ok Quoted and conditional permission is not a change to the current task.
    for (const sentence of turn.normalize("NFKC").split(/[。!;\n]/u)) {
      let local: ReturnType<typeof subject>;
      for (const fragment of sentence.split(/,|然后|接着|(?<!不)再(?=核对|查|看|读|总结)/u)) { // WHY: hardcode-ok Consecutive requests may have no punctuation between objects.
        const part = fragment.trim();
        if (!part) continue;
        local = subject(part) ?? local;
        active = local ?? active;
        memoSeen ||= active === "memo";
        const peer = active && active !== "memo" ? active : undefined;
        if (peer) { requested.add(peer); otherSeen = true; }
        else memo.push(part);
        const ban = noProse.test(part) || /只(?:看|读|要)标题/u.test(part); // WHY: hardcode-ok A title-only request excludes the body.
        if (ban) {
          // WHY: A local subject owns the restriction. An ambiguous reference across two tasks must not release either body.
          const unclear = (!local || /^(?:它|其中一|那个|有一个)/u.test(part)) && memoSeen && otherSeen; // WHY: hardcode-ok A pronoun alone may refer to either page.
          if (!local || local === "memo" || unclear) access = "index";
          if (unclear) titles.add("other");
          else if (local && local !== "memo") titles.add(local);
        } else if (direct && (local || !otherSeen || !memoSeen) && permitsProse(part)) {
          if (peer) titles.delete(peer);
          else access = "prose";
        }
      }
    }
  }
  const request = memo.join("\n");
  const limited = access === "index" || (!access && rows && counts.test(request) && !prose.test(request));
  return { rows: limited ? rows ?? 5 : undefined, otherTitle: memoSeen && bindTitleLimit(titles,requested,pages) };
}

export function memoReviewRows(text: string): number | undefined {
  return memoReviewScope(text).rows;
}
