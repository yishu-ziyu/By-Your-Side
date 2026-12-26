import { isRecord } from "../record.js";
import { asString, cleanSingleLine, htmlToCleanText } from "./text-utils.js";
import type { SiteFetchContext, SiteFetchResult, SiteFetcher } from "./types.js";

type ParsedXRoute =
  | { kind: "status"; handle: string; statusId: string }
  | { kind: "article"; handle: string; articleId: string };

interface QuotedTweet {
  details?: string;
  authorName?: string;
  authorHandle?: string;
  timestamp?: string;
  text: string;
}

interface TweetItem {
  details?: string;
  statusId?: string;
  authorName?: string;
  authorHandle?: string;
  timestamp?: string;
  text: string;
  quoted?: QuotedTweet;
}

interface XArticleItem {
  title?: string;
  authorName?: string;
  authorHandle?: string;
  timestamp?: string;
  body: string;
}

const X_HOSTS = new Set(["x.com", "www.x.com", "twitter.com", "www.twitter.com", "mobile.x.com"]);

function parseXRoute(url: URL): ParsedXRoute | null {
  if (!X_HOSTS.has(url.hostname.toLowerCase())) return null;
  const statusMatch = /^\/([^/]+)\/status\/(\d+)(?:\/(?:photo|video)\/\d+)?\/?$/i.exec(url.pathname);
  if (statusMatch) {
    return { kind: "status", handle: statusMatch[1]!, statusId: statusMatch[2]! };
  }
  const articleMatch = /^\/([^/]+)\/article\/(\d+)\/?$/i.exec(url.pathname);
  if (articleMatch) {
    return { kind: "article", handle: articleMatch[1]!, articleId: articleMatch[2]! };
  }
  return null;
}

function formatAuthorLabel(name?: string, handle?: string): string {
  if (name && handle && name.toLowerCase() !== handle.toLowerCase()) return `${name} (${handle})`;
  return name || handle || "Unknown";
}

function postDetails(raw: Record<string, unknown>): string {
  const perm = typeof raw.permalink === "string" && /^https:\/\/x\.com\/\w+\/status\/\d+$/.test(raw.permalink) ? raw.permalink : "";
  const photos = Array.isArray(raw.photos) ? raw.photos.filter(v => typeof v === "string" && v.startsWith(perm + "/photo/")).slice(0, 4) : [];
  return [perm, photos.length && perm ? "Photos: " + photos.join(" ") : "", raw.videos ? "Video present" : "",
    raw.needsExpansion ? "Text truncated on page" : ""].filter(Boolean).join(" | ");
}

function parseQuoted(raw: unknown): QuotedTweet | undefined {
  if (!isRecord(raw)) return undefined;
  const text = asString(raw.text);
  if (!text && !postDetails(raw)) return undefined;
  const authorName = cleanSingleLine(raw.authorName) || undefined;
  const authorHandle = cleanSingleLine(raw.authorHandle) || undefined;
  const timestamp = cleanSingleLine(raw.timestamp) || undefined;
  return { authorName, authorHandle, timestamp, text, details: postDetails(raw) };
}

function parseArticle(raw: unknown): XArticleItem | null {
  if (!isRecord(raw)) return null;
  const html = typeof raw.html === "string" ? raw.html : "";
  const cleanedHtml = html ? htmlToCleanText(html) : "";
  const body = cleanedHtml || asString(raw.text);
  if (!body) return null;
  const title = cleanSingleLine(raw.title) || undefined;
  const authorName = cleanSingleLine(raw.authorName) || undefined;
  const authorHandle = cleanSingleLine(raw.authorHandle) || undefined;
  const timestamp = cleanSingleLine(raw.timestamp) || undefined;
  return { title, authorName, authorHandle, timestamp, body };
}

function dedupeKey(tweet: TweetItem): string {
  const handle = (tweet.authorHandle ?? tweet.authorName ?? "").toLowerCase();
  const body = tweet.text.replace(/\s+/g, " ").trim().toLowerCase();
  const quoted = (tweet.quoted?.text ?? "").replace(/\s+/g, " ").trim().toLowerCase();
  return `${handle}|${body}|${quoted}`;
}

