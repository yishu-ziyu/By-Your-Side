import { isRecord } from "../record.js";
import { asString, formatMarkdownTable, htmlToCleanText } from "./text-utils.js";
import type { SiteFetchContext, SiteFetchResult, SiteFetcher } from "./types.js";

const MAX_NOTION_CHUNKS = 5;
const MAX_NOTION_DEPTH = 32;

const YUQUE_NON_DOC_ROOTS = new Set([
  "dashboard",
  "api",
  "explore",
  "login",
  "register",
  "settings",
  "organizations",
  "about",
  "help",
  "download",
  "pricing",
]);

interface NotionBlock {
  id: string;
  type: string;
  properties?: Record<string, unknown>;
  format?: Record<string, unknown>;
  content?: string[];
}

function formatUuid(hex32: string): string {
  const lower = hex32.toLowerCase();
  return `${lower.slice(0, 8)}-${lower.slice(8, 12)}-${lower.slice(12, 16)}-${lower.slice(16, 20)}-${lower.slice(20)}`;
}

function parseHexOrUuid(token: string): string | null {
  const uuidMatch = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(token);
  if (uuidMatch) return uuidMatch[1]!.toLowerCase();
  const hexMatch = /(?:^|-)([0-9a-f]{32})$/i.exec(token);
  if (hexMatch) return formatUuid(hexMatch[1]!);
  return null;
}

export function extractNotionPageId(url: URL): string | null {
  const host = url.hostname.toLowerCase();
  const isNotion = host === "notion.so" || host === "www.notion.so" || host.endsWith(".notion.site");
  if (!isNotion) return null;

  const peekId = url.searchParams.get("p");
  if (peekId) {
    const parsed = parseHexOrUuid(peekId);
    if (parsed) return parsed;
  }

  const segments = url.pathname.split("/").filter(Boolean);
  for (let i = segments.length - 1; i >= 0; i--) {
    const parsed = parseHexOrUuid(segments[i]!);
    if (parsed) return parsed;
  }
  return null;
}

