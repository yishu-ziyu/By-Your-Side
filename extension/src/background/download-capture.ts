import { bytesToBase64 } from "../../../shared/bytes.js";
import { isLocalHostOutsidePage, isPrivateOrLocalHost } from "../../../shared/fetch.js";
import { FILE_READ_MAX_BYTES } from "../../../shared/protocol.js";
import { withTimeout } from "./timeout.js";

export interface CapturedDownloadFile {
  dataBase64: string;
  mimeType: string;
}

interface CaptureRecord extends CapturedDownloadFile {
  bytes: number;
}

// WHY: An extension port rejects messages over 64 MiB. Base64 expands 48 MiB to that size before the envelope.
const INLINE_MAX = 47 * 1024 * 1024;
const TOO_BIG_TO_SEND = "文件已保存，超过 47 MiB 的自动传输上限。请在侧栏选择文件后再分析，无需重复下载。";
const CAPTURE_TOTAL_MAX = 50 * 1024 * 1024;
const BODY_READ_TIMEOUT_MS = 10_000;
const DOCUMENT_NAME = /filename\*?=[^;]*\.(?:csv|tsv|xlsx?|docx?|pptx?|pdf|json|xml|html?|txt|md)["']?\s*(?:;|$)/i;

const REDIRECTS = [301, 302, 303, 307, 308];

const enabledTabs = new Set<number>();
const activeTokens = new Map<number, Set<string>>();
const directLinks = new Map<string, { url: string; filename?: string; pageUrl?: string; refusedHost?: string }>();

export function captureDirectLink(tabId: number, token: string, url: string, filename?: string, pageUrl?: string): void {
  if (!enabledTabs.has(tabId)) throw new Error("无法捕获下载响应，下载未执行。");
  directLinks.set(token, { url: withoutHash(url), filename, pageUrl });
}

function withoutHash(url: string): string {
  const plain = new URL(url);
  plain.hash = "";

  return plain.href;
}

function mayDownloadFrom(target: URL, from: URL, pageUrl: string | undefined): boolean {
  if (isLocalHostOutsidePage(target.hostname, pageUrl)) return false;

  // WHY: a public link may lead back to the very service the page came from, not to another one on the same machine.
  return !isPrivateOrLocalHost(target.hostname) || isPrivateOrLocalHost(from.hostname) || target.host === new URL(pageUrl!).host;
}

export function refusedRedirectHost(token: string): string | undefined {
  return directLinks.get(token)?.refusedHost;
}

interface Candidate {
  captured?: CaptureRecord;
  deferred?: DeferredBody;
  error?: string;
}

const captures = new Map<string, {tabId: number; byUrl: Map<string, Candidate>}>();
let capturedBytes = 0;

function header(params: Record<string, unknown>, name: string): string {
  const headers = Array.isArray(params.responseHeaders) ? params.responseHeaders : [];

  for (const item of headers) {
    if (!item || typeof item !== "object") continue;
    const entry = item as Record<string, unknown>;

    if (typeof entry.name === "string" && entry.name.toLowerCase() === name && typeof entry.value === "string") return entry.value;
  }

  return "";
}

function eligibleType(params: Record<string, unknown>, direct: boolean): string | null {
  if (params.responseErrorReason !== undefined || params.responseStatusCode !== 200) return null;
  const length = header(params, "content-length"), disposition = header(params, "content-disposition");
  if (length && !(Number(length) > 0 && Number(length) <= FILE_READ_MAX_BYTES)) return null;
  const mimeType = header(params, "content-type").split(";", 1)[0]!.trim().toLowerCase();
  const attachment = /^\s*attachment(?:\s*;|\s*$)/i.test(disposition);
  const readable = mimeType === "application/pdf" || mimeType === "application/json" || mimeType === "application/octet-stream"
    || /^image\/(png|jpeg|gif|webp|avif|bmp|x-icon)$/.test(mimeType)
    || mimeType.startsWith("text/") || /(?:wordprocessingml|spreadsheetml|presentationml)/.test(mimeType);

  if (!attachment && !readable) return null;

  // WHY: exports made on the fly do not state their size. Reading one holds it all in memory and holds up whoever waits for it, so only a real download of a document is read then, never a page's own stream or an unnamed blob.
  if (!length && !((attachment || direct) && (DOCUMENT_NAME.test(disposition) || readable && mimeType !== "application/octet-stream"))) return null;

  return mimeType;
}

function textBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";

  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));

  return btoa(binary);
}

