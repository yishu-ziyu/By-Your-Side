import {
  FETCH_MAX_BYTES,
  FETCH_MAX_REDIRECTS,
  FETCH_READ_DEADLINE_MS,
  FetchRefused,
  assertRedirectAllowed,
  isReservedInvalidHost,
  normalizeFetchRequest,
  readCappedText,
  redirectUrl,
} from "../../../../shared/fetch.js";
import { oneLine } from "../util.js";
import { needsRequestConfirm } from "../../../../shared/request-confirm.js";

interface FetchResult {
  url: string;
  status: number;
  ok: boolean;
  contentType: string;
  bytes: number;
  readBytes: number;
  totalBytes: number | null;
  truncated: boolean;
  stoppedReason: "complete" | "limit" | "deadline" | "abort";
  text: string;
  timingsMs: { confirmation: number; dispatch: number; response: number; body: number };
}

export interface FetchUnverifiedNetworkRequest {
  url: string;
  origin: string;
  host: string;
  method: string;
  path: string;
}

type AddressSpace = "public" | "local" | "loopback";

const inSpace = (url: string, targetAddressSpace: AddressSpace, init: RequestInit) => fetch(url, { ...init, targetAddressSpace } as RequestInit);

const HOME_ANSWERS_MS = 3_000;

// WHY: Chrome connects only when the claimed place is the real one, so a public name that leads to this computer or the home network gives itself away here; anything that near answers at once. Behind a proxy neither claim connects: nothing can tell, and a page is then read without asking (the owner's decision, in DECISIONS.md). The question itself carries no cookies and no path.
async function leadsHome(url: string, signal: AbortSignal): Promise<boolean> {
  const soon = AbortSignal.any([signal, AbortSignal.timeout(HOME_ANSWERS_MS)]);
  const answers = await Promise.all((["local", "loopback"] as const).map(space =>
    inSpace(new URL("/", url).href, space, { method: "HEAD", credentials: "omit", redirect: "manual", signal: soon }).then(() => true, () => false)));

  return answers.includes(true);
}

// WHY: behind a real proxy a claim takes seconds to fail, and it would for every new site. Whether this network lets Chrome see addresses is kept until the browser closes and found out in the background; no read waits for it.
const VIEW_KEY = "network_address_view";
const RECHECK_MS = 10 * 60_000;

type AddressView = { sees: "addresses" | "proxy"; at: number };

const session = () => globalThis.chrome?.storage?.session;
const readView = async () => (await session()?.get(VIEW_KEY).catch(() => undefined))?.[VIEW_KEY] as AddressView | undefined;
const noteView = async (sees: AddressView["sees"]) => { await session()?.set({ [VIEW_KEY]: { sees, at: Date.now() } satisfies AddressView }).catch(() => {}); };

let finding = false;

// WHY: asked only about a site that has just been read, so a claim that is refused means the address is hidden, not that the site is down.
async function findView(url: string, known?: AddressView): Promise<void> {
  if (finding || known && Date.now() - known.at <= RECHECK_MS) return;
  finding = true;
  await inSpace(new URL("/", url).href, "public", { method: "HEAD", credentials: "omit", redirect: "manual", signal: AbortSignal.timeout(FETCH_READ_DEADLINE_MS) })
    .then(() => noteView("addresses"), (error: unknown) => (error as Error)?.name === "TimeoutError" ? undefined : noteView("proxy"));
  finding = false;
}

function dispatchRawFetch(
  request: { url: string; method: string; headers: Record<string, string>; body?: string },
  signal: AbortSignal,
  requirePublic: boolean,
): Promise<Response> {
  const init: RequestInit = {
    method: request.method,
    headers: request.headers,
    body: request.body,
    credentials: "include",
    redirect: request.method === "GET" ? "manual" : "error",
    signal,
  };
  // WHY: Chrome 会在克隆 Request 时丢失 targetAddressSpace，必须直接传给最终 fetch。
  return requirePublic ? inSpace(request.url, "public", init) : fetch(request.url, init);
}

