import type { FinalizedSiteFetch, SiteFetchResult } from "./types.js";

const NAMED_ENTITIES: Record<string, string> = {
  nbsp: " ",
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  mdash: "\u2014",
  ndash: "\u2013",
  hellip: "\u2026",
  copy: "\u00A9",
  reg: "\u00AE",
  trade: "\u2122",
  lsquo: "\u2018",
  rsquo: "\u2019",
  ldquo: "\u201C",
  rdquo: "\u201D",
  bull: "\u2022",
  middot: "\u00B7",
  times: "\u00D7",
  divide: "\u00F7",
  laquo: "\u00AB",
  raquo: "\u00BB",
};

const IGNORED_TAGS = ["script", "style", "noscript", "svg", "template", "nav", "header", "footer", "title"] as const;
const IGNORED_TAG_PATTERNS = IGNORED_TAGS.map(tag => ({
  open: new RegExp(`<${tag}\\b`, "gi"),
  close: new RegExp(`<\\/${tag}>`, "gi"),
}));
const PRE_OPEN_RE = /<pre\b/gi;
const PRE_CLOSE_RE = /<\/pre>/gi;
const TABLE_OPEN_RE = /<table\b/gi;
const TABLE_CLOSE_RE = /<\/table>/gi;
const TR_OPEN_RE = /<tr\b/gi;
const TR_CLOSE_RE = /<\/tr>/gi;
const CELL_OPEN_RE = /<(?:th|td)\b/gi;
const CELL_CLOSE_RE = /<\/(?:th|td)>/gi;
const HEADING_OPEN_RE = /<h([1-6])\b/gi;
const HEADING_CLOSE_RES = [null, /<\/h1>/gi, /<\/h2>/gi, /<\/h3>/gi, /<\/h4>/gi, /<\/h5>/gi, /<\/h6>/gi] as const;

export function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function cleanSingleLine(value: unknown): string {
  return asString(value).replace(/\s+/g, " ").trim();
}

function findTagClose(html: string, start: number): number {
  let quote = "";
  for (let i = start; i < html.length; i++) {
    const ch = html[i]!;
    if (quote) {
      if (ch === quote) quote = "";
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ">") {
      return i;
    }
  }
  return -1;
}

function findElement(html: string, openPattern: RegExp): { start: number; contentStart: number; contentEnd: number; end: number } | null {
  const match = openPattern.exec(html);
  if (!match) return null;
  const start = match.index, contentStart = start + match[0].length;
  if (match[0].endsWith("/>")) return { start, contentStart, contentEnd: contentStart, end: contentStart };

  const tagRe = new RegExp(`<!--|</?${match[1]}\\b`, "gi");
  tagRe.lastIndex = contentStart;
  let depth = 1;

  for (let token = tagRe.exec(html); token; token = tagRe.exec(html)) {
    const comment = token[0] === "<!--", closing = token[0].startsWith("</");
    const close = comment ? html.indexOf("-->", token.index + 4) + 2 : findTagClose(html, token.index + token[0].length);
    if (closing && --depth === 0) return { start, contentStart, contentEnd: token.index, end: close === -1 ? html.length : close + 1 };
    if (close === (comment ? 1 : -1)) return null;
    if (!comment && !closing && html[close - 1] !== "/") depth += 1;
    tagRe.lastIndex = close + 1;
  }
  return null;
}

export function extractBalancedElement(html: string, openPattern: RegExp): string | null {
  const found = findElement(html, openPattern);
  return found && html.slice(found.contentStart, found.contentEnd);
}

export function removeElements(html: string, openPattern: RegExp): string {
  for (let pass = 0; pass < 20; pass++) {
    const found = findElement(html, openPattern);
    if (!found) break;
    html = `${html.slice(0, found.start)} ${html.slice(found.end)}`;
  }
  return html;
}

