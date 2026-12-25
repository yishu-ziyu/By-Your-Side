import { isRecord } from "../record.js";
import { cleanSingleLine, decodeHtmlEntities, extractBalancedElement, htmlToCleanText, removeElements } from "./text-utils.js";
import type { SiteFetchContext, SiteFetchResult, SiteFetcher } from "./types.js";

type ParsedArxivRoute =
  | { kind: "abs"; paperId: string }
  | { kind: "html"; paperId: string };

interface ArxivAbsData {
  title?: string;
  authors: string[];
  dateline?: string;
  subjects?: string;
  comments?: string;
  abstractText?: string;
  pdfHref?: string;
  htmlHref?: string;
  partial?: boolean;
}

interface ArxivHtmlData {
  title?: string;
  authors: string[];
  abstractText?: string;
  bodyText: string;
  pdfHref?: string;
  htmlHref?: string;
  partial?: boolean;
}

const ARXIV_HOSTS = new Set(["arxiv.org", "www.arxiv.org", "export.arxiv.org"]);
const ARXIV_ID_PATTERN = String.raw`(?:\d{4}\.\d{4,5}|[a-z-]+(?:\.[a-z-]+)?\/\d{7})(?:v\d+)?`;
const ABS_PATH_RE = new RegExp(`^\\/abs\\/(${ARXIV_ID_PATTERN})\\/?$`, "i");
const HTML_PATH_RE = new RegExp(`^\\/html\\/(${ARXIV_ID_PATTERN})(?:\\/(?:index\\.html)?)?$`, "i");

function parseArxivRoute(url: URL): ParsedArxivRoute | null {
  if (!ARXIV_HOSTS.has(url.hostname.toLowerCase())) return null;
  const absMatch = ABS_PATH_RE.exec(url.pathname);
  if (absMatch) return { kind: "abs", paperId: absMatch[1]! };
  const htmlMatch = HTML_PATH_RE.exec(url.pathname);
  if (htmlMatch) return { kind: "html", paperId: htmlMatch[1]! };
  return null;
}

const blocksOfClass = (classPattern: string) => new RegExp(`<([a-zA-Z][a-zA-Z0-9-]*)\\b[^>]*\\bclass=["'][^"']*\\b(?:${classPattern})\\b[^"']*["'][^>]*>`, "i");

