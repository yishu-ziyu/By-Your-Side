import { FILE_TEXT_MAX } from "../../../../shared/protocol.js";
import { breathe } from "./breathe.js";
import { cleanText } from "./text.js";
import { xmlPieces } from "./xml-pieces.js";
import { ZipReader } from "./zip.js";

export class OfficeError extends Error {}

function parseXml(text: string): Document {
  const doc = new DOMParser().parseFromString(text, "application/xml");

  if (doc.getElementsByTagName("parsererror").length) throw new OfficeError("文件里的内容已损坏");

  return doc;
}

async function* piecesOf(zip: ZipReader, name: string, container?: string): AsyncGenerator<Document> {
  for await (const xml of xmlPieces(zip, name, container)) {
    yield parseXml(xml);
    await breathe();
  }
}

async function xmlOf(zip: ZipReader, name: string): Promise<Document | null> {
  for await (const doc of piecesOf(zip, name)) return doc;

  return null;
}

// WHY: what an attachment keeps is limited, so the readers stop collecting here instead of building everything first. The margin covers the list indent that trimming takes off the start.
const TEXT_FULL = FILE_TEXT_MAX + 100;

class OfficeText {
  private readonly parts: string[] = [];
  private length = 0;

  get full(): boolean { return this.length > TEXT_FULL; }

  add(text: string, separator = "\n\n"): void {
    if (this.full || !text) return;
    this.parts.push(this.parts.length ? separator : "", text);
    this.length += text.length;
  }

  toString(): string { return this.parts.join(""); }
}

function children(node: Element, name?: string): Element[] {
  return [...node.children].filter(child => !name || child.localName === name);
}

function child(node: Element | null | undefined, name: string): Element | null {
  return node ? children(node, name)[0] ?? null : null;
}

function descendants(node: Element | Document, name: string): Element[] {
  return [...node.getElementsByTagNameNS("*", name)];
}

function attr(node: Element | null | undefined, name: string): string | null {
  if (!node) return null;

  for (const a of node.attributes) if (a.localName === name) return a.value;

  return null;
}

function relId(node: Element | null | undefined): string | null {
  if (!node) return null;

  for (const a of node.attributes) if (a.localName === "id" && a.namespaceURI?.endsWith("/relationships")) return a.value;

  return null;
}

async function relations(zip: ZipReader, part: string): Promise<Map<string, string>> {
  const dir = part.slice(0, part.lastIndexOf("/") + 1);
  const rels = await xmlOf(zip, `${dir}_rels/${part.slice(dir.length)}.rels`);
  const map = new Map<string, string>();

  if (!rels) return map;

  for (const rel of descendants(rels, "Relationship")) {
    const id = attr(rel, "Id");
    const target = attr(rel, "Target");

    if (!id || !target || attr(rel, "TargetMode") === "External") continue;
    map.set(id, resolvePath(dir, target));
  }

  return map;
}

// WHY: shapes, tables and paragraphs do not nest in themselves in real files; taking each text once keeps nested copies from multiplying it.
function outermost(node: Element, name: string): Element[] {
  const out: Element[] = [];

  for (const el of node.children) {
    if (el.localName === name) out.push(el);
    else for (const inner of outermost(el, name)) out.push(inner);
  }

  return out;
}

function resolvePath(dir: string, target: string): string {
  const parts = (target.startsWith("/") ? target.slice(1) : dir + target).split("/");
  const out: string[] = [];

  for (const part of parts) {
    if (part === "..") out.pop();
    else if (part && part !== ".") out.push(part);
  }

  return out.join("/");
}

// WHY: the look-behind keeps a long run of spaces from being scanned again from each of its characters.
const squeeze = (text: string): string => cleanText(text).replace(/(?<![ \t ])[ \t ]+\n/g, "\n").replace(/\n{3,}/g, "\n\n");

const oneLine = (text: string): string => text.split("\n").map(line => line.trim()).filter(Boolean).join(" ");

