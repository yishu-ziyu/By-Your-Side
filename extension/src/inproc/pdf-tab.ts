import { loadFileRead } from "../shared/file-read.js";
import { PDF_TAB_READ, type PdfTabRead, type PdfTabReply } from "../shared/pdf-tab.js";

export function installPdfTabReader(): void {
  chrome.runtime.onMessage.addListener((message: Partial<PdfTabRead> | undefined, sender, respond: (reply: PdfTabReply) => void) => {
    if (sender.id !== chrome.runtime.id || sender.tab || message?.type !== PDF_TAB_READ) return;
    const { documentId, url, base64, verifiedGet } = message as PdfTabRead;
    void loadFileRead().then(reader => reader.pdfTabText(documentId, url, base64, verifiedGet)).then(text => respond({ text }), error => respond({ error: error instanceof Error ? error.message : String(error) }));

    return true;
  });
}