async function failRequest(tabId: number, requestId: string): Promise<void> {
  await chrome.debugger.sendCommand({ tabId }, "Fetch.failRequest", { requestId, errorReason: "Aborted" }).catch(() => {});
}

async function continueResponse(tabId: number, requestId: string, responseHeaders?: unknown[], responseCode?: number): Promise<void> {
  await chrome.debugger.sendCommand({ tabId }, "Fetch.continueResponse", { requestId, ...(responseHeaders ? { responseHeaders, responseCode } : {}) }).catch(() => failRequest(tabId, requestId));
}

export async function enableDownloadBodyCapture(tabId: number, token: string): Promise<void> {
  const tokens = activeTokens.get(tabId) ?? new Set<string>();
  tokens.add(token);
  activeTokens.set(tabId, tokens);
  if (enabledTabs.has(tabId)) return;

  try {
    await chrome.debugger.sendCommand({ tabId }, "Fetch.enable", {
      patterns: [{ urlPattern: "*", requestStage: "Response" }],
    });
    enabledTabs.add(tabId);
  } catch {
    activeTokens.delete(tabId);
  }
}

export async function releaseDownloadBodyCapture(tabId: number, token: string): Promise<void> {
  directLinks.delete(token);
  const tokens = activeTokens.get(tabId);
  tokens?.delete(token);
  if (tokens?.size) return;
  activeTokens.delete(tabId);
  if (!enabledTabs.delete(tabId)) return;
  await chrome.debugger.sendCommand({ tabId }, "Fetch.disable").catch(() => {});
}

export function abandonDownloadBodyCapture(token: string): void {
  const existing = captures.get(token);
  if (!existing) return;
  for (const item of existing.byUrl.values()) capturedBytes -= item.captured?.bytes ?? 0;
  captures.delete(token);
}

export function noteDownloadBodyCaptureDetached(tabId: number): void {
  enabledTabs.delete(tabId);
  for (const token of activeTokens.get(tabId) ?? []) directLinks.delete(token);
  activeTokens.delete(tabId);

  for (const [token, capture] of captures) if (capture.tabId === tabId) abandonDownloadBodyCapture(token);
}

interface DeferredBody {
  tabId: number;
  url: string;
  mimeType: string;
  at: number;
  digest: string;
}

interface CompletedSource {
  chromeId: number;
  tabId: number;
  path: string;
  bytes: number;
  suggestedFilename: string;
  at: number;
}

const NO_ORIGINAL = "文件已保存，但没能核对这次下载的原件。请在侧栏选择文件后再分析，不要重复下载。";
const MAX_COMPLETION_AGE = 10_000;

// SAFETY: Only the absolute path Chrome supplied for the matched download is eligible. Never accept a caller's file URL.
function localFileUrl(path: string, suggested: string): string | undefined {
  const absolute = path.startsWith("/") ? path : /^[a-z]:[\\/]/i.test(path) ? "/" + path.replaceAll("\\","/") : "";
  if (!absolute || /[\\\0\r\n]/.test(absolute) || absolute.startsWith("//")) return;
  const parts = absolute.slice(1).split("/");
  if (parts.some((p, i) => !p || p === "." || p === ".." || (p.includes(":") && !(i===0 && /^[a-z]:$/i.test(p))))) return;
  const name = parts.at(-1)!.normalize();
  if (/\.(?:webloc|lnk|url|desktop|alias|scf|website)\s*$/i.test(name)) return;
  if (name !== suggested.normalize() && name.replace(/ \(\d+\)(?=\.[^.]+$|$)/, "") !== suggested.normalize()) return;
  return "file:///" + parts.map((p,i) => i===0 && /^[a-z]:$/i.test(p) ? p : encodeURIComponent(p)).join("/");
}

async function confirmedItem(source: CompletedSource, body: DeferredBody) {
  const results = await chrome.downloads.search({ id: source.chromeId });
  const item = results[0];
  if (results.length !== 1 || !item || item.id !== source.chromeId || !item.exists || item.danger !== "safe" || item.state !== "complete" || item.error) return;
  if (item.url !== body.url || item.finalUrl !== body.url || item.filename !== source.path || item.fileSize !== source.bytes || item.bytesReceived !== source.bytes) return;
  const start = Date.parse(item.startTime), end = Date.parse(item.endTime ?? "");
  const age = Date.now() - end;
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start || age < -1000 || age > MAX_COMPLETION_AGE) return;
  if (!Number.isFinite(source.at) || Math.abs(source.at-start) > 3000 || Math.abs(body.at-source.at) > 3000) return;
  return {start,end};
}