export async function fetchUrl(
  params: Record<string, unknown>,
  opts?: {
    signal?: AbortSignal;
    beforeDispatch?: (() => Promise<void>) & { checkNow?: () => void };
    confirmPost?: (request: Readonly<{ url: string; method: string; headers: Readonly<Record<string, string>>; body?: string }>) => Promise<void>;
    isUnverifiedNetworkApproved?: (origin: string, reads: boolean) => boolean;
    onUnverifiedRead?: (origin: string) => void;
    onUnverifiedNetworkApproved?: (origin: string) => void;
    onDirectPublicSuccess?: (hostname: string) => void;
    isDirectPublicHost?: (hostname: string) => boolean;
    confirmUnverifiedNetwork?: (request: Readonly<FetchUnverifiedNetworkRequest>) => Promise<void>;
  },
): Promise<FetchResult & { sendConfirmed?: true }> {
  const request = normalizeFetchRequest(params);
  const started = performance.now();
  if (needsRequestConfirm(request) && !opts?.confirmPost) throw new FetchRefused("POST 请求没有用户确认通道，没有发出。");
  const confirmed = needsRequestConfirm(request) ? await opts!.confirmPost!(Object.freeze({ ...request, headers: Object.freeze({ ...request.headers }) })).then(() => true, (error: unknown) => {
    throw error && typeof error === "object" && "executionFact" in error ? error : Object.assign(new Error(`POST 请求没能先问用户，没有发出：${oneLine(error)}`), { executionFact: "not_executed" as const });
  }) : false;
  let confirmation = Math.round(performance.now() - started);
  let networkConfirmed = false;
  let dispatch = 0;
  let responseTime = 0;
  let dispatched = false;
  const controller = new AbortController();
  const onAbort = (): void => controller.abort();
  if (opts?.signal?.aborted) controller.abort();
  opts?.signal?.addEventListener("abort", onAbort);
  let timer: ReturnType<typeof setTimeout> | null = null;
  const clearDeadline = (): void => { if (timer !== null) { clearTimeout(timer); timer = null; } };
  const resetDeadline = (): void => { clearDeadline(); timer = setTimeout(() => controller.abort(), FETCH_READ_DEADLINE_MS); };
  resetDeadline();

  try {
    let hops = 0;

    for (;;) {
      let response: Response;
      const reads = request.method === "GET", view = reads ? await readView() : undefined;
      const claims = !reads || view?.sees === "addresses";

      const dispatchStart = performance.now();
      await opts?.beforeDispatch?.();
      opts?.beforeDispatch?.checkNow?.();
      dispatch += performance.now() - dispatchStart;
      if (controller.signal.aborted) throw Object.assign(new Error("fetch 已取消，操作未执行。"), { executionFact: "not_executed" });
      const home = reads && !view && await leadsHome(request.url, controller.signal);
      try {
        if (home) throw new Error("指向本机或内网");
        const responseStart = performance.now();
        response = await dispatchRawFetch(request, controller.signal, claims);
        dispatched = true;
        responseTime += performance.now() - responseStart;

        if (claims) opts?.onDirectPublicSuccess?.(new URL(request.url).hostname);
        else {
          opts?.onUnverifiedRead?.(new URL(request.url).origin);
          void findView(request.url, view);
        }
      } catch (error) {
        if (controller.signal.aborted) {
          dispatched = true;
          throw new Error(opts?.signal?.aborted ? "fetch 已取消，请求结果未知。" : `fetch 超时（${FETCH_READ_DEADLINE_MS / 1000} 秒没有回应），请求结果未知。`);
        }

        if (view && !claims) { await session()?.remove(VIEW_KEY); continue; }
        const parsed = new URL(request.url);
        const approvedAlready = opts?.isUnverifiedNetworkApproved?.(parsed.origin, reads) === true;
        let asked = false;

        if (!approvedAlready) {
          if (!claims && !home || isReservedInvalidHost(parsed.hostname) || opts?.isDirectPublicHost?.(parsed.hostname) === true) {
            throw new Error(`fetch 请求失败（送达情况未知或网络错误）：${oneLine(error)}。不是页面结果，不要据此判断接口不存在。`);
          }

          if (!reads || home || await leadsHome(request.url, controller.signal)) {
            if (!opts?.confirmUnverifiedNetwork) {
              throw new FetchRefused(`fetch 未能确认 ${parsed.host} 属于公网地址（可能指向本机或内网，或当前网络经由代理无法核验），请求未发出。`);
            }
            clearDeadline();
            const confirmStart = performance.now();
            await opts.confirmUnverifiedNetwork(Object.freeze({
              url: request.url,
              origin: parsed.origin,
              host: parsed.host,
              method: request.method,
              path: parsed.pathname || "/",
            }));
            confirmation += Math.round(performance.now() - confirmStart);
            asked = networkConfirmed = true;
          }

          const retryDispatchStart = performance.now();
          await opts?.beforeDispatch?.();
          opts?.beforeDispatch?.checkNow?.();
          dispatch += performance.now() - retryDispatchStart;
          if (controller.signal.aborted) throw Object.assign(new Error("fetch 已取消，操作未执行。"), { executionFact: "not_executed" });
          resetDeadline();
        }

        try {
          dispatched = true;
          const retryStart = performance.now();
          response = await dispatchRawFetch(request, controller.signal, false);
          responseTime += performance.now() - retryStart;

          if (asked) opts?.onUnverifiedNetworkApproved?.(parsed.origin);
          else if (reads && !approvedAlready) {
            opts?.onUnverifiedRead?.(parsed.origin);
            await noteView("proxy");
          }
        } catch (retryError) {
          if (controller.signal.aborted) throw new Error(opts?.signal?.aborted ? "fetch 已取消，请求结果未知。" : `fetch 超时（${FETCH_READ_DEADLINE_MS / 1000} 秒没有回应），请求结果未知。`);
          throw new Error(`fetch 请求失败（送达情况未知或网络错误）：${oneLine(retryError)}。不是页面结果，不要据此判断接口不存在。`);
        }
      }

      const next = redirectUrl(response, request.url);

      if (next) {
        hops += 1;

        if (hops > FETCH_MAX_REDIRECTS) throw new FetchRefused("fetch 重定向次数过多，后续请求未执行。");
        assertRedirectAllowed(request.url, next);
        if (request.method !== "GET") throw new FetchRefused("POST 请求不能沿用原授权重定向，后续请求未执行。");
        request.url = next;

        if (request.method === "GET") request.body = undefined;
        continue;
      }

      const bodyStart = performance.now();
      const capped = await readCappedText(response, FETCH_MAX_BYTES, {
        signal: controller.signal,
        deadlineMs: FETCH_READ_DEADLINE_MS,
      });

      return {
        ...(confirmed || networkConfirmed ? { sendConfirmed: true as const } : {}),
        url: response.url || request.url,
        status: response.status,
        ok: response.ok,
        contentType: response.headers.get("content-type") ?? "",
        bytes: capped.retainedBytes,
        readBytes: capped.readBytes,
        totalBytes: capped.totalBytes,
        truncated: capped.truncated,
        stoppedReason: capped.stoppedReason,
        text: capped.text,
        timingsMs: { confirmation, dispatch: Math.round(dispatch), response: Math.round(responseTime), body: Math.round(performance.now() - bodyStart) },
      };
    }
  } catch (error) {
    if (!dispatched && error && typeof error === "object" && !("executionFact" in error)) throw Object.assign(error, { executionFact: "not_executed" as const });

    if (dispatched) {
      const detail = oneLine(error).replace(/操作未执行/g, "后续请求未执行");
      throw Object.assign(new Error(`fetch 请求已发出，结果未知：${detail}`), { executionFact: "unknown" });
    }
    throw error;
  } finally {
    clearDeadline();
    opts?.signal?.removeEventListener("abort", onAbort);
  }
}