export function decodeHtmlEntities(input: string): string {
  return input.replace(/&(?:#x([0-9a-fA-F]+)|#(\d+)|([a-zA-Z]+));/g, (full, hex?: string, dec?: string, name?: string) => {
    if (hex) {
      const cp = parseInt(hex, 16);
      return isValidCodePoint(cp) ? String.fromCodePoint(cp) : full;
    }
    if (dec) {
      const cp = parseInt(dec, 10);
      return isValidCodePoint(cp) ? String.fromCodePoint(cp) : full;
    }
    if (name) {
      const hit = NAMED_ENTITIES[name.toLowerCase()];
      if (hit !== undefined) return hit;
    }
    return full;
  });
}

function isValidCodePoint(cp: number): boolean {
  return Number.isInteger(cp) && cp > 0 && cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff);
}

// WHY: linear open/close scanning eliminates O(K*N) regex backtracking on truncated or unclosed HTML blocks without allocating lowercased copies that could shift indices on Unicode chars like U+0130.
function stripCommentsLinear(html: string): string {
  const first = html.indexOf("<!--");
  if (first < 0) return html;
  const parts: string[] = [];
  let cursor = 0;
  let open = first;
  while (open >= 0) {
    const close = html.indexOf("-->", open + 4);
    if (close < 0) break;
    if (open > cursor) parts.push(html.slice(cursor, open));
    cursor = close + 3;
    open = html.indexOf("<!--", cursor);
  }
  if (cursor === 0) return html;
  if (cursor < html.length) parts.push(html.slice(cursor));
  return parts.join("");
}

function stripPairedLinear(
  html: string,
  openStartRe: RegExp,
  closeRe: RegExp,
  replaceFn: (inner: string) => string,
): { html: string; changed: boolean } {
  closeRe.lastIndex = 0;
  if (!closeRe.test(html)) return { html, changed: false };
  openStartRe.lastIndex = 0;
  const parts: string[] = [];
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = openStartRe.exec(html)) !== null) {
    const gt = html.indexOf(">", match.index + match[0].length);
    if (gt < 0) break;
    const contentStart = gt + 1;
    closeRe.lastIndex = contentStart;
    const closeMatch = closeRe.exec(html);
    if (!closeMatch) break;
    if (match.index > cursor) parts.push(html.slice(cursor, match.index));
    const replacement = replaceFn(html.slice(contentStart, closeMatch.index));
    if (replacement) parts.push(replacement);
    cursor = closeMatch.index + closeMatch[0].length;
    openStartRe.lastIndex = cursor;
  }
  if (cursor === 0) return { html, changed: false };
  if (cursor < html.length) parts.push(html.slice(cursor));
  return { html: parts.join(""), changed: true };
}

function matchPairedLinear(html: string, openStartRe: RegExp, closeRe: RegExp): string[] {
  closeRe.lastIndex = 0;
  if (!closeRe.test(html)) return [];
  openStartRe.lastIndex = 0;
  const matches: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = openStartRe.exec(html)) !== null) {
    const gt = html.indexOf(">", match.index + match[0].length);
    if (gt < 0) break;
    const contentStart = gt + 1;
    closeRe.lastIndex = contentStart;
    const closeMatch = closeRe.exec(html);
    if (!closeMatch) break;
    matches.push(html.slice(contentStart, closeMatch.index));
    openStartRe.lastIndex = closeMatch.index + closeMatch[0].length;
  }
  return matches;
}

function stripSelfClosingLinear(html: string, openStartRe: RegExp): string {
  if (!html.includes("/>")) return html;
  openStartRe.lastIndex = 0;
  const parts: string[] = [];
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = openStartRe.exec(html)) !== null) {
    const gt = html.indexOf(">", match.index + match[0].length);
    if (gt < 0) break;
    if (html[gt - 1] === "/") {
      if (match.index > cursor) parts.push(html.slice(cursor, match.index));
      parts.push(" ");
      cursor = gt + 1;
    }
    openStartRe.lastIndex = gt + 1;
  }
  if (cursor === 0) return html;
  if (cursor < html.length) parts.push(html.slice(cursor));
  return parts.join("");
}