async function digestMatches(bytes:Uint8Array, header:string):Promise<boolean> {
  const checks = [...header.matchAll(/(?:^|,)\s*(sha-256|sha-384|sha-512)\s*=\s*:?([a-zA-Z0-9+/]+=*):?\s*(?=,|$)/gi)];
  if (!checks.length) return !/(?:^|,)\s*sha-(?:256|384|512)\s*=/i.test(header);
  for (const match of checks) {
    const digest = await crypto.subtle.digest(match[1]!.toUpperCase(), bytes as BufferSource);
    if (bytesToBase64(new Uint8Array(digest)) !== match[2]) return false;
  }
  return true;
}

async function readExactFile(href:string, size:number, expected:{start:number;end:number}):Promise<Uint8Array | undefined> {
  const response = await fetch(href, {redirect:"error", credentials:"omit", cache:"no-store", signal:AbortSignal.timeout(BODY_READ_TIMEOUT_MS)});
  const modified = Date.parse(response.headers.get("last-modified") ?? "");
  const length = response.headers.get("content-length");
  if (response.status !== 200 || response.redirected || response.url !== href || !response.body
    || !Number.isFinite(modified) || modified < Math.floor(expected.start / 1000) * 1000 || modified > expected.end
    || (length !== null && Number(length)!==size)) {
    await response.body?.cancel();
    return;
  }
  const reader = response.body.getReader();
  const bytes = new Uint8Array(size);
  let used = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) return used === size ? bytes : undefined;
      if (part.value.length > size-used) return;
      bytes.set(part.value,used);
      used+=part.value.length;
    }
  } finally { await reader.cancel().catch(()=>{}); }
}

type CaptureResult = {capturedFile?: CapturedDownloadFile; attachmentError?: string};
async function takeDeferred(body:DeferredBody, source:CompletedSource):Promise<CaptureResult> {
  const failed = {attachmentError: NO_ORIGINAL};
  const {bytes} = source;
  if (body.tabId !== source.tabId || !Number.isSafeInteger(bytes) || bytes <= 0) return failed;
  if (capturedBytes + bytes > CAPTURE_TOTAL_MAX) return failed;
  capturedBytes += bytes;
  try {
    const href = localFileUrl(source.path, source.suggestedFilename);
    if (!href) return failed;
    if (!await chrome.extension.isAllowedFileSchemeAccess()) return {attachmentError:"文件已保存。浏览器不允许扩展直接读取本地文件，请在侧栏选择文件后再分析，无需重复下载。"};
    const before = await confirmedItem(source,body);
    if (!before) return failed;
    const data = await readExactFile(href,bytes,before);
    if (!data || !await digestMatches(data,body.digest)) return failed;
    const after = await confirmedItem(source,body);
    if (!after || after.start!==before.start || after.end!==before.end) return failed;
    return {capturedFile:{dataBase64:bytesToBase64(data),mimeType:body.mimeType}};
  } catch { return failed; }
  finally { capturedBytes-=bytes; }
}

export async function takeDownloadBodyCapture(
  token: string,
  url: string,
  completed: boolean,
  danger: string | undefined,
  source?: CompletedSource,
): Promise<CaptureResult> {
  const candidate = captures.get(token)?.byUrl.get(url);
  abandonDownloadBodyCapture(token);
  if (!completed || danger) return {};
  if (source && source.bytes > FILE_READ_MAX_BYTES) return {attachmentError:"文件已保存，超过 50 MiB 的读取上限。请提供较小的摘录，无需重复下载。"};
  if (source && source.bytes > INLINE_MAX) return {attachmentError:TOO_BIG_TO_SEND};
  if (!candidate) return {};
  if (candidate.error) return {attachmentError:candidate.error};
  if (candidate.deferred) return source ? takeDeferred(candidate.deferred,source) : {attachmentError:NO_ORIGINAL};
  if (!candidate.captured) return {};
  const { dataBase64, mimeType } = candidate.captured;
  return {capturedFile:{dataBase64, mimeType}};
}

// WHY: A tab can continue loading stylesheets and unrelated resources while a download is armed.
// Only the URL later confirmed by Chrome is eligible, and two candidates for the same URL are ambiguous.
function reserveCandidate(token: string, tabId: number, url: string): Candidate | undefined {
  const group = captures.get(token) ?? {tabId,byUrl:new Map<string,Candidate>()};
  if (group.tabId !== tabId) return;
  captures.set(token,group);
  const previous = group.byUrl.get(url);
  if (previous) {
    capturedBytes -= previous.captured?.bytes ?? 0;
    group.byUrl.set(url,{error:NO_ORIGINAL});
    return;
  }
  if (group.byUrl.size >= 128) return;
  const candidate: Candidate = {};
  group.byUrl.set(url,candidate);
  return candidate;
}

