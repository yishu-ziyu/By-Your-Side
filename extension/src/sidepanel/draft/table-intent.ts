import type { Columns, Plot } from "../../shared/draft-scope.js";
import { calendarKey, monthNumber, rowAxis } from "../../shared/data-grid.js";
import type { Mark } from "./language.js";

const integers = "零一二三四五六七八九十";
function numeral(value: string) {
  if (/^\d+$/.test(value)) return Number(value);
  if (value === "两") return 2;
  if (value.startsWith("十")) return 10 + Math.max(0, integers.indexOf(value[1] ?? ""));
  return integers.indexOf(value);
}

type Pair = [number, number];
export const axisOf = (s: Columns) => s.axis ?? rowAxis(s.rows);
export function recentRows(s: Columns, n: number): Pair | null {
  const size = s.rows.length,
    axis = axisOf(s);
  if (n < 1 || n > size) return null;
  if (axis === "row") return [0, n - 1];
  const keys = s.rows.map((r) => calendarKey(r, axis));
  const desc = keys[0]! > keys.at(-1)!;
  const span: Pair = desc ? [0, n - 1] : [size - n, size - 1];
  const subset = keys.slice(span[0], span[1] + 1);
  if (subset.some((v, i) => i && v - subset[i - 1]! !== (desc ? -1 : 1))) return null;
  return span;
}
export function describeRows(s: Columns, first: number, last: number) {
  const axis = axisOf(s);
  if (axis === "row") return first === 0 ? `前${last + 1}行` : `第${first + 1}至${last + 1}行`;
  const n = last - first + 1,
    recent = recentRows(s, n);
  if ((axis === "year" || calendarKey(s.rows[first]!, axis) >= 12) && recent?.[0] === first && recent[1] === last)
    return `最近${n}${axis === "month" ? "个月" : "年"}`;
  const labels = [s.rows[first]!, s.rows[last]!];
  if (axis === "year") return labels.map((v) => parseInt(v, 10) + "年").join("至");
  const dates = labels.map((v) => monthNumber(v));
  if (dates.some((n) => n === null)) return `第${first + 1}至${last + 1}行`;
  return dates.map((n) => (n! >= 12 ? `${Math.floor(n! / 12)}年${(n! % 12) + 1}月` : `${n! + 1}月`)).join("至");
}

function namedRange(s: Columns, left: string, right: string, axis: "month" | "year"): Pair | null {
  if (axis !== axisOf(s)) return null;
  const find = (label: string) => {
    const n = calendarKey(label, axis);
    const positions = s.rows.flatMap((v, i) => {
      const key = calendarKey(v, axis);
      return (axis === "month" && n < 12 ? key % 12 : key) === n ? [i] : [];
    });
    return positions.length === 1 ? positions[0]! : -1;
  };
  const a = find(left),
    b = find(right);
  return a < 0 || b < 0 ? null : [Math.min(a, b), Math.max(a, b)];
}
function limits(s: Columns, match: (re: RegExp) => RegExpExecArray | null): Pair | null {
  const size = s.rows.length;
  const line = match(/第?\s*(\d{1,3})\s*(?:行)?\s*[~—–\-～到至]\s*第?\s*(\d{1,3})\s*行/); // WHY: hardcode-ok 数值区间连接符和行单位。
  if (line) return [+line[1]! - 1, +line[2]! - 1];
  const month = match(
    /((?:\d{4}年)?(?:\d{1,2}|十[一二]?|[一二三四五六七八九])月)\s*[~—–\-～到至]\s*((?:\d{4}年)?(?:\d{1,2}|十[一二]?|[一二三四五六七八九])月)/, // WHY: hardcode-ok 具名月份范围，跨年不能省略歧义年份。
  );
  if (month) return namedRange(s, month[1]!, month[2]!, "month");
  const years = match(/(\d{4})年?\s*[~—–\-～到至]\s*(\d{4})年?/); // WHY: hardcode-ok 年份范围的连接符。
  if (years) return namedRange(s, years[1]!, years[2]!, "year");
  const amount = match(/(最近|过去|近|前|最后|末尾|后)\s*(十[一二]?|[一二两三四五六七八九]|\d{1,3})\s*(个月|月|年|行|项|条)/); // WHY: hardcode-ok 只处理明确的日期与序号范围。
  if (amount) {
    const n = numeral(amount[2]!),
      unit = amount[3]!;
    if ((unit === "年" && axisOf(s) !== "year") || (unit.endsWith("月") && axisOf(s) !== "month")) return null;
    if (amount[1] === "前") return [0, n - 1];
    if (/后|尾/.test(amount[1]!)) return [size - n, size - 1];
    return recentRows(s, n);
  }
  const interval = match(/(?:最近|过去|近)?(半年|一年|几个月|一个季度)|全年|全部行/); // WHY: hardcode-ok 时间单位和全选范围。
  if (interval) {
    if (!interval[1]) return [0, size - 1];
    if (axisOf(s) !== "month") return null;
    return recentRows(s, interval[1] === "一年" ? 12 : interval[1]!.includes("季") ? 3 : 6); // WHY: hardcode-ok 公历时间换算。
  }
  return [0, size - 1];
}
const variants: Record<string, string> = {
  總: "总",
  數: "数",
  溫: "温",
  額: "额",
  銷: "销",
  長: "长",
  間: "间",
  價: "价",
  時: "时",
  濕: "湿",
  壓: "压",
  電: "电",
  風: "风",
  點: "点",
  雲: "云",
  體: "体",
  產: "产",
  萬: "万",
  積: "积",
  較: "较",
  離: "离",
  類: "类",
};
const fold = (s: string) =>
  Array.from(s, (ch) => variants[ch] ?? ch)
    .join("")
    .toLowerCase();
