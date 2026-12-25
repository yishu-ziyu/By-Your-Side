import { isRecord } from "../record.js";
import { cleanSingleLine, htmlToCleanText } from "./text-utils.js";
import type { SiteFetchContext, SiteFetchResult, SiteFetcher } from "./types.js";

type ParsedZhihuRoute =
  | { kind: "question"; questionId: string; answerId?: string }
  | { kind: "article"; articleId: string };

interface ZhihuQuestionData {
  id?: string;
  title?: string;
  detail?: string;
  answerCount?: number;
}

interface ZhihuAnswerData {
  id?: string;
  questionId?: string;
  authorName?: string;
  voteupCount?: number;
  updatedDate?: string;
  body: string;
}

interface ZhihuArticleData {
  id?: string;
  title?: string;
  authorName?: string;
  voteupCount?: number;
  updatedDate?: string;
  body: string;
}

interface NormalizedZhihuPayload {
  question?: ZhihuQuestionData;
  answers: ZhihuAnswerData[];
  article?: ZhihuArticleData;
  partial: boolean;
}

const MAX_ANSWERS = 20;

function asStr(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asNum(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function asId(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return undefined;
}

function formatUnixDate(seconds: number | undefined): string | undefined {
  if (seconds === undefined || seconds <= 0) return undefined;
  const ms = seconds > 1e12 ? seconds : seconds * 1000;
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return undefined;
  return date.toISOString().slice(0, 10);
}

function parseZhihuRoute(url: URL): ParsedZhihuRoute | null {
  const host = url.hostname.toLowerCase();
  if (host === "www.zhihu.com" || host === "zhihu.com") {
    const match = /^\/question\/(\d+)(?:\/answer\/(\d+))?\/?$/.exec(url.pathname);
    if (!match) return null;
    return { kind: "question", questionId: match[1]!, answerId: match[2] };
  }
  if (host === "zhuanlan.zhihu.com") {
    const match = /^\/p\/(\d+)\/?$/.exec(url.pathname);
    if (!match) return null;
    return { kind: "article", articleId: match[1]! };
  }
  return null;
}

function cleanBody(contentHtml: unknown, excerpt: unknown): string {
  const html = asStr(contentHtml);
  const fromHtml = html ? htmlToCleanText(html) : "";
  if (fromHtml) return fromHtml;
  const rawExcerpt = asStr(excerpt);
  return rawExcerpt ? htmlToCleanText(rawExcerpt) : "";
}

function parseQuestionRecord(raw: Record<string, unknown>): ZhihuQuestionData | undefined {
  const title = cleanSingleLine(raw.title) || undefined;
  const detail = cleanBody(raw.detailHtml ?? raw.detail, raw.excerpt) || undefined;
  const answerCount = asNum(raw.answerCount);
  if (!title && !detail) return undefined;
  return { id: asId(raw.id), title, detail, answerCount };
}

function parseArticleRecord(raw: Record<string, unknown>): ZhihuArticleData | undefined {
  const body = cleanBody(raw.contentHtml ?? raw.content, raw.excerpt);
  if (!body) return undefined;
  const authorRec = isRecord(raw.author) ? raw.author : null;
  const authorName = cleanSingleLine(raw.authorName ?? authorRec?.name) || undefined;
  const title = cleanSingleLine(raw.title) || undefined;
  const voteupCount = asNum(raw.voteupCount);
  const updatedDate = formatUnixDate(asNum(raw.updated) ?? asNum(raw.created));
  return { id: asId(raw.id), title, authorName, voteupCount, updatedDate, body };
}

function parseAnswerRecord(raw: Record<string, unknown>): ZhihuAnswerData | null {
  const body = cleanBody(raw.contentHtml ?? raw.content, raw.excerpt);
  if (!body) return null;
  const authorRec = isRecord(raw.author) ? raw.author : null;
  const qRec = isRecord(raw.question) ? raw.question : null;
  const authorName = cleanSingleLine(raw.authorName ?? authorRec?.name) || undefined;
  const voteupCount = asNum(raw.voteupCount);
  const updatedDate = formatUnixDate(asNum(raw.updatedTime) ?? asNum(raw.createdTime));
  return {
    id: asId(raw.id),
    questionId: asId(raw.questionId ?? qRec?.id),
    authorName,
    voteupCount,
    updatedDate,
    body,
  };
}

function dedupeAndOrderAnswers(
  rawList: ZhihuAnswerData[],
  route: Extract<ParsedZhihuRoute, { kind: "question" }>,
): { answers: ZhihuAnswerData[]; capped: boolean } {
  const filtered = rawList.filter(a => !a.questionId || a.questionId === route.questionId);
  const sorted = [...filtered].sort((a, b) => {
    if (route.answerId && a.id === route.answerId && b.id !== route.answerId) return -1;
    if (route.answerId && b.id === route.answerId && a.id !== route.answerId) return 1;
    return (b.voteupCount ?? 0) - (a.voteupCount ?? 0);
  });

  const seenIds = new Set<string>();
  const seenText = new Set<string>();
  const out: ZhihuAnswerData[] = [];
  let capped = false;

  for (const item of sorted) {
    if (item.id && seenIds.has(item.id)) continue;
    const textKey = item.body.replace(/\s+/g, " ").trim().toLowerCase();
    if (seenText.has(textKey)) continue;
    if (out.length >= MAX_ANSWERS) {
      capped = true;
      break;
    }
    if (item.id) seenIds.add(item.id);
    seenText.add(textKey);
    out.push(item);
  }
  return { answers: out, capped };
}

function normalizePayload(probed: unknown, route: ParsedZhihuRoute): NormalizedZhihuPayload | null {
  if (!isRecord(probed)) return null;

  const initialState = isRecord(probed.initialState) ? probed.initialState : null;
  const entities = isRecord(initialState?.entities) ? initialState.entities : null;

  let question: ZhihuQuestionData | undefined;
  let article: ZhihuArticleData | undefined;
  const rawAnswers: ZhihuAnswerData[] = [];
  let partial = probed.answersTruncated === true || probed.scriptTruncated === true;

  if (entities) {
    const qMap = isRecord(entities.questions) ? entities.questions : null;
    if (qMap && route.kind === "question") {
      const directQ = qMap[route.questionId];
      const qRec = (isRecord(directQ) ? directQ : null)
        ?? Object.values(qMap).find(isRecord)
        ?? null;
      if (qRec) question = parseQuestionRecord(qRec);
    }

    const aMap = isRecord(entities.articles) ? entities.articles : null;
    if (aMap && route.kind === "article") {
      const directA = aMap[route.articleId];
      const aRec = (isRecord(directA) ? directA : null)
        ?? Object.values(aMap).find(isRecord)
        ?? null;
      if (aRec) article = parseArticleRecord(aRec);
    }

    const ansMap = isRecord(entities.answers) ? entities.answers : null;
    if (ansMap && route.kind === "question") {
      for (const val of Object.values(ansMap)) {
        if (!isRecord(val)) continue;
        const parsed = parseAnswerRecord(val);
        if (parsed) rawAnswers.push(parsed);
      }
    }
  }

  if (!question && isRecord(probed.question)) question = parseQuestionRecord(probed.question);
  if (!article && isRecord(probed.article)) article = parseArticleRecord(probed.article);
  if (rawAnswers.length === 0 && Array.isArray(probed.answers)) {
    for (const item of probed.answers) {
      if (!isRecord(item)) continue;
      const parsed = parseAnswerRecord(item);
      if (parsed) rawAnswers.push(parsed);
    }
  }

  if (route.kind === "article") {
    return article ? { article, answers: [], partial } : null;
  }

  const ordered = dedupeAndOrderAnswers(rawAnswers, route);
  if (ordered.capped) partial = true;
  if (!question?.detail && ordered.answers.length === 0) return null;
  return { question, answers: ordered.answers, partial };
}

function formatArticleResult(article: ZhihuArticleData, partial: boolean, fallbackTitle: string): SiteFetchResult {
  const sections: string[] = [];
  const heading = article.title || cleanSingleLine(fallbackTitle) || "Zhihu Article";
  sections.push(`# ${heading}`);

  const meta: string[] = [];
  if (article.authorName) meta.push(`Author: ${article.authorName}`);
  if (article.voteupCount !== undefined) meta.push(`Upvotes: ${article.voteupCount}`);
  if (article.updatedDate) meta.push(`Updated: ${article.updatedDate}`);
  if (meta.length) sections.push(meta.join(" | "));

  sections.push(article.body);
  return {
    text: sections.join("\n\n"),
    title: article.title || fallbackTitle,
    fetcherId: "zhihu",
    ...(partial ? { partial: true } : {}),
  };
}

function formatQuestionResult(
  payload: NormalizedZhihuPayload,
  route: Extract<ParsedZhihuRoute, { kind: "question" }>,
  fallbackTitle: string,
): SiteFetchResult {
  const sections: string[] = [];
  const heading = payload.question?.title || cleanSingleLine(fallbackTitle) || `Zhihu Question #${route.questionId}`;
  sections.push(`# ${heading}`);

  if (payload.question?.answerCount !== undefined) {
    sections.push(`Answers: ${payload.question.answerCount}`);
  }
  if (payload.question?.detail) {
    sections.push(payload.question.detail);
  }

  if (payload.answers.length) {
    const rendered = payload.answers.map((ans, index) => {
      const who = ans.authorName || "Anonymous";
      const meta: string[] = [];
      if (ans.voteupCount !== undefined) meta.push(`${ans.voteupCount} upvotes`);
      if (ans.updatedDate) meta.push(ans.updatedDate);
      const featured = route.answerId && ans.id === route.answerId ? " [Featured]" : "";
      const suffix = meta.length ? ` (${meta.join(", ")})` : "";
      return `### Answer ${index + 1} · ${who}${suffix}${featured}\n\n${ans.body}`;
    });
    sections.push(`## Answers\n\n${rendered.join("\n\n")}`);
  }

  return {
    text: sections.join("\n\n"),
    title: payload.question?.title || fallbackTitle,
    fetcherId: "zhihu",
    ...(payload.partial ? { partial: true } : {}),
  };
}

export const zhihuFetcher: SiteFetcher = {
  id: "zhihu",
  match(url: URL): boolean {
    return parseZhihuRoute(url) !== null;
  },
  async fetch(ctx: SiteFetchContext): Promise<SiteFetchResult | null> {
    const route = parseZhihuRoute(ctx.url);
    if (!route) return null;

    const probed = await ctx.readPageProbe<unknown>({ kind: "zhihu-initial-data" });
    const normalized = normalizePayload(probed, route);
    if (!normalized) return null;

    if (route.kind === "article" && normalized.article) {
      return formatArticleResult(normalized.article, normalized.partial, ctx.title);
    }
    if (route.kind === "question") {
      return formatQuestionResult(normalized, route, ctx.title);
    }
    return null;
  },
};
