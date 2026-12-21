import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { FetchRefused } from "../../../../shared/fetch.js";
import { fetchUrl } from "./fetch-url.js";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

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

  it("fails closed when public address space is blocked and no confirmation channel exists", async () => {
    globalThis.fetch = (async () => {
      throw new TypeError("Failed to fetch: targetAddressSpace unknown under local proxy");
    }) as typeof fetch;

    await assert.rejects(
      () => fetchUrl({ url: "https://docs.example.org/report" }),
      (err: unknown) => err instanceof FetchRefused && (err as { executionFact?: string }).executionFact === "not_executed",
    );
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

  it("prompts once per unverified origin under proxy, retries without targetAddressSpace, and records approval", async () => {
    const calls: Array<Record<string, unknown> | undefined> = [];
    globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      const rec = init as Record<string, unknown> | undefined;
      calls.push(rec);
      if (rec?.targetAddressSpace === "public") {
        throw new TypeError("Failed to fetch under proxy");
      }
      return new Response("proxied-ok", { status: 200 });
    }) as typeof fetch;

    const approved: string[] = [];
    const res = await fetchUrl(
      { url: "https://portal.example.net/items" },
      {
        confirmUnverifiedNetwork: async (req) => {
          assert.equal(req.origin, "https://portal.example.net");
        },
        onUnverifiedNetworkApproved: (origin) => approved.push(origin),
      },
    );

    assert.equal(res.text, "proxied-ok");
    assert.equal(res.sendConfirmed, true);
    assert.equal(calls.length, 2);
    assert.equal(calls[0]?.targetAddressSpace, "public");
    assert.equal("targetAddressSpace" in (calls[1] ?? {}), false);
    assert.deepEqual(approved, ["https://portal.example.net"]);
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
