import { PDF_TAB_READ, type PdfTabRead, type PdfTabReply } from "../../shared/pdf-tab.js";
import { sendCommand } from "../debugger.js";
import { networkRingFor } from "../network-log.js";

// WHY: Leave space for base64 expansion and the extension message envelope.
const INLINE_LIMIT = 45 * 1024 * 1024;
const PDF_HINT = "可以用截图工具核对当前 PDF 可见的页面，或请用户选择这份文件。不要重新提交表单。";

const LOCAL_PICK = "浏览器未允许扩展读取本地文件。请在侧栏选择文件后再分析。";
export const isLocalPdfAddress = (url: string) => /^(?:blob:)?file:/i.test(url);

async function shownPdf(tabId: number, knownTab?: { url?: string }) {
  const tab = knownTab ?? await chrome.tabs?.get?.(tabId).catch(()=>undefined);
  const local = isLocalPdfAddress(tab?.url ?? "");
  if (local) {
    const granted = await chrome.extension?.isAllowedFileSchemeAccess?.().catch(()=>false);
    if (!granted) throw new Error(LOCAL_PICK);
  }
  const [frame] = await chrome.scripting.executeScript({
    target: { tabId }, injectImmediately: true, world: "ISOLATED",
    func: (localAllowed: boolean) => {
      if (/^(?:blob:)?file:/i.test(location.href) && !localAllowed) return {url:location.href, visible:""};
      return document.contentType === "application/pdf"
        ? {url: location.href, visible: (document.body?.innerText ?? "").trim().slice(0,14_000)} : null;
    },
    args:[local],
  }).catch(()=>[]);
  if (frame?.result?.url && isLocalPdfAddress(frame.result.url) && !local) throw new Error(LOCAL_PICK);
  if (local && !frame) throw new Error("浏览器无法读取本地页面。请在侧栏选择文件后再分析。");
  return frame?.documentId && frame.result?.url ? {documentId:frame.documentId, ...frame.result} : null;
}

type Source = { base64?:string; verifiedGet?:boolean };
const withoutFragment = (url:string) => url.split("#",1)[0]!;
function usable(code?: string) {
  if (!code || code.length > INLINE_LIMIT * 4 / 3) return undefined;
  // WHY: PDF.js searches the first 1024 bytes. Inspect only that prefix and preserve the original offsets.
  try {
    const prefix = atob(code.slice(0, Math.ceil(1024 / 3) * 4)).slice(0, 1024);
    return prefix.includes("%PDF-") ? code : undefined;
  } catch {
    return undefined;
  }
}

async function loadedPdf(tabId:number, url:string):Promise<Source> {
  const frame = (await sendCommand<{frameTree:{frame:{id:string;url:string;mimeType:string;loaderId:string}}}>(tabId, "Page.getFrameTree")).frameTree.frame;
  if (frame.mimeType !== "application/pdf" || withoutFragment(frame.url) !== withoutFragment(url)) return {};
  const request = networkRingFor(tabId)?.entries.find(e => e.requestId === frame.loaderId && e.resourceType === "document" && withoutFragment(e.url) === withoutFragment(url));
  const history = await sendCommand<{currentIndex:number; entries:Array<{transitionType:string}>}>(tabId,"Page.getNavigationHistory").catch(()=>null);
  const navigation = history?.entries[history.currentIndex]?.transitionType;
  const verifiedGet = /^https?:/.test(url) && (request ? request.method === "GET" : navigation === "typed" || navigation === "link" || navigation === "auto_bookmark");
  if (request && (request.encodedBytes ?? 0) <= INLINE_LIMIT) {
    const result = await sendCommand<{body:string;base64Encoded:boolean}>(tabId,"Network.getResponseBody",{requestId:frame.loaderId}).catch(()=>null);
    if (result?.base64Encoded && usable(result.body)) return {base64:result.body};
  }
  // SAFETY: A separately cached GET with the same address cannot stand in for a form submission.
  if (request && request.method !== "GET" || navigation === "form_submit") return {};
  if ((request?.encodedBytes ?? 0) <= INLINE_LIMIT) {
    await sendCommand(tabId,"Page.enable");
    const resource = await sendCommand<{content:string;base64Encoded:boolean}>(tabId,"Page.getResourceContent",{frameId:frame.id,url:withoutFragment(frame.url)}).catch(()=>null);
    if (resource?.base64Encoded && usable(resource.content)) return {base64:resource.content};
  }
  return {verifiedGet};
}

async function localBlob(tabId:number, documentId:string):Promise<string|undefined> {
  const [frame] = await chrome.scripting.executeScript({
    target:{tabId,documentIds:[documentId]}, injectImmediately:true, world:"ISOLATED",
    func: async (limit:number) => {
      if (location.protocol !== "blob:" || document.contentType !== "application/pdf") return null;
      const response = await fetch(location.href,{redirect:"error",signal:AbortSignal.timeout(10_000)});
      const size = Number(response.headers.get("Content-Length"));
      if (!response.ok || !Number.isSafeInteger(size) || size <= 0 || size > limit) {
        await response.body?.cancel();
        return null;
      }
      const data = new Uint8Array(await response.arrayBuffer());
      if (data.length !== size) return null;
      let binary = "";
      for (let at=0; at<data.length; at+=32768) binary+=String.fromCharCode(...data.subarray(at,at+32768));
      return btoa(binary);
    }, args:[INLINE_LIMIT],
  });
  return frame?.documentId === documentId ? usable(frame.result ?? undefined) : undefined;
}

export async function readPdfTab(tabId: number, load = loadedPdf, initialTab?: { url?: string }): Promise<string | null> {
  // WHY: reuse caller-resolved tab metadata on the initial probe to skip a redundant chrome.tabs.get round-trip while verify() below re-reads fresh state.
  const doc = await shownPdf(tabId, initialTab);
  if (!doc) return null;
  const {documentId, url} = doc;
  const source:Source = url.startsWith("blob:") ? {base64:await localBlob(tabId,documentId).catch(()=>undefined)}
    : await load(tabId,url).catch(()=>({}));
  const verify = async () => {
    const current = await shownPdf(tabId);
    if (current?.documentId !== documentId || current.url !== url) throw new Error("读取期间页面已刷新或关闭，请重新读取当前页面");
    return current;
  };
  let reply: PdfTabReply | undefined;
  const current = await verify();
  if (!source.base64 && current.visible) return "[当前 PDF 阅读器显示的文字，可能不完整]\n" + current.visible;
  if (source.base64 || source.verifiedGet) {
    const message: PdfTabRead = {type:PDF_TAB_READ,documentId,url,...source};
    reply = await chrome.runtime.sendMessage<PdfTabRead, PdfTabReply | undefined>(message).catch(()=>undefined);
  }
  const shown = await verify();
  if (reply && "text" in reply) return reply.text;
  if (shown.visible) return "[当前 PDF 阅读器显示的文字，可能不完整]\n" + shown.visible;
  throw new Error((reply?.error ?? "浏览器未提供这份 PDF 的可读原件。") + " " + PDF_HINT);
}
