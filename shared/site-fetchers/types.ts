export type PageTextSource = "dom" | "pdf" | "site-fetcher";

export interface SiteFetchRequest {
  url: string;
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  body?: string;
  allowHosts?: readonly string[];
}

export interface SiteFetchResponse {
  ok: boolean;
  status: number;
  url: string;
  contentType: string;
  text: string;
  truncated?: boolean;
}

export type SitePageProbe =
  | { kind: "shadow-errors" }
  | { kind: "feishu-state" }
  | { kind: "yuque-state" }
  | { kind: "github-embedded" }
  | { kind: "notion-state" }
  | { kind: "x-thread" }
  | { kind: "wechat-article" }
  | { kind: "zhihu-initial-data" }
  | { kind: "arxiv-page" };

export interface SiteFetchContext {
  url: URL;
  title: string;
  max: number;
  signal: AbortSignal;
  fetchSameSession: (req: SiteFetchRequest) => Promise<SiteFetchResponse | null>;
  readPageProbe: <T = unknown>(probe: SitePageProbe) => Promise<T | null>;
}

export interface SiteFetchResult {
  text: string;
  title?: string;
  links?: Array<{ text: string; href: string }>;
  fetcherId: string;
  partial?: boolean;
}

export interface FinalizedSiteFetch {
  text: string;
  totalChars: number;
  url: string;
  title: string;
  links?: Array<{ text: string; href: string }>;
  fetcherId: string;
}

export interface SiteFetcher {
  id: string;
  match(url: URL): boolean;
  fetch(ctx: SiteFetchContext): Promise<SiteFetchResult | null>;
}
