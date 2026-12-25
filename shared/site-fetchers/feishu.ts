import { isRecord } from "../record.js";
import { asString, formatMarkdownTable } from "./text-utils.js";
import type { SiteFetchContext, SiteFetchResult, SiteFetcher } from "./types.js";

type FeishuKind = "docx" | "docs" | "wiki" | "sheets";

interface ParsedFeishuUrl {
  kind: FeishuKind;
  token: string;
}

interface FeishuBlockNode {
  id: string;
  type: string;
  children: string[];
  raw: Record<string, unknown>;
}

const FEISHU_PATH = /^\/(docx|docs|wiki|sheets)\/([A-Za-z0-9_-]+)(?:\/|$)/;
const MAX_FEISHU_DEPTH = 32;

function parseFeishuUrl(url: URL): ParsedFeishuUrl | null {
  const host = url.hostname.toLowerCase();
  const isFeishuHost =
    host === "feishu.cn" ||
    host.endsWith(".feishu.cn") ||
    host === "larksuite.com" ||
    host.endsWith(".larksuite.com");
  if (!isFeishuHost) return null;
  const match = FEISHU_PATH.exec(url.pathname);
  if (!match) return null;
  return { kind: match[1] as FeishuKind, token: match[2]! };
}

function extractElementsText(elements: unknown): string {
  if (!Array.isArray(elements)) return "";
  const parts: string[] = [];
  for (const el of elements) {
    if (!isRecord(el)) continue;
    const textRun = isRecord(el.text_run) ? asString(el.text_run.content) : "";
    if (textRun) { parts.push(textRun); continue; }
    const mentionDoc = isRecord(el.mention_doc) ? asString(el.mention_doc.title) : "";
    if (mentionDoc) { parts.push(mentionDoc); continue; }
    const mentionUser = isRecord(el.mention_user) ? asString(el.mention_user.name) : "";
    if (mentionUser) { parts.push(`@${mentionUser}`); continue; }
    const equation = isRecord(el.equation) ? asString(el.equation.content) : "";
    if (equation) { parts.push(equation); continue; }
    const direct = asString(el.content) || asString(el.text);
    if (direct) parts.push(direct);
  }
  return parts.join("");
}

function extractAttributedText(rawText: Record<string, unknown>): string {
  const init = rawText.initialAttributedTexts;
  if (!isRecord(init)) return "";
  const textField = init.text;
  if (typeof textField === "string") return textField;
  if (!isRecord(textField)) return "";
  const keys = Object.keys(textField).sort((a, b) => Number(a) - Number(b));
  return keys.map(k => asString(textField[k])).join("");
}

function extractBlockText(raw: Record<string, unknown>): string {
  const textField = raw.text;
  if (typeof textField === "string") return textField;
  if (isRecord(textField)) {
    const attributed = extractAttributedText(textField);
    if (attributed) return attributed;
    const fromElements = extractElementsText(textField.elements);
    if (fromElements) return fromElements;
    const direct = asString(textField.content);
    if (direct) return direct;
  }
  const typeKey = asString(raw.type);
  const typedField = typeKey && isRecord(raw[typeKey]) ? (raw[typeKey] as Record<string, unknown>) : null;
  if (typedField) {
    const fromTypedElements = extractElementsText(typedField.elements);
    if (fromTypedElements) return fromTypedElements;
  }
  return asString(raw.content) || asString(raw.title);
}

function normalizeBlockMap(rawMap: unknown): Map<string, FeishuBlockNode> {
  const out = new Map<string, FeishuBlockNode>();
  if (!isRecord(rawMap)) return out;
  for (const [key, entry] of Object.entries(rawMap)) {
    if (!isRecord(entry)) continue;
    const inner = isRecord(entry.data) ? entry.data : entry;
    const id = asString(entry.id) || asString(inner.id) || key;
    const type = asString(inner.type).toLowerCase();
    const children = Array.isArray(inner.children)
      ? inner.children.filter((c): c is string => typeof c === "string")
      : [];
    out.set(id, { id, type, children, raw: inner });
  }
  return out;
}

