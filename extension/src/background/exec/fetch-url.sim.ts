import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { FetchRefused } from "../../../../shared/fetch.js";
import { fetchUrl } from "./fetch-url.js";

const originalFetch = globalThis.fetch;
const realNow = Date.now;
let later = 0;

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

const settled = () => new Promise(resolve => setTimeout(resolve, 5));

// WHY: what one read shows about the network is remembered by the module, so each case first puts it in a known state.
async function known(place: "addresses" | "nothing"): Promise<void> {
  later += 11 * 60_000;
  Date.now = () => realNow() + later;
  network(place === "addresses" ? "public" : "proxy");
  await fetchUrl({ url: "https://before.example/" });
  await settled();
}

describe("fetchUrl background address-space and confirmation invariants", () => {
  it("passes targetAddressSpace: 'public' directly in fetch init without Request wrapper", async () => {
    await known("addresses");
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
    for (const place of ["local", "loopback"] as const) for (const state of ["nothing", "addresses"] as const) {
      await known(state);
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

  it("behind a proxy a page is read without asking, but each time only after checking that it does not lead home", async () => {
    await known("addresses");
    for (const url of ["https://portal.example.net/items", "https://other.example.net/page"]) {
      const calls = network("proxy");
      const res = await fetchUrl({ url }, { confirmUnverifiedNetwork: async () => assert.fail("不该问用户") });
      assert.deepEqual([res.text, res.sendConfirmed], ["内容", undefined]);
      assert.deepEqual(calls.filter(call => call.method === "GET" && !call.space), [{ url, method: "GET", credentials: "include" }]);
      assert.ok(["local", "loopback"].every(space => calls.some(call => call.space === space)));
    }
  });

  it("once the proxy is off, a name that leads home is asked about right away", async () => {
    await known("nothing");
    network("local");
    await assert.rejects(() => fetchUrl({ url: "https://nas.example.net/" }), FetchRefused);
  });

  it("where addresses can be seen, the page request itself must reach a public one", async () => {
    await known("addresses");
    const calls = network("public");
    await fetchUrl({ url: "https://second.example/page" });
    assert.deepEqual(calls.map(call => call.space), ["public"]);
  });

  it("a task stopped during the check sends nothing", async () => {
    await known("nothing");
    const calls = network("proxy");
    await assert.rejects(() => fetchUrl({ url: "https://slow.example/page" }, { beforeDispatch: async () => { throw new Error("已停止"); } }), /已停止/);
    assert.ok(calls.every(call => call.method === "HEAD"));
  });

  it("asks before reading a public name that leads home, then reads it and records the answer", async () => {
    await known("nothing");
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
    await known("nothing");
    network("public");
    await fetchUrl({ url: "https://turns.example/" }, opts);
    await settled();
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
