export const PDF_TAB_READ = "pdf_tab_read";

export interface PdfTabRead { type: typeof PDF_TAB_READ; documentId: string; url: string; base64?: string; verifiedGet?: boolean }

export type PdfTabReply = { text: string } | { error: string };
