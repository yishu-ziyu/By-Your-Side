import { plainError } from "../../../../shared/user-facing.js";
import { AbortException, getDocument, GlobalWorkerOptions, PDFWorker, type PDFDocumentProxy, type PDFPageProxy } from "pdfjs-dist";
import { FILE_PAGE_IMAGES_MAX, FILE_TEXT_MAX } from "../../../../shared/protocol.js";
import { breathe } from "./breathe.js";
import { cleanText } from "./text.js";

export class PdfError extends Error {}

const EMPTY_PAGE_CHARS = 16;

const PAGE_IMAGE_EDGE = 1600;

// WHY: every kept character needs at most one item, plus one for a line end or a gap around it.
const PAGE_ITEMS_MAX = 3 * FILE_TEXT_MAX;

// WHY: a compressed page can unpack to any amount of work inside pdf.js, which has no limit of its own; only time bounds it. A 5,000-page book takes a fraction of this.
const READ_MS_MAX = 5 * 60_000;

// WHY: pdf.js keeps every drawing step of a page in memory; 5 million steps already mean tens of MB of drawing commands on one page and over 1 GB while drawing them.
const PAGE_STEPS_MAX = 5_000_000;

class PageTooComplex extends Error {}

interface PageItem { str?: string; hasEOL?: boolean; transform?: number[]; width?: number }

const visibleLength = (text: string): number => text.replace(/[\s\x00-\x1f\x7f]/g, "").length;

export async function pageItems(page: PDFPageProxy, enough: number): Promise<PageItem[]> {
  const reader = (page.streamTextContent() as ReadableStream<{ items: PageItem[] }>).getReader();
  const items: PageItem[] = [];
  let visible = 0;

  for (;;) {
    const { done, value } = await reader.read();

    if (done) return items;

    for (const item of value.items) {
      items.push(item);
      visible += visibleLength(item.str ?? "");
    }

    if (visible < enough && items.length < PAGE_ITEMS_MAX) continue;
    void reader.cancel(new AbortException("enough text")).catch(() => {});

    return items;
  }
}

