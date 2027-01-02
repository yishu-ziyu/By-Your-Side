import { MAX_MEMO_ROWS } from "../../../../shared/memo-scope.js";
import { probeMemos } from "./site-fetchers/flomo-view.js";
import { probeZhihu } from "./site-fetchers/zhihu-view.js";
import { collectionPage, type CollectionKind, type CollectionRead, type ReadOptions, type SiteCollection } from "../../../../shared/site-collections.js";
import { probeBili } from "./site-fetchers/bilibili.js";
import { probeNotes } from "./site-fetchers/rednote.js";
import { probeRepository } from "./site-fetchers/github-view.js";
import { LEAD_SESSION_ID } from "../../../../shared/protocol.js";
import type { ToolContract } from "../../../../shared/protocol.js";
import { canUsePageIndex, sitePage, sitePreview, type SiteView } from "../../../../shared/site-views.js";
import { probeXThread } from "./site-fetchers/probes.js";
import { probeYouTube } from "./site-fetchers/youtube.js";
import { assertNoPendingDialog } from "../page-events.js";
import { resolveReadableTab } from "../state.js";
import { readPdfTab } from "./pdf-text.js";
import { trySiteFetchers } from "./site-fetchers/host.js";

async function readView(tabId: number, url: string, mode: CollectionRead = "read", pick: ReadOptions = {}): Promise<SiteView | null> {
  const kind = sitePage(url);
  if (!kind) return null;
  const target = { tabId };
  const page = collectionPage(new URL(url));
  if (page) {
    const func: (p: CollectionKind, mode: CollectionRead, pick: ReadOptions) => SiteCollection | null =
      page === "memos" ? probeMemos : page.startsWith("zh") ? probeZhihu : page.startsWith("bili") ? probeBili
      : page.startsWith("note") ? probeNotes : probeRepository;
    const [response] = await chrome.scripting.executeScript({ target, injectImmediately: true, world: "ISOLATED", func, args: [page, mode, pick] });
    return response?.result?.url === url && response.result.page === page ? response.result : null;
  }
  if (kind === "video" || kind === "videos") {
    const [result] = await chrome.scripting.executeScript({ target, injectImmediately: true, world: "ISOLATED", func: probeYouTube, args: [mode, pick.seenIds ?? []] });
    return result?.result?.url === url && result.result.kind === kind ? result.result : null;
  }
  const [result] = await chrome.scripting.executeScript({ target, injectImmediately: true, world: "ISOLATED", func: probeXThread, args: [mode] });
  const x = result?.result;
  if (!x || x.url !== url) return null;
  return { kind: "x", url, posts: x.tweets, nearby: x.nearby, ...(kind === "profile" && x.profile ? { profile: x.profile } : {}) };
}

// WHY: Apply an authorised text range inside the page, before the ordinary snapshot can include other notes or the editor.
async function rangedMemoText(tabId:number,url:string,rows:number,max:number) {
  if (!Number.isInteger(rows) || rows<1 || rows>MAX_MEMO_ROWS) throw new Error("笔记范围无效。");
  const view=await readView(tabId,url,"read",{memoRows:rows,section:"text"});
  if (view?.kind!=="collection" || view.page!=="memos" || view.url!==url || view.memoRows!==rows ||
      !view.items.length || view.items.length>rows || view.items.some((item,i)=>item.position!==i+1 || typeof item.title!=="string") ||
      (await chrome.tabs.get(tabId)).url!==url) {
    throw new Error("笔记页面已变化，未读取其他内容。");
  }
  const lines=view.items.map(({position,date,label,title,nextOffset,id})=>
    `[${position} | ${date} | ${label}]\n${title}${nextOffset?"\n[Note shortened. Continue memoId="+id+" at offset "+nextOffset+".]":""}`);
  const text=[`[Newest saved notes: ${lines.length} of ${rows} requested. No drafts.]`,...lines].join("\n");
  return {tabId,url,text:text.slice(0,max),totalChars:text.length,reviewScope:"text" as const};
}

export async function pageText(params: ToolContract["page_text"]["params"], sessionId: string = LEAD_SESSION_ID): Promise<ToolContract["page_text"]["data"]> {
  const tab = await resolveReadableTab(params.tabId, sessionId);

  if (tab.id == null) throw new Error("工作标签页无效");
  if (params.reviewSourceUrl !== undefined && tab.url !== params.reviewSourceUrl) throw new Error("读取目标已经切换。");
  assertNoPendingDialog(tab.id);
  const max = params.max ?? 12_000;
  if (params.reviewMemoTextRows!==undefined && params.siteView!=="index" && tab.url && sitePage(tab.url)==="memos") {
    return rangedMemoText(tab.id,tab.url,params.reviewMemoTextRows,max);
  }

  if (params.siteView && params.siteView !== "preview") {
    const empty = { text: "", totalChars: 0, tabId: tab.id, url: tab.url };
    if (!tab.url || (params.siteView === "index" && !canUsePageIndex(tab.url))) return empty;
    const view = await readView(tab.id, tab.url, params.siteView, params.pick).catch(() => null);
    if (!view || (await chrome.tabs.get(tab.id)).url !== tab.url) return empty;
    if (params.siteView === "index") return { ...empty, sitePreview: sitePreview(view) };
    return { ...empty, siteView: view };
  }
  const pdf = await readPdfTab(tab.id, undefined, tab);

  if (pdf !== null) return { text: pdf.slice(0, max), totalChars: pdf.length, tabId: tab.id, url: tab.url, title: tab.title, source: "pdf" };

  const kind = tab.url && sitePage(tab.url);
  const withPreview = params.siteView === "preview" && tab.url && (kind === "video" || kind === "videos");
  const fetched = await trySiteFetchers(tab, max);

  if (fetched) {
    return {
      text: fetched.text,
      totalChars: fetched.totalChars,
      tabId: tab.id,
      url: fetched.url,
      title: fetched.title,
      ...(fetched.links?.length ? { links: fetched.links } : {}),
      source: "site-fetcher",
    };
  }

  const [value, view] = await Promise.all([
    readDocument(tab.id, max),
    withPreview && tab.url ? readView(tab.id, tab.url).catch(() => null) : null,
  ]);

  if (!value) throw new Error("读不到这个页面的正文");
  if (value.url !== (await chrome.tabs.get(tab.id)).url || value.url !== tab.url) throw new Error("读取期间页面已切换，请重新读取当前页面。");

  const supplemental = view && view.url === value.url ? sitePreview(view) : "";
  return { ...value, tabId: tab.id, source: "dom", ...(supplemental ? { sitePreview: supplemental } : {}) };
}

async function readDocument(tabId: number, max: number) {
  const target = { tabId };
  const read = async () => {
    const [reply] = await chrome.scripting.executeScript({
      target, injectImmediately: true, world: "ISOLATED",
      func: (limit: number) => window.__sideagent?.readMainText?.(limit), args: [max],
    });
    return reply?.result && { ...reply.result, documentId:reply.documentId };
  };
  const ready = await read();

  if (ready) return ready;
  await chrome.scripting.executeScript({ target, injectImmediately: true, world: "ISOLATED", files: ["content-snapshot.js"] });
  return read();
}
