import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { FetchRefused } from "../../../../shared/fetch.js";
import { fetchUrl } from "./fetch-url.js";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

type Call = { url: string; method?: string; credentials?: string; space?: string };

// WHY: Chrome connects only when the claimed place is the real one; behind a proxy every claim fails and only a request without one gets through.
function network(place: "public" | "local" | "loopback" | "proxy"): Call[] {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const space = (init as { targetAddressSpace?: string } | undefined)?.targetAddressSpace;
    calls.push({ url: String(input), method: init?.method, credentials: init?.credentials, ...(space ? { space } : {}) });
    if (space && space !== place) throw new TypeError("Failed to fetch");
    return new Response("内容", { status: 200 });
  }) as typeof fetch;

  return calls;
}

describe("fetchUrl background address-space and confirmation invariants", () => {
  it("passes targetAddressSpace: 'public' directly in fetch init without Request wrapper", async () => {
    const calls: Array<{ input: unknown; init: Record<string, unknown> | undefined }> = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({ input, init: init as Record<string, unknown> | undefined });
      return new Response("hello world", { status: 200, headers: { "content-type": "text/plain" } });
    }) as typeof fetch;

    const verifiedHosts: string[] = [];
    const res = await fetchUrl(
      { url: "https://example.com/data.txt" },
      { onDirectPublicSuccess: (host) => verifiedHosts.push(host) },
    );

    assert.equal(res.status, 200);
    assert.equal(res.text, "hello world");
    assert.equal(calls.length, 1);
    assert.equal(typeof calls[0]!.input, "string");
    assert.equal(calls[0]!.init?.targetAddressSpace, "public");
    assert.deepEqual(verifiedHosts, ["example.com"]);
  });

  it("refuses a public name that leads home when nobody can be asked; only a bare question went out", async () => {
    for (const place of ["local", "loopback"] as const) {
      const calls = network(place);
      await assert.rejects(
        () => fetchUrl({ url: "https://docs.example.org/report?id=1" }, { isDirectPublicHost: () => true }),
        (err: unknown) => err instanceof FetchRefused && (err as { executionFact?: string }).executionFact === "not_executed",
      );
      assert.ok(calls.filter(call => call.space === place).every(call => call.credentials === "omit" && call.url === "https://docs.example.org/"));
      assert.ok(calls.every(call => call.space), "没有发出不带声明的请求");
    }
  });

  it("does not prompt user confirmation for .invalid reserved hosts or previously direct-verified hosts", async () => {
    globalThis.fetch = (async () => {
      throw new TypeError("Failed to fetch");
    }) as typeof fetch;

    let prompted = 0;
    const confirmUnverifiedNetwork = async () => {
      prompted += 1;
    };

    await assert.rejects(
      () => fetchUrl({ url: "https://probe.invalid/path" }, { confirmUnverifiedNetwork }),
      /不是页面结果/,
    );
    await assert.rejects(
      () =>
        fetchUrl(
          { url: "https://api.example.com/v1" },
          { confirmUnverifiedNetwork, isDirectPublicHost: (h) => h === "api.example.com" },
        ),
      /不是页面结果/,
    );
    assert.equal(prompted, 0);
  });

  it("behind a proxy a page is read without asking, but each time only after checking that it does not lead home", async () => {
    const url = "https://portal.example.net/items", root = "https://portal.example.net/";
    for (const isDirectPublicHost of [() => false, () => true]) {
      const calls = network("proxy");
      const res = await fetchUrl({ url }, { isDirectPublicHost, confirmUnverifiedNetwork: async () => assert.fail("不该问用户") });
      assert.deepEqual([res.text, res.sendConfirmed], ["内容", undefined]);
      assert.deepEqual(calls.map(call => [call.url, call.space, call.credentials]), [[url, "public", "include"], [root, "local", "omit"], [root, "loopback", "omit"], [root, undefined, "omit"], [url, undefined, "include"]]);
    }
  });

  it("a task stopped, or out of time, during the check does not send the unchecked request", async () => {
    for (const stop of ["guard", "signal"] as const) {
      const calls = network("proxy"), controller = new AbortController();
      const beforeDispatch = async () => {
        if (calls.length < 3) return;
        if (stop === "guard") throw new Error("已停止");
        controller.abort();
      };
      await assert.rejects(() => fetchUrl({ url: "https://slow.example/page" }, { signal: controller.signal, beforeDispatch }), (error: Error & { executionFact?: string }) => /已停止|已取消/.test(error.message) && error.executionFact === "not_executed");
      assert.ok(calls.every(call => call.space), "没有发出不带声明的请求");
    }
  });

  it("asks before reading a public name that leads home, then reads it and records the answer", async () => {
    const calls = network("local"), approved: string[] = [], asked: string[] = [];
    const res = await fetchUrl({ url: "https://nas.example.net/items" }, {
      confirmUnverifiedNetwork: async (req) => { asked.push(req.origin); assert.ok(calls.every(call => call.space)); },
      onUnverifiedNetworkApproved: (origin) => approved.push(origin),
    });
    assert.deepEqual([res.text, res.sendConfirmed, asked, approved], ["内容", true, ["https://nas.example.net"], ["https://nas.example.net"]]);
  });

  it("having read a site is not the user's permission: once it leads home it is asked about, and only a POST to it is spared the second card", async () => {
    const read = new Set<string>();
    const opts = { onUnverifiedRead: (origin: string) => { read.add(origin); }, onUnverifiedNetworkApproved: () => assert.fail("用户没有允许过"), isUnverifiedNetworkApproved: (origin: string, reads: boolean) => !reads && read.has(origin) };
    network("public");
    await fetchUrl({ url: "https://turns.example/" }, opts);
    network("local");
    await assert.rejects(() => fetchUrl({ url: "https://turns.example/secret" }, opts), FetchRefused);

    network("proxy");
    await fetchUrl({ url: "https://portal.example.net/" }, opts);
    await fetchUrl({ url: "https://portal.example.net/save", method: "POST", body: "{}" }, { ...opts, confirmPost: async () => {}, confirmUnverifiedNetwork: async () => assert.fail("不该再问第二次") });
  });

  it("a POST behind a proxy still asks", async () => {
    network("proxy");
    let asked = 0;
    await fetchUrl({ url: "https://portal.example.net/save", method: "POST", body: "{}" }, { confirmPost: async () => {}, confirmUnverifiedNetwork: async () => { asked += 1; } });
    assert.equal(asked, 1);
    await assert.rejects(() => fetchUrl({ url: "https://portal.example.net/save", method: "POST", body: "{}" }, { confirmPost: async () => {} }), FetchRefused);
  });

  it("a page that redirects is not reported as an empty success, and no other address is guessed", async () => {
    const redirected = () => Object.defineProperties(new Response(null), { status: { value: 0 }, type: { value: "opaqueredirect" } });
    const asked: string[] = [];
    globalThis.fetch = (async (input: string | URL | Request) => { asked.push(String(input)); return redirected(); }) as typeof fetch;
    await assert.rejects(() => fetchUrl({ url: "http://short.example/x" }), (error: Error) => /跳转/.test(error.message) && /navigate/.test(error.message) && !/结果未知/.test(error.message));
    assert.deepEqual(asked, ["http://short.example/x"]);
  });

  it("a confirmed POST reaches the site at most once, whatever the site answers", async () => {
    const body = '{"qty":1}', url = "https://shop.example/orders";
    for (const place of ["public", "proxy"] as const) for (const answer of ["redirect", "dropped"] as const) for (const approved of [true, false]) {
      const posts: string[] = [];
      globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const space = (init as { targetAddressSpace?: string } | undefined)?.targetAddressSpace;
        if (space && space !== place) throw new TypeError("Failed to fetch");
        if (init?.method !== "POST") return new Response("首页");
        posts.push(String(input));
        if (answer === "dropped" || init.redirect === "error") throw new TypeError("Failed to fetch");

        return Object.defineProperties(new Response(null), { status: { value: 0 }, type: { value: "opaqueredirect" } });
      }) as typeof fetch;

      await assert.rejects(
        () => fetchUrl({ url, method: "POST", body }, { confirmPost: async () => {}, isUnverifiedNetworkApproved: () => approved, confirmUnverifiedNetwork: async () => {} }),
        (error: Error & { executionFact?: string }) => error.executionFact === "unknown" && (answer === "dropped" || /跳转/.test(error.message)),
      );
      assert.deepEqual(posts, [url], `${place} ${answer} ${approved}`);
    }
  });

  it("a POST to a name that leads home is asked about before anything is submitted", async () => {
    const calls = network("local");
    await assert.rejects(() => fetchUrl({ url: "https://nas.example.net/save", method: "POST", body: "{}" }, { confirmPost: async () => {} }), (error: Error & { executionFact?: string }) => error instanceof FetchRefused && error.executionFact === "not_executed");
    assert.ok(calls.every(call => call.method !== "POST" && call.credentials === "omit"));
  });

  it("requires confirmation for non-search POST and refuses POST redirects", async () => {
    await assert.rejects(
      () => fetchUrl({ url: "https://example.com/api/orders", method: "POST", body: '{"qty":1}' }),
      (err: unknown) => err instanceof FetchRefused,
    );

    globalThis.fetch = (async () =>
      new Response(null, { status: 302, headers: { location: "https://example.com/api/orders-v2" } })) as typeof fetch;

    await assert.rejects(
      () =>
        fetchUrl(
          { url: "https://example.com/api/orders", method: "POST", body: '{"qty":1}' },
          { confirmPost: async () => {} },
        ),
      /POST 请求不能沿用原授权重定向/,
    );
  });
});

