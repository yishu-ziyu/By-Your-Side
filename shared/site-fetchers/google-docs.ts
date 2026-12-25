import { csvToMarkdownTableWithMeta, decodeHtmlEntities, htmlToCleanText } from "./text-utils.js";
import type { SiteFetchContext, SiteFetchResponse, SiteFetchResult, SiteFetcher } from "./types.js";

type GoogleDocKind = "document" | "spreadsheets" | "presentation";

interface ParsedGoogleDoc {
  kind: GoogleDocKind;
  id: string;
  userPrefix: string;
}

const GOOGLE_DOC_PATH = /^(\/u\/\d+)?\/(document|spreadsheets|presentation)\/d\/([A-Za-z0-9_-]+)(?:\/|$)/;

function parseGoogleDocUrl(url: URL): ParsedGoogleDoc | null {
  if (url.hostname.toLowerCase() !== "docs.google.com") return null;
  const match = GOOGLE_DOC_PATH.exec(url.pathname);
  if (!match) return null;
  return {
    userPrefix: match[1] ?? "",
    kind: match[2] as GoogleDocKind,
    id: match[3]!,
  };
}

function extractSheetGid(url: URL): string | null {
  const fromHash = /(?:^|[#&])gid=(\d+)/.exec(url.hash)?.[1];
  if (fromHash) return fromHash;
  const fromQuery = url.searchParams.get("gid");
  return fromQuery && /^\d+$/.test(fromQuery) ? fromQuery : null;
}

function isGoogleAuthResponse(res: SiteFetchResponse): boolean {
  try {
    const finalUrl = new URL(res.url);
    const host = finalUrl.hostname.toLowerCase();
    if (host === "accounts.google.com" || host.endsWith(".accounts.google.com")) return true;
    if (/^\/(?:ServiceLogin|v3\/signin|AccountChooser)/i.test(finalUrl.pathname)) return true;
  } catch {
  }
  const head = res.text.slice(0, 4_000);
  if (/<title[^>]*>[^<]*(?:Sign in|Google Accounts|登录)[^<]*<\/title>/i.test(head)) return true;
  if (/accounts\.google\.com\/(?:ServiceLogin|v3\/signin)/i.test(head) && /<(?:form|meta|script)/i.test(head)) return true;
  if (/id=["']gaia_loginform["']|name=["']identifier["'][^>]*accounts\.google\.com/i.test(head)) return true;
  return false;
}

function looksLikeHtml(res: SiteFetchResponse): boolean {
  if (/text\/html|application\/xhtml/i.test(res.contentType)) return true;
  return /^\s*<(?:!doctype\s+html|html\b)/i.test(res.text);
}

function extractDocTitle(html: string): string | undefined {
  const raw = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1];
  if (!raw) return undefined;
  const cleaned = decodeHtmlEntities(raw)
    .replace(/\s*-\s*Google\s+(?:Docs|Sheets|Slides)\s*$/i, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned || undefined;
}

const GOOGLE_EXPORT_HOSTS = [".googleusercontent.com"] as const;

async function fromHtml(ctx: SiteFetchContext, url: string): Promise<SiteFetchResult | null> {
  const page = await ctx.fetchSameSession({ url, method: "GET" });
  const text = page?.ok && !isGoogleAuthResponse(page) ? htmlToCleanText(page.text) : "";

  return page && text ? { text, title: extractDocTitle(page.text) ?? ctx.title, fetcherId: "google-docs", ...(page.truncated ? { partial: true } : {}) } : null;
}

async function fromExport(ctx: SiteFetchContext, url: string, read: (raw: string) => { text: string; truncated?: boolean }): Promise<SiteFetchResult | null> {
  const file = await ctx.fetchSameSession({ url, method: "GET", allowHosts: GOOGLE_EXPORT_HOSTS });

  if (!file?.ok || isGoogleAuthResponse(file) || looksLikeHtml(file)) return null;
  const { text, truncated } = read(file.text);

  return text ? { text, title: ctx.title, fetcherId: "google-docs", ...(file.truncated || truncated ? { partial: true } : {}) } : null;
}

const plainText = (raw: string) => ({ text: raw.trim() });

export const googleDocsFetcher: SiteFetcher = {
  id: "google-docs",
  match(url: URL): boolean {
    return parseGoogleDocUrl(url) !== null;
  },
  async fetch(ctx: SiteFetchContext): Promise<SiteFetchResult | null> {
    const parsed = parseGoogleDocUrl(ctx.url);
    if (!parsed) return null;
    const base = `${ctx.url.origin}${parsed.userPrefix}/${parsed.kind}/d/${parsed.id}`;
    if (parsed.kind === "document") return await fromHtml(ctx, `${base}/mobilebasic`) ?? await fromExport(ctx, `${base}/export?format=txt`, plainText);

    if (parsed.kind === "presentation") return await fromHtml(ctx, `${base}/htmlpresent`) ?? await fromExport(ctx, `${base}/export/txt`, plainText);
    const gid = extractSheetGid(ctx.url);

    return await fromExport(ctx, `${base}/export?format=csv${gid ? `&gid=${encodeURIComponent(gid)}` : ""}`, csvToMarkdownTableWithMeta) ?? await fromHtml(ctx, `${base}/htmlview`);
  },
};