const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export function metricName(s: Columns, k: number) {
  const name = s.columns[k]!.name;
  if (name.length > 24 || !/^[\p{L}\p{M}\d .%()（）°·²/%_-]+$/u.test(name) || name.length < 2) return `第${k + 1}个指标`;
  return name;
}
function metric(s: Columns, text: string) {
  const num = /第(\d+)个指标/.exec(text); // WHY: hardcode-ok 对过长的网页列名用编号引用，不把整段正文写进问题。
  if (num) return { match: num, index: Number(num[1]) - 1 };
  const folded = fold(text);
  for (const { name, index } of s.columns.map(({ name }, index) => ({ name, index })).sort((a, b) => b.name.length - a.name.length)) {
    if (name.length < 2) continue;
    const term = escaped(fold(name));
    const found = new RegExp((/^[a-z]/i.test(name) ? "(?<![a-z])" : "") + term + (/[a-z]$/i.test(name) ? "(?![a-z])" : "")).exec(folded);
    if (found) return { match: found, index };
  }
  const alias = /(同比|增长率|增幅|销售额|销售量|销量|营收|价格|人口|总雨量|降雨量)/.exec(folded); // WHY: hardcode-ok 常用指标简称必须能唯一对应网页列名。
  if (!alias) return null;
  const key = alias[0],
    alts: Record<string, RegExp> = { 人口: /^population$|人口/i, 降雨量: /总雨量|rainfall/i, 价格: /^price$|价格|单价/i }; // WHY: hardcode-ok 中英文指标名称对应表头，禁止猜测不存在的字段。
  const ids = s.columns.flatMap((c, i) => (alts[key]?.test(fold(c.name)) || fold(c.name).includes(key) ? [i] : []));
  return { match: alias, index: ids.length === 1 ? ids[0]! : -1 };
}

export function tableIntent(text: string, s: Columns): { scope: Plot; marks: Mark[] } | null {
  const marks: Mark[] = [];
  const mark = (field: Mark["field"], m: RegExpExecArray | null) => {
    if (m) marks.push({ field, from: m.index, to: m.index + m[0].length });
    return m;
  };
  const col = metric(s, text);
  if (col && !s.columns[col.index]) return null;
  if (col) mark("metric", col.match);
  const kind = mark("form", /柱状图?|条形图?|折线图?|曲线图?|bar chart|line chart/i.exec(text)); // WHY: hardcode-ok 对应组件可选图形。
  const range = limits(s, (re) => mark("period", re.exec(text)));
  if (!range || range[0] < 0 || range[1] >= s.rows.length || range[1] < range[0]) return null;
  const direct = /这张表|这份表|表中|表里的|这个表|做成图|画图|生成图表|图表(?!达|现|示)|数据表|对比表/.test(text); // WHY: hardcode-ok 指向表格的明确动作，单个图或表字不触发。
  if (
    !kind &&
    !direct &&
    !(col && (marks.length > 1 || /比较|最高|最低|趋势|变化|对比|多少|分析|统计|最大|最小|top|plot|trend/i.test(text))) // WHY: hardcode-ok 不在普通文字中单凭一个表头抢占输入框。
  )
    return null;
  const [first, last] = range,
    column = col?.index ?? 0;
  const bars = kind ? /柱|条|bar/i.test(kind[0]) : axisOf(s) === "row";
  return { scope: { kind: "table", first, last, column, bars }, marks: marks.sort((a, b) => a.from - b.from) };
}
