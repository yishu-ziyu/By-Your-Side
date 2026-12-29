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

type ProbeResult = "connected" | "failed" | "timeout";

// WHY: Only contact the empty root without credentials. A failed classification alone never proves a proxy.
async function probeRoot(url: string, space: AddressSpace | undefined, signal: AbortSignal): Promise<ProbeResult> {
  const deadline = AbortSignal.timeout(3000);
  const init: RequestInit = { credentials: "omit", redirect: "manual", cache: "no-store", signal: AbortSignal.any([signal,deadline]) };
  try {
    const root = new URL("/",url).href;
    const response = await (space ? inSpace(root,space,init) : fetch(root,init));
    void response.body?.cancel().catch(()=>{});
    return "connected";
  } catch (error) {
    if (deadline.aborted || (error instanceof Error && error.name === "TimeoutError")) return "timeout";
    return "failed";
  }
}

async function readRoute(url: string, signal: AbortSignal, check: () => Promise<void>) {
  const results = await Promise.all([probeRoot(url,"local",signal), probeRoot(url,"loopback",signal)]);
  if (results.includes("connected")) return "local";
  if (results.includes("timeout")) return "timeout";
  await check();
  const plain = await probeRoot(url, undefined, signal);
  return plain === "connected" ? "unclassified" : plain;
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
    redirect: "manual",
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

  const guardDispatch = async (): Promise<void> => {
    const from = performance.now();
    await opts?.beforeDispatch?.();
    opts?.beforeDispatch?.checkNow?.();
    dispatch += performance.now() - from;
    if (controller.signal.aborted) throw Object.assign(new Error(`fetch ${opts?.signal?.aborted ? "已取消" : `超时（${FETCH_READ_DEADLINE_MS / 1000} 秒没有回应）`}，操作未执行。`), { executionFact: "not_executed" });
  };
  const askUnverified = async (parsed: URL): Promise<void> => {
    if (!opts?.confirmUnverifiedNetwork) {
      throw new FetchRefused(`fetch 未能确认 ${parsed.host} 属于公网地址（可能指向本机或内网，或当前网络经由代理无法核验），请求未发出。`);
    }
    clearDeadline();
    const from = performance.now();
    await opts.confirmUnverifiedNetwork(Object.freeze({ url: request.url, origin: parsed.origin, host: parsed.host, method: request.method, path: parsed.pathname || "/" }));
    confirmation += Math.round(performance.now() - from);
    networkConfirmed = true;
  };
  const undelivered = (error: unknown): Error => new Error(`fetch 请求失败（送达情况未知或网络错误）：${oneLine(error)}。不是页面结果，不要据此判断接口不存在。`);

  // WHY: a failed fetch does not say whether the site already got the request, so a POST settles where the address leads with a bare question first, and is then sent exactly once.
  const submitOnce = async (): Promise<Response> => {
    const parsed = new URL(request.url);
    if (isReservedInvalidHost(parsed.hostname)) throw undelivered("保留域名无法连接");
    const approved = opts?.isUnverifiedNetworkApproved?.(parsed.origin, false) === true;
    const isPublic = opts?.isDirectPublicHost?.(parsed.hostname) === true || !approved && await probeRoot(request.url, "public", controller.signal) === "connected";

    if (!approved && !isPublic && !controller.signal.aborted) await askUnverified(parsed);
    await guardDispatch();
    resetDeadline();
    dispatched = true;
    const from = performance.now();
    const response = await dispatchRawFetch(request, controller.signal, isPublic).catch((error: unknown) => {
      if (controller.signal.aborted) throw new Error(opts?.signal?.aborted ? "fetch 已取消，请求结果未知。" : `fetch 超时（${FETCH_READ_DEADLINE_MS / 1000} 秒没有回应），请求结果未知。`);
      throw undelivered(error);
    });
    responseTime += performance.now() - from;

    if (isPublic) opts?.onDirectPublicSuccess?.(parsed.hostname);
    else if (networkConfirmed) opts?.onUnverifiedNetworkApproved?.(parsed.origin);
    if (response.type === "opaqueredirect") throw new FetchRefused("网站已收到这次提交，并用跳转作答；跳转没有跟随。不要重发，到网站上核对是否成功。");

    return response;
  };

  try {
    let hops = 0;

    for (;;) {
      let response: Response;

      await guardDispatch();
      if (request.method !== "GET") response = await submitOnce();
      else try {
        const responseStart = performance.now();
        response = await dispatchRawFetch(request, controller.signal, true);
        dispatched = true;
        responseTime += performance.now() - responseStart;
        opts?.onDirectPublicSuccess?.(new URL(request.url).hostname);
      } catch (error) {
        if (controller.signal.aborted) {
          dispatched = true;
          throw new Error(opts?.signal?.aborted ? "fetch 已取消，请求结果未知。" : `fetch 超时（${FETCH_READ_DEADLINE_MS / 1000} 秒没有回应），请求结果未知。`);
        }

        const parsed = new URL(request.url);
        const approvedAlready = opts?.isUnverifiedNetworkApproved?.(parsed.origin, true) === true;
        let asked = false;

        if (!approvedAlready) {
          if (isReservedInvalidHost(parsed.hostname)) throw undelivered(error);

          const route = await readRoute(request.url, controller.signal, guardDispatch);
          await guardDispatch();
          if (route === "failed" && opts?.isDirectPublicHost?.(parsed.hostname)) throw undelivered(error);
          if (route !== "unclassified") {
            await askUnverified(parsed);
            asked = true;
          }

          await guardDispatch();
          resetDeadline();
        }

        try {
          dispatched = true;
          const retryStart = performance.now();
          response = await dispatchRawFetch(request, controller.signal, false);
          responseTime += performance.now() - retryStart;

          if (asked) opts?.onUnverifiedNetworkApproved?.(parsed.origin);
          else if (!approvedAlready) opts?.onUnverifiedRead?.(parsed.origin);
        } catch (retryError) {
          if (controller.signal.aborted) throw new Error(opts?.signal?.aborted ? "fetch 已取消，请求结果未知。" : `fetch 超时（${FETCH_READ_DEADLINE_MS / 1000} 秒没有回应），请求结果未知。`);
          throw undelivered(retryError);
        }
      }

      // WHY: Chrome hides where a background read is redirected to; returned as it is, that looks like a page that opened and was empty.
      if (response.type === "opaqueredirect") throw Object.assign(new Error("fetch 没有读到内容：这个网址会跳转到别处，后台读取看不到跳转目标。改用 navigate 打开它，再读页面；如果只是 http 开头，可以换成 https 再试。"), { executionFact: "executed" as const });
      const next = redirectUrl(response, request.url);

      if (next) {
        hops += 1;

        if (hops > FETCH_MAX_REDIRECTS) throw new FetchRefused("fetch 重定向次数过多，后续请求未执行。");
        assertRedirectAllowed(request.url, next);
        if (request.method !== "GET") throw new FetchRefused("POST 请求不能沿用原授权重定向，后续请求未执行。");
        request.url = next;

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

    if (dispatched && !(error instanceof Error && "executionFact" in error && error.executionFact === "executed")) {
      const detail = oneLine(error).replace(/操作未执行/g, "后续请求未执行");
      throw Object.assign(new Error(`fetch 请求已发出，结果未知：${detail}`), { executionFact: "unknown" });
    }
    throw error;
  } finally {
    clearDeadline();
    opts?.signal?.removeEventListener("abort", onAbort);
  }
}
