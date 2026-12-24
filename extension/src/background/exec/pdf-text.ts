import { PDF_TAB_READ, type PdfTabRead, type PdfTabReply } from "../../shared/pdf-tab.js";

async function shownPdf(tabId: number): Promise<string | null> {
  try {
    const [frame] = await chrome.scripting.executeScript({ target: { tabId }, injectImmediately: true, world: "ISOLATED", func: () => document.contentType });

    return frame?.result === "application/pdf" ? frame.documentId ?? null : null;
  } catch {
    return null;
  }
}

// WHY: the PDF library is two thirds of this script's size and every wake-up had to load it, so parsing lives in the offscreen page, which loads it only when a PDF is actually open.
export async function readPdfTab(tabId: number): Promise<string | null> {
  const documentId = await shownPdf(tabId);

  if (!documentId) return null;
  const message: PdfTabRead = { type: PDF_TAB_READ, documentId, url: (await chrome.tabs.get(tabId)).url ?? "" };
  const reply = await chrome.runtime.sendMessage<PdfTabRead, PdfTabReply | undefined>(message);

  if (await shownPdf(tabId) !== documentId) throw new Error("读取期间页面已刷新或关闭，请重新读取当前页面");
  if (!reply || "error" in reply) throw new Error(reply?.error ?? "这份 PDF 没读出来，请再试一次");

  return reply.text;
}
