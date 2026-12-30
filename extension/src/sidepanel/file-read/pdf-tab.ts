import { base64Bytes } from "../../../../shared/bytes.js";
import { getDocument, type PDFDocumentLoadingTask, type PDFDocumentProxy } from "pdfjs-dist";
import { pageItems, pdfAssets, pdfProblem } from "./pdf.js";

const PDF_TEXT_BUDGET = 14_000;
const OUTLINE_MAX = 40;
const PDF_MAX_BYTES = 150 * 1024 * 1024;
const OPEN_MAX = 2;

const open = new Map<string, Promise<PDFDocumentLoadingTask>>();
let reading = 0;

async function createTask(url: string, base64?: string, verifiedGet?: boolean): Promise<PDFDocumentLoadingTask> {
  const source = base64 ? {data:base64Bytes(base64)} : await downloadSource(url,verifiedGet);
  return getDocument({ ...source, ...pdfAssets(), disableAutoFetch: true, disableStream: true, withCredentials: true });
}

export async function openPdf(documentId: string, url: string, base64?: string, verifiedGet?: boolean, load = createTask) {
  // WHY: A network copy can differ from what the user saw. Once the original is available it must win even on a later cache hit.
  const key = JSON.stringify([documentId,url]);
  const requested = base64 || open.has(key) ? key : "get:" + key;
  let pending = open.get(requested);
  if (!pending) {
    const current = load(url,base64,verifiedGet);
    open.set(requested,current);
    pending = current;
    current.then(task => task.promise).catch(() => {
      if (open.get(requested) === current) open.delete(requested);
      void current.then(task => task.destroy()).catch(()=>{});
    });
  }
  const doc = await ready(await pending);
  const browser = open.get(key);
  if (browser && browser !== pending) return {doc:await ready(await browser),original:true};
  return {doc, original:requested === key};
}

async function downloadSource(url:string, verifiedGet?:boolean) {
  if (!verifiedGet || !/^https?:/.test(url)) throw new Error("未确认这份 PDF 可以直接读取。");
  const head = await fetch(url, { method: "HEAD", credentials: "include", signal: AbortSignal.timeout(5_000) }).catch(() => null);
  const size = head?.ok ? Number(head.headers.get("content-length") ?? 0) : 0;

  if (size > PDF_MAX_BYTES) throw new Error(`这份 PDF 有 ${Math.round(size / 1024 / 1024)} MB，超过 ${PDF_MAX_BYTES / 1024 / 1024} MB，没有解析`);
  return size > 0 ? { url: new URL(url) } : { data: await downloadCapped(url) };
}

const ready = (task: PDFDocumentLoadingTask) => task.promise.catch(error => {
  if (error?.name === "PasswordException") throw new Error("浏览器阅读器的解锁状态不能用于解析这份 PDF，未读取原文件正文。");
  throw pdfProblem(error);
});

async function downloadCapped(url: string): Promise<Uint8Array> {
  const response = await fetch(url, { credentials: "include", signal: AbortSignal.timeout(60_000) });

  if (!response.ok || !response.body) throw new Error(`下载 PDF 失败（${response.status}）`);

  return readCapped(response.body, PDF_MAX_BYTES, () => new Error(`这份 PDF 超过 ${PDF_MAX_BYTES / 1024 / 1024} MB，没有解析`));
}

async function readCapped(stream: ReadableStream<Uint8Array>, max: number, tooBig: () => Error): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  for (;;) {
    const { done, value } = await reader.read();

    if (done) break;
    total += value.length;

    if (total > max) { await reader.cancel(); throw tooBig(); }
    chunks.push(value);
  }

  const out = new Uint8Array(total);
  let at = 0;

  for (const chunk of chunks) { out.set(chunk, at); at += chunk.length; }

  return out;
}