const tableRow = (cells: string[]): string => `| ${cells.map(cell => oneLine(cell).replace(/\|/g, "\\|")).join(" | ")} |`;

// WHY: real files nest a few levels and keep at most TEXT_FULL characters, so they stay far below this; only a file made to be slow gets here.
const WORD_WORK_MAX = 200_000_000;

// WHY: a table inside a table is written out again at every level around it, so each level keeps only what could still fit, and says so when it drops something.
function fitting(text: string, styles: WordStyles): string {
  styles.workLeft -= text.length;
  const room = styles.workLeft < 0 ? 0 : TEXT_FULL;

  if (text.length <= room) return text;
  styles.cutShort();

  return text.slice(0, room);
}

// WHY: Word 用 0–8 表示标题级别，9 是「正文文本」，不能当标题。
function outlineLevel(value: string | null): number | null {
  const level = Number(value ?? Number.NaN);

  return level >= 0 && level < 9 ? Math.min(6, level + 1) : null;
}

interface WordStyles { headings: Map<string, number>; lists: Set<string>; paddingLeft: number; workLeft: number; cutShort: () => void }

async function wordStyles(zip: ZipReader): Promise<WordStyles> {
  const doc = await xmlOf(zip, "word/styles.xml");
  const headings = new Map<string, number>();
  const lists = new Set<string>();

  for (const style of doc ? descendants(doc, "style") : []) {
    const id = attr(style, "styleId");
    const name = (attr(child(style, "name"), "val") ?? "").toLowerCase();
    const outline = attr(child(child(style, "pPr"), "outlineLvl"), "val");
    const level = name === "title" ? 1 : /^heading\s*(\d)$/.exec(name)?.[1] ?? outlineLevel(outline);

    if (id && level) headings.set(id, Math.min(6, Number(level)));

    if (id && (child(child(style, "pPr"), "numPr") || /^list (bullet|number)/.test(name))) lists.add(id);
  }

  // WHY: every added cell takes 3 characters, so by this many the text after it no longer fits.
  return { headings, lists, paddingLeft: TEXT_FULL, workLeft: WORD_WORK_MAX, cutShort: () => { zip.cut.add("word/document.xml"); } };
}

function runText(node: Element): string {
  let out = "";

  for (const el of children(node)) {
    switch (el.localName) {
      case "t": out += el.textContent ?? ""; break;
      case "tab": out += "\t"; break;
      case "br": case "cr": out += "\n"; break;
      case "noBreakHyphen": out += "-"; break;
      // WHY: Word stores a text box twice, the second time for older programs.
      case "AlternateContent": out += children(el).map(runText).find(Boolean) ?? ""; break;
      case "del": case "instrText": case "delText": case "pPr": case "rPr": break;
      default: out += runText(el);
    }
  }

  return out;
}

function wordParagraph(p: Element, styles: WordStyles): string {
  const pPr = child(p, "pPr");
  const text = runText(p).trim();

  if (!text) return "";
  const styleId = attr(child(pPr, "pStyle"), "val");
  const outline = attr(child(pPr, "outlineLvl"), "val");
  const level = (styleId && styles.headings.get(styleId)) || outlineLevel(outline);

  if (level) return `${"#".repeat(level)} ${text}`;

  if (child(pPr, "numPr") || (styleId && styles.lists.has(styleId))) return `${"  ".repeat(Math.min(8, Math.max(0, Number(attr(child(child(pPr, "numPr"), "ilvl"), "val")) || 0)))}- ${text}`;

  return text;
}

function wordTable(tbl: Element, styles: WordStyles): string {
  const rows = children(tbl, "tr").map(tr => children(tr, "tc").map(tc => fitting(oneLine(wordBlocks(tc, styles).join(" ")), styles)));

  if (!rows.length) return "";
  const width = rows.reduce((max, row) => Math.max(max, row.length), 0);
  const lines = rows.map(row => {
    const padding = Math.min(width - row.length, styles.paddingLeft);
    styles.paddingLeft -= padding;

    return tableRow([...row, ...Array(padding).fill("")]);
  });

  return fitting([lines[0], tableRow(Array(width).fill("---")), ...lines.slice(1)].join("\n"), styles);
}

