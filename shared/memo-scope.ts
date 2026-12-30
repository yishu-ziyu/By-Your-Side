import { bindTitleLimit, companion, type TitleLimit } from "./memo-pages.js";
import { sitePage } from "./site-views.js";
import type { PageContext } from "./protocol.js";

export const MAX_MEMO_ROWS = 20;
export type ReviewScope = { rows?: number; otherTitle: TitleLimit; memoTitle?: true; textRows?:number; priorIndexRows?:number };
type Subject = "memo" | "article" | "form" | "other";

function count(value: string): number | undefined {
  if (/^\d+$/.test(value)) return Number(value);
  const digit = (c: string) => "零一二三四五六七八九".indexOf(c.replace("两","二"));
  if (value.length === 1 && value !== "十") return digit(value);
  const tens = /^([一二三四五六七八九]?)十([一二三四五六七八九]?)$/.exec(value); // WHY: hardcode-ok Only decode a numeric range, never a memo identifier.
  if (!tens) return;
  return (tens[1] ? digit(tens[1]) : 1) * 10 + (tens[2] ? digit(tens[2]) : 0);
}

function sourceTable(text: string, offset: number, outputTable:boolean): boolean {
  const before = text.slice(0,offset).trimEnd(), after = text.slice(offset+2).trimStart();
  // WHY: Columns describe a presentation until a separate source is identified. Only a reading action or input records select a table.
  if (/(?:输出|生成|绘制|制作|整理成|排成|结果用|呈现为)(?:一[张个份])?的?$/u.test(before)) return false; // WHY: hardcode-ok A requested output never starts a new input collection.
  const source = /(?:核对|检查|读取|查看|打开|切到|查|从|现有|已有|第[一二三四五六七八九十\d]+张|标签页的?)$/u; // WHY: hardcode-ok Identify a reference to an existing object.
  const records = /^(?:中|里|内|上)?的?(?:(?:前|第|最近|最新)\s*[一二三四五六七八九十两\d]+\s*(?:条|篇|个)|记录|字段|数据|单元格)/u; // WHY: hardcode-ok Only record ranges can name an input collection.
  if (source.test(before)) return true;
  // WHY: An output table keeps its role when its rows are formatted in a later clause or follow-up.
  return !outputTable && (/(?:这张|那张)$/u.test(before) || records.test(after)); // WHY: hardcode-ok A demonstrative can refer to an existing input only without a prior output.
}

function subject(text: string, outputTable=false): Subject | undefined {
  const objects = /(?<memo>笔记|浮墨|flomo|\bmemos?\b)|(?<form>表单|(?<table>表格)|问卷)|(?<article>文章|专栏)|订单|发票|邮件|消息|评论|搜索结果|另(?:外)?一?(?:个?标签页?|[个项]?任务|页)|another tab/giu; // WHY: hardcode-ok Separate note, article and form instructions before interpreting their scope.
  let found: Subject | undefined;
  for (const m of text.matchAll(objects)) {
    if (m.groups?.table && !sourceTable(text,m.index,outputTable)) continue;
    found = m.groups?.memo ? "memo" : m.groups?.form ? "form" : m.groups?.article ? "article" : "other";
  }
  return found;
}