async function outlineLines(doc: PDFDocumentProxy): Promise<string[]> {
  const outline = await doc.getOutline().catch(() => null);
  const lines: string[] = [];

  for (const item of outline ?? []) {
    if (lines.length >= OUTLINE_MAX) break;
    let page: number | null = null;

    try {
      const dest = typeof item.dest === "string" ? await doc.getDestination(item.dest) : item.dest;
      const ref = dest?.[0];

      if (ref && typeof ref === "object") page = (await doc.getPageIndex(ref)) + 1;
      else if (typeof ref === "number") page = ref + 1;
    } catch {  }

    lines.push(`- ${item.title.trim()}${page ? `（第 ${page} 页）` : ""}`);
  }

  return lines;
}

// WHY: opening the panel reads several tabs at once, and closing a document that is still being read fails that read.
export async function pdfTabText(documentId: string, url: string, base64?: string, verifiedGet?:boolean): Promise<string> {
  reading++;
  try { return await readText(documentId, url, base64, verifiedGet); } finally {
    if (!--reading) for (const [id, pending] of [...open].slice(0, -OPEN_MAX)) { open.delete(id); void pending.then(task => task.destroy()).catch(()=>{}); }
  }
}

async function readText(documentId: string, url: string, base64?: string, verifiedGet?:boolean): Promise<string> {
  const file = url.replace(/#.*$/, "");
  const {doc, original} = await openPdf(documentId, file, base64, verifiedGet);
  const start = Math.min(Math.max(Number(/#(?:.*&)?page=(\d+)/.exec(url)?.[1]) || 1, 1), doc.numPages);
  const meta = await doc.getMetadata().catch(() => null);
  const info = (meta?.info ?? {}) as Record<string, unknown>;
  const field = (key: string) => (typeof info[key] === "string" && (info[key] as string).trim()) || "";
  const head = [`[PDF 文档，共 ${doc.numPages} 页。没有元素编号；正文由 PDF 文件解析，不是截图识别。]`];

  if (!original) head.push("读取来源：浏览器未保留原文件，这是重新读取已确认的 GET 地址所得版本，可能与当前显示不同。");
  if (field("Title")) head.push(`标题：${field("Title")}`);
  if (field("Author")) head.push(`文档作者字段：${field("Author")}`);
  if (field("CreationDate")) head.push(`文件创建时间：${field("CreationDate").replace(/^D:(\d{4})(\d{2})?(\d{2})?.*$/, (_, y, m, d) => [y, m, d].filter(Boolean).join("-"))}`);

  if (start === 1) {
    const outline = await outlineLines(doc);

    if (outline.length) head.push("目录：", ...outline);
  }

  const pages: string[] = [];
  let used = head.join("\n").length;
  let page = start;
  let cutPage: number | null = null;

  for (; page <= doc.numPages && used < PDF_TEXT_BUDGET; page++) {
    const items = await pageItems(await doc.getPage(page), PDF_TEXT_BUDGET);
    const text = items.map(item => (typeof item.str === "string" ? item.str + (item.hasEOL ? "\n" : " ") : "")).join("").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
    const block = `--- 第 ${page} 页 ---\n${text || "（这一页没有可提取的文字，可能是图片）"}`;
    const room = PDF_TEXT_BUDGET - used;

    if (block.length > room) cutPage = page;
    pages.push(block.slice(0, room));
    used += block.length;
  }

  const shownEnd = page - 1;
  const tail = cutPage !== null
    ? `[第 ${cutPage} 页太长，只给了前一部分。${cutPage < doc.numPages ? `要读第 N 页起的文字，navigate 到 ${file}#page=N 再读页。` : ""}]`
    : shownEnd < doc.numPages
      ? `[以上是第 ${start}–${shownEnd} 页。要读第 N 页起的文字，navigate 到 ${file}#page=N 再读页。]`
      : `[以上读到最后一页（第 ${doc.numPages} 页）。]`;

  return [...head, ...pages, tail].join("\n");
}