function findRootIds(blockMap: Map<string, FeishuBlockNode>, sequence?: unknown): string[] {
  for (const node of blockMap.values()) {
    if (node.type === "page") return [node.id];
  }
  if (Array.isArray(sequence)) {
    const valid = sequence.filter((id): id is string => typeof id === "string" && blockMap.has(id));
    if (valid.length) return valid;
  }
  const referenced = new Set<string>();
  for (const node of blockMap.values()) {
    for (const childId of node.children) referenced.add(childId);
  }
  const roots = [...blockMap.keys()].filter(id => !referenced.has(id));
  return roots.length ? roots : [...blockMap.keys()].slice(0, 1);
}

function collectCellText(
  cellId: string,
  blockMap: Map<string, FeishuBlockNode>,
  visited: Set<string>,
  depth: number,
): string {
  if (depth > MAX_FEISHU_DEPTH || visited.has(cellId)) return "";
  const cell = blockMap.get(cellId);
  if (!cell) return "";
  visited.add(cellId);
  const parts: string[] = [];
  const own = extractBlockText(cell.raw).trim();
  if (own) parts.push(own);
  for (const childId of cell.children) {
    const childText = collectCellText(childId, blockMap, visited, depth + 1);
    if (childText) parts.push(childText);
  }
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

function renderFeishuTable(
  node: FeishuBlockNode,
  blockMap: Map<string, FeishuBlockNode>,
  visited: Set<string>,
  depth: number,
): string {
  const rows: string[][] = [];
  const rowsId = Array.isArray(node.raw.rows_id) ? node.raw.rows_id.filter((x): x is string => typeof x === "string") : [];
  const colsId = Array.isArray(node.raw.columns_id) ? node.raw.columns_id.filter((x): x is string => typeof x === "string") : [];
  const cellSet = isRecord(node.raw.cell_set) ? node.raw.cell_set : null;

  if (rowsId.length && colsId.length && cellSet) {
    for (const rId of rowsId) {
      const row: string[] = [];
      for (const cId of colsId) {
        const ref = cellSet[`${rId}${cId}`];
        const blockId = isRecord(ref) ? asString(ref.block_id) : "";
        row.push(blockId ? collectCellText(blockId, blockMap, visited, depth + 1) : "");
      }
      rows.push(row);
    }
  } else {
    const prop = isRecord(node.raw.property) ? node.raw.property : node.raw;
    const colSize = Number(prop.column_size ?? prop.columnSize ?? 0);
    if (colSize > 0 && node.children.length) {
      for (let i = 0; i < node.children.length; i += colSize) {
        const slice = node.children.slice(i, i + colSize);
        rows.push(slice.map(id => collectCellText(id, blockMap, visited, depth + 1)));
      }
    }
  }

  return formatMarkdownTable(rows);
}

function renderFeishuChildren(
  ids: readonly string[],
  blockMap: Map<string, FeishuBlockNode>,
  visited: Set<string>,
  depth: number,
  out: string[],
): void {
  let orderedIndex = 0;
  for (const id of ids) {
    const child = blockMap.get(id);
    if (child?.type === "ordered") orderedIndex += 1;
    else orderedIndex = 0;
    renderFeishuNode(id, blockMap, visited, depth, orderedIndex, out);
  }
}

function isTodoDone(raw: Record<string, unknown>): boolean {
  if (raw.done === true) return true;
  if (isRecord(raw.style) && raw.style.done === true) return true;
  if (isRecord(raw.todo) && isRecord(raw.todo.style) && raw.todo.style.done === true) return true;
  return false;
}

function renderFeishuNode(
  id: string,
  blockMap: Map<string, FeishuBlockNode>,
  visited: Set<string>,
  depth: number,
  orderedIndex: number,
  out: string[],
): void {
  if (depth > MAX_FEISHU_DEPTH || visited.has(id)) return;
  const node = blockMap.get(id);
  if (!node) return;
  visited.add(id);

  const text = extractBlockText(node.raw).trim();
  const indent = depth > 0 ? "  ".repeat(Math.min(depth, 6)) : "";
  const headingMatch = /^heading([1-9])$/.exec(node.type);

  if (node.type === "page") {
    if (text) out.push(`# ${text}`);
    renderFeishuChildren(node.children, blockMap, visited, 0, out);
    return;
  }
  if (headingMatch) {
    const level = Math.min(Number(headingMatch[1]), 6);
    if (text) out.push(`${"#".repeat(level)} ${text}`);
    renderFeishuChildren(node.children, blockMap, visited, depth, out);
    return;
  }
  if (node.type === "table") {
    const table = renderFeishuTable(node, blockMap, visited, depth);
    if (table) out.push(table);
    return;
  }
  if (node.type === "code") {
    const lang = asString(node.raw.language).trim();
    if (text) out.push(`\`\`\`${lang}\n${text}\n\`\`\``);
    return;
  }
  if (node.type === "divider") {
    out.push("---");
    return;
  }
  if (node.type === "bullet") {
    if (text) out.push(`${indent}- ${text}`);
    renderFeishuChildren(node.children, blockMap, visited, depth + 1, out);
    return;
  }
  if (node.type === "ordered") {
    if (text) out.push(`${indent}${orderedIndex || 1}. ${text}`);
    renderFeishuChildren(node.children, blockMap, visited, depth + 1, out);
    return;
  }
  if (node.type === "todo") {
    if (text) out.push(`${indent}- [${isTodoDone(node.raw) ? "x" : " "}] ${text}`);
    renderFeishuChildren(node.children, blockMap, visited, depth + 1, out);
    return;
  }
  if (node.type === "quote" || node.type === "quote_container" || node.type === "callout") {
    const inner: string[] = [];
    if (text) inner.push(text);
    renderFeishuChildren(node.children, blockMap, visited, 0, inner);
    if (inner.length) {
      out.push(inner.join("\n").split("\n").map(line => `> ${line}`).join("\n"));
    }
    return;
  }

  if (text) out.push(`${indent}${text}`);
  renderFeishuChildren(node.children, blockMap, visited, depth, out);
}

export function assembleFeishuPayload(payload: unknown): { text: string; title?: string; docxToken?: string } | null {
  if (!isRecord(payload)) return null;
  if (typeof payload.code === "number" && payload.code !== 0) return null;
  const container = isRecord(payload.data) ? payload.data : payload;
  const docxToken = asString(container.docxToken) || asString(container.obj_token) || undefined;
  const titleHint = asString(container.title) || asString(payload.title) || undefined;

  const rawMap = container.block_map ?? container.blockMap ?? container.blocks;
  const blockMap = normalizeBlockMap(rawMap);
  if (blockMap.size > 0) {
    const roots = findRootIds(blockMap, container.block_sequence);
    const out: string[] = [];
    const visited = new Set<string>();
    renderFeishuChildren(roots, blockMap, visited, 0, out);
    const text = out.join("\n\n").trim();
    if (text) {
      const pageNode = [...blockMap.values()].find(n => n.type === "page");
      const pageTitle = pageNode ? extractBlockText(pageNode.raw).trim() : "";
      return { text, title: pageTitle || titleHint, docxToken };
    }
  }

  const direct = (asString(container.markdown) || asString(container.text)).trim();
  if (direct) return { text: direct, title: titleHint, docxToken };
  return docxToken ? { text: "", title: titleHint, docxToken } : null;
}

export const feishuFetcher: SiteFetcher = {
  id: "feishu",
  match(url: URL): boolean {
    return parseFeishuUrl(url) !== null;
  },
  async fetch(ctx: SiteFetchContext): Promise<SiteFetchResult | null> {
    const parsed = parseFeishuUrl(ctx.url);
    if (!parsed) return null;

    const probed = await ctx.readPageProbe<unknown>({ kind: "feishu-state" });
    const fromProbe = assembleFeishuPayload(probed);
    if (fromProbe?.text) {
      return { text: fromProbe.text, title: fromProbe.title ?? ctx.title, fetcherId: "feishu" };
    }

    const docxToken = parsed.kind === "docx" ? parsed.token : fromProbe?.docxToken;
    if (!docxToken) return null;

    const apiUrl = `${ctx.url.origin}/space/api/docx/pages/client_vars?id=${encodeURIComponent(docxToken)}&mode=7`;
    const res = await ctx.fetchSameSession({
      url: apiUrl,
      method: "GET",
      headers: { accept: "application/json" },
    });
    if (!res?.ok) return null;

    let json: unknown;
    try { json = JSON.parse(res.text); } catch { return null; }
    const assembled = assembleFeishuPayload(json);
    if (!assembled?.text) return null;
    return { text: assembled.text, title: assembled.title ?? ctx.title, fetcherId: "feishu", ...(res.truncated ? { partial: true } : {}) };
  },
};
