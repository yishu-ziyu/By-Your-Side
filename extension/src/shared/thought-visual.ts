import type { Choice, SourcePage } from "./thought.js";

export type Span = { min: number; max: number; size: number; step: number; clock: boolean; unit: string };

export function snap(span: Span, value: number) {
  const { min, max, size, step } = span;
  const last = Math.floor((max - min - size) / step + 1e-8);
  const index = Math.max(0, Math.min(last, Math.round((value - min) / step)));
  return Number((min + index * step).toPrecision(13));
}

export function endpoint(value: number, clock: boolean) {
  if (!clock) return String(Number(value.toPrecision(10)));
  const minutes = Math.round(value * 60);
  return [Math.floor(minutes / 60), minutes % 60].map((n) => String(n).padStart(2, "0")).join(":");
}

export function spanLabel(span: Span, start: number) {
  return endpoint(start, span.clock) + "–" + endpoint(start + span.size, span.clock) + (span.clock ? "" : span.unit);
}

export function spaceLeft(span: Span, start: number) {
  const total = span.max - span.min - span.size;
  const left = start - span.min;
  const longest = Math.max(left, total - left);
  const unit = span.clock ? "小时" : span.unit;
  return "两侧合计 " + endpoint(total, false) + unit + "，最长一段 " + endpoint(longest, false) + unit + "。";
}

export function availableRange(span: Span, start: number, needed: number) {
  const left = start - span.min,
    right = span.max - start - span.size;
  const longest = Math.max(left, right);
  const unit = span.clock ? "小时" : span.unit;
  const show = (n: number) => endpoint(n, span.clock);
  const segment = left >= right ? show(span.min) + "–" + show(start) : show(start + span.size) + "–" + show(span.max);
  if (needed > 0 && needed - longest > 1e-8)
    return "要连续留出 " + endpoint(needed, false) + unit + "，还差 " + endpoint(needed - longest, false) + unit;
  if (needed > 0) return segment + " 可以留出连续的 " + endpoint(needed, false) + unit;
  if (Math.abs(left - right) < 1e-8)
    return segment + " 和 " + show(start + span.size) + "–" + show(span.max) + (span.clock ? "" : unit);
  return "最长的一段在 " + segment + (span.clock ? "" : unit);
}

// WHY: 数值解释由实际位置算出，避免模型同时给出相互矛盾的数值和理由。
export function measuredOutcome(program: string, spans: Record<string, Span>, values: Record<string, Choice>, target: unknown) {
  const keys = Object.keys(values);
  const key = Object.keys(spans)[0];
  const link = typeof target === "string" ? target.replace(/^\$/, "") : "";
  const variable = link !== key && Object.hasOwn(values, link) && typeof values[link] === "number";
  if (!key || keys.length !== (variable ? 2 : 1)) return program;
  const need = variable ? "$" + link : typeof target === "number" && Number.isFinite(target) && target > 0 ? String(target) : "0";
  if (!spans[key]?.clock && need === "0") return program;
  return program.replace(/"(?:[^"\\]|\\.)*"|\bOutcome\s*\(/g, (token) =>
    token.startsWith('"') ? token : "Measured($" + key + ", " + JSON.stringify(spans[key]) + ", " + need + ", ",
  );
}

