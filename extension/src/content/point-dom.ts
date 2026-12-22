import type { CursorFormField } from "../../../shared/cursor-ask.js";
import type { AimCandidate, PointRect } from "../../../shared/point-mode.js";

export interface DomAimEntry {
  candidate: AimCandidate;
  element: HTMLElement;
}

const GRAPHIC_SELECTOR = "canvas,svg,img,video";
const SEMANTIC_SELECTOR = "td,th,tr,table,li,ul,ol,p,blockquote,pre,h1,h2,h3,h4,button,a[href],input,textarea,select,form,fieldset,figure,canvas,svg,img,article,section,[role=row],[role=table],[role=grid],[role=listitem],[role=region]";

let candidateSeq = 0;
const elementIds = new WeakMap<HTMLElement, string>();

function idForElement(el: HTMLElement): string {
  let id = elementIds.get(el);

  if (!id) {
    candidateSeq += 1;
    id = `pt_${candidateSeq}`;
    elementIds.set(el, id);
  }

  return id;
}

function cleanText(raw: string | null | undefined, limit = 160): string {
  return (raw ?? "").replace(/\s+/g, " ").trim().slice(0, limit);
}

export function rectOfElement(el: Element): PointRect {
  const r = el.getBoundingClientRect();

  return {
    x: Math.round(r.left),
    y: Math.round(r.top),
    width: Math.round(r.width),
    height: Math.round(r.height),
  };
}

function sameBox(a: PointRect, b: PointRect): boolean {
  return Math.abs(a.x - b.x) < 6
    && Math.abs(a.y - b.y) < 6
    && Math.abs(a.width - b.width) < 8
    && Math.abs(a.height - b.height) < 8;
}

export function serializeElementText(el: HTMLElement): string {
  const tag = el.tagName.toLowerCase();

  if (tag === "table" || tag === "tbody" || tag === "thead") {
    const table = el.closest("table") ?? el;
    const rows = [...table.querySelectorAll("tr")].filter((row) => row.closest("table") === table);
    const lines = rows.map((row) =>
      [...row.querySelectorAll<HTMLElement>("th,td")]
        .filter((cell) => cell.closest("tr") === row)
        .map((cell) => cleanText(cell.innerText || cell.textContent, 200))
        .join("\t"),
    ).filter(Boolean);

    return lines.join("\n").slice(0, 6000);
  }

  if (tag === "tr") {
    const cells = [...el.querySelectorAll<HTMLElement>("th,td")]
      .map((c) => cleanText(c.innerText || c.textContent, 200))
      .filter(Boolean);

    if (cells.length) return cells.join("\t");
  }

  return (el.innerText || el.textContent || "").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim().slice(0, 5000);
}

function countEditableInputs(root: HTMLElement): number {
  const inputs = [...root.querySelectorAll<HTMLElement>("input,textarea,select")];

  return inputs.filter((el) => {
    if (el instanceof HTMLInputElement) {
      if (["hidden", "submit", "button", "reset", "image", "file", "password"].includes(el.type)) return false;
      if (el.disabled || el.readOnly) return false;
    } else if ((el as HTMLTextAreaElement | HTMLSelectElement).disabled) {
      return false;
    }

    const r = el.getBoundingClientRect();

    return r.width > 4 && r.height > 4;
  }).length;
}

export function describeBlock(el: HTMLElement): AimCandidate {
  const tag = el.tagName.toLowerCase();
  const rect = rectOfElement(el);
  const inputCount = countEditableInputs(el);
  const isGraphic = el.matches(GRAPHIC_SELECTOR) || (Boolean(el.querySelector("canvas,svg")) && cleanText(el.innerText, 40).length < 16);
  const isTable = tag === "table" || (tag !== "tr" && tag !== "td" && tag !== "th" && el.querySelectorAll("tr").length >= 2);
  const text = serializeElementText(el);
  const snippet = cleanText(el.getAttribute("aria-label") || el.querySelector("caption,h1,h2,h3,h4,strong")?.textContent || text, 16);

  let label = snippet || "当前区块";

  if (tag === "table") {
    const rowCount = [...el.querySelectorAll("tr")].filter((r) => r.closest("table") === el).length;
    label = `整张表格（${rowCount} 行）`;
  } else if (tag === "tr") {
    const first = cleanText(el.querySelector("th,td")?.textContent || text, 12);
    label = first ? `单行 · ${first}` : "表格单行";
  } else if (tag === "td" || tag === "th") {
    label = snippet ? `单元格 · ${snippet}` : "单元格";
  } else if (inputCount >= 2 || tag === "form") {
    label = snippet && snippet.length <= 12 ? `表单 · ${snippet}` : `表单区（${Math.max(1, inputCount)} 项）`;
  } else if (tag === "input" || tag === "textarea" || tag === "select") {
    label = snippet ? `输入框 · ${snippet}` : "输入框";
  } else if (isGraphic) {
    label = tag === "img" ? "图片区域" : "图表画面";
  } else if (tag === "li" || el.getAttribute("role") === "listitem") {
    label = snippet ? `条目 · ${snippet}` : "列表条目";
  }

  return {
    id: idForElement(el),
    label,
    text,
    rect,
    ...(isTable ? { isTable: true } : {}),
    ...(isGraphic ? { isGraphic: true } : {}),
    ...(inputCount > 0 ? { hasInputs: true } : {}),
  };
}

