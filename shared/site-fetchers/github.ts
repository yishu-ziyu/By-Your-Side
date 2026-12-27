import { isRecord } from "../record.js";
import { asString } from "./text-utils.js";
import type { SiteFetchContext, SiteFetchResponse, SiteFetchResult, SiteFetcher } from "./types.js";

type ParsedGitHubRoute =
  | { kind: "blob"; owner: string; repo: string; ref: string; filePath: string }
  | { kind: "pr-diff"; owner: string; repo: string; num: string }
  | { kind: "conversation"; owner: string; repo: string; kindPath: "issues" | "pull"; num: string };

interface GitHubComment {
  author?: string;
  createdAt?: string;
  body: string;
  path?: string;
}

interface GitHubConversation {
  title?: string;
  state?: string;
  author?: string;
  body?: string;
  comments: GitHubComment[];
}

function parseGitHubRoute(url: URL): ParsedGitHubRoute | null {
  if (url.hostname.toLowerCase() !== "github.com") return null;
  const blobMatch = /^\/([^/]+)\/([^/]+)\/blob\/([^/]+)\/(.+)$/.exec(url.pathname);
  if (blobMatch) {
    return { kind: "blob", owner: blobMatch[1]!, repo: blobMatch[2]!, ref: blobMatch[3]!, filePath: blobMatch[4]! };
  }
  const prDiffMatch = /^\/([^/]+)\/([^/]+)\/pull\/(\d+)\/(?:files|changes)(?:\/.*)?$/.exec(url.pathname);
  if (prDiffMatch) {
    return { kind: "pr-diff", owner: prDiffMatch[1]!, repo: prDiffMatch[2]!, num: prDiffMatch[3]! };
  }
  const convMatch = /^\/([^/]+)\/([^/]+)\/(issues|pull)\/(\d+)\/?$/.exec(url.pathname);
  if (convMatch) {
    return { kind: "conversation", owner: convMatch[1]!, repo: convMatch[2]!, kindPath: convMatch[3] as "issues" | "pull", num: convMatch[4]! };
  }
  return null;
}