const ranges = /(?:最近|最新|前)\s*([0-9]+|[一二三四五六七八九十两]+)\s*(?:条|篇|个)/gu; // WHY: hardcode-ok The unit is part of an ordinal, not a row id or a column count.
const boundaries = new Intl.Segmenter("zh",{granularity:"word"});
const textField = /正文|原文|全文|笔记内容|笔记文字/u; // WHY: hardcode-ok A restriction on prose can accompany a request for metadata.
const denyAction = /^(?:勿|不(?!同|超过|足|满|多于|少于|低于)|别|无需|禁止|避免|无须|忽略|跳过|莫|严禁)/u; // WHY: hardcode-ok Negation applies at a word boundary, not within a term like a proofreading object.
// WHY: Remove just the action and object being declined. Other refusals in the same sentence still apply to reading.
const otherLimits = (()=>{
  const refusal = /(?:也|但|请)?(?:不(?:要|必|用|准|得|能|许|允许)?|别|无需|禁止|请勿|勿|无须|严禁)(?:再|直接|自动)?/.source; // WHY: hardcode-ok A negative auxiliary has a specific predicate.
  // WHY: A determiner or an ordinal is part of the object being edited, not a new reading limit.
  const determiner = /(?:(?:任何|任意|所有|这些|那些|这|那|本|该|上述|当前|原有|已有|指定|选中|已选|我提供|我写)的?)?(?:(?:最近|最新|前|第|后)?[一二三四五六七八九十两\d]+[条篇段份]的?)?/.source; // WHY: hardcode-ok Keep verbs and conjunctions outside the noun phrase.
  const body = determiner+/(?:(?:笔记|文章)的?)?(?:正文|原文|全文|笔记内容|笔记文字)(?:内容|文字)?/.source; // WHY: hardcode-ok Text can be the object of an action or the container of a link.
  const location = "(?:"+body+/(?:里面|中|里|内)?的?/.source+")?"; // WHY: hardcode-ok Locate the object within the body in either word order.
  const which = /(?:任何|所有|这些|其中的)?(?:外部|内部)?/.source; // WHY: hardcode-ok A modifier of the navigation target is not itself the object.
  const link = which+/(?:超?链接|网址|网页地址)/.source; // WHY: hardcode-ok A link can be followed separately from reading its parent.
  const media = which+/(?:图片|配图|附件|文件)/.source; // WHY: hardcode-ok A transfer restriction applies to the named attachment.
  const bind = (operation: RegExp, object:string, container="", suffix="")=>{
    const action=operation.source, target=container+object;
    const predicate="(?:"+action+target+"|(?:把|将)"+target+action+")"+suffix; // WHY: hardcode-ok A named object can precede or follow its verb.
    return {first:"(?:"+target+refusal+action+suffix+"|"+container+refusal+predicate+")", predicate};
  };
  const actions=[
    bind(/(?:打开|访问|点击|点开|跳转到|跟随)/,link,location), // WHY: hardcode-ok Opening a link is not opening the note.
    bind(/(?:下载|保存|打开|上传)/,media,location), // WHY: hardcode-ok Match only an explicit media target.
    bind(/(?:翻译|机翻)/,body,"",/(?:[成为到](?:(?![语文或和与及并也读看查阅])\p{Letter}){1,8}[语文])?/u.source), // WHY: hardcode-ok Stop at the first language suffix. Never absorb a conjunction or reading verb into the language name.
    bind(/(?:修改|更改|编辑|改动?|重写|删除)/,body), // WHY: hardcode-ok A request to leave the text intact still permits proofreading.
  ];
  // WHY: A shared negative governs the entire list. Never discard it while an unrecognised action such as reading the text remains.
  const first=actions.map(a=>a.first).join("|");
  const next=actions.map(a=>a.predicate).join("|");
  const join=/(?:或(?:者)?|和|与|及|以及|、|并且|也)/.source; // WHY: hardcode-ok Conjoined actions may use one negative or repeat it.
  return new RegExp("(?:"+first+")(?:"+join+"(?:"+next+"|"+first+"))*"+/(?:了|吧|即可)?[.?\s]*$/.source,"gu"); // WHY: hardcode-ok Require the end of the clause.
})();

