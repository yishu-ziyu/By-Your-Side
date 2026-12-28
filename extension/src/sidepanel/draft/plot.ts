import type { Columns, DataSeries, Plot } from "../../shared/draft-scope.js";
import { svgNode, downloadBlob } from "../../shared/display.js";
import { tableToCsv } from "../../shared/table-chart-model.js";

export function formatted(col: DataSeries, i: number) {
  const n = col.data[i];
  if (n == null) return "缺值";
  const raw = col.cells?.[i] ?? String(n);
  return col.unit && !raw.includes(col.unit) ? raw + col.unit : raw;
}

const short = (name: string, max = 8) => (name.length > max ? name.slice(0, max - 1) + "…" : name);
const tickLabel = (name: string) => short(name.replace(/^\d{4}年(?=.+月$)/, ""), 6);
const csvCell = (s: string) => (/^[\s]*[=+@-]/.test(s) && !/^[-+][\d.,]+%?$/.test(s) ? "'" + s : s);
export function exportRange(source: Columns, scope: Plot) {
  const col = source.columns[scope.column]!;
  const labels = source.rows.slice(scope.first, scope.last + 1).map(csvCell);
  const values = col.data.slice(scope.first, scope.last + 1);
  const name = csvCell(col.name + (col.unit ? `（${col.unit}）` : ""));
  const cells = values.map((n, i) => (n == null ? "" : csvCell(col.cells?.[i + scope.first] ?? String(n))));
  const csv = tableToCsv({ labels, series: [{ name, cells, values }] });
  downloadBlob(new Blob(["\ufeff", csv], { type: "text/csv;charset=utf-8" }), "所选数据.csv");
}

export function renderPlot(chart: HTMLElement, source: Columns, scope: Plot) {
  const col = source.columns[scope.column]!;
  const values = col.data.slice(scope.first, scope.last + 1);
  const nums = values.filter((v): v is number => v !== null);
  if (!nums.length) {
    chart.textContent = "这段没有数值，试试其他行。";
    return;
  }
  const low = Math.min(...nums),
    high = Math.max(...nums);
  const pad = Math.max((high - low) * 0.17, Math.abs(high) * 0.01, 1e-9);
  const bottom = scope.bars ? Math.min(0, low) : low - pad;
  const top = scope.bars ? Math.max(0, high) + pad : high + pad;
  const x = (i: number) => 8 + ((i + 0.5) * 308) / values.length;
  const y = (v: number) => 17 + ((top - v) / (top - bottom)) * 74;
  const peak = values.indexOf(high);
  const svg = svgNode("svg", { viewBox: "0 0 324 116", role: "img" });
  const label = (i: number) => source.rows[scope.first + i]!;
  const info = (i: number) => `${label(i)}  ${formatted(col, scope.first + i)}`;
  const missing = values.length - nums.length;
  const caption = document.createElement("div");
  caption.className = "sd-caption";
  const summary = `最高  ${info(peak)}${missing ? `  ·  ${missing} 个缺值` : ""}`;
  caption.textContent = summary;
  caption.title = summary;
  svg.setAttribute("aria-label", `${col.name}，${values.map((_, i) => info(i)).join("，")}`);
  svg.append(svgNode("path", { d: "M6 32H318M6 63H318M6 91H318", stroke: "currentColor", "stroke-dasharray": "2 3", opacity: 0.18 }));
  if (scope.bars || (low < 0 && high > 0)) svg.append(svgNode("path", { d: `M6 ${y(0)}H318`, stroke: "currentColor", opacity: 0.55 }));
  const step = Math.ceil(values.length / 4);
  let path = "";
  for (const [i, v] of values.entries()) {
    if (v != null && scope.bars) {
      const half = Math.min(15, 96 / values.length);
      svg.append(
        svgNode("rect", {
          x: x(i) - half,
          y: Math.min(y(v), y(0)),
          width: half * 2,
          height: Math.max(1, Math.abs(y(0) - y(v))),
          rx: Math.min(3, half / 3),
          fill: "currentColor",
          opacity: i === peak ? 1 : 0.65,
        }),
      );
    } else if (v != null) {
      path += `${values[i - 1] == null ? "M" : "L"}${x(i)} ${y(v)} `;
      if (values.length <= 32 || i === peak || values[i + 1] == null || values[i - 1] == null)
        svg.append(svgNode("circle", { cx: x(i), cy: y(v), r: i === peak ? 4 : 2.6, fill: "currentColor" }));
    }
    if (i === values.length - 1 || (i % step === 0 && i + step * 0.68 < values.length - 1)) {
      const tick = svgNode("text", {
        x: Math.max(21, Math.min(x(i), 303)),
        y: 110,
        "font-size": 11,
        fill: "var(--text-secondary)",
        "text-anchor": "middle",
      });
      tick.textContent = tickLabel(label(i));
      svg.append(tick);
    }
  }
  if (path) svg.append(svgNode("path", { d: path, fill: "none", stroke: "currentColor", "stroke-width": 2, "stroke-linejoin": "round" }));
  const cursor = svgNode("line", { x1: 0, y1: 12, x2: 0, y2: 94, stroke: "currentColor", "stroke-dasharray": "3 3", opacity: 0 });
  svg.append(cursor);
  svg.addEventListener("pointermove", (e) => {
    const rect = svg.getBoundingClientRect();
    const i = Math.min(
      values.length - 1,
      Math.max(0, Math.floor(((((e.clientX - rect.left) / rect.width) * 324 - 8) / 308) * values.length)),
    );
    cursor.setAttribute("x1", String(x(i)));
    cursor.setAttribute("x2", String(x(i)));
    cursor.setAttribute("opacity", ".55");
    caption.textContent = info(i);
  });
  svg.addEventListener("pointerleave", () => {
    caption.textContent = summary;
    cursor.setAttribute("opacity", "0");
  });
  chart.replaceChildren(svg, caption);
}