function isGitHubAuthHtml(res: SiteFetchResponse): boolean {
  const head = res.text.slice(0, 4_000);
  if (/text\/html/i.test(res.contentType) && /Sign in to GitHub|name=["']login["']|id=["']login_field["']/i.test(head)) {
    return true;
  }
  return /<title[^>]*>Sign in to GitHub/i.test(head);
}

function extractRawLines(probed: unknown): string[] | null {
  if (!isRecord(probed)) return null;
  if (Array.isArray(probed.blobRawLines) && probed.blobRawLines.every((x): x is string => typeof x === "string")) {
    return probed.blobRawLines;
  }
  return null;
}

function collectEmbeddedPayloads(probed: Record<string, unknown>): Record<string, unknown>[] {
  if (!Array.isArray(probed.embeddedPayloads)) return [];
  return probed.embeddedPayloads.filter(isRecord).map(item => item.payload).filter(isRecord);
}

function parseCommentList(raw: unknown): GitHubComment[] {
  if (!Array.isArray(raw)) return [];
  const comments: GitHubComment[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const body = (asString(item.body) || asString(item.bodyText)).trim();
    if (!body) continue;
    const authorObj = isRecord(item.author) ? item.author : null;
    const author = asString(authorObj?.login) || asString(item.author) || undefined;
    const createdAt = asString(item.createdAt) || asString(item.created_at) || undefined;
    const path = asString(item.path) || undefined;
    comments.push({ author, createdAt, body, path });
  }
  return comments;
}

function findPreloadedIssueTarget(payload: Record<string, unknown>): Record<string, unknown> | null {
  if (!Array.isArray(payload.preloadedQueries)) return null;
  for (const query of payload.preloadedQueries) {
    if (!isRecord(query) || !isRecord(query.result) || !isRecord(query.result.data)) continue;
    const repo = query.result.data.repository;
    if (!isRecord(repo)) continue;
    if (isRecord(repo.issue)) return repo.issue;
    if (isRecord(repo.pullRequest)) return repo.pullRequest;
  }
  return null;
}

function extractConversationFromPayload(payload: Record<string, unknown>): GitHubConversation | null {
  const target =
    (isRecord(payload.issue) ? payload.issue : null) ??
    (isRecord(payload.pullRequest) ? payload.pullRequest : null) ??
    (isRecord(payload.pull_request) ? payload.pull_request : null) ??
    findPreloadedIssueTarget(payload);
  if (!target) return null;

  const authorObj = isRecord(target.author) ? target.author : isRecord(target.user) ? target.user : null;
  const title = asString(target.title).trim() || undefined;
  const state = asString(target.state).trim() || undefined;
  const author = asString(authorObj?.login) || asString(target.author) || undefined;
  const body = (asString(target.body) || asString(target.bodyText)).trim() || undefined;
  const rawComments =
    (Array.isArray(target.comments) ? target.comments : null) ??
    (isRecord(target.comments) && Array.isArray(target.comments.nodes) ? target.comments.nodes : null) ??
    (Array.isArray(payload.comments) ? payload.comments : null) ??
    (Array.isArray(payload.timelineItems) ? payload.timelineItems : null) ??
    [];
  const comments = parseCommentList(rawComments);
  if (!title && !body && !comments.length) return null;
  return { title, state, author, body, comments };
}

const lettersOf = (text: string): string => text.replace(/[^\p{L}\p{N}]+/gu, "");

function mergeComments(embedded: GitHubComment[], shown: GitHubComment[]): GitHubComment[] {
  const known = (comment: GitHubComment) => {
    const letters = lettersOf(comment.body);
    return embedded.some(other => {
      if (other.author && comment.author && other.author !== comment.author) return false;
      if (other.createdAt && comment.createdAt && other.createdAt !== comment.createdAt) return false;
      if (!letters) return other.body.trim() === comment.body.trim();
      return lettersOf(other.body) === letters || !!other.createdAt && other.createdAt === comment.createdAt && other.author === comment.author;
    });
  };
  const merged = [...embedded, ...shown.filter(comment => !known(comment))];

  return merged.every(comment => comment.createdAt) ? merged.sort((a, b) => a.createdAt! < b.createdAt! ? -1 : a.createdAt! > b.createdAt! ? 1 : 0) : merged;
}

function extractConversationFromProbe(probed: unknown): GitHubConversation | null {
  if (!isRecord(probed)) return null;
  const embedded = collectEmbeddedPayloads(probed).map(extractConversationFromPayload).find(conv => conv !== null);
  const title = asString(probed.title).trim() || undefined;
  const state = asString(probed.state).trim() || undefined;
  const author = asString(probed.author).trim() || undefined;
  const body = asString(probed.body).trim() || undefined;
  const shown = parseCommentList(probed.comments);
  const comments = mergeComments(embedded?.comments ?? [], shown);
  if (!embedded && !title && !body && !comments.length) return null;
  return { title: embedded?.title ?? title, state: embedded?.state ?? state, author: embedded?.author ?? author, body: embedded?.body ?? body, comments };
}

function formatConversation(conv: GitHubConversation, route: Extract<ParsedGitHubRoute, { kind: "conversation" }>): string {
  const sections: string[] = [];
  const heading = conv.title ? `# ${conv.title} (#${route.num})` : `# ${route.owner}/${route.repo} #${route.num}`;
  sections.push(heading);

  const meta: string[] = [];
  if (conv.state) meta.push(`State: ${conv.state}`);
  if (conv.author) meta.push(`Author: @${conv.author}`);
  if (meta.length) sections.push(meta.join(" | "));
  if (conv.body) sections.push(conv.body);

  if (conv.comments.length) {
    const rendered = conv.comments.map(c => {
      const who = c.author ? `@${c.author}` : "comment";
      const when = c.createdAt ? ` (${c.createdAt})` : "";
      const fileNote = c.path ? ` [${c.path}]` : "";
      return `### ${who}${when}${fileNote}\n${c.body}`;
    });
    sections.push(`## Comments\n\n${rendered.join("\n\n")}`);
  }
  return sections.join("\n\n");
}

function extractEmbeddedDiff(probed: unknown): string | null {
  if (!isRecord(probed)) return null;
  for (const payload of collectEmbeddedPayloads(probed)) {
    const summaries = Array.isArray(payload.diffSummaries) ? payload.diffSummaries : null;
    if (!summaries?.length) continue;
    const lines = summaries
      .filter(isRecord)
      .map(s => {
        const path = asString(s.path);
        const added = typeof s.linesAdded === "number" ? `+${s.linesAdded}` : "";
        const removed = typeof s.linesDeleted === "number" ? `-${s.linesDeleted}` : "";
        const stats = [added, removed].filter(Boolean).join(" ");
        return path ? `- ${path}${stats ? ` (${stats})` : ""}` : "";
      })
      .filter(Boolean);
    if (lines.length) return lines.join("\n");
  }
  return null;
}

async function fetchBlob(ctx: SiteFetchContext, route: Extract<ParsedGitHubRoute, { kind: "blob" }>): Promise<SiteFetchResult | null> {
  const probed = await ctx.readPageProbe<unknown>({ kind: "github-embedded" });
  const text = extractRawLines(probed)?.join("\n") ?? "";
  const cut = isRecord(probed) && probed.blobTruncated === true;
  const onPage: SiteFetchResult | null = text.trim() ? { text, title: ctx.title || `${route.filePath} · ${route.owner}/${route.repo}`, fetcherId: "github", ...(cut ? { partial: true } : {}) } : null;
  if (onPage && !cut) return onPage;

  const rawUrl = `${ctx.url.origin}/${route.owner}/${route.repo}/raw/${route.ref}/${route.filePath}`;
  const res = await ctx.fetchSameSession({
    url: rawUrl,
    method: "GET",
    allowHosts: ["raw.githubusercontent.com"],
  });
  if (!res?.ok || isGitHubAuthHtml(res) || !res.text.trim()) return onPage;
  return { text: res.text, title: ctx.title || `${route.filePath} · ${route.owner}/${route.repo}`, fetcherId: "github", ...(res.truncated ? { partial: true } : {}) };
}

async function fetchPrDiff(ctx: SiteFetchContext, route: Extract<ParsedGitHubRoute, { kind: "pr-diff" }>): Promise<SiteFetchResult | null> {
  const diffUrl = `${ctx.url.origin}/${route.owner}/${route.repo}/pull/${route.num}.diff`;
  const res = await ctx.fetchSameSession({
    url: diffUrl,
    method: "GET",
    allowHosts: ["patch-diff.githubusercontent.com"],
  });
  if (res?.ok && !isGitHubAuthHtml(res) && res.text.trim()) {
    return { text: res.text, title: ctx.title || `PR #${route.num} diff · ${route.owner}/${route.repo}`, fetcherId: "github", ...(res.truncated ? { partial: true } : {}) };
  }

  const probed = await ctx.readPageProbe<unknown>({ kind: "github-embedded" });
  const fallback = extractEmbeddedDiff(probed);
  if (!fallback) return null;
  return { text: fallback, title: ctx.title || `PR #${route.num} diff · ${route.owner}/${route.repo}`, fetcherId: "github" };
}

async function fetchConversation(
  ctx: SiteFetchContext,
  route: Extract<ParsedGitHubRoute, { kind: "conversation" }>,
): Promise<SiteFetchResult | null> {
  const probed = await ctx.readPageProbe<unknown>({ kind: "github-embedded" });
  const conv = extractConversationFromProbe(probed);
  if (!conv) return null;
  const text = formatConversation(conv, route);
  if (!text.trim()) return null;
  return { text, title: conv.title ?? ctx.title, fetcherId: "github", ...(isRecord(probed) && probed.conversationTruncated === true ? { partial: true } : {}) };
}

export const githubFetcher: SiteFetcher = {
  id: "github",
  match(url: URL): boolean {
    return parseGitHubRoute(url) !== null;
  },
  async fetch(ctx: SiteFetchContext): Promise<SiteFetchResult | null> {
    const route = parseGitHubRoute(ctx.url);
    if (!route) return null;
    if (route.kind === "blob") return fetchBlob(ctx, route);
    if (route.kind === "pr-diff") return fetchPrDiff(ctx, route);
    return fetchConversation(ctx, route);
  },
};