function replaceHeadingsLinear(html: string): string {
  HEADING_OPEN_RE.lastIndex = 0;
  const nextClose = [0, -2, -2, -2, -2, -2, -2];
  const parts: string[] = [];
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = HEADING_OPEN_RE.exec(html)) !== null) {
    const level = Number(match[1]);
    if (nextClose[level] === -1) continue;
    const gt = html.indexOf(">", match.index + match[0].length);
    if (gt < 0) break;
    const contentStart = gt + 1;
    if (nextClose[level]! < contentStart) {
      const closeRe = HEADING_CLOSE_RES[level]!;
      closeRe.lastIndex = contentStart;
      const closeMatch = closeRe.exec(html);
      nextClose[level] = closeMatch ? closeMatch.index : -1;
    }
    const closeAt = nextClose[level]!;
    if (closeAt < 0) continue;
    if (match.index > cursor) parts.push(html.slice(cursor, match.index));
    const text = cleanInlineHtml(html.slice(contentStart, closeAt));
    parts.push(text ? `\n\n${"#".repeat(level)} ${text}\n\n` : "\n");
    cursor = closeAt + 5;
    HEADING_OPEN_RE.lastIndex = cursor;
  }
  if (cursor === 0) return html;
  if (cursor < html.length) parts.push(html.slice(cursor));
  return parts.join("");
}

function stripTagsLinear(html: string): string {
  const lastGt = html.lastIndexOf(">");
  if (lastGt < 0) return html;
  if (lastGt === html.length - 1 || html.indexOf("<", lastGt + 1) < 0) {
    return html.replace(/<[^>]+>/g, "");
  }
  return html.slice(0, lastGt + 1).replace(/<[^>]+>/g, "") + html.slice(lastGt + 1);
}

function stripIgnoredBlocks(html: string): string {
  let out = stripCommentsLinear(html);
  for (const { open, close } of IGNORED_TAG_PATTERNS) {
    for (let pass = 0; pass < 4; pass++) {
      const next = stripPairedLinear(out, open, close, () => " ");
      if (!next.changed) break;
      out = next.html;
    }
    out = stripSelfClosingLinear(out, open);
  }
  return out;
}

function cleanInlineHtml(fragment: string): string {
  return stripTagsLinear(
    fragment.replace(/<\/?(?:br|p|div|ul|ol|li|dl|dt|dd|table|tr|td|th|blockquote|section|figure|figcaption|hr|del|ins|s|strike|sup)\b[^>]*>/gi, " "),
  )
    .replace(/[ \t\r\n\u00A0]+/g, " ")
    .trim();
}

export function formatMarkdownTable(rows: string[][]): string {
  const nonEmpty = rows.filter(row => row.some(cell => cell.trim().length > 0));
  if (!nonEmpty.length) return "";
  const colCount = Math.max(...nonEmpty.map(r => r.length));
  const escapeCell = (raw: string): string => raw.replace(/\r\n?|\n/g, " ").replace(/[ \t\u00A0]+/g, " ").trim().replace(/\|/g, "\\|");
  const formatRow = (row: string[]): string => {
    const padded = Array.from({ length: colCount }, (_, idx) => escapeCell(row[idx] ?? ""));
    return `| ${padded.join(" | ")} |`;
  };
  const header = formatRow(nonEmpty[0]!);
  const sep = `| ${Array.from({ length: colCount }, () => "---").join(" | ")} |`;
  const body = nonEmpty.slice(1).map(formatRow);
  return [header, sep, ...body].join("\n");
}

