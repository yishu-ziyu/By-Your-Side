import { tableIntent } from "./table-intent.js";
import { tenth, type Film, type Market, type Scope, type Source } from "../../shared/draft-scope.js";

export type Field = "target" | "span" | "cash" | "size" | "metro" | "period" | "metric" | "form";
export type Mark = { field: Field; from: number; to: number };
export type Reading = { scope: Scope; marks: Mark[] };
const numbers = "零一二三四五六七八九十";
function count(s: string) {
  if (s === "两") return 2;
  if (s.startsWith("十")) return 10 + Math.max(0, numbers.indexOf(s.slice(1)));
  return numbers.includes(s) ? numbers.indexOf(s) : Number(s.replaceAll(",", ""));
}

function reader(text: string) {
  const marks: Mark[] = [];
  const find = (field: Field, pattern: RegExp) => {
    const m = pattern.exec(text);
    if (m && m[0]) marks.push({ field, from: m.index, to: m.index + m[0].length });
    return m;
  };
  return { marks, find };
}
type Find = ReturnType<typeof reader>["find"];

function clip(s: Film, find: Find): Scope | null {
  // WHY: 对象词只标示可调整的片段，不决定是否执行，也不改动没选过的草稿。
  const target = find(
    "target",
    /(?:这条|这段|这个|整段|整个|这篇|这份|原帖的|这则|全段)?(原帖正文|帖文|帖子正文|帖子文字|正文|原文|原帖|推文|配文|文案|当前画面|这一帧|画面|截图|视频|演示|录像|影片|短片|录屏|片段|动效|video|clip)/i, // WHY: hardcode-ok 识别媒体名词，供预览标注。
  );
  const part = find("span", /(?:的)?(?:第\s*)?(\d+(?:\.\d+)?)\s*秒?\s*[~—–\-～到至]\s*(?:第\s*)?(\d+(?:\.\d+)?)\s*(?:秒|s)/i); // WHY: hardcode-ok 数字之间的范围连接符，允许中英文写法。
  const single = part ? null : find("span", /(?:的)?(前|后|第|最后|开头|末尾)\s*(\d+(?:\.\d+)?)\s*(?:秒|s)/i); // WHY: hardcode-ok 解析时段单位。
  if (!target && !part && !single) return null;
  const word = target?.[1] ?? "";
  const article = /文|帖/.test(word);
  if (article && !s.article) return null;
  const still = /画|帧|截图/.test(word) || single?.[1] === "第"; // WHY: hardcode-ok 识别画面与片段的时间表达。
  let start = 0,
    end = s.duration;
  if (part) {
    start = Number(part[1]);
    end = Number(part[2]);
  }
  if (single && still) start = Number(single[2]);
  else if (single && /后|末/.test(single[1]!)) start = Math.max(0, end - Number(single[2]));
  else if (single) end = Math.min(Number(single[2]), end);
  if (still && !single) start = tenth(s.position);
  if (start >= s.duration || end > s.duration || start < 0 || (!still && end <= start)) return null;
  return { kind: "video", target: article ? "article" : still ? "still" : "film", start: tenth(start), end: tenth(still ? start : end) };
}

function homes(s: Market, find: Find, text: string): Scope | null {
  const money = find(
    "cash",
    /(?:月租|租金|预算|房租|价格)?\s*(?:最多|低于|不超过|控制在|上限|≤|小于|不到)?\s*([1-9]\d{2,5}|\d{1,2},\d{3}|\d+(?:\.\d+)?[kK千])\s*(?:元|块)?(?:以内|以下)?|(?:再|更)?(?:便宜|实惠|省钱)(?:一?点|一些|些)?/, // WHY: hardcode-ok 本地只解析租金上限和金额单位，不推断交易。
  );
  const size = find("size", /(?:至少|不小于|面积|≥|大于)?\s*(\d+(?:\.\d+)?)\s*(?:平方米|平米|平|㎡|m²)(?:以上|起)?/); // WHY: hardcode-ok 面积单位和区间边界。
  const rail = find("metro", /(?:离|靠近|距离|靠|近|邻近|不限|不靠近|不用近|不要求近)?地铁(?:站)?(?:近一些|近一点|近些|近点|近|口)?/); // WHY: hardcode-ok 网页的交通标签。
  if (!money && !size && !rail) return null; // WHY: hardcode-ok 房源页可见类目。
  if (money && !size && !rail && /^\s*\d+\s*$/.test(money[0]) && !/租|房|预算/.test(text)) return null; // WHY: hardcode-ok 单独的年份、编号等不能当作租金。
  const amount = money?.[1];
  const prices = s.items.map((r) => r.price).sort((a, b) => a - b);
  const fallback = prices[Math.floor((prices.length - 1) / 3)] ?? 0;
  const budget = amount
    ? /[Kk千]$/.test(amount)
      ? Number(amount.slice(0, -1)) * 1000
      : count(amount)
    : money
      ? Math.ceil(fallback / 500) * 500
      : Math.max(...prices);
  return { kind: "homes", budget, area: Number(size?.[1] ?? 0), metro: Boolean(rail && !/不/.test(rail[0])) };
}
export function readDraft(text: string, source: Source): Reading | null {
  if (!text.trim() || text.length > 2000) return null;
  if (source.kind === "table") return tableIntent(text, source);
  const { marks, find } = reader(text);
  const scope = source.kind === "video" ? clip(source, find) : homes(source, find, text);
  if (!scope) return null;
  const sorted = marks.sort((a, b) => a.from - b.from).filter((m, i, list) => !i || m.from >= list[i - 1]!.to);
  return { scope, marks: sorted };
}
export function rewrite(text: string, marks: Mark[], changes: Partial<Record<Field, string>>) {
  const missed = new Map(Object.entries(changes));
  if (changes.target && !marks.some((m) => m.field === "target") && marks.some((m) => m.field === "span")) {
    missed.set("span", changes.target + (changes.span ?? ""));
    missed.delete("target");
  }
  let next = text;
  for (const m of [...marks].reverse()) {
    const value = missed.get(m.field);
    if (value === undefined) continue;
    const leading = /^\s*/.exec(text.slice(m.from, m.to))![0];
    if (!value && m.from > 0 && text[m.from - 1] === "，") {
      next = next.slice(0, m.from - 1) + next.slice(m.to);
      missed.delete(m.field);
      continue;
    }
    next = next.slice(0, m.from) + leading + value + next.slice(m.to);
    missed.delete(m.field);
  }
  for (const [field, value] of missed) {
    if (!value) continue;
    if (field === "span" && changes.target) {
      const i = next.indexOf(changes.target) + changes.target.length;
      if (i >= changes.target.length) {
        next = next.slice(0, i) + value + next.slice(i);
        continue;
      }
    }
    const ending = next.match(/[。.!！?？]\s*$/)?.[0] ?? "";
    const base = next.slice(0, next.length - ending.length).trimEnd();
    const change = field === "form" ? "用" + value + "展示" : value;
    next = base + (!base || /[，。\s]$/.test(base) ? "" : "，") + change + ending;
  }
  return next;
}

export function bestSource(sources: Source[], text: string) {
  let best = -1,
    bestScore = -1;
  for (const [i, s] of sources.entries()) {
    const r = readDraft(text, s);
    if (!r) continue;
    const score = r.marks.reduce((v, m) => v + (m.field === "metric" || m.field === "target" ? 100 : 1) + m.to - m.from, 0);
    if (score > bestScore) {
      best = i;
      bestScore = score;
    }
  }
  return best;
}