function pageText(items: readonly PageItem[]): string {
  const out: string[] = [];
  let last = "";
  let lastEnd: number | null = null;
  let lastY: number | null = null;
  const put = (text: string): void => { if (text) { out.push(text); last = text.at(-1)!; } };

  for (const item of items) {
    if (typeof item.str !== "string") continue;
    const [scaleX = 1, , , scaleY = 1, x = 0, y = 0] = item.transform ?? [];
    const size = Math.max(Math.abs(scaleX), Math.abs(scaleY), 1);

    if (lastY !== null && Math.abs(y - lastY) > size * 0.8 && last !== "\n") put("\n");
    else if (lastEnd !== null && x - lastEnd > size * 0.25 && !/\s/.test(last) && !/^\s/.test(item.str)) {
      const cjk = /[　-鿿＀-￯]/.test(last) || /^[　-鿿＀-￯]/.test(item.str);

      if (!cjk) put(" ");
    }

    put(item.str);
    lastEnd = x + (item.width ?? 0);
    lastY = y;

    if (item.hasEOL) { put("\n"); lastEnd = null; }
  }

  return cleanText(out.join("")).replace(/(?<![ \t])[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

function looksBlank(canvas: HTMLCanvasElement): boolean {
  const probe = document.createElement("canvas");
  probe.width = 64;
  probe.height = Math.max(1, Math.round(64 * canvas.height / canvas.width));
  const context = probe.getContext("2d", { willReadFrequently: true });

  if (!context) return false;
  context.drawImage(canvas, 0, 0, probe.width, probe.height);
  const { data } = context.getImageData(0, 0, probe.width, probe.height);
  let ink = 0;

  for (let i = 0; i < data.length; i += 4) if (data[i]! + data[i + 1]! + data[i + 2]! < 720) ink++;

  return ink / (data.length / 4) < 0.002;
}

async function renderPage(doc: PDFDocumentProxy, pageNumber: number): Promise<string | null | undefined> {
  const page = await doc.getPage(pageNumber);
  const base = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: PAGE_IMAGE_EDGE / Math.max(base.width, base.height) });
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(viewport.width);
  canvas.height = Math.round(viewport.height);
  const context = canvas.getContext("2d");

  if (!context) throw new PdfError("画不出这一页");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  const drawing = page.render({
    canvas, canvasContext: context, viewport, intent: "print",
    operationsFilter: (_, steps?: { fnArray: number[] }) => { if (steps && steps.fnArray.length > PAGE_STEPS_MAX) throw new PageTooComplex(); return true; },
  });
  drawing.onContinue = (next: () => void) => { void breathe().then(next); };

  try {
    await drawing.promise;
  } catch (error) {
    if (error instanceof PageTooComplex) return undefined;

    throw error;
  } finally {
    page.cleanup();
  }

  if (looksBlank(canvas)) return null;
  const dataUrl = canvas.toDataURL("image/jpeg", 0.82);

  return dataUrl.slice(dataUrl.indexOf(",") + 1);
}

export interface PdfRead {
  text: string;
  pages: number;
  pageImages: Array<{ page: number; mimeType: "image/jpeg"; dataBase64: string }>;
  cut: boolean;
  note?: string;
}

export function pdfAssets() {
  GlobalWorkerOptions.workerSrc ||= chrome.runtime.getURL("pdf.worker.mjs");

  return { cMapUrl: chrome.runtime.getURL("pdfjs/cmaps/"), cMapPacked: true, standardFontDataUrl: chrome.runtime.getURL("pdfjs/standard_fonts/") };
}

export function pdfProblem(error: unknown): Error {
  const name = (error as { name?: string } | null)?.name;

  if (name === "PasswordException") return new PdfError("PDF 加了密码，先在电脑上去掉密码再附上");

  return new PdfError(name === "InvalidPDFException" ? "这不是有效的 PDF 文件，或者文件已损坏" : `读不了这份 PDF：${plainError(error, "文件可能已损坏或被加密")}`);
}

async function readPage(doc: PDFDocumentProxy, pageNumber: number, enough: number): Promise<{ text: string; cut: boolean }> {
  const page = await doc.getPage(pageNumber);
  const items = await pageItems(page, enough);
  page.cleanup();

  return { text: pageText(items), cut: items.length >= PAGE_ITEMS_MAX };
}

export async function readPdf(bytes: Uint8Array, onProgress: (fraction: number) => void): Promise<PdfRead> {
  const assets = pdfAssets();
  const worker = new PDFWorker();
  const task = getDocument({ data: bytes, worker, ...assets });
  let late = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<undefined>(resolve => { timer = setTimeout(() => { late = true; resolve(undefined); }, READ_MS_MAX); });
  const inTime = async <T>(work: () => Promise<T>): Promise<T | undefined> => late ? undefined : Promise.race([work(), deadline]);

  try {
    const doc = await inTime(() => task.promise.catch(error => { throw pdfProblem(error); }));

    if (!doc) throw new PdfError("内容太复杂，一直打不开");
    const blocks: string[] = [];
    const empty: number[] = [];
    let kept = 0;
    let read = 0;
    let cut = false;

    while (read < doc.numPages) {
      const n = read + 1;
      const page = await inTime(() => readPage(doc, n, Math.max(EMPTY_PAGE_CHARS, FILE_TEXT_MAX + 1 - kept)));

      if (!page) break;
      read = n;
      cut ||= page.cut;
      const isEmpty = page.text.replace(/\s/g, "").length < EMPTY_PAGE_CHARS;

      if (isEmpty) empty.push(n);

      if (kept <= FILE_TEXT_MAX) {
        const header = `[Page ${n}]\n`;
        blocks.push(header + page.text);
        kept += header.length + (isEmpty ? 0 : page.text.length);
      }

      onProgress(n / doc.numPages * 0.85);
    }

    const pageImages: PdfRead["pageImages"] = [];
    const blank: number[] = [];
    let unrendered = 0;

    for (const n of empty) {
      const image = pageImages.length < FILE_PAGE_IMAGES_MAX ? await inTime(() => renderPage(doc, n)) : undefined;

      if (image === undefined) { unrendered++; continue; }

      if (image) pageImages.push({ page: n, mimeType: "image/jpeg", dataBase64: image });
      else blank.push(n);
      onProgress(0.85 + (pageImages.length + blank.length) / Math.min(empty.length, FILE_PAGE_IMAGES_MAX + blank.length) * 0.15);
    }

    for (const n of blank) if (n <= blocks.length) blocks[n - 1] = `[Page ${n}]\n(blank page)`;
    const blankPages = new Set(blank);
    const scanned = empty.filter(n => !blankPages.has(n));
    const notes = [
      read < doc.numPages ? `只读了前 ${read} 页（共 ${doc.numPages} 页）。` : "",
      scanned.length ? `${scanned.length === doc.numPages ? "整份 PDF" : `第 ${compactRanges(scanned)} 页`}没有文字层（像是扫描件或图片）。${pageImages.length ? `其中 ${pageImages.length} 页画成了图附上。` : ""}${unrendered > 0 ? `另有 ${unrendered} 页没画，读不到内容。` : ""}` : "",
    ].join("");

    return { text: blocks.join("\n\n"), pages: doc.numPages, pageImages, cut: cut || read < doc.numPages, ...(notes ? { note: notes } : {}) };
  } finally {
    clearTimeout(timer);
    // WHY: closing the document waits for the worker to answer, and a worker still busy with a page would not.
    if (late) worker.destroy();
    else void task.destroy().catch(() => {}).finally(() => worker.destroy());
  }
}

function compactRanges(pages: number[]): string {
  const out: string[] = [];

  for (let i = 0; i < pages.length;) {
    let j = i;

    while (j + 1 < pages.length && pages[j + 1] === pages[j]! + 1) j++;
    out.push(i === j ? String(pages[i]) : `${pages[i]}–${pages[j]}`);
    i = j + 1;
  }

  return out.join("、");
}