function parseTweets(raw: unknown): TweetItem[] {
  if (!Array.isArray(raw)) return [];
  const seenIds = new Set<string>();
  const seenContent = new Set<string>();
  const out: TweetItem[] = [];

  for (const item of raw) {
    if (!isRecord(item)) continue;
    const text = asString(item.text);
    const quoted = parseQuoted(item.quoted);
    if (!text && !quoted && !postDetails(item)) continue;

    const statusId = cleanSingleLine(item.statusId) || undefined;
    const authorName = cleanSingleLine(item.authorName) || undefined;
    const authorHandle = cleanSingleLine(item.authorHandle) || undefined;
    const timestamp = cleanSingleLine(item.timestamp) || undefined;
    const parsed: TweetItem = { statusId, authorName, authorHandle, timestamp, text, quoted, details: postDetails(item) };

    if (statusId && seenIds.has(statusId)) continue;
    const key = dedupeKey(parsed);
    if (!statusId && seenContent.has(key)) continue;

    if (statusId) seenIds.add(statusId);
    seenContent.add(key);
    out.push(parsed);
  }
  return out;
}

function formatTweetBlock(tweet: TweetItem, isFocal: boolean): string {
  const lines: string[] = [];
  const author = formatAuthorLabel(tweet.authorName, tweet.authorHandle);
  const metaParts = [author];
  if (tweet.timestamp) metaParts.push(tweet.timestamp);
  const focalTag = isFocal ? " [Focal]" : "";
  lines.push(`## ${metaParts.join(" · ")}${focalTag}`);
  if (tweet.details) lines.push(tweet.details);
  if (tweet.text) lines.push(tweet.text);
  if (tweet.quoted) {
    const quoteAuthor = formatAuthorLabel(tweet.quoted.authorName, tweet.quoted.authorHandle);
    const quoteHeader = tweet.quoted.timestamp ? `${quoteAuthor} · ${tweet.quoted.timestamp}` : quoteAuthor;
    const quotedLines = tweet.quoted.text.split("\n").map(line => `> ${line}`);
    lines.push(`> Quoted ${quoteHeader}:\n${tweet.quoted.details ? "> " + tweet.quoted.details + "\n" : ""}${quotedLines.join("\n")}`);
  }
  return lines.join("\n\n");
}

function buildTitleFromTweet(tweet: TweetItem, fallbackTitle: string): string {
  if (fallbackTitle.trim()) return fallbackTitle.trim();
  const author = formatAuthorLabel(tweet.authorName, tweet.authorHandle);
  const snippet = (tweet.text || tweet.quoted?.text || "").split("\n")[0]?.slice(0, 80) ?? "";
  return snippet ? `${author}: ${snippet}` : author;
}

export const xFetcher: SiteFetcher = {
  id: "x",
  match(url: URL): boolean {
    return parseXRoute(url) !== null;
  },
  async fetch(ctx: SiteFetchContext): Promise<SiteFetchResult | null> {
    const route = parseXRoute(ctx.url);
    if (!route) return null;

    const probed = await ctx.readPageProbe<unknown>({ kind: "x-thread" });
    if (!isRecord(probed) || (probed.url && probed.url !== ctx.url.href)) return null;

    const article = parseArticle(probed.article);
    const tweets = parseTweets(probed.tweets);
    if (!article && tweets.length === 0) return null;

    const sections: string[] = [];
    if (article) {
      const heading = article.title || ctx.title || "X Article";
      sections.push(`# ${heading}`);
      const meta: string[] = [];
      if (article.authorName || article.authorHandle) {
        meta.push(`Author: ${formatAuthorLabel(article.authorName, article.authorHandle)}`);
      }
      if (article.timestamp) meta.push(`Published: ${article.timestamp}`);
      if (meta.length) sections.push(meta.join(" | "));
      sections.push(article.body);

      const extraTweets = tweets.filter(t => !t.text || !article.body.includes(t.text));
      if (extraTweets.length) {
        const focalId = route.kind === "status" ? route.statusId : undefined;
        sections.push(extraTweets.map(t => formatTweetBlock(t, Boolean(focalId && t.statusId === focalId))).join("\n\n"));
      }
      return {
        text: sections.join("\n\n"),
        title: article.title || ctx.title || heading,
        fetcherId: "x",
      };
    }

    const focalId = route.kind === "status" ? route.statusId : undefined;
    const focalTweet = focalId ? tweets.find(t => t.statusId === focalId) : tweets[0];
    if (!focalTweet) return null;
    const markFocal = Boolean(focalId);
    const rendered = tweets.map(t => formatTweetBlock(t, markFocal && t === focalTweet));

    return {
      text: rendered.join("\n\n"),
      title: buildTitleFromTweet(focalTweet, ctx.title),
      fetcherId: "x",
    };
  },
};