function wordBlocks(container: Element, styles: WordStyles, out: string[] = []): string[] {
  for (const el of children(container)) {
    const block = el.localName === "p" ? wordParagraph(el, styles) : el.localName === "tbl" ? wordTable(el, styles) : "";

    if (block) out.push(block);
    else if (["sdt", "sdtContent", "customXml", "ins", "smartTag"].includes(el.localName)) wordBlocks(el, styles, out);
  }

  return out;
}

export async function readDocx(zip: ZipReader): Promise<string> {
  const styles = await wordStyles(zip);
  const text = new OfficeText();
  let found = false;

  for await (const doc of piecesOf(zip, "word/document.xml", "body")) {
    const body = descendants(doc, "body")[0];

    if (!body) break;
    found = true;

    for (const block of wordBlocks(body, styles)) text.add(squeeze(block));

    if (text.full) break;
  }

  if (!found) throw new OfficeError("这不是有效的 Word 文件");

  for (const [part, title] of [["footnotes", "Footnotes"], ["endnotes", "Endnotes"]] as const) {
    let count = 0;

    if (text.full) break;

    for await (const doc of piecesOf(zip, `word/${part}.xml`, part)) {
      for (const note of descendants(doc, part.slice(0, -1))) {
        const line = Number(attr(note, "id")) > 0 && wordBlocks(note, styles).join(" ");

        if (line) text.add(squeeze(`${count ? "" : `## ${title}\n`}${++count}. ${line}`), count > 1 ? "\n" : undefined);
      }

      if (text.full) break;
    }
  }

  let comments = 0;

  if (!text.full) for await (const doc of piecesOf(zip, "word/comments.xml", "comments")) {
    for (const comment of descendants(doc, "comment")) {
      const line = `- ${attr(comment, "author") ?? ""}: ${wordBlocks(comment, styles).join(" ")}`;

      if (line.length > 4) text.add(squeeze(`${comments ? "" : "## Comments\n"}${line}`), comments++ ? "\n" : undefined);
    }

    if (text.full) break;
  }

  return text.toString().trim();
}

const SHEET_ROWS_MAX = 5_000;
const SHEET_COLS_MAX = 60;

const DATE_FORMAT_IDS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 30, 36, 45, 46, 47, 50, 57]);

function isDateFormat(code: string): boolean {
  const bare = code.replace(/"[^"]*"/g, "").replace(/\[[^\]]*\]/g, "").replace(/\\./g, "");

  return /[ymdhs]/i.test(bare);
}

const EXCEL_DATE_MAX = 2_958_465;

function excelDate(serial: number, date1904: boolean): string {
  const days = date1904 ? serial + 1462 : serial < 60 ? serial + 1 : serial;
  const ms = Math.round((days - 25569) * 86_400_000);
  const iso = new Date(ms).toISOString();
  const time = iso.slice(11, 19);

  if (serial < 1) return time;

  return time === "00:00:00" ? iso.slice(0, 10) : `${iso.slice(0, 10)} ${time}`;
}

function excelNumber(raw: string): string {
  const n = Number(raw);

  return Number.isFinite(n) ? String(Number(n.toPrecision(15))) : raw;
}

function columnIndex(ref: string): number {
  let n = 0;

  for (const ch of (/^[a-z]+/i.exec(ref)?.[0] ?? "").toUpperCase()) n = n * 26 + ch.charCodeAt(0) - 64;

  return n - 1;
}

function columnName(index: number): string {
  let name = "";

  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + ((n - 1) % 26)) + name;

  return name;
}

function stringItem(si: Element): string {
  const direct = child(si, "t");

  if (direct) return direct.textContent ?? "";

  return children(si, "r").map(r => child(r, "t")?.textContent ?? "").join("");
}

interface Workbook { strings: string[]; dateStyles: boolean[]; date1904: boolean }