export function movable(c: Record<string, unknown>, prior: Choice | undefined): Span & { value: number } {
  const bounds = Array.isArray(c.bounds) ? c.bounds : [c.min, c.max];
  const min = Number(bounds[0]),
    max = Number(bounds[1]),
    step = Number(c.step),
    size = Number(c.size);
  const unit = typeof c.unit === "string" && c.unit.length <= 10 ? c.unit : "";
  const hourly = /^(?:小时|小時|时|時|点|點|h|hrs?|hours?)$/i.test(unit); // WHY: hardcode-ok 只识别区间的计量单位以格式化刻度，不读取网址或草稿。
  const clock =
    c.kind === "clock" ||
    c.format === "clock" ||
    unit === "HH:mm" ||
    (hourly && c.format !== "number" && min >= 0 && max <= 24 && [min, max, step, size].every((n) => Number.isInteger(n * 60)));
  const value = typeof prior === "number" ? prior : Number(c.initial);
  const numbers = [min, max, step, size, value];
  if (
    !numbers.every((n) => Number.isFinite(n) && Math.abs(n) <= 1e10) ||
    size <= 0 ||
    step <= 0 ||
    max - min - size < step - 1e-9 ||
    (max - min) / step > 1e5 ||
    size / (max - min) < 0.002 ||
    (typeof prior !== "number" &&
      (value < min ||
        value + size > max + 1e-9 ||
        Math.abs(snap({ min, max, size, step, clock, unit }, value) - value) > 1e-8)) ||
    (clock &&
      (min < 0 || max > 24 || step * 60 < 1 || !numbers.slice(0, 4).every((x) => Math.abs(x * 60 - Math.round(x * 60)) < 1e-7)))
  )
    throw Error("invalid span");
  const span = { min, max, size, step, clock, unit };
  return { ...span, value: snap(span, value) };
}

export function sourceOf(page: SourcePage, quote: unknown, preferred: unknown) {
  if (typeof quote !== "string") return;
  const text = quote.trim().replace(/\s+/g, " ");
  if (text.length < 4 || text.length > 180) return;
  const matches = page.blocks.filter((b) => b.text.includes(text));
  const block = matches.find((b) => b.id === preferred) ?? (matches.length === 1 ? matches[0] : undefined);
  return block && { id: block.id, text };
}

type Axis = { min: number; max: number; step: number };

// WHY: 只从位置和数值的一一对应关系推导拖动。任意曲线或多个量共同决定一个坐标时，继续用原控件。
function binding(expression: string, scales: Map<string, Axis>) {
  const hit =
    /^(?:([-+]?\d+(?:\.\d+)?)(?=[+-]))?([+-]?)(?:(\d+(?:\.\d+)?)\*)?\$([A-Za-z]\w*)((?:[*/]\d+(?:\.\d+)?)*)([+-]\d+(?:\.\d+)?)?$/.exec(
      expression.replace(/\s+/g, ""),
    );
  if (!hit) return;
  const [, base, sign, factor, key, after, shift] = hit;
  const field = scales.get(key!);
  let ratio = (sign === "-" ? -1 : 1) * Number(factor ?? 1);
  for (const [, op, n] of (after ?? "").matchAll(/([*/])(\d+(?:\.\d+)?)/g))
    ratio = op === "*" ? ratio * Number(n) : ratio / Number(n);
  const offset = Number(base ?? 0) + Number(shift ?? 0);
  if (!field || !Number.isFinite(ratio) || !ratio || !Number.isFinite(offset)) return;
  return { key, params: [field.min, field.max, field.step, offset, ratio] };
}

export function draggablePoints(program: string, scales: Map<string, Axis>) {
  if (scales.size < 2) return program;
  const vars = new Map<string, string>();
  for (const [, id, formula] of program.matchAll(/^(\w+)\s*=\s*([^"\n]+)$/gm)) vars.set(id!, formula!.trim());
  const axis = (key: string) => binding(vars.get(key.trim()) ?? key, scales);
  return program.replace(
    /\bCircle\(\s*([^(),"\\\n]+),\s*([^(),"\\\n]+),\s*(\d+(?:\.\d+)?)\s*(?:,\s*("(?:[^"\\]|\\.)*"))?\s*\)|"(?:[^"\\]|\\.)*"/g,
    (match, ex, ey, r, paint) => {
      if (!ex || !ey) return match;
      const x = axis(ex),
        y = axis(ey);
      if (!x || !y || x.key === y.key) return match;
      return (
        "Handle($" +
        x.key +
        ", $" +
        y.key +
        ", " +
        JSON.stringify(x.params) +
        ", " +
        JSON.stringify(y.params) +
        ", " +
        Number(r) +
        ", " +
        (paint ?? '"chart1"') +
        ")"
      );
    },
  );
}