function renderNotionRichText(raw: unknown): string {
  if (!Array.isArray(raw)) return "";
  const parts: string[] = [];
  for (const tuple of raw) {
    if (!Array.isArray(tuple) || typeof tuple[0] !== "string") continue;
    const segment = tuple[0];
    const decorations = Array.isArray(tuple[1]) ? tuple[1] : [];
    let out = segment;
    for (const dec of decorations) {
      if (!Array.isArray(dec) || typeof dec[0] !== "string") continue;
      if (dec[0] === "c") out = `\`${out}\``;
      else if (dec[0] === "a" && typeof dec[1] === "string" && /^https?:\/\//i.test(dec[1])) out = `[${out}](${dec[1]})`;
    }
    if (out === "\u2023") continue;
    parts.push(out);
  }
  return parts.join("");
}

function mergeNotionRecordMap(rawRecordMap: unknown, target: Map<string, NotionBlock>): number {
  if (!isRecord(rawRecordMap) || !isRecord(rawRecordMap.block)) return 0;
  let chars = 0;
  for (const [key, rawEntry] of Object.entries(rawRecordMap.block)) {
    if (!isRecord(rawEntry)) continue;
    const rawVal = isRecord(rawEntry.value) ? rawEntry.value : rawEntry;
    const id = asString(rawVal.id) || key;
    const type = asString(rawVal.type);
    if (!type) continue;
    const content = Array.isArray(rawVal.content)
      ? rawVal.content.filter((c): c is string => typeof c === "string")
      : undefined;
    const block: NotionBlock = {
      id,
      type,
      properties: isRecord(rawVal.properties) ? rawVal.properties : undefined,
      format: isRecord(rawVal.format) ? rawVal.format : undefined,
      content,
    };
    target.set(id, block);
    chars += renderNotionRichText(block.properties?.title).length;
  }
  return chars;
}

function renderNotionTable(block: NotionBlock, blockMap: Map<string, NotionBlock>, visited: Set<string>): string {
  const rowIds = block.content ?? [];
  if (!rowIds.length) return "";
  const configuredCols = Array.isArray(block.format?.table_block_column_order)
    ? block.format.table_block_column_order.filter((c): c is string => typeof c === "string")
    : [];
  const rows: string[][] = [];
  let cols = configuredCols;

  for (const rowId of rowIds) {
    if (visited.has(rowId)) continue;
    const rowBlock = blockMap.get(rowId);
    if (!rowBlock) continue;
    visited.add(rowId);
    const props = rowBlock.properties ?? {};
    if (!cols.length) cols = Object.keys(props);
    if (!cols.length) continue;
    rows.push(cols.map(col => renderNotionRichText(props[col])));
  }

  return formatMarkdownTable(rows);
}

function renderNotionChildren(
  ids: readonly string[],
  blockMap: Map<string, NotionBlock>,
  visited: Set<string>,
  depth: number,
  out: string[],
): void {
  let numIndex = 0;
  for (const id of ids) {
    const child = blockMap.get(id);
    if (child?.type === "numbered_list") numIndex += 1;
    else numIndex = 0;
    renderNotionNode(id, blockMap, visited, depth, numIndex, out);
  }
}

function renderNotionNode(
  id: string,
  blockMap: Map<string, NotionBlock>,
  visited: Set<string>,
  depth: number,
  numIndex: number,
  out: string[],
): void {
  if (depth > MAX_NOTION_DEPTH || visited.has(id)) return;
  const block = blockMap.get(id);
  if (!block) return;
  visited.add(id);

  const titleText = renderNotionRichText(block.properties?.title).trim();
  const indent = depth > 0 ? "  ".repeat(Math.min(depth, 6)) : "";
  const children = block.content ?? [];

  if (block.type === "page") {
    if (titleText) out.push(`# ${titleText}`);
    renderNotionChildren(children, blockMap, visited, 0, out);
    return;
  }
  if (block.type === "header") {
    if (titleText) out.push(`# ${titleText}`);
    renderNotionChildren(children, blockMap, visited, depth, out);
    return;
  }
  if (block.type === "sub_header") {
    if (titleText) out.push(`## ${titleText}`);
    renderNotionChildren(children, blockMap, visited, depth, out);
    return;
  }
  if (block.type === "sub_sub_header") {
    if (titleText) out.push(`### ${titleText}`);
    renderNotionChildren(children, blockMap, visited, depth, out);
    return;
  }
  if (block.type === "divider") { out.push("---"); return; }
  if (block.type === "code") {
    const lang = renderNotionRichText(block.properties?.language).trim().toLowerCase();
    const rawCode = renderNotionRichText(block.properties?.title);
    if (rawCode.trim()) out.push(`\`\`\`${lang === "plain text" ? "" : lang}\n${rawCode}\n\`\`\``);
    return;
  }
  if (block.type === "table") {
    const table = renderNotionTable(block, blockMap, visited);
    if (table) out.push(table);
    return;
  }
  if (block.type === "bulleted_list" || block.type === "toggle") {
    if (titleText) out.push(`${indent}- ${titleText}`);
    renderNotionChildren(children, blockMap, visited, depth + 1, out);
    return;
  }
  if (block.type === "numbered_list") {
    if (titleText) out.push(`${indent}${numIndex || 1}. ${titleText}`);
    renderNotionChildren(children, blockMap, visited, depth + 1, out);
    return;
  }
  if (block.type === "to_do") {
    const checked = renderNotionRichText(block.properties?.checked).toLowerCase() === "yes";
    if (titleText) out.push(`${indent}- [${checked ? "x" : " "}] ${titleText}`);
    renderNotionChildren(children, blockMap, visited, depth + 1, out);
    return;
  }
  if (block.type === "quote" || block.type === "callout") {
    const icon = block.type === "callout" ? asString(block.format?.page_icon).trim() : "";
    const inner: string[] = [];
    if (titleText) inner.push(icon ? `${icon} ${titleText}` : titleText);
    renderNotionChildren(children, blockMap, visited, 0, inner);
    if (inner.length) out.push(inner.join("\n").split("\n").map(line => `> ${line}`).join("\n"));
    return;
  }
  if (block.type === "table_row") {
    const props = block.properties ?? {};
    const cells = Object.values(props).map(v => renderNotionRichText(v).trim()).filter(Boolean);
    if (cells.length) out.push(`| ${cells.join(" | ")} |`);
    return;
  }

  if (titleText) out.push(`${indent}${titleText}`);
  renderNotionChildren(children, blockMap, visited, depth, out);
}

export function assembleNotionBlockMap(
  blockMap: Map<string, NotionBlock>,
  preferredRootId?: string,
): { text: string; title?: string } | null {
  if (!blockMap.size) return null;
  const rootId =
    (preferredRootId && blockMap.has(preferredRootId) ? preferredRootId : undefined) ??
    [...blockMap.values()].find(b => b.type === "page")?.id ??
    blockMap.keys().next().value;
  if (!rootId) return null;
  const out: string[] = [];
  const visited = new Set<string>();
  renderNotionNode(rootId, blockMap, visited, 0, 0, out);
  const text = out.join("\n\n").trim();
  if (!text) return null;
  const rootBlock = blockMap.get(rootId);
  const title = rootBlock?.type === "page" ? renderNotionRichText(rootBlock.properties?.title).trim() : "";
  return { text, title: title || undefined };
}

async function loadNotionChunks(ctx: SiteFetchContext, pageId: string): Promise<{ blockMap: Map<string, NotionBlock>; partial: boolean }> {
  const blockMap = new Map<string, NotionBlock>();
  const charBudget = Math.max(ctx.max * 2, 40_000);
  let stack: unknown[] = [];
  let totalEstimatedChars = 0;
  let partial = false;

  for (let chunkNumber = 0; chunkNumber < MAX_NOTION_CHUNKS; chunkNumber++) {
    if (ctx.signal.aborted) { partial = true; break; }
    const res = await ctx.fetchSameSession({
      url: `${ctx.url.origin}/api/v3/loadCachedPageChunk`,
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({
        pageId,
        limit: 100,
        cursor: { stack },
        chunkNumber,
        verticalColumns: false,
      }),
    });
    if (!res?.ok) break;
    if (res.truncated) partial = true;
    let parsed: unknown;
    try { parsed = JSON.parse(res.text); } catch { break; }
    if (!isRecord(parsed)) break;
    totalEstimatedChars += mergeNotionRecordMap(parsed.recordMap, blockMap);
    const nextStack = isRecord(parsed.cursor) && Array.isArray(parsed.cursor.stack) ? parsed.cursor.stack : [];
    if (!nextStack.length) break;
    if (totalEstimatedChars >= charBudget || chunkNumber + 1 >= MAX_NOTION_CHUNKS) {
      partial = true;
      break;
    }
    stack = nextStack;
  }

  return { blockMap, partial };
}

export const notionFetcher: SiteFetcher = {
  id: "notion",
  match(url: URL): boolean {
    return extractNotionPageId(url) !== null;
  },
  async fetch(ctx: SiteFetchContext): Promise<SiteFetchResult | null> {
    const pageId = extractNotionPageId(ctx.url);
    if (!pageId) return null;

    const { blockMap, partial } = await loadNotionChunks(ctx, pageId);
    const fromApi = assembleNotionBlockMap(blockMap, pageId);
    if (fromApi) {
      return { text: fromApi.text, title: fromApi.title ?? ctx.title, fetcherId: "notion", ...(partial ? { partial: true } : {}) };
    }

    const probed = await ctx.readPageProbe<unknown>({ kind: "notion-state" });
    if (!isRecord(probed)) return null;
    if (isRecord(probed.recordMap)) {
      const fallbackMap = new Map<string, NotionBlock>();
      mergeNotionRecordMap(probed.recordMap, fallbackMap);
      const fromProbe = assembleNotionBlockMap(fallbackMap, pageId);
      if (fromProbe) {
        return { text: fromProbe.text, title: fromProbe.title ?? ctx.title, fetcherId: "notion" };
      }
    }
    const probeText = asString(probed.text).trim();
    if (!probeText) return null;
    return { text: probeText, title: asString(probed.title) || ctx.title, fetcherId: "notion" };
  },
};

interface ParsedYuqueUrl {
  namespace: string;
  book: string;
  slug: string;
}

function parseYuqueUrl(url: URL): ParsedYuqueUrl | null {
  const host = url.hostname.toLowerCase();
  if (host !== "yuque.com" && !host.endsWith(".yuque.com")) return null;
  const match = /^\/([^/]+)\/([^/]+)\/([^/]+)\/?$/.exec(url.pathname);
  if (!match) return null;
  const namespace = match[1]!;
  if (YUQUE_NON_DOC_ROOTS.has(namespace.toLowerCase())) return null;
  return { namespace, book: match[2]!, slug: match[3]! };
}

function formatYuqueDoc(title: string, body: string, htmlContent: string): string {
  const md = body.trim() || htmlToCleanText(htmlContent);
  if (!md) return "";
  if (title && !md.startsWith(`# ${title}`)) return `# ${title}\n\n${md}`;
  return md;
}

export const yuqueFetcher: SiteFetcher = {
  id: "yuque",
  match(url: URL): boolean {
    return parseYuqueUrl(url) !== null;
  },
  async fetch(ctx: SiteFetchContext): Promise<SiteFetchResult | null> {
    const parsed = parseYuqueUrl(ctx.url);
    if (!parsed) return null;

    const probed = await ctx.readPageProbe<unknown>({ kind: "yuque-state" });
    let bookId: string | undefined;
    let probeSlug: string | undefined;

    if (isRecord(probed)) {
      const doc = isRecord(probed.doc) ? probed.doc : probed;
      const title = asString(doc.title) || asString(probed.title);
      const body = asString(doc.body);
      const content = asString(doc.content) || asString(doc.body_html);
      const rawBookId = doc.book_id ?? probed.bookId ?? (isRecord(probed.book) ? probed.book.id : undefined);
      if (typeof rawBookId === "string" || typeof rawBookId === "number") bookId = String(rawBookId);
      probeSlug = asString(doc.slug) || asString(probed.slug) || undefined;
      const text = formatYuqueDoc(title, body, content);
      if (text) return { text, title: title || ctx.title, fetcherId: "yuque" };
    }

    const targetSlug = probeSlug || parsed.slug;
    const query = bookId ? `?book_id=${encodeURIComponent(bookId)}` : "";
    const apiUrl = `${ctx.url.origin}/api/docs/${encodeURIComponent(targetSlug)}${query}`;
    const res = await ctx.fetchSameSession({
      url: apiUrl,
      method: "GET",
      headers: { accept: "application/json" },
    });
    if (!res?.ok) return null;

    let json: unknown;
    try { json = JSON.parse(res.text); } catch { return null; }
    if (!isRecord(json) || !isRecord(json.data)) return null;
    const data = json.data;
    const title = asString(data.title);
    const body = asString(data.body);
    const bodyHtml = asString(data.body_html) || asString(data.content);
    const text = formatYuqueDoc(title, body, bodyHtml);
    if (!text) return null;
    return { text, title: title || ctx.title, fetcherId: "yuque", ...(res.truncated ? { partial: true } : {}) };
  },
};
