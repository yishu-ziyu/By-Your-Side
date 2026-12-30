import type { ToolContract } from "../../../../shared/protocol.js";
import { sitePage } from "../../../../shared/site-views.js";

// SAFETY: Determine the scope from the actual target at read time. A separate form in the same task still needs its normal checks.
export function restrictMemoCheck(url: string | undefined, rows?: number): boolean {
  if (rows === undefined) return false;
  if (!url || !Number.isSafeInteger(rows) || rows < 1) throw new Error("无法确认核对范围。");
  return sitePage(url) === "memos";
}

type IndexReader = (params: ToolContract["page_text"]["params"], session: string) => Promise<ToolContract["page_text"]["data"]>;

export async function memoCheckView(tab: {id?: number; url?: string}, rows: number | undefined, session: string, read: IndexReader) {
  if (!restrictMemoCheck(tab.url, rows)) return null;
  if (tab.id == null) throw new Error("无法确认笔记标签页。");
  const view = await read({tabId:tab.id,siteView:"index",pick:{memoRows:rows}}, session);
  if (view.tabId !== tab.id || view.url !== tab.url || !view.sitePreview) throw new Error("未能在原页核实笔记结构。");
  return {tabId:tab.id,url:tab.url,text:view.sitePreview,reviewScope:"counts"};
}
