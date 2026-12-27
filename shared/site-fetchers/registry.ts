import { isPrivateOrLocalHost } from "../fetch.js";
import { finalizeSiteFetch } from "./text-utils.js";
import type {
  FinalizedSiteFetch,
  SiteFetchContext,
  SiteFetchRequest,
  SiteFetchResponse,
  SiteFetcher,
  SitePageProbe,
} from "./types.js";

export const DEFAULT_SITE_FETCH_TIMEOUT_MS = 1_800;

export interface RunSiteFetchersInput {
  url: string;
  title: string;
  max: number;
  fetchSameSession: (req: SiteFetchRequest, signal: AbortSignal) => Promise<SiteFetchResponse | null>;
  readPageProbe: <T = unknown>(probe: SitePageProbe) => Promise<T | null>;
}

export interface RunSiteFetchersOptions {
  timeoutMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

const TIMED_OUT = Symbol("site-fetch-timed-out");

function normalizeHostname(hostname: string): string {
  return hostname.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
}

export function isAllowedSiteFetchTarget(target: URL, pageUrl: URL, allowHosts?: readonly string[]): boolean {
  if (target.protocol !== "http:" && target.protocol !== "https:") return false;
  if (!isPrivateOrLocalHost(pageUrl.hostname) && isPrivateOrLocalHost(target.hostname)) return false;
  if (target.origin === pageUrl.origin) return true;
  if (!allowHosts?.length) return false;
  if (pageUrl.protocol === "https:" && target.protocol !== "https:") return false;
  const host = normalizeHostname(target.hostname);
  return allowHosts.some(allowed => {
    const clean = normalizeHostname(allowed);
    if (!clean) return false;
    if (clean.startsWith(".")) return host.length > clean.length && host.endsWith(clean);
    return host === clean;
  });
}

function parseHttpUrl(raw: string): URL | null {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed : null;
  } catch {
    return null;
  }
}

export async function runSiteFetchers(
  fetchers: readonly SiteFetcher[],
  input: RunSiteFetchersInput,
  opts: RunSiteFetchersOptions = {},
): Promise<FinalizedSiteFetch | null> {
  const parsedUrl = parseHttpUrl(input.url);
  if (!parsedUrl) return null;

  const matched = fetchers.filter(fetcher => fetcher.match(parsedUrl));
  if (!matched.length) return null;

  const controller = new AbortController();
  const timeoutMs = opts.timeoutMs ?? DEFAULT_SITE_FETCH_TIMEOUT_MS;
  const setTimer = opts.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimer = opts.clearTimer ?? ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>));

  let resolveTimeout: (value: typeof TIMED_OUT) => void = () => {};
  const timeoutPromise = new Promise<typeof TIMED_OUT>(resolve => {
    resolveTimeout = resolve;
  });

  const abortAndStop = (): void => {
    if (!controller.signal.aborted) controller.abort();
    resolveTimeout(TIMED_OUT);
  };

  const timerHandle = setTimer(abortAndStop, timeoutMs);

  const ctx: SiteFetchContext = {
    url: parsedUrl,
    title: input.title,
    max: input.max,
    signal: controller.signal,
    fetchSameSession: async (req: SiteFetchRequest) => {
      if (controller.signal.aborted) return null;
      try {
        return await input.fetchSameSession(req, controller.signal);
      } catch {
        return null;
      }
    },
    readPageProbe: async <T = unknown>(probe: SitePageProbe) => {
      if (controller.signal.aborted) return null;
      try {
        return await input.readPageProbe<T>(probe);
      } catch {
        return null;
      }
    },
  };

  try {
    for (const fetcher of matched) {
      if (controller.signal.aborted) return null;
      const attempt = Promise.resolve()
        .then(() => fetcher.fetch(ctx))
        .then(result => controller.signal.aborted ? null : finalizeSiteFetch(result, parsedUrl.href, input.title, input.max))
        .catch(() => null);
      const outcome = await Promise.race([attempt, timeoutPromise]);
      if (outcome === TIMED_OUT || controller.signal.aborted) return null;
      if (outcome) return outcome;
    }
    return null;
  } finally {
    clearTimer(timerHandle);
  }
}