function isMeaningfulContainer(el: HTMLElement): boolean {
  if (el === document.body || el === document.documentElement) return false;
  const r = el.getBoundingClientRect();

  if (r.width < 18 || r.height < 14) return false;
  if (r.width > innerWidth * 0.96 && r.height > innerHeight * 0.92) return false;
  if (el.matches(SEMANTIC_SELECTOR)) return true;

  if (el.tagName === "DIV") {
    const inputs = countEditableInputs(el);
    if (inputs > 0) return true;
    const st = getComputedStyle(el);
    const hasCardVisual = (st.borderTopWidth !== "0px" && st.borderTopStyle !== "none")
      || (st.backgroundColor !== "rgba(0, 0, 0, 0)" && st.backgroundColor !== "transparent")
      || st.boxShadow !== "none";
    const textLen = (el.innerText || "").trim().length;

    return hasCardVisual && textLen > 0 && textLen < 2400;
  }

  return false;
}

export function buildAimStack(hit: Element | null, overlayAttr: string, hostAttr: string): DomAimEntry[] {
  if (!hit || hit.closest(`[${overlayAttr}]`) || hit.closest(`[${hostAttr}]`)) return [];
  const entries: DomAimEntry[] = [];
  const graphicRoot = hit.closest<HTMLElement>("svg,canvas");
  let cur: HTMLElement | null = graphicRoot ?? (hit instanceof HTMLElement ? hit : hit.parentElement);

  while (cur && cur !== document.body && cur !== document.documentElement) {
    if (isMeaningfulContainer(cur)) {
      const candidate = describeBlock(cur);
      const prev = entries.at(-1);

      if (!prev || !sameBox(prev.candidate.rect, candidate.rect) || candidate.isTable) {
        if (prev && sameBox(prev.candidate.rect, candidate.rect) && candidate.isTable) {
          entries[entries.length - 1] = { candidate, element: cur };
        } else {
          entries.push({ candidate, element: cur });
        }
      }
    }

    cur = cur.parentElement;
    if (entries.length >= 6) break;
  }

  return entries;
}

function findFieldLabel(el: HTMLElement): string {
  const aria = cleanText(el.getAttribute("aria-label"), 60);
  if (aria) return aria;

  const labelledBy = cleanText(el.getAttribute("aria-labelledby"), 80);
  if (labelledBy) {
    const joined = labelledBy.split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? "").join(" ");
    if (cleanText(joined, 60)) return cleanText(joined, 60);
  }

  if ((el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) && el.labels?.length) {
    const lbl = cleanText([...el.labels].map((l) => l.textContent ?? "").join(" "), 60);
    if (lbl) return lbl;
  }

  const prev = el.previousElementSibling;
  if (prev && prev.tagName !== "INPUT" && prev.tagName !== "SELECT" && prev.tagName !== "TEXTAREA") {
    const prevTxt = cleanText(prev.textContent, 50);
    if (prevTxt) return prevTxt;
  }

  const rowParent = el.parentElement;
  if (rowParent && rowParent.children.length <= 4) {
    for (const child of rowParent.children) {
      if (child === el || child.contains(el)) continue;
      if (child.querySelector("input,select,textarea")) continue;
      const txt = cleanText(child.textContent, 50);
      if (txt) return txt;
    }
  }

  const placeholder = cleanText(el.getAttribute("placeholder") || el.getAttribute("name"), 60);

  return placeholder || "输入项";
}

export function extractEditableFields(
  root: HTMLElement,
  prefix: string,
): { fields: CursorFormField[]; elements: Map<string, HTMLElement>; hasPassword: boolean } {
  const fields: CursorFormField[] = [];
  const elements = new Map<string, HTMLElement>();
  let hasPassword = false;
  const candidates = root.matches("input,textarea,select")
    ? [root]
    : [...root.querySelectorAll<HTMLElement>("input,textarea,select")];

  let idx = 0;

  for (const el of candidates) {
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) continue;

    if (el instanceof HTMLInputElement) {
      if (el.type === "password") {
        hasPassword = true;
        continue;
      }

      if (["hidden", "submit", "button", "reset", "image", "file"].includes(el.type)) continue;
      if (el.disabled || el.readOnly) continue;
      idx += 1;
      const fieldId = `${prefix}_${idx}`;
      const isCheck = el.type === "checkbox" || el.type === "radio";
      elements.set(fieldId, el);
      fields.push({
        fieldId,
        label: findFieldLabel(el),
        kind: isCheck ? "checkbox" : "text",
        currentValue: isCheck ? String(el.checked) : el.value.slice(0, 200),
      });
    } else if (el instanceof HTMLTextAreaElement) {
      if (el.disabled || el.readOnly) continue;
      idx += 1;
      const fieldId = `${prefix}_${idx}`;
      elements.set(fieldId, el);
      fields.push({
        fieldId,
        label: findFieldLabel(el),
        kind: "text",
        currentValue: el.value.slice(0, 200),
      });
    } else if (el instanceof HTMLSelectElement) {
      if (el.disabled) continue;
      idx += 1;
      const fieldId = `${prefix}_${idx}`;
      const options = [...el.options].map((o) => cleanText(o.text || o.value, 80)).filter(Boolean).slice(0, 20);
      elements.set(fieldId, el);
      fields.push({
        fieldId,
        label: findFieldLabel(el),
        kind: "select",
        currentValue: cleanText(el.selectedOptions[0]?.text || el.value, 120),
        ...(options.length ? { options } : {}),
      });
    }

    if (fields.length >= 20) break;
  }

  return { fields, elements, hasPassword };
}