function cellText(c: Element, { strings, dateStyles, date1904 }: Workbook): string {
  const type = attr(c, "t");
  const v = child(c, "v")?.textContent ?? "";

  if (type === "s") return strings[Number(v)] ?? "";
  let value: string;

  if (type === "inlineStr") value = child(c, "is") ? stringItem(child(c, "is")!) : "";
  else if (type === "b") value = v === "1" ? "TRUE" : "FALSE";
  else if (type === "str" || type === "e") value = v;
  else if (v && dateStyles[Number(attr(c, "s") ?? 0)] && Number(v) >= 0 && Number(v) <= EXCEL_DATE_MAX) value = excelDate(Number(v), date1904);
  else value = v ? excelNumber(v) : "";

  if (!value && child(c, "f")?.textContent) value = `=${child(c, "f")!.textContent}`;

  return oneLine(value).slice(0, TEXT_FULL);
}

export async function readXlsx(zip: ZipReader): Promise<{ text: string; sheets: number; note?: string }> {
  const workbook = await xmlOf(zip, "xl/workbook.xml");

  if (!workbook) throw new OfficeError("这不是有效的 Excel 文件");
  const rels = await relations(zip, "xl/workbook.xml");
  const date1904 = ["1", "true"].includes(attr(descendants(workbook, "workbookPr")[0], "date1904") ?? "");
  const strings: string[] = [];

  for await (const shared of piecesOf(zip, "xl/sharedStrings.xml", "sst")) {
    for (const si of children(shared.documentElement, "si")) strings.push(oneLine(stringItem(si)).slice(0, TEXT_FULL));
  }

  const stylesDoc = await xmlOf(zip, "xl/styles.xml");
  const customFormats = new Map<number, string>();

  for (const fmt of stylesDoc ? descendants(stylesDoc, "numFmt") : []) customFormats.set(Number(attr(fmt, "numFmtId")), attr(fmt, "formatCode") ?? "");
  const cellXfs = stylesDoc ? descendants(stylesDoc, "cellXfs")[0] : undefined;
  const dateStyles = (cellXfs ? children(cellXfs, "xf") : []).map(xf => {
    const id = Number(attr(xf, "numFmtId") ?? 0);

    return DATE_FORMAT_IDS.has(id) || (customFormats.has(id) && isDateFormat(customFormats.get(id)!));
  });

  const book = { strings, dateStyles, date1904 };
  const text = new OfficeText();
  const clipped: string[] = [];
  let sheets = 0;

  for (const sheet of descendants(workbook, "sheet")) {
    const name = attr(sheet, "name") ?? "Sheet";
    const path = rels.get(relId(sheet) ?? "");

    if (!path || !zip.has(path)) continue;
    sheets++;

    if (text.full) continue;
    const hidden = attr(sheet, "state") && attr(sheet, "state") !== "visible";
    const rows: string[] = [];
    let width = 0;
    let fullWidth = 0;
    let rowCount = 0;
    let kept = 0;

    for await (const doc of piecesOf(zip, path, "sheetData")) for (const row of descendants(doc, "row")) {
      const cells: string[] = [];
      let next = 0;
      let beyond = false;

      for (const c of children(row, "c")) {
        const ref = attr(c, "r");
        const col = ref ? columnIndex(ref) : next;
        next = col + 1;

        if (col >= SHEET_COLS_MAX) {
          if (!c.textContent) continue;
          beyond = true;
          fullWidth = Math.max(fullWidth, next);
          continue;
        }

        while (cells.length < col) cells.push("");
        cells[col] = cellText(c, book);
      }

      while (cells.length && !cells.at(-1)) cells.pop();

      if (!cells.length && !beyond) continue;
      rowCount++;

      if (rowCount > SHEET_ROWS_MAX) continue;
      width = Math.max(width, cells.length);

      if (kept > TEXT_FULL) continue;
      const line = cleanText(`${attr(row, "r") ?? rowCount} | ${cells.join(" | ")}${beyond ? " | …" : ""}`);
      rows.push(line);
      kept += line.length;
    }

    const cut = zip.cut.has(path);

    if (cut) clipped.push(`「${name}」只读了前 ${Math.min(rowCount, SHEET_ROWS_MAX)} 行`);
    else if (rowCount > SHEET_ROWS_MAX) clipped.push(`「${name}」只读了前 ${SHEET_ROWS_MAX} 行（共 ${rowCount} 行）`);

    if (cut && !rowCount) continue;
    if (fullWidth) clipped.push(`「${name}」只读了前 ${SHEET_COLS_MAX} 列（共 ${fullWidth} 列）`);
    const header = `[Sheet: ${name}]${hidden ? " (hidden)" : ""} ${rowCount}${cut ? "+" : ""} rows × ${fullWidth || width} columns${fullWidth ? ` (only the first ${SHEET_COLS_MAX} are listed)` : ""}. Each line is: row number | ${Array.from({ length: Math.min(width, 26) }, (_, i) => columnName(i)).join(" | ")}${width > 26 ? " | …" : ""}`;

    text.add(rows.length ? `${header}\n${rows.join("\n")}` : `${header}\n(empty)`);
  }

  if (!sheets) throw new OfficeError("这个 Excel 文件里没有工作表");

  return { text: text.toString(), sheets, ...(clipped.length ? { note: `${clipped.join("；")}。` } : {}) };
}

