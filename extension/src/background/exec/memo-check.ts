import { sitePage } from "../../../../shared/site-views.js";
import type { ToolContract } from "../../../../shared/protocol.js";
import { limitForPage } from "../../../../shared/automatic-read.js";
import type { TitleLimit } from "../../../../shared/memo-pages.js";

function actualLimit(url:string|undefined, rows:number|undefined, otherTitle:TitleLimit, tabId?:number, memoTitle?:boolean) {
  if (rows === undefined && !otherTitle && !memoTitle) return;
  if (!url || (rows !== undefined && (!Number.isSafeInteger(rows) || rows < 1))) throw new Error("无法确认核对范围。");
  return limitForPage({rows, otherTitle, ...(memoTitle ? {memoTitle:true} : {})},tabId,url);
}

// SAFETY: Use the browser's current tab identity. Neither a remembered page role nor the caller's starting tab can grant a read.
export function restrictMemoCheck(url: string | undefined, rows?: number, otherTitle: TitleLimit = false, tabId?: number, memoTitle?:boolean, textRows?:number): boolean {
  // WHY: An element can contain the entire list. Only the bounded snapshot can attest to which notes it read.
  if (textRows !== undefined) {
    if (!url) throw new Error("无法确认核对范围。");
    if (sitePage(url)==="memos") return true;
  }
  return actualLimit(url,rows,otherTitle,tabId,memoTitle) !== undefined;
}

type IndexReader = (params: ToolContract["page_text"]["params"], session: string) => Promise<ToolContract["page_text"]["data"]>;

export async function memoCheckView(tab: {id?: number; url?: string; title?: string}, rows: number | undefined, session: string, read: IndexReader, otherTitle: TitleLimit = false, memoTitle?:boolean, textRows?:number) {
  const limit = actualLimit(tab.url,rows,otherTitle,tab.id,memoTitle);
  if (limit === undefined) {
    if (textRows===undefined) return null;
    if (!tab.url) throw new Error("无法确认核对范围。");
    if (sitePage(tab.url)!=="memos") return null;
    if (tab.id==null) throw new Error("无法确认笔记页面。");
    const view=await read({tabId:tab.id,reviewSourceUrl:tab.url,reviewMemoTextRows:textRows},session);
    if (view.tabId!==tab.id || view.url!==tab.url || view.reviewScope!=="text" || !view.text) throw new Error("未能读取指定范围内的笔记。");
    return {tabId:tab.id,url:tab.url,text:view.text,reviewScope:"text"};
  }
  if (tab.id == null) throw new Error("无法确认核对的标签页。");
  if (limit === "title") return {tabId:tab.id, url:tab.url, text:tab.title ?? "", reviewScope:"title"};
  const view = await read({tabId:tab.id,siteView:"index",pick:{memoRows:limit}},session);
  if (view.tabId !== tab.id || view.url !== tab.url || !view.sitePreview) throw new Error("未能在原页核实笔记结构。");
  return {tabId:tab.id,url:tab.url,text:view.sitePreview,reviewScope:"counts"};
}
