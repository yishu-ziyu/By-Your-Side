import type { ReviewScope } from "./memo-scope.js";
import { titleOnlyFor } from "./memo-pages.js";
import { sitePage } from "./site-views.js";

export type ReadLimit = number | "title" | undefined;
export type ReadWindow = ReadLimit | `text:${number}`;
export type ReviewOptions = {
  reviewMemoTextRows?:number;
  reviewMemoRows?: number;
  reviewMemoTitle?: boolean;
  reviewOtherTitle?: ReviewScope["otherTitle"];
};

export function limitForPage(policy: ReviewScope, tabId: number | undefined, url: string): ReadLimit {
  if (sitePage(url) === "memos") return policy.memoTitle ? "title" : policy.rows;
  return titleOnlyFor(policy.otherTitle, tabId, url) ? "title" : undefined;
}

export function windowForPage(policy:ReviewScope,tabId:number|undefined,url:string):ReadWindow {
  const limit=limitForPage(policy,tabId,url);
  return limit===undefined && policy.textRows && sitePage(url)==="memos" ? `text:${policy.textRows}` : limit;
}

export function reviewOptions({rows, memoTitle, otherTitle, textRows}: ReviewScope): ReviewOptions | undefined {
  if (!rows && !memoTitle && !otherTitle && !textRows) return;
  return {reviewMemoRows:rows, reviewOtherTitle:otherTitle, ...(textRows?{reviewMemoTextRows:textRows}:{}), ...(memoTitle ? {reviewMemoTitle:true} : {})};
}

export function matchesReadLimit(result: {reviewScope?:unknown}, limit: ReadWindow): boolean {
  if (typeof limit==="string" && limit.startsWith("text:")) return result.reviewScope==="text";
  return limit === undefined || result.reviewScope === (limit === "title" ? "title" : "counts");
}