function drawingParagraphs(node: Element): string[] {
  return outermost(node, "p").map(p => descendants(p, "t").map(t => t.textContent ?? "").join("").trim()).filter(Boolean);
}

function slideText(doc: Document): string {
  const tree = descendants(doc, "spTree")[0];

  if (!tree) return "";
  const titles: string[] = [];
  const body: string[] = [];

  for (const shape of outermost(tree, "sp")) {
    const type = attr(descendants(shape, "ph")[0], "type");
    const paragraphs = drawingParagraphs(child(shape, "txBody") ?? shape);

    if (!paragraphs.length) continue;

    if (type === "title" || type === "ctrTitle") titles.push(paragraphs.join(" "));
    else body.push(...paragraphs.map(text => `- ${text}`));
  }

  for (const table of outermost(tree, "tbl")) {
    const rows = children(table, "tr").map(tr => children(tr, "tc").map(tc => drawingParagraphs(tc).join(" ")));

    if (rows.length) body.push(rows.map(tableRow).join("\n"));
  }

  return [...titles.map(title => `## ${title}`), ...body].join("\n");
}

export async function readPptx(zip: ZipReader): Promise<{ text: string; slides: number }> {
  const presentation = await xmlOf(zip, "ppt/presentation.xml");

  if (!presentation) throw new OfficeError("这不是有效的 PowerPoint 文件");
  const rels = await relations(zip, "ppt/presentation.xml");
  const text = new OfficeText();
  let index = 0;

  for (const slide of descendants(presentation, "sldId")) {
    const path = rels.get(relId(slide) ?? "");

    if (!path || !zip.has(path)) continue;
    index++;
    const doc = text.full ? null : await xmlOf(zip, path);

    if (!doc) continue;
    const hidden = attr(doc.documentElement, "show") === "0";
    const lines = [`[Slide ${index}]${hidden ? " (hidden)" : ""}`, slideText(doc)];
    const notesPath = [...(await relations(zip, path)).values()].find(target => /notesSlide\d*\.xml$/.test(target));
    const notes = notesPath ? await xmlOf(zip, notesPath) : null;
    const notesText = notes ? outermost(notes.documentElement, "sp").filter(sp => attr(descendants(sp, "ph")[0], "type") === "body").flatMap(sp => drawingParagraphs(sp)).join("\n") : "";

    if (notesText) lines.push(`Speaker notes: ${notesText}`);
    text.add(squeeze(lines.filter(Boolean).join("\n")));
  }

  if (!index) throw new OfficeError("这个 PowerPoint 文件里没有幻灯片");

  return { text: text.toString().trim(), slides: index };
}
