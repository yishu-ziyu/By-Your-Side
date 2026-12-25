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

function stripIgnoredBlocks(html: string): string {
  let out = html.replace(/<!--[\s\S]*?-->/g, "");
  for (const tag of IGNORED_TAGS) {
    const pattern = new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}>`, "gi");
    for (let pass = 0; pass < 4; pass++) {
      const next = out.replace(pattern, " ");
      if (next === out) break;
      out = next;
    }
    out = out.replace(new RegExp(`<${tag}\\b[^>]*\\/>`, "gi"), " ");
  }
  return out;
}

function cleanInlineHtml(fragment: string): string {
  return fragment
    .replace(/<br\b[^>]*\/?>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/[ \t\r\n\u00A0]+/g, " ")
    .trim();
}

export function formatMarkdownTable(rows: string[][]): string {
  const nonEmpty = rows.filter(row => row.some(cell => cell.trim().length > 0));
  if (!nonEmpty.length) return "";
  const colCount = Math.max(...nonEmpty.map(r => r.length));
  if (colCount === 0) return "";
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
  return html.replace(/<table\b[^>]*>([\s\S]*?)<\/table>/gi, (_full, inner: string) => {
    const rows: string[][] = [];
    for (const rowMatch of inner.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
      const rowInner = rowMatch[1] ?? "";
      const cells: string[] = [];
      for (const cellMatch of rowInner.matchAll(/<(?:th|td)\b[^>]*>([\s\S]*?)<\/(?:th|td)>/gi)) {
        cells.push(decodeHtmlEntities(cleanInlineHtml(cellMatch[1] ?? "")));
      }
      if (cells.length) rows.push(cells);
    }
    const md = formatMarkdownTable(rows);
    if (!md) return "\n";
    const token = `\uE000STASH${stash.length}\uE001`;
    stash.push(md);
    return `\n\n${token}\n\n`;
  });
}

function extractPreBlocks(html: string, stash: string[]): string {
  return html.replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_full, inner: string) => {
    const cleaned = decodeHtmlEntities(
      inner.replace(/<br\b[^>]*\/?>/gi, "\n").replace(/<[^>]+>/g, ""),
    )
      .replace(/\r\n?/g, "\n")
      .trimEnd()
      .replace(/^\n+/, "");
    if (!cleaned.trim()) return "\n";
    const token = `\uE000STASH${stash.length}\uE001`;
    stash.push(`\`\`\`\n${cleaned}\n\`\`\``);
    return `\n\n${token}\n\n`;
  });
}

export function htmlToCleanText(html: string): string {
  if (!html) return "";
  const stash: string[] = [];
  let out = stripIgnoredBlocks(html);
  out = extractPreBlocks(out, stash);
  out = extractHtmlTables(out, stash);
  out = out.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_full, level: string, inner: string) => {
    const text = cleanInlineHtml(inner);
    return text ? `\n\n${"#".repeat(Number(level))} ${text}\n\n` : "\n";
  });
  out = out.replace(/<li\b[^>]*>/gi, "\n- ").replace(/<\/li>/gi, "\n");
  out = out.replace(/<hr\b[^>]*\/?>/gi, "\n\n---\n\n");
  out = out.replace(/<br\b[^>]*\/?>/gi, "\n");
  out = out.replace(/<\/?(?:p|div|section|article|main|aside|blockquote|ul|ol|dl|dt|dd|figure|figcaption|tr)\b[^>]*>/gi, "\n");
  out = out.replace(/<\/?(?:td|th)\b[^>]*>/gi, " | ");
  out = out.replace(/<[^>]+>/g, "");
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

export function csvToMarkdownTable(csv: string, maxRows = 500): string {
  return csvToMarkdownTableWithMeta(csv, maxRows).text;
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
  const url = result.url?.trim() || fallbackUrl;
  const title = result.title?.trim() || fallbackTitle;
  const links = result.links?.filter(link => link.text.trim() && link.href.trim());
  const totalChars = result.partial ? Math.max(fullText.length, text.length + 1) : fullText.length;
  return {
    text,
    totalChars,
    url,
    title,
    ...(links?.length ? { links } : {}),
    fetcherId: result.fetcherId,
  };
}