function escapeForHtmlText(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function cleanArxivMathHtml(html: string): string {
  if (!html) return "";
  let out = html.replace(/<math\b([^>]*)>([\s\S]*?)<\/math>/gi, (_full, attrs: string, inner: string) => {
    const altMatch = /\balttext=(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
    const altText = cleanSingleLine(decodeHtmlEntities(altMatch?.[1] ?? altMatch?.[2] ?? ""));
    if (altText) return ` ${escapeForHtmlText(altText)} `;

    const texMatch = /<annotation\b[^>]*encoding=["']application\/x-tex["'][^>]*>([\s\S]*?)<\/annotation>/i.exec(inner);
    const texText = cleanSingleLine(decodeHtmlEntities(texMatch?.[1] ?? ""));
    if (texText) return ` ${escapeForHtmlText(texText)} `;

    const stripped = inner
      .replace(/<annotation(?:-xml)?\b[^>]*>[\s\S]*?<\/annotation(?:-xml)?>/gi, "")
      .replace(/<\/?semantics\b[^>]*>/gi, "");
    return ` ${stripped} `;
  });
  out = out.replace(/<annotation(?:-xml)?\b[^>]*>[\s\S]*?<\/annotation(?:-xml)?>/gi, "");
  return out;
}

function stripDescriptor(rawHtml: string): string {
  return cleanSingleLine(htmlToCleanText(rawHtml.replace(/<span\b[^>]*\bclass=["'][^"']*\bdescriptor\b[^"']*["'][^>]*>[\s\S]*?<\/span>/gi, "")));
}

function parseAbsFromProbe(probed: Record<string, unknown>): ArxivAbsData | null {
  const title = cleanSingleLine(probed.title) || undefined;
  const abstractText = cleanSingleLine(probed.abstractText) || undefined;
  if (!title && !abstractText) return null;
  const authors = Array.isArray(probed.authors)
    ? probed.authors.map(cleanSingleLine).filter(Boolean)
    : [];
  return {
    title,
    authors,
    dateline: cleanSingleLine(probed.dateline) || undefined,
    subjects: cleanSingleLine(probed.subjects) || undefined,
    comments: cleanSingleLine(probed.comments) || undefined,
    abstractText,
    pdfHref: cleanSingleLine(probed.pdfHref) || undefined,
    htmlHref: cleanSingleLine(probed.htmlHref) || undefined,
  };
}

function parseHtmlFromProbe(probed: Record<string, unknown>): ArxivHtmlData | null {
  const title = cleanSingleLine(probed.title) || undefined;
  const authors = Array.isArray(probed.authors)
    ? probed.authors.map(cleanSingleLine).filter(Boolean)
    : [];
  const rawAbstract = typeof probed.abstractHtml === "string" ? probed.abstractHtml : "";
  const abstractText = rawAbstract
    ? htmlToCleanText(cleanArxivMathHtml(rawAbstract)).replace(/^Abstract\b[:.\s]*/i, "").trim() || undefined
    : undefined;
  const rawDoc = typeof probed.documentHtml === "string" ? probed.documentHtml : "";
  const cleanedDoc = rawDoc ? htmlToCleanText(cleanArxivMathHtml(removeElements(rawDoc, blocksOfClass("ltx_TOC|ltx_page_navbar|ltx_page_header|ltx_page_footer")))) : "";
  if (!title && !abstractText && !cleanedDoc) return null;
  return {
    title,
    authors,
    abstractText,
    bodyText: cleanedDoc,
    pdfHref: cleanSingleLine(probed.pdfHref) || undefined,
    htmlHref: cleanSingleLine(probed.htmlHref) || undefined,
    partial: probed.truncated === true,
  };
}

function parseAbsFromHtml(html: string, origin: string, paperId: string, truncated: boolean): ArxivAbsData | null {
  const titleHtml = extractBalancedElement(html, /<(h1)\b[^>]*\bclass=["'][^"']*\btitle\b[^"']*["'][^>]*>/i);
  const abstractHtml = extractBalancedElement(html, /<(blockquote)\b[^>]*\bclass=["'][^"']*\babstract\b[^"']*["'][^>]*>/i);
  const title = titleHtml ? stripDescriptor(titleHtml) : undefined;
  const abstractText = abstractHtml ? stripDescriptor(abstractHtml) : undefined;
  if (!title && !abstractText) return null;

  const authorsHtml = extractBalancedElement(html, /<(div)\b[^>]*\bclass=["'][^"']*\bauthors\b[^"']*["'][^>]*>/i) ?? "";
  const authorLinks = Array.from(authorsHtml.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi))
    .map(m => cleanSingleLine(htmlToCleanText(m[1] ?? "")))
    .filter(Boolean);
  const authors = authorLinks.length ? authorLinks : [stripDescriptor(authorsHtml)].filter(Boolean);

  const datelineHtml = extractBalancedElement(html, /<(div)\b[^>]*\bclass=["'][^"']*\bdateline\b[^"']*["'][^>]*>/i);
  const subjectsHtml = extractBalancedElement(html, /<(td)\b[^>]*\bclass=["'][^"']*\bsubjects\b[^"']*["'][^>]*>/i);
  const commentsHtml = extractBalancedElement(html, /<(td)\b[^>]*\bclass=["'][^"']*\bcomments\b[^"']*["'][^>]*>/i);
  const hasHtmlLink = /href=["'][^"']*\/html\//i.test(html);

  return {
    title,
    authors,
    dateline: datelineHtml ? cleanSingleLine(htmlToCleanText(datelineHtml)) || undefined : undefined,
    subjects: subjectsHtml ? cleanSingleLine(htmlToCleanText(subjectsHtml)) || undefined : undefined,
    comments: commentsHtml ? cleanSingleLine(htmlToCleanText(commentsHtml)) || undefined : undefined,
    abstractText,
    pdfHref: `${origin}/pdf/${paperId}`,
    htmlHref: hasHtmlLink ? `${origin}/html/${paperId}` : undefined,
    partial: truncated,
  };
}

function parseHtmlFromFullHtml(html: string, origin: string, paperId: string, truncated: boolean): ArxivHtmlData | null {
  const docInner = extractBalancedElement(html, /<(article)\b[^>]*\bclass=["'][^"']*\bltx_document\b[^"']*["'][^>]*>/i);
  if (!docInner) return null;

  const titleHtml = extractBalancedElement(docInner, /<(h1)\b[^>]*\bclass=["'][^"']*\bltx_title(?:_document)?\b[^"']*["'][^>]*>/i);
  const title = titleHtml ? cleanSingleLine(htmlToCleanText(cleanArxivMathHtml(titleHtml))) || undefined : undefined;

  const authorsHtml = extractBalancedElement(docInner, /<(div)\b[^>]*\bclass=["'][^"']*\bltx_authors\b[^"']*["'][^>]*>/i) ?? "";
  const personNames = Array.from(authorsHtml.matchAll(/<span\b[^>]*\bclass=["'][^"']*\bltx_personname\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/gi))
    .map(m => cleanSingleLine(htmlToCleanText(m[1] ?? "")))
    .filter(Boolean);
  const authors = personNames.length ? personNames : [cleanSingleLine(htmlToCleanText(authorsHtml))].filter(Boolean);

  const abstractInner = extractBalancedElement(docInner, /<(div)\b[^>]*\bclass=["'][^"']*\bltx_abstract\b[^"']*["'][^>]*>/i);
  const abstractText = abstractInner
    ? htmlToCleanText(cleanArxivMathHtml(abstractInner)).replace(/^Abstract\b[:.\s]*/i, "").trim() || undefined
    : undefined;

  const strippedDoc = removeElements(docInner, blocksOfClass("ltx_TOC|ltx_page_navbar|ltx_page_header|ltx_page_footer|package-alerts|ar5iv-footer|ltx_title_document|ltx_authors|ltx_abstract"));
  const bodyText = htmlToCleanText(cleanArxivMathHtml(strippedDoc));
  if (!title && !abstractText && !bodyText) return null;

  return {
    title,
    authors,
    abstractText,
    bodyText,
    pdfHref: `${origin}/pdf/${paperId}`,
    htmlHref: `${origin}/html/${paperId}`,
    partial: truncated,
  };
}

function formatAbsResult(data: ArxivAbsData, route: Extract<ParsedArxivRoute, { kind: "abs" }>, origin: string, fallbackTitle: string): SiteFetchResult {
  const sections: string[] = [];
  const heading = data.title || cleanSingleLine(fallbackTitle) || `arXiv:${route.paperId}`;
  sections.push(`# ${heading}`);

  const meta: string[] = [`arXiv: ${route.paperId}`];
  if (data.authors.length) meta.push(`Authors: ${data.authors.join(", ")}`);
  if (data.dateline) meta.push(`Submitted: ${data.dateline}`);
  if (data.subjects) meta.push(`Subjects: ${data.subjects}`);
  if (data.comments) meta.push(`Comments: ${data.comments}`);
  sections.push(meta.join("\n"));

  if (data.abstractText) {
    sections.push(`## Abstract\n\n${data.abstractText}`);
  }

  const pdfHref = data.pdfHref || `${origin}/pdf/${route.paperId}`;
  const links: Array<{ text: string; href: string }> = [{ text: "PDF", href: pdfHref }];
  const linkLabels = [`PDF (${pdfHref})`];
  if (data.htmlHref) {
    links.push({ text: "HTML", href: data.htmlHref });
    linkLabels.push(`HTML (${data.htmlHref})`);
  }
  sections.push(`Links: ${linkLabels.join(" | ")}`);

  return {
    text: sections.join("\n\n"),
    title: data.title || fallbackTitle,
    links,
    fetcherId: "arxiv",
    ...(data.partial ? { partial: true } : {}),
  };
}

function formatHtmlResult(data: ArxivHtmlData, route: Extract<ParsedArxivRoute, { kind: "html" }>, origin: string, fallbackTitle: string): SiteFetchResult {
  const sections: string[] = [];
  const heading = data.title || cleanSingleLine(fallbackTitle) || `arXiv:${route.paperId}`;
  sections.push(`# ${heading}`);

  const meta: string[] = [`arXiv: ${route.paperId}`];
  if (data.authors.length) meta.push(`Authors: ${data.authors.join(", ")}`);
  sections.push(meta.join("\n"));

  if (data.abstractText) sections.push(`## Abstract\n\n${data.abstractText}`);
  if (data.bodyText) sections.push(data.bodyText);

  const links: Array<{ text: string; href: string }> = [
    { text: "Abstract", href: `${origin}/abs/${route.paperId}` },
    { text: "PDF", href: data.pdfHref || `${origin}/pdf/${route.paperId}` },
  ];

  return {
    text: sections.join("\n\n"),
    title: data.title || fallbackTitle,
    links,
    fetcherId: "arxiv",
    ...(data.partial ? { partial: true } : {}),
  };
}

export const arxivFetcher: SiteFetcher = {
  id: "arxiv",
  match(url: URL): boolean {
    return parseArxivRoute(url) !== null;
  },
  async fetch(ctx: SiteFetchContext): Promise<SiteFetchResult | null> {
    const route = parseArxivRoute(ctx.url);
    if (!route) return null;

    const probed = await ctx.readPageProbe<unknown>({ kind: "arxiv-page" });
    if (isRecord(probed)) {
      if (route.kind === "html" && probed.kind === "html") {
        const parsed = parseHtmlFromProbe(probed);
        if (parsed) return formatHtmlResult(parsed, route, ctx.url.origin, ctx.title);
      }
      if (route.kind === "abs" && probed.kind === "abs") {
        const parsed = parseAbsFromProbe(probed);
        if (parsed) return formatAbsResult(parsed, route, ctx.url.origin, ctx.title);
      }
    }

    const res = await ctx.fetchSameSession({ url: ctx.url.href, method: "GET" });
    if (!res?.ok || !res.text.trim()) return null;

    if (route.kind === "abs") {
      const parsed = parseAbsFromHtml(res.text, ctx.url.origin, route.paperId, Boolean(res.truncated));
      return parsed ? formatAbsResult(parsed, route, ctx.url.origin, ctx.title) : null;
    }
    const parsed = parseHtmlFromFullHtml(res.text, ctx.url.origin, route.paperId, Boolean(res.truncated));
    return parsed ? formatHtmlResult(parsed, route, ctx.url.origin, ctx.title) : null;
  },
};
