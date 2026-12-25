import { readCappedText } from "../../../../../shared/fetch.js";
import {
  DEFAULT_SITE_FETCH_TIMEOUT_MS,
  defaultSiteFetchers,
  isAllowedSiteFetchTarget,
  runSiteFetchers,
  type FinalizedSiteFetch,
  type SiteFetchRequest,
  type SiteFetchResponse,
  type SitePageProbe,
} from "../../../../../shared/site-fetchers/index.js";
import {
  probeArxivPage,
  probeFeishuState,
  probeGitHubEmbedded,
  probeNotionState,
  probeShadowErrors,
  probeWeChatArticle,
  probeXThread,
  probeYuqueState,
  probeZhihuInitialData,
} from "./probes.js";

const SITE_FETCH_MAX_BYTES = 512 * 1024;

const PROBE_SPECS: Record<SitePageProbe["kind"], { world: "ISOLATED" | "MAIN"; func: () => unknown }> = {
  "shadow-errors": { world: "ISOLATED", func: probeShadowErrors },
  "feishu-state": { world: "MAIN", func: probeFeishuState },
  "yuque-state": { world: "MAIN", func: probeYuqueState },
  "github-embedded": { world: "ISOLATED", func: probeGitHubEmbedded },
  "notion-state": { world: "MAIN", func: probeNotionState },
  "x-thread": { world: "ISOLATED", func: probeXThread },
  "wechat-article": { world: "ISOLATED", func: probeWeChatArticle },
  "zhihu-initial-data": { world: "ISOLATED", func: probeZhihuInitialData },
  "arxiv-page": { world: "ISOLATED", func: probeArxivPage },
};

export async function fetchSameSession(
  req: SiteFetchRequest,
  pageUrl: URL,
  signal: AbortSignal,
): Promise<SiteFetchResponse | null> {
  if (signal.aborted) return null;
  let currentUrl: URL;
  try {
    currentUrl = new URL(req.url, pageUrl.href);
  } catch {
    return null;
  }
  if (!isAllowedSiteFetchTarget(currentUrl, pageUrl, req.allowHosts)) return null;

  const method = req.method === "POST" ? "POST" : "GET";
  const headers = req.headers;
  const body = method === "POST" && typeof req.body === "string" ? req.body : undefined;

  try {
    // WHY: Chrome's redirect:"manual" hides Location in an opaqueredirect, and targetAddressSpace:"public" blocks local proxies (unknown space); this helper only reads the user's open tab origin and allowlisted SaaS CDNs (same boundary as pdf-text.ts) and re-checks final response.url before reading the body.
    const response = await fetch(currentUrl.toString(), {
      method,
      headers,
      body,
      credentials: "include",
      redirect: method === "GET" ? "follow" : "error",
      signal,
    });

    const finalUrl = new URL(response.url || currentUrl.toString());
    if (!isAllowedSiteFetchTarget(finalUrl, pageUrl, req.allowHosts)) {
      void response.body?.cancel();
      return null;
    }

    if (!response.ok) {
      void response.body?.cancel();
      return null;
    }
    const capped = await readCappedText(response, SITE_FETCH_MAX_BYTES, { signal });
    if (signal.aborted) return null;

    return {
      ok: response.ok,
      status: response.status,
      url: finalUrl.toString(),
      contentType: response.headers.get("content-type") ?? "",
      text: capped.text,
      ...(capped.truncated ? { truncated: true } : {}),
    };
  } catch {
    return null;
  }
}

async function readPageProbe<T = unknown>(tabId: number, probe: SitePageProbe): Promise<T | null> {
  const spec = PROBE_SPECS[probe.kind];
  try {
    const [result] = await chrome.scripting.executeScript({
      target: { tabId },
      injectImmediately: true,
      world: spec.world,
      func: spec.func,
    });
    return (result?.result ?? null) as T | null;
  } catch {
    return null;
  }
}

export async function trySiteFetchers(tab: chrome.tabs.Tab, max: number): Promise<FinalizedSiteFetch | null> {
  if (tab.id == null || !tab.url) return null;
  let pageUrl: URL;
  try {
    pageUrl = new URL(tab.url);
  } catch {
    return null;
  }
  if (pageUrl.protocol !== "http:" && pageUrl.protocol !== "https:") return null;
  const tabId = tab.id;

  const fetched = await runSiteFetchers(
    defaultSiteFetchers,
    {
      url: pageUrl.href,
      title: tab.title ?? "",
      max,
      fetchSameSession: (req, signal) => fetchSameSession(req, pageUrl, signal),
      readPageProbe: <T = unknown>(probe: SitePageProbe) => readPageProbe<T>(tabId, probe),
    },
    { timeoutMs: DEFAULT_SITE_FETCH_TIMEOUT_MS },
  );
  if (!fetched) return null;
  try {
    const current = await chrome.tabs.get(tabId);
    if (current.url !== tab.url) return null;
  } catch {
    return null;
  }
  return fetched;
}