function extractHtmlTables(html: string, stash: string[]): string {
  return stripPairedLinear(html, TABLE_OPEN_RE, TABLE_CLOSE_RE, (inner) => {
    const rows: string[][] = [];
    for (const rowInner of matchPairedLinear(inner, TR_OPEN_RE, TR_CLOSE_RE)) {
      const cells: string[] = [];
      for (const cellInner of matchPairedLinear(rowInner, CELL_OPEN_RE, CELL_CLOSE_RE)) {
        cells.push(decodeHtmlEntities(cleanInlineHtml(cellInner)));
      }
      if (cells.length) rows.push(cells);
    }
    const md = formatMarkdownTable(rows);
    if (!md) return "\n";
    const token = `\uE000STASH${stash.length}\uE001`;
    stash.push(md);
    return `\n\n${token}\n\n`;
  }).html;
}

function extractPreBlocks(html: string, stash: string[]): string {
  return stripPairedLinear(html, PRE_OPEN_RE, PRE_CLOSE_RE, (inner) => {
    const cleaned = decodeHtmlEntities(
      stripTagsLinear(inner.replace(/<br\b[^>]*\/?>/gi, "\n")),
    )
      .replace(/\r\n?/g, "\n")
      .trimEnd()
      .replace(/^\n+/, "");
    if (!cleaned.trim()) return "\n";
    const token = `\uE000STASH${stash.length}\uE001`;
    stash.push(`\`\`\`\n${cleaned}\n\`\`\``);
    return `\n\n${token}\n\n`;
  }).html;
}

export function htmlToCleanText(html: string): string {
  if (!html) return "";
  const stash: string[] = [];
  let out = stripIgnoredBlocks(html);
  out = extractPreBlocks(out, stash);
  out = extractHtmlTables(out, stash);
  out = replaceHeadingsLinear(out);
  out = out.replace(/<li\b[^>]*>/gi, "\n- ").replace(/<\/li>/gi, "\n");
  out = out.replace(/<hr\b[^>]*\/?>/gi, "\n\n---\n\n");
  out = out.replace(/<br\b[^>]*\/?>/gi, "\n");
  out = out.replace(/<\/?(?:p|div|section|article|main|aside|blockquote|ul|ol|dl|dt|dd|figure|figcaption|tr)\b[^>]*>/gi, "\n");
  out = out.replace(/<\/?(?:td|th)\b[^>]*>/gi, " | ");
  out = stripTagsLinear(out);
  out = decodeHtmlEntities(out)
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t\u00A0]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (!stash.length) return out;
  return out.replace(/\uE000STASH(\d+)\uE001/g, (_full, idx: string) => stash[Number(idx)] ?? "");
}

export function parseCsvRows(csv: string): string[][] {
  const input = csv.startsWith("\uFEFF") ? csv.slice(1) : csv;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"' && field.length === 0) {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && input[i + 1] === "\n") i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

export function csvToMarkdownTableWithMeta(csv: string, maxRows = 500): { text: string; truncated: boolean } {
  if (!csv || maxRows <= 0) return { text: "", truncated: false };
  const parsed = parseCsvRows(csv).filter(row => row.some(cell => cell.trim().length > 0));
  if (!parsed.length) return { text: "", truncated: false };
  return {
    text: formatMarkdownTable(parsed.slice(0, maxRows)),
    truncated: parsed.length > maxRows,
  };
}

export function finalizeSiteFetch(
  result: SiteFetchResult | null,
  fallbackUrl: string,
  fallbackTitle: string,
  max: number,
): FinalizedSiteFetch | null {
  if (!result || typeof result.text !== "string") return null;
  const fullText = result.text.replace(/\r\n?/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  if (!fullText) return null;
  const limit = Number.isFinite(max) && max > 0 ? Math.floor(max) : fullText.length;
  const text = fullText.slice(0, limit);
  const title = result.title?.trim() || fallbackTitle;
  const links = result.links?.filter(link => link.text.trim() && link.href.trim());
  const totalChars = result.partial ? Math.max(fullText.length, text.length + 1) : fullText.length;
  return {
    text,
    totalChars,
    url: fallbackUrl,
    title,
    ...(links?.length ? { links } : {}),
    fetcherId: result.fetcherId,
  };
}
