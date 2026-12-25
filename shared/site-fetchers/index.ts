import { arxivFetcher } from "./arxiv.js";
import { devErrorsFetcher } from "./dev-errors.js";
import { feishuFetcher } from "./feishu.js";
import { githubFetcher } from "./github.js";
import { googleDocsFetcher } from "./google-docs.js";
import { notionFetcher, yuqueFetcher } from "./notion-yuque.js";
import type { SiteFetcher } from "./types.js";
import { wechatFetcher } from "./wechat.js";
import { xFetcher } from "./x.js";
import { zhihuFetcher } from "./zhihu.js";

export const defaultSiteFetchers: readonly SiteFetcher[] = [
  googleDocsFetcher,
  feishuFetcher,
  notionFetcher,
  yuqueFetcher,
  githubFetcher,
  xFetcher,
  wechatFetcher,
  zhihuFetcher,
  arxivFetcher,
  devErrorsFetcher,
];

export {
  googleDocsFetcher,
  feishuFetcher,
  notionFetcher,
  yuqueFetcher,
  githubFetcher,
  xFetcher,
  wechatFetcher,
  zhihuFetcher,
  arxivFetcher,
  devErrorsFetcher,
};

export {
  DEFAULT_SITE_FETCH_TIMEOUT_MS,
  isAllowedSiteFetchTarget,
  runSiteFetchers,
} from "./registry.js";

export type {
  FinalizedSiteFetch,
  PageTextSource,
  SiteFetchRequest,
  SiteFetchResponse,
  SiteFetcher,
  SitePageProbe,
} from "./types.js";
