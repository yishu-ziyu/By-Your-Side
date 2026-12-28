import { detectGrid, MAX_DATA_ROWS, MAX_FIELDS, compactLabel, type GridCell } from "../shared/data-grid.js";
import type { Columns, Plot } from "../shared/draft-scope.js";
import { hasSecretText } from "../../../shared/cursor-ask.js";

export interface LinkedTable {
  element: HTMLTableElement;
  source: Columns;
  targets(selection: Plot): HTMLTableCellElement[];
  locate(cell: HTMLTableCellElement): { row: number; column: number } | null;
}

export function readGrid(t: HTMLTableElement, index: number): LinkedTable | null {
  if (t.rows.length > MAX_DATA_ROWS + 7 || t.rows.length < 3 || t.querySelector("table,input,textarea,select,[contenteditable=true]"))
    return null;
  const rows: HTMLTableRowElement[] = [],
    raw: GridCell[][] = [];
  for (const row of t.rows) {
    if (!row.getClientRects().length || row.hidden || row.closest("tfoot,[aria-hidden=true]")) continue;
    if (row.cells.length > MAX_FIELDS) return null;
    const cells = Array.from(row.cells, (c) => ({
      text: c.innerText.replace(/\s+/g, " ").trim().slice(0, 150),
      header: (c.tagName === "TH" && c.scope !== "row") || row.parentElement?.tagName === "THEAD",
      across: c.colSpan,
      down: c.rowSpan,
    }));
    if (cells.some((cell) => hasSecretText(cell.text))) return null;
    if (cells.length) {
      rows.push(row);
      raw.push(cells);
    }
  }
  const title =
    t.caption?.innerText.trim() || t.getAttribute("aria-label") || t.previousElementSibling?.closest("h2,h3,h4")?.textContent || "";
  const grid = detectGrid(raw, title || `表 ${index + 1}`);
  if (!grid || !grid.fields.length || hasSecretText(title)) return null;
  const cells = grid.rows.map((ri) => grid.fields.map((j) => rows[ri]!.cells[j]!));
  return {
    element: t,
    source: grid.table,
    targets(v) {
      return cells
        .slice(v.first, v.last + 1)
        .map((row) => row[v.column]!)
        .filter((c) => c?.isConnected);
    },
    locate(cell) {
      const row = cells.findIndex((nodes) => nodes.includes(cell));
      return row < 0 ? null : { row, column: cells[row]!.indexOf(cell) };
    },
  };
}

export function tableCandidates(): LinkedTable[] {
  const mid = innerHeight / 2;
  const ranked = Array.from(document.querySelectorAll("table"))
    .slice(0, 80)
    .flatMap((t, index) => {
      if (t.closest("nav,aside,header,footer,[aria-hidden=true],[hidden],[role=presentation]")) return [];
      const r = t.getBoundingClientRect();
      if (r.width < 80 || r.height <= 0 || r.right < 0 || r.left > innerWidth || getComputedStyle(t).visibility !== "visible") return [];
      const distance = Math.max(0, mid - r.bottom, r.top - mid);
      return [{ t, index, distance }];
    });
  const found: LinkedTable[] = [];
  for (const { t, index } of ranked.sort((a, b) => a.distance - b.distance).slice(0, 14)) {
    const item = readGrid(t, index);
    if (!item) continue;
    if (!t.caption && !t.getAttribute("aria-label")) {
      const h = item.source.columns[0]!;
      item.source.title = compactLabel(`表 ${index + 1} · ${item.source.label} / ${h.name}`);
    }
    found.push(item);
    if (found.length >= 10) break;
  }
  return found;
}

export function pickTableCells(target: LinkedTable, emit: (a: number, b: number, column: number) => void, end: () => void) {
  const events = new AbortController();
  const opt = { capture: true, signal: events.signal };
  const frame = target.element.animate([{ outline: "2px dashed #547ace", outlineOffset: "3px", cursor: "crosshair" }], {
    duration: 0,
    fill: "forwards",
  });
  const invalidate = () => {
    events.abort();
    frame.cancel();
  };
  let anchor: { row: number; column: number } | null = null,
    last = -1;
  const hit = (e: PointerEvent) => {
    const cell = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLTableCellElement>("td,th");
    return cell ? target.locate(cell) : null;
  };
  function move(e: PointerEvent) {
    if (!anchor) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const cell = hit(e);
    if (!cell || cell.row === last) return;
    last = cell.row;
    emit(Math.min(anchor.row, last), Math.max(anchor.row, last), anchor.column);
  }
  function done() {
    invalidate();
    end();
  }
  window.addEventListener(
    "pointerdown",
    (e) => {
      if (e.button !== 0) return;
      anchor = hit(e);
      if (!anchor) {
        done();
        return;
      }
      move(e);
    },
    opt,
  );
  window.addEventListener("pointermove", move, opt);
  window.addEventListener(
    "pointerup",
    (e) => {
      if (!anchor) return;
      move(e);
      const cancel = (event: MouseEvent) => {
        event.preventDefault();
        event.stopImmediatePropagation();
      };
      window.addEventListener("click", cancel, { capture: true, once: true });
      setTimeout(() => window.removeEventListener("click", cancel, true), 0);
      done();
    },
    opt,
  );
  window.addEventListener("pointercancel", done, opt);
  window.addEventListener("blur", done, opt);
  window.addEventListener(
    "keydown",
    (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        done();
      }
    },
    opt,
  );
  return invalidate;
}