it("地址核实本身没有响应时不能当成代理成功；用户确认前不读目标内容", async()=>{
  const attempted: string[]=[];
  let confirmations=0;
  globalThis.fetch=(async(input: string | URL | Request,init?:RequestInit)=>{
    const addr=String(input);
    if (addr.endsWith("/") || (init as {targetAddressSpace?:string})?.targetAddressSpace) throw new TypeError("network unavailable");
    attempted.push(addr);
    return new Response("data");
  }) as typeof fetch;
  const url="https://docs.example.org/reports";
  await assert.rejects(fetchUrl({url},{confirmUnverifiedNetwork:async()=>{confirmations++;throw new Error("先不读");}}),/先不读/);
  assert.equal(confirmations,1);
  assert.deepEqual(attempted,[]);
});

it("根页面核实时超时需确认，不携带登录信息重试",async()=>{
  let asks=0;
  globalThis.fetch=(async(input:string | URL | Request,init?: RequestInit)=>{
    const space=(init as {targetAddressSpace?:string}).targetAddressSpace;
    if (space==="public") throw new TypeError("request failed");
    if(space) throw new DOMException("timeout","TimeoutError");
    return new Response("ok");
  }) as typeof fetch;
  const result=await fetchUrl({url:"https://example.org/report"},{confirmUnverifiedNetwork:async()=>{asks++;}});
  assert.equal(asks,1);
  assert.equal(result.sendConfirmed,true);
});
