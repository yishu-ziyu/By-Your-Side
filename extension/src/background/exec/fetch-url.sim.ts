import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { FetchRefused } from "../../../../shared/fetch.js";
import { fetchUrl } from "./fetch-url.js";

const originalFetch = globalThis.fetch;
const session = new Map<string, unknown>();

Object.assign(globalThis, { chrome: { storage: { session: {
  get: async (key: string) => ({ [key]: session.get(key) }), set: async (values: object) => { for (const [key, value] of Object.entries(values)) session.set(key, value); }, remove: async (key: string) => { session.delete(key); },
} } } });

afterEach(() => {
  globalThis.fetch = originalFetch;
  session.clear();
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

const settled = () => new Promise(resolve => setTimeout(resolve, 5));
const seesAddresses = () => session.set("network_address_view", { sees: "addresses", at: Date.now() });

describe("fetchUrl background address-space and confirmation invariants", () => {
  it("passes targetAddressSpace: 'public' directly in fetch init without Request wrapper", async () => {
    seesAddresses();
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
    for (const place of ["local", "loopback"] as const) for (const known of [false, true]) {
      if (known) seesAddresses(); else session.clear();
      const calls = network(place);
      await assert.rejects(
        () => fetchUrl({ url: "https://docs.example.org/report?id=1" }),
        (err: unknown) => err instanceof FetchRefused && (err as { executionFact?: string }).executionFact === "not_executed",
      );
      assert.ok(calls.filter(call => call.space === place).every(call => call.method === "HEAD" && call.credentials === "omit" && call.url === "https://docs.example.org/"));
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

  it("behind a proxy a page is read without asking, and the next site is read straight away", async () => {
    const calls = network("proxy");
    const never = async () => { throw new Error("不该问用户"); };
    assert.equal((await fetchUrl({ url: "https://portal.example.net/items" }, { confirmUnverifiedNetwork: never })).text, "内容");
    await settled();
    calls.length = 0;
    const second = await fetchUrl({ url: "https://other.example.net/page" });
    assert.equal(second.sendConfirmed, undefined);
    assert.deepEqual(calls, [{ url: "https://other.example.net/page", method: "GET", credentials: "include" }]);
  });

  it("once a site has been verified, every later one is checked again", async () => {
    network("public");
    await fetchUrl({ url: "https://first.example/" });
    await settled();
    const calls = network("public");
    await fetchUrl({ url: "https://second.example/page" });
    assert.deepEqual(calls.map(call => call.space), ["public"]);
  });

  it("asks before reading a public name that leads home, then reads it and records the answer", async () => {
    const calls = network("local"), approved: string[] = [], asked: string[] = [];
    const res = await fetchUrl({ url: "https://nas.example.net/items" }, {
      confirmUnverifiedNetwork: async (req) => { asked.push(req.origin); assert.ok(calls.every(call => call.method === "HEAD")); },
      onUnverifiedNetworkApproved: (origin) => approved.push(origin),
    });
    assert.deepEqual([res.text, res.sendConfirmed, asked, approved], ["内容", true, ["https://nas.example.net"], ["https://nas.example.net"]]);
  });

  it("having read a site is not the user's permission: once it leads home it is asked about, and only a POST to it is spared the second card", async () => {
    const read = new Set<string>();
    const opts = { onUnverifiedRead: (origin: string) => { read.add(origin); }, onUnverifiedNetworkApproved: () => assert.fail("用户没有允许过"), isUnverifiedNetworkApproved: (origin: string, reads: boolean) => !reads && read.has(origin) };
    network("public");
    await fetchUrl({ url: "https://turns.example/" }, opts);
    await settled();
    network("local");
    await assert.rejects(() => fetchUrl({ url: "https://turns.example/secret" }, opts), FetchRefused);

    session.clear();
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
