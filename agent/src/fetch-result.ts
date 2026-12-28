import { redactCredentialText, wrapPageContent } from "../../shared/untrusted.js";
import { redactUrlCredentials } from "../../shared/network.js";

export interface FetchReply {
  url: string;
  status: number;
  ok: boolean;
  contentType: string;
  bytes: number;
  truncated: boolean;
  text: string;
}

export function formatFetchReply(reply: FetchReply): string {
  const url = redactUrlCredentials(reply.url);
  const mediaType = reply.contentType.split(";", 1)[0]!.trim();
  const shownType = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i.test(mediaType) ? mediaType : "unknown content-type";
  const head = `HTTP ${reply.status}${reply.ok ? "" : " (not ok)"} ${shownType}; ${reply.bytes} bytes${reply.truncated ? " (truncated at the extension cap; the rest was not read)" : ""}.`;
  const safe = redactCredentialText(reply.text).trim();

  return `${head} Browser runtime: response not saved to a local file.\n${wrapPageContent(safe, { url })}`;
}

export function fetchFailureReason(reply: FetchReply, method?: unknown): string | null {
  if (reply.ok || (reply.status === 0 && method === "POST")) return null;

  if (reply.status === 401) return "要登录才能下";
  if (reply.status === 403) return "访问被拒绝（403）";
  if (reply.status === 404) return "页面不存在（404）";
  if (reply.status >= 500) return `对方服务器出错（${reply.status}）`;

  return `没拿到内容（${reply.status}）`;
}