export async function handleDownloadBodyCapture(
  tabId: number,
  params: Record<string, unknown>,
  armedToken: () => string | undefined,
): Promise<void> {
  const requestId = typeof params.requestId === "string" ? params.requestId : "";
  if (!requestId) return;
  let status: number | undefined;
  let responseHeaders: unknown[] | undefined;
  let refused = false;
  try {
    const token = enabledTabs.has(tabId) ? armedToken() : undefined;
    const direct = token ? directLinks.get(token) : undefined;
    const requestUrl = (params.request as Record<string, unknown> | undefined)?.url;
    const matchesDirect = direct && requestUrl === direct.url;
    status = Number(params.responseStatusCode);
    const location = REDIRECTS.includes(status) ? header(params, "location") : "";
    if (direct && typeof requestUrl === "string") {
      const asked = new URL(requestUrl);
      const next = location ? new URL(location, asked) : asked;
      const blocked = [asked, next].find(target => !mayDownloadFrom(target, asked, direct.pageUrl));
      if (blocked) {
        direct.refusedHost = blocked.host;
        refused = true;
        return;
      }
      if (matchesDirect) direct.url = withoutHash(next.href);
    }
    // WHY: this tab exists only to save one file. A page shown in it could send the browser anywhere, so whatever arrives is saved, never shown.
    responseHeaders = direct && status >= 200 && !location
      ? [...(Array.isArray(params.responseHeaders) ? params.responseHeaders : []).filter(item =>
        String(item.name).toLowerCase() !== "content-disposition"),
        { name: "Content-Disposition", value: direct.filename
          ? `attachment; filename*=UTF-8''${encodeURIComponent(direct.filename)}` : header(params, "content-disposition").replace(/^inline/i, "attachment") || "attachment" }]
      : undefined;
    const mimeType = token && (!direct || matchesDirect) ? eligibleType(params, !!direct) : null;
    if (!token || mimeType === null || typeof requestUrl !== "string") return;
    if (!matchesDirect && ["Stylesheet", "Font", "Script"].includes(String(params.resourceType)) && !header(params, "content-disposition")) return;
    const candidate = reserveCandidate(token, tabId, requestUrl);
    if (!candidate) return;
    // WHY: Taking the Fetch response stream would consume Chrome's original download. Wait for its completed file instead.
    if (!header(params,"content-length") || !/^(?:identity)?$/i.test(header(params,"content-encoding"))) {
      if (!/^https?:\/\//i.test(requestUrl) || params.redirectedRequestId) return;
      const digest = [header(params,"content-digest"),header(params,"digest")].filter(Boolean).join(",");
      candidate.deferred = {tabId,url:requestUrl,mimeType,at:Date.now(),digest};
      return;
    }
    if (Number(header(params,"content-length")) > INLINE_MAX) {
      candidate.error = TOO_BIG_TO_SEND;
      return;
    }
    const command = chrome.debugger.sendCommand({ tabId }, "Fetch.getResponseBody", { requestId });
    const result = await withTimeout(command, BODY_READ_TIMEOUT_MS, "download body capture timed out") as { body?: unknown; base64Encoded?: unknown };
    if (typeof result.body !== "string") return;
    const dataBase64 = result.base64Encoded === true ? result.body : textBase64(result.body);
    const actualBytes = dataBase64.length * 3 / 4 - (dataBase64.endsWith("==") ? 2 : dataBase64.endsWith("=") ? 1 : 0);
    if (!Number.isSafeInteger(actualBytes) || actualBytes <= 0 || actualBytes > FILE_READ_MAX_BYTES) return;
    if (captures.get(token)?.byUrl.get(requestUrl) !== candidate || capturedBytes + actualBytes > CAPTURE_TOTAL_MAX) return;
    if (actualBytes > INLINE_MAX) { candidate.error = TOO_BIG_TO_SEND; return; }
    candidate.captured = {bytes:actualBytes, dataBase64, mimeType};
    capturedBytes += actualBytes;
  } catch {
  } finally {
    if (refused) await failRequest(tabId, requestId);
    else await continueResponse(tabId, requestId, responseHeaders, status);
  }
}
