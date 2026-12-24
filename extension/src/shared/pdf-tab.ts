export const PDF_TAB_READ = "pdf_tab_read";

export interface PdfTabRead { type: typeof PDF_TAB_READ; documentId: string; url: string }

export type PdfTabReply = { text: string } | { error: string };
