import { columnValues } from "./table-chart.js";
import type { Columns, DataSeries } from "./draft-scope.js";

export const MAX_DATA_ROWS = 240;
export const MAX_FIELDS = 32;
export interface GridCell {
  text: string;
  header: boolean;
  down: number;
  across: number;
}
export interface DataGrid {
  table: Columns;
  rows: number[];
  fields: number[];
}
export function monthNumber(value: string): number | null {
  const hit = /^(?:(\d{4})\s*[年./-]\s*)?([01]?\d|十[一二]?|[一二三四五六七八九])\s*月?$/.exec(value.trim());
  if (!hit || (!hit[1] && !value.includes("月"))) return null;
  const word = hit[2]!,
    digit = Number(word) || "一二三四五六七八九十".indexOf(word) + 1;
  const n = digit || (word === "十一" ? 11 : word === "十二" ? 12 : 0); // WHY: hardcode-ok 中文月份有两个双字写法。
  return n > 0 && n <= 12 ? Number(hit[1] ?? 0) * 12 + n - 1 : null;
}

export function rowAxis(labels: string[]) {
  if (labels.every((l) => /^(?:1[6-9]|20|21)\d\d年?$/.test(l))) return "year";
  if (labels.every((l) => monthNumber(l) !== null)) return "month";
  return "row";
}

export function calendarKey(label: string, axis: Columns["axis"]) {
  if (axis === "year") return Number.parseInt(label, 10);
  if (axis === "month") return monthNumber(label) ?? NaN;
  return NaN;
}

const clean = (s: string) =>
  s
    .replace(/\s+/g, " ")
    .replace(/(?<=[\u3400-\u9fff]) (?=[\u3400-\u9fff])/g, "")
    .trim();
const aggregate = /^(?:合计|合計|总计|總計|年值|全年|小计|小計|平均值|total|annual|year|average|mean|all)$/i; // WHY: hardcode-ok 汇总行不能和普通样本混算。
const missing = /^(?:[—–−-]+|\.{2,}|…|n\/?a|null|无|暂无|未提供|:)$/i; // WHY: hardcode-ok 缺测单元格保留空值。
export const compactLabel = (label: string) =>
  clean(label)
    .replace(/\s*\[(?:\d+|[a-z])\]/gi, "")
    .slice(0, 100);

function prepareColumn(header: string, cells: string[]): DataSeries | null {
  const raw = cells.map((c) => c.trim().replace(/\s*\[\d+\]$/, ""));
  const normal = raw.map((c) => {
    if (!c || missing.test(c)) return "";
    const s = c.replace(/^([−-]?)\./, "$10.").replace(/(?<=\d)[\u00a0\u202f ](?=\d{3}(?:\D|$))/g, "");
    if (s.includes(",") && !/^[¥￥$€£+\-−]?\d{1,3}(?:,\d{3})+(?:\.\d+)?(?:[^\d,.]*)$/.test(s)) return "";
    return s.replace(/^\((\d+(?:,\d{3})*(?:\.\d+)?)\)$/, "-$1");
  });
  const data = columnValues(normal);
  if (!data || data.filter((v) => v !== null && Number.isFinite(v)).length < Math.max(2, Math.ceil(cells.length / 2))) return null;
  const names = compactLabel(header).match(/^(.+?)\s*[（(]([^()（）]{1,14})[)）]$/);
  const name = (names?.[1] ?? compactLabel(header)).trim();
  if (!name) return null;
  const numeric = normal.filter((_, i) => data[i] != null);
  const unit = names?.[2] ?? (numeric.every((c) => c.endsWith("%")) ? "%" : "");
  return { name, unit, data, cells: raw };
}

function expandHeaders(headers: GridCell[][]) {
  const bands: string[][] = headers.map(() => []);
  for (const [i, row] of headers.entries()) {
    let pos = 0;
    for (const cell of row) {
      while (bands[i]![pos] !== undefined) pos++;
      if (cell.across < 1 || cell.across + pos > MAX_FIELDS || cell.down < 1 || cell.down > headers.length - i) return null;
      for (let y = i; y < i + cell.down; y++) for (let x = pos; x < pos + cell.across; x++) bands[y]![x] = cell.text;
      pos += cell.across;
    }
  }
  return Array.from({ length: Math.max(...bands.map((r) => r.length)) }, (_, i) =>
    [...new Set(bands.map((row) => clean(row[i] ?? "")).filter(Boolean))].join(" · "),
  );
}

function labelsFor(body: string[][], headers: string[]) {
  const first = body.map((row) => row[0] ?? "");
  const ordinal = first.every((v, i) => Number(v) === i + 1);
  const names = body.map((row) => row[1] ?? "");
  if (ordinal && headers.length > 2 && names.every((n) => n && /[\p{L}]/u.test(n))) return 1;
  return 0;
}

export function rowsToGrid(headers: string[], raw: string[][], title: string): DataGrid | null {
  if (headers.length < 2 || headers.length > MAX_FIELDS || raw.length < 2 || raw.length > MAX_DATA_ROWS + 2) return null;
  const rows: number[] = [];
  const body: string[][] = [];
  for (const [i, row] of raw.entries()) {
    const label = clean(row[0] ?? "");
    if (!label || aggregate.test(label) || row.every((v, j) => v === headers[j])) continue;
    if (row.length !== headers.length) continue;
    rows.push(i);
    body.push(row);
  }
  if (body.length < 2 || body.length > MAX_DATA_ROWS) return null;
  const key = labelsFor(body, headers);
  const labels = body.map((row) => compactLabel(row[key]!));
  const columns: DataSeries[] = [],
    fields: number[] = [];
  for (let i = key + 1; i < headers.length; i++) {
    const col = prepareColumn(
      headers[i] || `第${i + 1}列`,
      body.map((row) => row[i]!),
    );
    if (!col) continue;
    fields.push(i);
    columns.push(col);
  }
  if (!columns.length) return null;
  const duplicates = new Set(columns.filter((c, i) => columns.some((d, j) => i !== j && c.name === d.name)).map((c) => c.name));
  for (const [i, col] of columns.entries()) if (duplicates.has(col.name)) col.name = `${col.name} · 第${fields[i]! + 1}列`;
  return {
    table: {
      kind: "table",
      rows: labels,
      label: compactLabel(headers[key] ?? ""),
      title: compactLabel(title),
      axis: rowAxis(labels),
      columns,
    },
    rows,
    fields,
  };
}

export function detectGrid(raw: GridCell[][], title: string): DataGrid | null {
  let head = 0;
  while (head < raw.length && head < 5 && raw[head]!.every((c) => c.header)) head++;
  if (!head) head = 1;
  const headers = expandHeaders(raw.slice(0, head));
  if (!headers || headers.length < 2) return null;
  const rest = raw.slice(head);
  const body = rest.map((row) => (row.some((c) => c.across !== 1 || c.down !== 1) ? [] : row.map((c) => c.text)));
  const grid = rowsToGrid(headers, body, title);
  if (grid) grid.rows = grid.rows.map((i) => i + head);
  return grid;
}