function restrictsProse(clause:string):boolean {
  // WHY: Negating omission requires the text. Neither an additive conjunction nor a double negative is itself a new grant.
  const part = clause.replace(otherLimits,"").replace(/不(?:仅|只|光|但|单)|(?:不要|别|不能|不得|不许|不可|勿|不允许)(?:再)?(?:跳过|忽略|略过|省略)/gu,""); // WHY: hardcode-ok Resolve the negated action before checking the object.
  if (/(?:do not|don['’]t|without|never|avoid|skip)[^.!?\n]{0,36}(?:bod(?:y|ies)|contents?|note text)/iu.test(part)) return true;
  if (!textField.test(clause)) return false;
  for (const word of boundaries.segment(part)) {
    // WHY: Segmenters can group adverbs with a negation. Only 别 needs a word boundary to distinguish nouns from commands.
    const embedded=word.segment.search(/不|勿|无需|禁止|避免|无须|忽略|跳过|严禁/u); // WHY: hardcode-ok A negative verb may start inside a segmented phrase.
    const start=word.index+(denyAction.test(word.segment) ? 0 : Math.max(0,embedded));
    const directive=part.slice(start,start+10);
    if (!denyAction.test(directive)) continue;
    return true;
  }
  return false;
}

const titlesOnly = /(?<!不|不仅)(?:只|仅)(?:需要?|用|要)?(?:看|读取?|阅读|查看|获取|给出|列出|返回)?(?:(?:当前|本|这|该|此|那|另(?:外)?一?)?(?:一?[个篇条张])?(?:网页|页面?|标签页|文章|专栏|笔记|表单)的?){0,3}标题(?!和|及|与|、)|标题(?:就够了|即可|就行|就好)|\b(?:title only|only (?:read |show )?(?:the )?title)\b/iu; // WHY: hardcode-ok Title-only requests exclude page text regardless of the name of another task.
const counts = /(?:图片|链接|加粗|配图|附件).{0,6}(?:数|几|序号)|(?:哪些|几条|几张|几个|多少|有没有).{0,12}(?:链接|图片|加粗|配图|附件)/u; // WHY: hardcode-ok A count request is only a hint, never permission to read prose.

function structuralOnly(parts: string[], countIntent = false): boolean {
  if (!countIntent && !parts.some(part => counts.test(part))) return false;
  // WHY: Infer the index shortcut only for a fully covered operation. Any unrecognised work keeps ordinary reading available.
  const words = /现在|这次|接下来|顺序|从新到旧|从旧到新|结果|用|输出|表格|展示|整理成|日期|时间|作为|放|呈现|给我|返回|只|仅|请|帮我|需要|要|看|查|列出?|统计|计算|汇总|数一数|算|返回|给出|报告?|序号|编号|图片|配图|链接|附件|加粗(?:文字)?|数量?|有没有|哪些|有|几个|几条|几张|多少|张|笔记|已保存|浮墨|flomo|memos?|条目|的|各|分别|每条|逐条|按|里|中|和|及|与|并|改成|改为|改回|换成|还是|那|就|吧|即可|[?]/giu; // WHY: hardcode-ok Only metadata fields and their operators can be verified by the index.
  return parts.every(part => {
    const rest = part.replace(otherLimits,"").replace(ranges,"").replace(/(?:前|第)[一二三四五六七八九十两\d]+(?:行|列)/gu,"").replace(/\s/g,""); // WHY: hardcode-ok Output columns are not additional objects or requests for prose.
    return !rest.replace(words,"") || rest.split("、").every(note=>/^(?:还有)?(?:预算|时间|\d+个标签)[\d元小时个标签]*$/u.test(note)); // WHY: hardcode-ok A separate numeric constraint does not ask for memo prose.
  });
}

function revisedRange(part: string, selected?: number): number | undefined {
  let cursor = 0;
  for (const m of part.matchAll(ranges)) {
    const before = part.slice(cursor,m.index).trim();
    cursor = m.index + m[0].length;
    const suffix = part.slice(cursor).trim();
    const bare = /^(?:那|就|那就)?$/u.test(before) && /^(?:吧|就好|就行|就够了?|即可)?$/u.test(suffix); // WHY: hardcode-ok A standalone range inherits the active list.
    const changed = /(?:改成|改为|换成|换为|更正为|调整到|缩小到|缩到|还是|(?:只|仅)(?:需|要|需要)?(?:看|查|列出?|统计|计算|算|数|汇总|保留)?)$/u.test(before); // WHY: hardcode-ok Explicit count operators can supersede the previous request.
    const additional = /其中|当中|同时|顺便|另外/u.test(before); // WHY: hardcode-ok A parallel subtask can use a subset without shrinking the parent task.
    const subset = /^(?:笔记)?(?:用|按|标出|标记|高亮|突出)/u.test(suffix); // WHY: hardcode-ok Local formatting preserves the parent range.
    if (selected !== undefined && (additional || (!changed && (subset || (!bare && subject(part) !== "memo"))))) continue;
    const n = count(m[1]!);
    if (n && n > 0) selected = Math.min(n,MAX_MEMO_ROWS);
  }
  return selected;
}

function permitsProse(part: string): boolean {
  const read = /^(?:现在|这次|改为|改成|接下来|笔记|这些笔记){0,2}(?:允许你?|同意|可以|请你?|需要)?(?:只|仅)?(?:读取?|看|查看|阅读)(?:(?:(?:这|前|最近|最新)[一二三四五六七八九十两\d]+条)?(?:笔记|文章|表单)的?)?(?:正文|原文|全文|笔记内容|笔记文字)(?:了|吧|并(?:逐条)?(?:总结|提取|概括|整理|校对|纠错|翻译|润色)[^?]*)?$/u; // WHY: hardcode-ok Only direct affirmative instructions may supersede a restriction.
  return read.test(part.replace(/\s/gu,"")) || /^(?:please |now |you (?:may|can) )+read (?:the )?(?:memo |note )?(?:body|bodies|text|content)(?: and [^?]*)?\.?$/iu.test(part);
}

// WHY: Quoted field names still identify what the user limited. Quoted instructions are examples and cannot grant a broader read.
function instructionText(turn:string):string {
  const quoted=/“[^”]*”|‘[^’]*’|「[^」]*」|『[^』]*』|"[^"]*"|'[^']*'|\x60[^\x60]*\x60/gu;
  const field=/^(?:(?:笔记|文章|页面|网页|表单|这篇文章|当前页|本页)的?)?(?:标题|正文|全文|原文|内容|文字|序号|日期|时间|图片|链接|配图|加粗|附件|图片数|图片数量|链接数|链接数量|笔记|文章|表单|表格)$/u; // WHY: hardcode-ok A field is a noun without an imperative or row revision.
  return turn.normalize("NFKC").replace(quoted,raw=>{
    const value=raw.slice(1,-1).replace(/\s/gu,"");
    return field.test(value) ? value : "…";
  });
}

const directInstruction = (turn:string) => !/[“”「」『』"`]|如果|假设|假如|示例|例如|比如|\b(?:if|example)\b/iu.test(turn); // WHY: hardcode-ok Examples and hypothetical permission must not broaden access.
type Instruction = { part: string; target?: Subject; ambiguous: boolean; direct: boolean; newTurn: boolean };

// WHY: Resolve subjects once in user-turn order. A conjunction can separate tasks only after a complete clause, never inside a negated verb.
function* instructions(turns: readonly string[], opening?:Subject): Generator<Instruction> {
  let active: Subject | undefined, otherSeen = false, memoSeen = false, outputTable = false;
  for (const [index,turn] of turns.entries()) {
    let newTurn=index>0;
    const direct = directInstruction(turn);
    for (const sentence of turn.split(/[。!;\n]/u)) {
      let local: Subject | undefined;
      for (const fragment of sentence.split(/,|然后|接着|(?<=正文|原文|标题|数量|图片数|笔记内容)(?=再)/u)) { // WHY: hardcode-ok Keep the full negative clause when interpreting a follow-up.
        const part = fragment.trim();
        if (!part || !part.replace(otherLimits,"").trim()) continue;
        if (/^(?:(?:原话是|网页写着|页面写着|引用|原文是)[:：]?)?…$/u.test(part)) continue; // WHY: hardcode-ok Referencing an instruction does not add another operation to a count.
        const explicit = subject(part,outputTable);
        const implied = !explicit && counts.test(part) && /最近|最新/u.test(part) ? "memo" : undefined; // WHY: hardcode-ok An unnamed recent note count can start a separate task.
        // WHY: An unqualified opening title belongs to the confirmed current page when another task names its own separate page.
        const openingTitle = !active && index===0 && titlesOnly.test(part.replace(/\s/gu,"")) ? opening : undefined;
        local = explicit ?? implied ?? local ?? openingTitle;
        const previous=active;
        active = local ?? active;
        if (part.includes("表格")) outputTable=explicit!=="form"; // WHY: hardcode-ok A table can remain an output through several clauses about the same input.
        else if (active!==previous && !(previous===undefined && active==="memo")) outputTable=false;
        memoSeen ||= active === "memo";
        otherSeen ||= !!active && active !== "memo";
        const ambiguous = (!local || /^(?:它|其中一|那个|有一个)/u.test(part)) && memoSeen && otherSeen; // WHY: hardcode-ok An unclear reference cannot release either page.
        yield {part,target:active,ambiguous,direct,newTurn};
        newTurn=false;
      }
    }
  }
}

type Origin = Pick<PageContext, "tabId" | "url">;

// WHY: Do not turn the order of a tab listing into an implied permission. A lone title request keeps the other tabs restricted.
function openingSubject(turns: readonly string[], pages:readonly PageContext[], origin?:Origin): Subject | undefined {
  if (!origin || !titlesOnly.test(turns[0]?.replace(/\s/gu,"") ?? "")) return;
  const page=pages.find(p=>p.tabId===origin.tabId && p.url===origin.url);
  if (!page) return;
  const here=sitePage(page.url)==="memos" ? "memo" : companion(page);
  if (!here) return;
  return turns.some(turn=>{
    if (!directInstruction(turn)) return false;
    const named=subject(turn);
    return named && named!=="other" && named!==here;
  }) ? here : undefined;
}

// WHY: Only an explicit exclusion of the remainder leaves an already bounded selection unchanged.
function excludesRemaining(part:string):boolean {
  const text=part.replace(/\s/gu,"");
  return /^(?:请)?(?:不要|不能|禁止|别|勿|无需)(?:再)?(?:读|读取|看|查看|阅读|打开)(?:其他|其它|其余|剩下)的?笔记(?:的?(?:正文|原文|内容))?$/u.test(text) || // WHY: hardcode-ok The refusal applies only to other notes.
    /^(?:其他|其它|其余|剩下)的?笔记(?:的?(?:正文|原文|内容))?(?:一律|都|也)?(?:不要|不能|禁止|别|勿|无需)(?:再)?(?:读|读取|看|查看|阅读|打开)(?:正文|原文|内容)?$/u.test(text); // WHY: hardcode-ok The excluded notes may be the grammatical subject.
}

function replacesWithCount(part:string, newTurn:boolean): boolean {
  const revision = /改(?:为|成|回)(?:只|仅)/u.test(part); // WHY: hardcode-ok An explicit replacement may follow another clause in the same turn.
  const action=/^(?:请|现在|这次|接下来|那就|改成|改为|改回|笔记)*(?:只|仅)(统计|计算|数|算|看|查|列出?)/u.exec(part)?.[1]; // WHY: hardcode-ok A direct counting request replaces earlier work. A narrower view must also specify a metadata field.
  return (newTurn || revision) && !!action && (counts.test(part) || /^(统计|计算|数|算)$/u.test(action)); // WHY: hardcode-ok A count can refer back to an already selected field.
}

function asksAboutReading(part:string):boolean {
  return /(?:允许|可以|能否|能不能|可否|只读|只看).*(?:吗|么|\?)/u.test(part); // WHY: hardcode-ok An access question must not narrow a previously requested count.
}

// WHY: "Read only the first two bodies" may add proofreading to a count of three. Never infer permission to fetch a third body.
function addsProse(part:string,previous:string[],access:string|undefined):boolean {
  return (access==="index" || (!access && structuralOnly(previous))) && previous.some(value=>counts.test(value))
    && permitsProse(part) && !/改成|改为|改回|换成|换为/u.test(part); // WHY: hardcode-ok A replacement discards the old count.
}

function resolve(input: string | readonly string[], pages: readonly PageContext[], origin?:Origin) {
  const turns = (typeof input === "string" ? input.split("\n") : input).map(instructionText);
  const requested = new Set<Subject>(), titles = new Set<Subject>();
  const memo: string[] = [];
  let onlyCounts=false, unnamedTitle=false, priorIndexRows:number|undefined;
  let access: "index" | "title" | "prose" | undefined, range: number | undefined;
  for (const {part,target,ambiguous,direct,newTurn} of instructions(turns,openingSubject(turns,pages,origin))) {
    const peer = target && target !== "memo" ? target : undefined;
    if (peer) requested.add(peer);
    else {
      if (range && excludesRemaining(part)) continue;
      if (memo.length && (!directInstruction(part) || asksAboutReading(part)) && !restrictsProse(part)) continue;
      if (newTurn) priorIndexRows = direct && !ambiguous && addsProse(part,memo,access) ? range : undefined;
      if (direct && !ambiguous && replacesWithCount(part,newTurn)) {
        memo.length=0;
        onlyCounts=true;
        // WHY: Changing a title task to a count permits the index only. A separate direct grant is required for prose.
        if (access==="title") access="index";
        if (access==="prose") access=undefined;
      }
      if (directInstruction(part)) range = revisedRange(part.replace(otherLimits,""),range);
      memo.push(part);
    }
    const title = titlesOnly.test(part) || titlesOnly.test(part.replace(/\s/gu,""));
    if (title || restrictsProse(part)) {
      if (!peer || ambiguous) {
        if (title && !ambiguous) access = "title";
        else if (access !== "title") access = "index";
      }
      // WHY: A bare refusal on a regular page also applies to that page, even if no site or article was named.
      if (!target && (title || (origin && sitePage(origin.url)!=="memos"))) unnamedTitle=true;
      if (ambiguous) titles.add("other");
      else if (peer) titles.add(peer);
    } else if (direct && !ambiguous && permitsProse(part)) {
      if (peer || !target) unnamedTitle=false;
      if (peer) titles.delete(peer);
      else access = "prose";
    }
  }
  const limited = access === "index" || (!access && structuralOnly(memo,onlyCounts));
  const policy: ReviewScope = {rows:limited ? range ?? 5 : undefined, otherTitle:unnamedTitle || bindTitleLimit(titles,requested,pages)};
  if (access === "title") policy.memoTitle = true;
  return {range,policy,priorIndexRows};
}

// WHY: A normal text task may still have a row boundary. Keep it independent from the permission to see bodies.
export function automaticReadScope(input:string | readonly string[], pages:readonly PageContext[]=[],origin?:Origin):ReviewScope {
  const {policy,range,priorIndexRows}=resolve(input,pages,origin);
  if (!range || policy.rows || policy.memoTitle) return policy;
  if (priorIndexRows && priorIndexRows>range) policy.priorIndexRows=priorIndexRows;
  return {...policy,textRows:range};
}

export const memoRange = (text: string) => resolve(text,[]).range;
export const memoReviewScope = (input: string | readonly string[], pages: readonly PageContext[] = []) => resolve(input,pages).policy;
export const memoReviewRows = (text: string) => memoReviewScope(text).rows;
