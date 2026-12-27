import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanArxivMathHtml } from "./arxiv.js";
import {
  DEFAULT_SITE_FETCH_TIMEOUT_MS,
  arxivFetcher,
  defaultSiteFetchers,
  devErrorsFetcher,
  feishuFetcher,
  githubFetcher,
  googleDocsFetcher,
  isAllowedSiteFetchTarget,
  notionFetcher,
  runSiteFetchers,
  wechatFetcher,
  xFetcher,
  yuqueFetcher,
  zhihuFetcher,
  type SiteFetchRequest,
  type SiteFetchResponse,
  type SiteFetcher,
  type SitePageProbe,
} from "./index.js";
import { csvToMarkdownTableWithMeta, formatMarkdownTable, htmlToCleanText, removeElements } from "./text-utils.js";
import { extractElementInnerHtmlById, stripWeChatFooters } from "./wechat.js";

function okResponse(url: string, text: string, contentType = "text/plain; charset=utf-8"): SiteFetchResponse {
  return { ok: true, status: 200, url, contentType, text };
}

function createFakeClock() {
  let nextId = 1;
  const timers = new Map<number, { fn: () => void; ms: number; cleared: boolean }>();
  return {
    timers,
    setTimer(fn: () => void, ms: number) {
      const id = nextId++;
      timers.set(id, { fn, ms, cleared: false });
      return id;
    },
    clearTimer(handle: unknown) {
      const entry = timers.get(Number(handle));
      if (entry) entry.cleared = true;
    },
    fireAll() {
      for (const entry of timers.values()) {
        if (!entry.cleared) entry.fn();
      }
    },
  };
}

test("positive and negative URL matching across all 5 site fetcher groups", () => {
  assert.equal(googleDocsFetcher.match(new URL("https://docs.google.com/document/d/1abc_XYZ-9/edit")), true);
  assert.equal(googleDocsFetcher.match(new URL("https://docs.google.com/u/1/spreadsheets/d/1sheetId/edit#gid=42")), true);
  assert.equal(googleDocsFetcher.match(new URL("https://docs.google.com/presentation/d/1slideId/edit")), true);
  assert.equal(googleDocsFetcher.match(new URL("https://docs.google.com/")), false);
  assert.equal(googleDocsFetcher.match(new URL("https://drive.google.com/file/d/1abc/view")), false);

  assert.equal(feishuFetcher.match(new URL("https://acme.feishu.cn/docx/doxcn12345")), true);
  assert.equal(feishuFetcher.match(new URL("https://acme.feishu.cn/wiki/wikcn12345")), true);
  assert.equal(feishuFetcher.match(new URL("https://team.larksuite.com/sheets/sht123")), true);
  assert.equal(feishuFetcher.match(new URL("https://team.larksuite.com/docs/doccn999")), true);
  assert.equal(feishuFetcher.match(new URL("https://open.feishu.cn/document/home/index")), false);
  assert.equal(feishuFetcher.match(new URL("https://notfeishu.cn/docx/doxcn12345")), false);

  assert.equal(notionFetcher.match(new URL("https://www.notion.so/team/Roadmap-0123456789abcdef0123456789abcdef")), true);
  assert.equal(notionFetcher.match(new URL("https://acme.notion.site/0123456789abcdef0123456789abcdef")), true);
  assert.equal(notionFetcher.match(new URL("https://notion.so/workspace?p=0123456789abcdef0123456789abcdef")), true);
  assert.equal(notionFetcher.match(new URL("https://www.notion.so/pricing")), false);
  assert.equal(notionFetcher.match(new URL("https://www.notion.so/login")), false);

  assert.equal(yuqueFetcher.match(new URL("https://www.yuque.com/alice/handbook/intro")), true);
  assert.equal(yuqueFetcher.match(new URL("https://corp.yuque.com/eng/rfc/design-v2")), true);
  assert.equal(yuqueFetcher.match(new URL("https://www.yuque.com/dashboard/notes/1")), false);
  assert.equal(yuqueFetcher.match(new URL("https://www.yuque.com/alice/handbook")), false);

  assert.equal(githubFetcher.match(new URL("https://github.com/org/repo/blob/main/src/index.ts")), true);
  assert.equal(githubFetcher.match(new URL("https://github.com/org/repo/pull/42/files")), true);
  assert.equal(githubFetcher.match(new URL("https://github.com/org/repo/pull/42/changes")), true);
  assert.equal(githubFetcher.match(new URL("https://github.com/org/repo/issues/946")), true);
  assert.equal(githubFetcher.match(new URL("https://github.com/org/repo/pull/42")), true);
  assert.equal(githubFetcher.match(new URL("https://github.com/org/repo")), false);
  assert.equal(githubFetcher.match(new URL("https://github.com/org/repo/issues")), false);
  assert.equal(githubFetcher.match(new URL("https://github.com/settings/profile")), false);

  assert.equal(devErrorsFetcher.match(new URL("http://localhost:3000/app")), true);
  assert.equal(devErrorsFetcher.match(new URL("http://127.0.0.1:5173/")), true);
  assert.equal(devErrorsFetcher.match(new URL("http://[::1]:8080/")), true);
  assert.equal(devErrorsFetcher.match(new URL("http://web.localhost:4000/")), true);
  assert.equal(devErrorsFetcher.match(new URL("https://example.com/")), false);
  assert.equal(devErrorsFetcher.match(new URL("https://localhost.example.com/")), false);

  assert.equal(xFetcher.match(new URL("https://x.com/alice/status/1234567890")), true);
  assert.equal(xFetcher.match(new URL("https://www.x.com/bob/status/9876543210/photo/1")), true);
  assert.equal(xFetcher.match(new URL("https://twitter.com/carol/status/111")), true);
  assert.equal(xFetcher.match(new URL("https://www.twitter.com/dave/status/222")), true);
  assert.equal(xFetcher.match(new URL("https://mobile.x.com/eve/status/333")), true);
  assert.equal(xFetcher.match(new URL("https://x.com/i/article/444555")), true);
  assert.equal(xFetcher.match(new URL("https://x.com/alice/article/666777")), true);
  assert.equal(xFetcher.match(new URL("https://x.com/home")), false);
  assert.equal(xFetcher.match(new URL("https://x.com/alice")), false);
  assert.equal(xFetcher.match(new URL("https://x.com/alice/status/not-a-num")), false);
  assert.equal(xFetcher.match(new URL("https://x.com/i/articles")), false);
  assert.equal(xFetcher.match(new URL("https://developer.x.com/alice/status/123")), false);

  assert.equal(wechatFetcher.match(new URL("https://mp.weixin.qq.com/s/AbCdEf12345")), true);
  assert.equal(wechatFetcher.match(new URL("https://mp.weixin.qq.com/s?__biz=MzA1&mid=123&idx=1&sn=abc")), true);
  assert.equal(wechatFetcher.match(new URL("https://mp.weixin.qq.com/")), false);
  assert.equal(wechatFetcher.match(new URL("https://mp.weixin.qq.com/s")), false);
  assert.equal(wechatFetcher.match(new URL("https://mp.weixin.qq.com/cgi-bin/home")), false);
  assert.equal(wechatFetcher.match(new URL("https://weixin.qq.com/s/AbCdEf12345")), false);

  assert.equal(zhihuFetcher.match(new URL("https://www.zhihu.com/question/123456")), true);
  assert.equal(zhihuFetcher.match(new URL("https://zhihu.com/question/123456/answer/789012")), true);
  assert.equal(zhihuFetcher.match(new URL("https://zhuanlan.zhihu.com/p/555666")), true);
  assert.equal(zhihuFetcher.match(new URL("https://www.zhihu.com/")), false);
  assert.equal(zhihuFetcher.match(new URL("https://www.zhihu.com/hot")), false);
  assert.equal(zhihuFetcher.match(new URL("https://www.zhihu.com/question/notnum")), false);
  assert.equal(zhihuFetcher.match(new URL("https://zhuanlan.zhihu.com/")), false);
  assert.equal(zhihuFetcher.match(new URL("https://fakezhihu.com/question/123456")), false);

  assert.equal(arxivFetcher.match(new URL("https://arxiv.org/abs/2401.12345")), true);
  assert.equal(arxivFetcher.match(new URL("https://www.arxiv.org/abs/2401.12345v2")), true);
  assert.equal(arxivFetcher.match(new URL("https://export.arxiv.org/abs/hep-th/9901001")), true);
  assert.equal(arxivFetcher.match(new URL("https://arxiv.org/html/2401.12345v1")), true);
  assert.equal(arxivFetcher.match(new URL("https://arxiv.org/html/2401.12345v1/")), true);
  assert.equal(arxivFetcher.match(new URL("https://arxiv.org/")), false);
  assert.equal(arxivFetcher.match(new URL("https://arxiv.org/pdf/2401.12345")), false);
  assert.equal(arxivFetcher.match(new URL("https://arxiv.org/list/cs.AI/recent")), false);
  assert.equal(arxivFetcher.match(new URL("https://arxiv.org/html/2401.12345v1/fig1.png")), false);
  assert.equal(arxivFetcher.match(new URL("https://notarxiv.org/abs/2401.12345")), false);
});

test("htmlToCleanText and csvToMarkdownTableWithMeta handle noisy HTML, entities, and RFC 4180 CSV", () => {
  const html = [
    "<!doctype html><html><head><title>Doc Title</title><style>.x{color:red}</style></head><body>",
    "<nav>Nav Link</nav><header>Top Banner</header><script>alert(1)</script><svg><text>SVG</text></svg>",
    "<template><p>Hidden template</p></template><noscript>Enable JS</noscript>",
    "<h1>Main Heading</h1><p>Hello &amp;lt;world&amp;gt; &#65;&#x42; &mdash;&nbsp;ok</p>",
    "<ul><li>First item</li><li>Second item</li></ul>",
    "<table><tr><th>Name</th><th>Note</th></tr><tr><td>Alpha</td><td>1 &amp; 2</td></tr></table>",
    "<footer>Copyright Footer</footer></body></html>",
  ].join("");

  const cleaned = htmlToCleanText(html);
  assert.ok(cleaned.includes("# Main Heading"));
  assert.ok(cleaned.includes("Hello &lt;world&gt; AB \u2014 ok"));
  assert.ok(cleaned.includes("- First item"));
  assert.ok(cleaned.includes("- Second item"));
  assert.ok(cleaned.includes("| Name | Note |"));
  assert.ok(cleaned.includes("| --- | --- |"));
  assert.ok(cleaned.includes("| Alpha | 1 & 2 |"));
  assert.equal(cleaned.includes("Nav Link"), false);
  assert.equal(cleaned.includes("Top Banner"), false);
  assert.equal(cleaned.includes("Copyright Footer"), false);
  assert.equal(cleaned.includes("alert(1)"), false);
  assert.equal(cleaned.includes("Hidden template"), false);
  assert.equal(cleaned.includes("Doc Title"), false);

  const csv = '\uFEFFName,Description,Amount\r\n"Acme, Inc.","Line 1\n""Quoted"" Line 2",100\r\n   ,  ,  \r\nBeta,Simple,200\r\n';
  const mdTable = csvToMarkdownTableWithMeta(csv).text;
  assert.equal(
    mdTable,
    [
      "| Name | Description | Amount |",
      "| --- | --- | --- |",
      '| Acme, Inc. | Line 1 "Quoted" Line 2 | 100 |',
      "| Beta | Simple | 200 |",
    ].join("\n"),
  );
  assert.equal(csvToMarkdownTableWithMeta(csv, 2).text.split("\n").length, 3);
});

test("Google Docs mobilebasic, txt fallback, login rejection, Sheets CSV with gid, and Slides htmlpresent", async () => {
  const seenUrls: string[] = [];
  const docResult = await runSiteFetchers(defaultSiteFetchers, {
    url: "https://docs.google.com/document/d/doc123/edit",
    title: "Tab Title",
    max: 10_000,
    fetchSameSession: async req => {
      seenUrls.push(req.url);
      return okResponse(
        req.url,
        "<html><head><title>Q4 Plan - Google Docs</title></head><body><h1>Q4 Plan</h1><p>Ship site fetchers.</p></body></html>",
        "text/html",
      );
    },
    readPageProbe: async () => null,
  });
  assert.ok(docResult);
  assert.equal(docResult.fetcherId, "google-docs");
  assert.equal(docResult.title, "Q4 Plan");
  assert.ok(docResult.text.includes("# Q4 Plan"));
  assert.ok(docResult.text.includes("Ship site fetchers."));
  assert.equal(seenUrls[0], "https://docs.google.com/document/d/doc123/mobilebasic");

  const fallbackUrls: string[] = [];
  const txtFallback = await runSiteFetchers(defaultSiteFetchers, {
    url: "https://docs.google.com/u/2/document/d/doc456/edit",
    title: "Fallback Doc",
    max: 10_000,
    fetchSameSession: async req => {
      fallbackUrls.push(req.url);
      if (req.url.endsWith("/mobilebasic")) return null;
      return okResponse(req.url, "\uFEFFPlain text export body.", "text/plain");
    },
    readPageProbe: async () => null,
  });
  assert.ok(txtFallback);
  assert.equal(txtFallback.text, "Plain text export body.");
  assert.deepEqual(fallbackUrls, [
    "https://docs.google.com/u/2/document/d/doc456/mobilebasic",
    "https://docs.google.com/u/2/document/d/doc456/export?format=txt",
  ]);

  const loginRejected = await runSiteFetchers(defaultSiteFetchers, {
    url: "https://docs.google.com/document/d/privateDoc/edit",
    title: "Private",
    max: 10_000,
    fetchSameSession: async req => {
      if (req.url.endsWith("/mobilebasic")) {
        return okResponse(
          "https://accounts.google.com/v3/signin/identifier",
          "<html><head><title>Sign in - Google Accounts</title></head><body>Sign in</body></html>",
          "text/html",
        );
      }
      return okResponse(
        req.url,
        '<html><head><title>Google Accounts</title></head><body><form id="gaia_loginform"></form></body></html>',
        "text/html",
      );
    },
    readPageProbe: async () => null,
  });
  assert.equal(loginRejected, null);

  let sheetReqUrl = "";
  const sheetResult = await runSiteFetchers(defaultSiteFetchers, {
    url: "https://docs.google.com/spreadsheets/d/sheet789/edit#gid=998877",
    title: "Budget",
    max: 10_000,
    fetchSameSession: async req => {
      sheetReqUrl = req.url;
      return okResponse(req.url, 'Item,Owner,Cost\n"Server, EU",Alice,1200\nCDN,Bob,300', "text/csv");
    },
    readPageProbe: async () => null,
  });
  assert.ok(sheetResult);
  assert.equal(sheetReqUrl, "https://docs.google.com/spreadsheets/d/sheet789/export?format=csv&gid=998877");
  assert.ok(sheetResult.text.includes("| Server, EU | Alice | 1200 |"));

  let slidesReqUrl = "";
  const slidesResult = await runSiteFetchers(defaultSiteFetchers, {
    url: "https://docs.google.com/presentation/d/deck42/edit",
    title: "Demo Deck",
    max: 10_000,
    fetchSameSession: async req => {
      slidesReqUrl = req.url;
      return okResponse(
        req.url,
        "<html><head><title>Launch Deck - Google Slides</title></head><body><h2>Slide 1</h2><p>Fast page reading</p></body></html>",
        "text/html",
      );
    },
    readPageProbe: async () => null,
  });
  assert.ok(slidesResult);
  assert.equal(slidesReqUrl, "https://docs.google.com/presentation/d/deck42/htmlpresent");
  assert.equal(slidesResult.title, "Launch Deck");
  assert.ok(slidesResult.text.includes("## Slide 1"));
  assert.ok(slidesResult.text.includes("Fast page reading"));
});

test("Feishu block-map tree assembly via probe and client_vars API fallback", async () => {
  const sampleBlockMap = {
    page1: {
      id: "page1",
      data: {
        type: "page",
        text: { initialAttributedTexts: { text: { "0": "Feishu Design Spec" } } },
        children: ["h1", "p1", "b1", "o1", "o2", "t1", "c1", "q1", "tbl1"],
      },
    },
    h1: { id: "h1", data: { type: "heading2", text: { elements: [{ text_run: { content: "Overview" } }] }, children: [] } },
    p1: { id: "p1", data: { type: "text", text: { elements: [{ text_run: { content: "Read-only extraction." } }] }, children: [] } },
    b1: { id: "b1", data: { type: "bullet", text: { elements: [{ text_run: { content: "Fast path" } }] }, children: [] } },
    o1: { id: "o1", data: { type: "ordered", text: { elements: [{ text_run: { content: "Step one" } }] }, children: [] } },
    o2: { id: "o2", data: { type: "ordered", text: { elements: [{ text_run: { content: "Step two" } }] }, children: [] } },
    t1: { id: "t1", data: { type: "todo", done: true, text: { elements: [{ text_run: { content: "Ship tests" } }] }, children: [] } },
    c1: { id: "c1", data: { type: "code", language: "ts", text: { initialAttributedTexts: { text: { "0": "const ok = true;" } } }, children: [] } },
    q1: { id: "q1", data: { type: "callout", text: { elements: [{ text_run: { content: "Zero DOM mutation" } }] }, children: [] } },
    tbl1: {
      id: "tbl1",
      data: {
        type: "table",
        rows_id: ["r1", "r2"],
        columns_id: ["k1", "k2"],
        cell_set: {
          r1k1: { block_id: "cell1" },
          r1k2: { block_id: "cell2" },
          r2k1: { block_id: "cell3" },
          r2k2: { block_id: "cell4" },
        },
        children: ["cell1", "cell2", "cell3", "cell4"],
      },
    },
    cell1: { id: "cell1", data: { type: "table_cell", children: ["cell1t"] } },
    cell1t: { id: "cell1t", data: { type: "text", text: { elements: [{ text_run: { content: "Metric" } }] }, children: [] } },
    cell2: { id: "cell2", data: { type: "table_cell", children: ["cell2t"] } },
    cell2t: { id: "cell2t", data: { type: "text", text: { elements: [{ text_run: { content: "Target" } }] }, children: [] } },
    cell3: { id: "cell3", data: { type: "table_cell", children: ["cell3t"] } },
    cell3t: { id: "cell3t", data: { type: "text", text: { elements: [{ text_run: { content: "Timeout" } }] }, children: [] } },
    cell4: { id: "cell4", data: { type: "table_cell", children: ["cell4t"] } },
    cell4t: { id: "cell4t", data: { type: "text", text: { elements: [{ text_run: { content: "1800ms" } }] }, children: [] } },
  };

  let fetchedApi = false;
  const fromProbe = await runSiteFetchers(defaultSiteFetchers, {
    url: "https://team.feishu.cn/docx/doxcnABC123",
    title: "Feishu",
    max: 10_000,
    fetchSameSession: async () => {
      fetchedApi = true;
      return null;
    },
    readPageProbe: async <T,>(probe: SitePageProbe): Promise<T | null> => {
      assert.equal(probe.kind, "feishu-state");
      return { block_map: sampleBlockMap } as T;
    },
  });
  assert.ok(fromProbe);
  assert.equal(fetchedApi, false);
  assert.equal(fromProbe.title, "Feishu Design Spec");
  assert.ok(fromProbe.text.includes("## Overview"));
  assert.ok(fromProbe.text.includes("- Fast path"));
  assert.ok(fromProbe.text.includes("1. Step one"));
  assert.ok(fromProbe.text.includes("2. Step two"));
  assert.ok(fromProbe.text.includes("- [x] Ship tests"));
  assert.ok(fromProbe.text.includes("```ts\nconst ok = true;\n```"));
  assert.ok(fromProbe.text.includes("> Zero DOM mutation"));
  assert.ok(fromProbe.text.includes("| Metric | Target |"));
  assert.ok(fromProbe.text.includes("| Timeout | 1800ms |"));

  let apiUrl = "";
  const fromApi = await runSiteFetchers(defaultSiteFetchers, {
    url: "https://team.larksuite.com/docx/doxcnXYZ999",
    title: "Lark Doc",
    max: 10_000,
    fetchSameSession: async req => {
      apiUrl = req.url;
      return okResponse(req.url, JSON.stringify({ code: 0, data: { block_map: sampleBlockMap } }), "application/json");
    },
    readPageProbe: async () => null,
  });
  assert.ok(fromApi);
  assert.equal(apiUrl, "https://team.larksuite.com/space/api/docx/pages/client_vars?id=doxcnXYZ999&mode=7");
  assert.ok(fromApi.text.includes("# Feishu Design Spec"));

  const authFailure = await runSiteFetchers(defaultSiteFetchers, {
    url: "https://team.feishu.cn/docx/doxcnDenied",
    title: "Denied",
    max: 10_000,
    fetchSameSession: async req => okResponse(req.url, JSON.stringify({ code: 99991663, msg: "no permission" }), "application/json"),
    readPageProbe: async () => null,
  });
  assert.equal(authFailure, null);
});

test("Notion multi-chunk loadCachedPageChunk block-tree assembly and probe fallback", async () => {
  const pageUuid = "01234567-89ab-cdef-0123-456789abcdef";
  const requests: Array<{ chunkNumber: number; pageId: string }> = [];

  const chunk0 = {
    recordMap: {
      block: {
        [pageUuid]: {
          value: {
            id: pageUuid,
            type: "page",
            properties: { title: [["Architecture Notes"]] },
            content: ["h1", "p1", "b1", "n1", "n2", "td1", "co1", "code1", "tbl1", "p2"],
          },
        },
        h1: { value: { id: "h1", type: "sub_header", properties: { title: [["Goals"]] } } },
        p1: { value: { id: "p1", type: "text", properties: { title: [["Use "], ["loadCachedPageChunk", [["c"]]], [" safely."]] } } },
        b1: { value: { id: "b1", type: "bulleted_list", properties: { title: [["Read-only"]] } } },
        n1: { value: { id: "n1", type: "numbered_list", properties: { title: [["Fetch chunk 0"]] } } },
        n2: { value: { id: "n2", type: "numbered_list", properties: { title: [["Fetch chunk 1"]] } } },
        td1: { value: { id: "td1", type: "to_do", properties: { title: [["Verify pagination"]], checked: [["Yes"]] } } },
        co1: { value: { id: "co1", type: "callout", format: { page_icon: "!" }, properties: { title: [["Never mutate state"]] } } },
      },
    },
    cursor: { stack: [[{ table: "block", id: "code1", index: 7 }]] },
  };

  const chunk1 = {
    recordMap: {
      block: {
        code1: { value: { id: "code1", type: "code", properties: { title: [["return 42;"]], language: [["TypeScript"]] } } },
        tbl1: {
          value: {
            id: "tbl1",
            type: "table",
            format: { table_block_column_order: ["cA", "cB"] },
            content: ["row1", "row2"],
          },
        },
        row1: { value: { id: "row1", type: "table_row", properties: { cA: [["Key"]], cB: [["Value"]] } } },
        row2: { value: { id: "row2", type: "table_row", properties: { cA: [["Mode"]], cB: [["ReadOnly"]] } } },
        p2: { value: { id: "p2", type: "text", properties: { title: [["Chunk two conclusion."]] } } },
      },
    },
    cursor: { stack: [] },
  };

  const result = await runSiteFetchers(defaultSiteFetchers, {
    url: "https://www.notion.so/acme/Architecture-Notes-0123456789abcdef0123456789abcdef",
    title: "Notion Tab",
    max: 10_000,
    fetchSameSession: async req => {
      assert.equal(req.method, "POST");
      assert.equal(req.url, "https://www.notion.so/api/v3/loadCachedPageChunk");
      const body = JSON.parse(req.body ?? "{}") as { chunkNumber: number; pageId: string };
      requests.push({ chunkNumber: body.chunkNumber, pageId: body.pageId });
      return okResponse(req.url, JSON.stringify(body.chunkNumber === 0 ? chunk0 : chunk1), "application/json");
    },
    readPageProbe: async () => null,
  });

  assert.ok(result);
  assert.equal(result.fetcherId, "notion");
  assert.equal(result.title, "Architecture Notes");
  assert.deepEqual(requests, [
    { chunkNumber: 0, pageId: pageUuid },
    { chunkNumber: 1, pageId: pageUuid },
  ]);
  assert.ok(result.text.includes("## Goals"));
  assert.ok(result.text.includes("Use `loadCachedPageChunk` safely."));
  assert.ok(result.text.includes("- Read-only"));
  assert.ok(result.text.includes("1. Fetch chunk 0"));
  assert.ok(result.text.includes("2. Fetch chunk 1"));
  assert.ok(result.text.includes("- [x] Verify pagination"));
  assert.ok(result.text.includes("> ! Never mutate state"));
  assert.ok(result.text.includes("```typescript\nreturn 42;\n```"));
  assert.ok(result.text.includes("| Key | Value |"));
  assert.ok(result.text.includes("| Mode | ReadOnly |"));
  assert.ok(result.text.includes("Chunk two conclusion."));

  const fallback = await runSiteFetchers(defaultSiteFetchers, {
    url: "https://acme.notion.site/0123456789abcdef0123456789abcdef",
    title: "Fallback Notion",
    max: 10_000,
    fetchSameSession: async () => null,
    readPageProbe: async <T,>(probe: SitePageProbe): Promise<T | null> => {
      assert.equal(probe.kind, "notion-state");
      return {
        recordMap: {
          block: {
            [pageUuid]: { value: { id: pageUuid, type: "page", properties: { title: [["Hydrated Page"]] }, content: ["b0"] } },
            b0: { value: { id: "b0", type: "text", properties: { title: [["From probe state."]] } } },
          },
        },
      } as T;
    },
  });
  assert.ok(fallback);
  assert.ok(fallback.text.includes("From probe state."));
});

test("Yuque appData Lake HTML probe and /api/docs/ Markdown fallback", async () => {
  const fromProbe = await runSiteFetchers(defaultSiteFetchers, {
    url: "https://www.yuque.com/team/docs/getting-started",
    title: "Yuque Tab",
    max: 10_000,
    fetchSameSession: async () => {
      throw new Error("should not hit network when probe succeeds");
    },
    readPageProbe: async <T,>(probe: SitePageProbe): Promise<T | null> => {
      assert.equal(probe.kind, "yuque-state");
      return {
        title: "Getting Started",
        content: "<h2>Install</h2><p>Run <code>npm install</code> &amp; build.</p>",
      } as T;
    },
  });
  assert.ok(fromProbe);
  assert.equal(fromProbe.fetcherId, "yuque");
  assert.equal(fromProbe.title, "Getting Started");
  assert.ok(fromProbe.text.includes("# Getting Started"));
  assert.ok(fromProbe.text.includes("## Install"));
  assert.ok(fromProbe.text.includes("Run npm install & build."));

  let fetchedUrl = "";
  const fromApi = await runSiteFetchers(defaultSiteFetchers, {
    url: "https://corp.yuque.com/eng/wiki/api-guide",
    title: "API Guide",
    max: 10_000,
    fetchSameSession: async req => {
      fetchedUrl = req.url;
      return okResponse(
        req.url,
        JSON.stringify({ data: { title: "API Guide", body: "## Endpoints\n\n- GET /health" } }),
        "application/json",
      );
    },
    readPageProbe: async <T,>(): Promise<T | null> => ({ bookId: 55123 } as T),
  });
  assert.ok(fromApi);
  assert.equal(fetchedUrl, "https://corp.yuque.com/api/docs/api-guide?book_id=55123");
  assert.ok(fromApi.text.includes("## Endpoints"));
  assert.ok(fromApi.text.includes("- GET /health"));
});

test("GitHub Blob rawLines and /raw/ fallback, Issue + comments, and PR .diff", async () => {
  const blobFromProbe = await runSiteFetchers(defaultSiteFetchers, {
    url: "https://github.com/org/repo/blob/main/src/app.ts",
    title: "app.ts",
    max: 10_000,
    fetchSameSession: async () => null,
    readPageProbe: async <T,>(probe: SitePageProbe): Promise<T | null> => {
      assert.equal(probe.kind, "github-embedded");
      return { blobRawLines: ["export const version = 1;", "export function run() { return version; }"] } as T;
    },
  });
  assert.ok(blobFromProbe);
  assert.equal(blobFromProbe.text, "export const version = 1;\nexport function run() { return version; }");

  let rawReq: SiteFetchRequest | null = null;
  const blobFromRaw = await runSiteFetchers(defaultSiteFetchers, {
    url: "https://github.com/org/repo/blob/main/README.md",
    title: "README.md",
    max: 10_000,
    fetchSameSession: async req => {
      rawReq = req;
      return okResponse(req.url, "# Project\n\nFull raw markdown.");
    },
    readPageProbe: async () => null,
  });
  assert.ok(blobFromRaw);
  assert.equal(rawReq!.url, "https://github.com/org/repo/raw/main/README.md");
  assert.deepEqual(rawReq!.allowHosts, ["raw.githubusercontent.com"]);
  assert.ok(blobFromRaw.text.includes("Full raw markdown."));

  const issueResult = await runSiteFetchers(defaultSiteFetchers, {
    url: "https://github.com/org/repo/issues/946",
    title: "Issue #946",
    max: 10_000,
    fetchSameSession: async () => null,
    readPageProbe: async <T,>(): Promise<T | null> => ({
      embeddedPayloads: [{ payload: {
        issue: {
          title: "Add site fetchers layer",
          state: "OPEN",
          author: { login: "alice" },
          body: "Extract high-frequency sites cleanly without DOM scraping.",
          comments: [
            { author: { login: "bob" }, createdAt: "2026-12-10", body: "Make sure localhost falls back when no overlay exists." },
          ],
        },
      } }],
    } as T),
  });
  assert.ok(issueResult);
  assert.equal(issueResult.title, "Add site fetchers layer");
  assert.ok(issueResult.text.includes("# Add site fetchers layer (#946)"));
  assert.ok(issueResult.text.includes("State: OPEN | Author: @alice"));
  assert.ok(issueResult.text.includes("Extract high-frequency sites cleanly"));
  assert.ok(issueResult.text.includes("### @bob (2026-12-10)"));
  assert.ok(issueResult.text.includes("Make sure localhost falls back"));

  let diffReq: SiteFetchRequest | null = null;
  const diffResult = await runSiteFetchers(defaultSiteFetchers, {
    url: "https://github.com/org/repo/pull/88/files",
    title: "PR #88",
    max: 10_000,
    fetchSameSession: async req => {
      diffReq = req;
      return okResponse(req.url, "diff --git a/a.ts b/a.ts\n+export const ok = true;\n", "text/plain");
    },
    readPageProbe: async () => null,
  });
  assert.ok(diffResult);
  assert.equal(diffReq!.url, "https://github.com/org/repo/pull/88.diff");
  assert.deepEqual(diffReq!.allowHosts, ["patch-diff.githubusercontent.com"]);
  assert.ok(diffResult.text.includes("+export const ok = true;"));
});

test("Dev Errors formats Next.js and Vite overlays and returns null on normal localhost pages", async () => {
  const nextjsResult = await runSiteFetchers(defaultSiteFetchers, {
    url: "http://localhost:3000/dashboard",
    title: "Dashboard",
    max: 10_000,
    fetchSameSession: async () => null,
    readPageProbe: async <T,>(probe: SitePageProbe): Promise<T | null> => {
      assert.equal(probe.kind, "shadow-errors");
      return {
        overlays: [
          {
            framework: "Next.js",
            title: "Unhandled Runtime Error",
            message: "TypeError: Cannot read properties of undefined (reading 'items')",
            file: "app/dashboard/page.tsx (42:17)",
            codeFrame: "42 |   return data.items.map(...);",
            stack: "at DashboardPage (app/dashboard/page.tsx:42:17)",
          },
        ],
        pageExcerpt: "Dashboard shell loading",
      } as T;
    },
  });
  assert.ok(nextjsResult);
  assert.equal(nextjsResult.fetcherId, "dev-errors");
  assert.ok(nextjsResult.text.includes("# Dev Error Overlay (Next.js)"));
  assert.ok(nextjsResult.text.includes("TypeError: Cannot read properties of undefined"));
  assert.ok(nextjsResult.text.includes("File: app/dashboard/page.tsx (42:17)"));
  assert.ok(nextjsResult.text.includes("at DashboardPage (app/dashboard/page.tsx:42:17)"));
  assert.ok(nextjsResult.text.includes("Dashboard shell loading"));

  const viteResult = await runSiteFetchers(defaultSiteFetchers, {
    url: "http://127.0.0.1:5173/",
    title: "Vite App",
    max: 10_000,
    fetchSameSession: async () => null,
    readPageProbe: async <T,>(): Promise<T | null> => ({
      overlays: [
        {
          framework: "Vite",
          title: "[plugin:vite:esbuild]",
          message: "Unexpected token near line 18",
          file: "/src/main.tsx:18:5",
          stack: "at failureErrorWithLog (node_modules/esbuild/lib/main.js:1472:15)",
        },
      ],
    } as T),
  });
  assert.ok(viteResult);
  assert.ok(viteResult.text.includes("# Dev Error Overlay (Vite)"));
  assert.ok(viteResult.text.includes("Unexpected token near line 18"));
  assert.ok(viteResult.text.includes("node_modules/esbuild/lib/main.js:1472:15"));

  const normalLocalhost = await runSiteFetchers(defaultSiteFetchers, {
    url: "http://127.0.0.1:5173/healthy",
    title: "Healthy Local Page",
    max: 10_000,
    fetchSameSession: async () => null,
    readPageProbe: async <T,>(): Promise<T | null> => ({ overlays: [], pageExcerpt: "Normal content" } as T),
  });
  assert.equal(normalLocalhost, null);
});

test("Registry enforces max truncation, totalChars, fake-clock timeout abort, and silent error fallback", async () => {
  const longText = "A".repeat(250);
  const truncated = await runSiteFetchers(defaultSiteFetchers, {
    url: "https://github.com/org/repo/blob/main/big.txt",
    title: "big.txt",
    max: 80,
    fetchSameSession: async req => okResponse(req.url, longText),
    readPageProbe: async () => null,
  });
  assert.ok(truncated);
  assert.equal(truncated.text.length, 80);
  assert.equal(truncated.totalChars, 250);

  const clock = createFakeClock();
  let seenSignal: AbortSignal | null = null;
  const hangingFetcher: SiteFetcher = {
    id: "slow-test",
    match: () => true,
    fetch: ctx => {
      seenSignal = ctx.signal;
      return new Promise(() => {});
    },
  };
  const pending = runSiteFetchers(
    [hangingFetcher],
    {
      url: "https://example.com/slow",
      title: "Slow",
      max: 1000,
      fetchSameSession: async () => null,
      readPageProbe: async () => null,
    },
    { setTimer: clock.setTimer, clearTimer: clock.clearTimer },
  );
  assert.equal(clock.timers.size, 1);
  assert.equal(clock.timers.get(1)!.ms, DEFAULT_SITE_FETCH_TIMEOUT_MS);
  clock.fireAll();
  const timedOut = await pending;
  assert.equal(timedOut, null);
  assert.equal(seenSignal!.aborted, true);
  assert.equal(clock.timers.get(1)!.cleared, true);

  for (const status of [401, 403, 500]) {
    const failed = await runSiteFetchers(defaultSiteFetchers, {
      url: "https://docs.google.com/document/d/errDoc/edit",
      title: "Err",
      max: 1000,
      fetchSameSession: async req => ({ ok: false, status, url: req.url, contentType: "text/html", text: "error" }),
      readPageProbe: async () => null,
    });
    assert.equal(failed, null);
  }

  const malformed = await runSiteFetchers(defaultSiteFetchers, {
    url: "https://team.feishu.cn/docx/badJson",
    title: "Bad JSON",
    max: 1000,
    fetchSameSession: async req => okResponse(req.url, "{not valid json", "application/json"),
    readPageProbe: async () => null,
  });
  assert.equal(malformed, null);

  const throwingFetcher: SiteFetcher = {
    id: "boom",
    match: () => true,
    fetch: async () => {
      throw new Error("unexpected crash");
    },
  };
  const recovered = await runSiteFetchers([throwingFetcher], {
    url: "https://example.com/boom",
    title: "Boom",
    max: 1000,
    fetchSameSession: async () => null,
    readPageProbe: async () => null,
  });
  assert.equal(recovered, null);

  const nonHttpClock = createFakeClock();
  const nonHttp = await runSiteFetchers(
    defaultSiteFetchers,
    {
      url: "chrome://extensions",
      title: "Extensions",
      max: 1000,
      fetchSameSession: async () => null,
      readPageProbe: async () => null,
    },
    { setTimer: nonHttpClock.setTimer, clearTimer: nonHttpClock.clearTimer },
  );
  assert.equal(nonHttp, null);
  assert.equal(nonHttpClock.timers.size, 0);

  const fastClock = createFakeClock();
  const fastResult = await runSiteFetchers(
    defaultSiteFetchers,
    {
      url: "https://github.com/org/repo/blob/main/ok.ts",
      title: "ok.ts",
      max: 1000,
      fetchSameSession: async () => null,
      readPageProbe: async <T,>(): Promise<T | null> => ({ blobRawLines: ["const x = 1;"] } as T),
    },
    { setTimer: fastClock.setTimer, clearTimer: fastClock.clearTimer },
  );
  assert.ok(fastResult);
  assert.equal(fastClock.timers.get(1)!.cleared, true);
});

test("Additional fallback paths: Sheets htmlview, Feishu wiki docxToken, GitHub preloadedQueries, and Yuque Markdown probe", async () => {
  const sheetFallback = await runSiteFetchers(defaultSiteFetchers, {
    url: "https://docs.google.com/spreadsheets/d/sheetFallback/edit?gid=7",
    title: "Sheet",
    max: 10_000,
    fetchSameSession: async req => {
      if (req.url.includes("format=csv")) return null;
      return okResponse(req.url, "<html><body><table><tr><th>Col</th></tr><tr><td>Val</td></tr></table></body></html>", "text/html");
    },
    readPageProbe: async () => null,
  });
  assert.ok(sheetFallback);
  assert.ok(sheetFallback.text.includes("| Col |"));
  assert.ok(sheetFallback.text.includes("| Val |"));

  let wikiApiUrl = "";
  const wikiDoc = await runSiteFetchers(defaultSiteFetchers, {
    url: "https://team.feishu.cn/wiki/wikcn123",
    title: "Wiki",
    max: 10_000,
    fetchSameSession: async req => {
      wikiApiUrl = req.url;
      return okResponse(
        req.url,
        JSON.stringify({
          code: 0,
          data: {
            block_map: {
              root: { id: "root", data: { type: "page", text: { content: "Wiki Spec" }, children: ["tbl"] } },
              tbl: { id: "tbl", data: { type: "table", property: { column_size: 2 }, children: ["c1", "c2", "c3", "c4"] } },
              c1: { id: "c1", data: { type: "table_cell", text: { content: "A" }, children: [] } },
              c2: { id: "c2", data: { type: "table_cell", text: { content: "B" }, children: [] } },
              c3: { id: "c3", data: { type: "table_cell", text: { content: "1" }, children: [] } },
              c4: { id: "c4", data: { type: "table_cell", text: { content: "2" }, children: [] } },
            },
          },
        }),
        "application/json",
      );
    },
    readPageProbe: async <T,>(): Promise<T | null> => ({ docxToken: "doxcnResolved" } as T),
  });
  assert.ok(wikiDoc);
  assert.equal(wikiApiUrl, "https://team.feishu.cn/space/api/docx/pages/client_vars?id=doxcnResolved&mode=7");
  assert.ok(wikiDoc.text.includes("| A | B |"));
  assert.ok(wikiDoc.text.includes("| 1 | 2 |"));

  const preloadedIssue = await runSiteFetchers(defaultSiteFetchers, {
    url: "https://github.com/org/repo/pull/55",
    title: "PR 55",
    max: 10_000,
    fetchSameSession: async () => null,
    readPageProbe: async <T,>(): Promise<T | null> => ({
      embeddedPayloads: [
        {
          payload: {
            preloadedQueries: [
              {
                result: {
                  data: {
                    repository: {
                      pullRequest: {
                        title: "Refactor fetchers",
                        state: "MERGED",
                        author: { login: "carol" },
                        body: "Clean PR body.",
                        comments: { nodes: [{ author: { login: "dave" }, body: "LGTM" }] },
                      },
                    },
                  },
                },
              },
            ],
          },
        },
      ],
    } as T),
  });
  assert.ok(preloadedIssue);
  assert.ok(preloadedIssue.text.includes("# Refactor fetchers (#55)"));
  assert.ok(preloadedIssue.text.includes("LGTM"));

  const yuqueMdProbe = await runSiteFetchers(defaultSiteFetchers, {
    url: "https://www.yuque.com/org/kb/runbook",
    title: "Runbook",
    max: 10_000,
    fetchSameSession: async () => null,
    readPageProbe: async <T,>(): Promise<T | null> => ({ title: "Runbook", body: "1. Check logs\n2. Restart worker" } as T),
  });
  assert.ok(yuqueMdProbe);
  assert.ok(yuqueMdProbe.text.includes("# Runbook"));
  assert.ok(yuqueMdProbe.text.includes("1. Check logs"));
});

test("Review regressions: pre indentation, pipe entity in tables, Notion toggle headings, allowHosts suffix, and partial truncation", async () => {
  const html = [
    "<pre>function demo() {\n    return 1 &lt; 2;\n}</pre>",
    "<table><tr><th>Key</th><th>Expr</th></tr><tr><td>Pipe</td><td>a &#124; b &amp;lt; c</td></tr></table>",
  ].join("");
  const cleaned = htmlToCleanText(html);
  assert.ok(cleaned.includes("    return 1 < 2;"), "pre indentation and single-pass entity decode must be preserved");
  assert.ok(cleaned.includes("| Pipe | a \\| b &lt; c |"), "pipe entity in table cell must be escaped without double decoding");

  const docsPage = new URL("https://docs.google.com/spreadsheets/d/abc/edit");
  assert.equal(
    isAllowedSiteFetchTarget(new URL("https://doc-0c-8g-docs.googleusercontent.com/docs/securesc/export"), docsPage, [".googleusercontent.com"]),
    true,
  );
  assert.equal(
    isAllowedSiteFetchTarget(new URL("https://evilgoogleusercontent.com/export"), docsPage, [".googleusercontent.com"]),
    false,
  );
  assert.equal(
    isAllowedSiteFetchTarget(new URL("http://doc-0c-8g-docs.googleusercontent.com/export"), docsPage, [".googleusercontent.com"]),
    false,
  );
  assert.equal(
    isAllowedSiteFetchTarget(new URL("https://127.0.0.1/export"), docsPage, ["127.0.0.1"]),
    false,
  );

  let exportAllowHosts: readonly string[] | undefined;
  const truncatedSheet = await runSiteFetchers(defaultSiteFetchers, {
    url: "https://docs.google.com/spreadsheets/d/sheetCap/edit",
    title: "Huge Sheet",
    max: 50_000,
    fetchSameSession: async req => {
      exportAllowHosts = req.allowHosts;
      return { ok: true, status: 200, url: req.url, contentType: "text/csv", text: "A,B\n1,2\n3,4", truncated: true };
    },
    readPageProbe: async () => null,
  });
  assert.ok(truncatedSheet);
  assert.deepEqual(exportAllowHosts, [".googleusercontent.com"]);
  assert.ok(truncatedSheet.totalChars > truncatedSheet.text.length, "truncated HTTP fetch must report totalChars > text.length");

  const togglePageId = "11111111-2222-3333-4444-555555555555";
  const toggleNotion = await runSiteFetchers(defaultSiteFetchers, {
    url: "https://www.notion.so/team/Toggle-11111111222233334444555555555555",
    title: "Toggle Spec",
    max: 50_000,
    fetchSameSession: async req => ({
      ok: true,
      status: 200,
      url: req.url,
      contentType: "application/json",
      text: JSON.stringify({
        recordMap: {
          block: {
            [togglePageId]: { value: { id: togglePageId, type: "page", properties: { title: [["Toggle Spec"]] }, content: ["th1"] } },
            th1: { value: { id: "th1", type: "sub_header", properties: { title: [["Hidden Section"]] }, format: { toggleable: true }, content: ["p_inner"] } },
            p_inner: { value: { id: "p_inner", type: "text", properties: { title: [["Nested toggle heading content."]] } } },
          },
        },
        cursor: { stack: [["more-chunks"]] },
      }),
    }),
    readPageProbe: async () => null,
  });
  assert.ok(toggleNotion);
  assert.ok(toggleNotion.text.includes("## Hidden Section"));
  assert.ok(toggleNotion.text.includes("Nested toggle heading content."), "Notion toggle heading children must not be dropped");
  assert.ok(toggleNotion.totalChars > toggleNotion.text.length, "chunk-capped Notion page must report partial totalChars");
});

test("X / Twitter thread deduplication, quoted cards, X Articles rich text, and silent empty fallback", async () => {
  const threadResult = await runSiteFetchers(defaultSiteFetchers, {
    url: "https://x.com/alice/status/2002",
    title: "Alice on X",
    max: 10_000,
    fetchSameSession: async () => null,
    readPageProbe: async <T,>(probe: SitePageProbe): Promise<T | null> => {
      assert.equal(probe.kind, "x-thread");
      return {
        tweets: [
          {
            statusId: "2001",
            authorName: "Alice Chen",
            authorHandle: "@alice",
            timestamp: "2026-12-10T08:00:00Z",
            text: "Thread part 1: Deterministic reading.",
          },
          {
            statusId: "2002",
            authorName: "Alice Chen",
            authorHandle: "@alice",
            timestamp: "2026-12-10T08:02:00Z",
            text: "Thread part 2: Quoting the benchmark.",
            quoted: {
              authorName: "Bob",
              authorHandle: "@bob",
              timestamp: "2026-12-09T12:00:00Z",
              text: "Latency dropped from 1.9s to 0.2s.",
            },
          },
          {
            statusId: "2002",
            authorName: "Alice Chen",
            authorHandle: "@alice",
            timestamp: "2026-12-10T08:02:00Z",
            text: "Thread part 2: Quoting the benchmark.",
          },
          {
            authorName: "Alice Chen",
            authorHandle: "@alice",
            text: "Thread part 1:   Deterministic reading.",
          },
        ],
      } as T;
    },
  });
  assert.ok(threadResult);
  assert.equal(threadResult.fetcherId, "x");
  assert.ok(threadResult.text.includes("Alice Chen (@alice)"));
  assert.ok(threadResult.text.includes("[Focal]"));
  assert.ok(threadResult.text.includes("> Quoted Bob (@bob) · 2026-12-09T12:00:00Z:"));
  assert.ok(threadResult.text.includes("> Latency dropped from 1.9s to 0.2s."));
  assert.equal(threadResult.text.match(/Thread part 1/g)?.length, 1);
  assert.equal(threadResult.text.match(/Thread part 2/g)?.length, 1);

  const articleResult = await runSiteFetchers(defaultSiteFetchers, {
    url: "https://x.com/i/article/998877",
    title: "Long Essay",
    max: 10_000,
    fetchSameSession: async () => null,
    readPageProbe: async <T,>(): Promise<T | null> => ({
      article: {
        title: "Designing Calm Browsers",
        authorName: "Alice Chen",
        authorHandle: "@alice",
        timestamp: "2026-12-12T10:00:00Z",
        html: "<h2>Why Structure Matters</h2><p>Clean prose without right-rail clutter.</p>",
      },
      tweets: [],
    } as T),
  });
  assert.ok(articleResult);
  assert.equal(articleResult.title, "Designing Calm Browsers");
  assert.ok(articleResult.text.includes("# Designing Calm Browsers"));
  assert.ok(articleResult.text.includes("## Why Structure Matters"));
  assert.ok(articleResult.text.includes("Clean prose without right-rail clutter."));

  const emptyFallback = await runSiteFetchers(defaultSiteFetchers, {
    url: "https://mobile.x.com/alice/status/404",
    title: "Empty X",
    max: 10_000,
    fetchSameSession: async () => null,
    readPageProbe: async () => null,
  });
  assert.equal(emptyFallback, null);
});

test("WeChat Official Account probe, visibility:hidden GET fallback, footer stripping, and silent fallback", async () => {
  const probeHit = await runSiteFetchers(defaultSiteFetchers, {
    url: "https://mp.weixin.qq.com/s/WeChatSlug123",
    title: "Tab Title",
    max: 10_000,
    fetchSameSession: async () => {
      throw new Error("should not fetch when probe succeeds");
    },
    readPageProbe: async <T,>(probe: SitePageProbe): Promise<T | null> => {
      assert.equal(probe.kind, "wechat-article");
      return {
        title: "深度长文：浏览器正文直取",
        author: "工程笔记",
        publishTime: "2026-12-12 09:30",
        contentHtml: "<p>第一段核心观点。</p><h2>实现细节</h2><p>即使初始化隐藏也能完整提取。</p><p>喜欢此内容的人还喜欢</p><p>广告推荐文章 A</p>",
      } as T;
    },
  });
  assert.ok(probeHit);
  assert.equal(probeHit.fetcherId, "wechat");
  assert.equal(probeHit.title, "深度长文：浏览器正文直取");
  assert.ok(probeHit.text.includes("Account: 工程笔记 | Published: 2026-12-12 09:30"));
  assert.ok(probeHit.text.includes("## 实现细节"));
  assert.equal(probeHit.text.includes("广告推荐文章 A"), false);

  let fetchedUrl = "";
  const getFallback = await runSiteFetchers(defaultSiteFetchers, {
    url: "https://mp.weixin.qq.com/s?__biz=MzA1&mid=42&idx=1&sn=xyz",
    title: "Fallback WeChat",
    max: 10_000,
    fetchSameSession: async req => {
      fetchedUrl = req.url;
      return {
        ok: true,
        status: 200,
        url: req.url,
        contentType: "text/html; charset=utf-8",
        truncated: true,
        text: [
          '<html><body><h1 id="activity-name">嵌套结构文章</h1>',
          '<a id="js_name">架构专栏</a><em id="publish_time">2026-12-13</em>',
          '<div id="js_content" style="visibility: hidden; opacity: 0;">',
          '<div><section><p>嵌套多层容器里的第一段。</p></section><div><p>第二段依然完整保留。</p></div></div>',
          '<div class="qr_code_pc"><p>PC扫码关注</p></div>',
          '<div class="reward_area"><p>赞赏作者</p></div>',
          '<p>微信扫一扫</p><p>关注该公众号</p>',
          "</div></body></html>",
        ].join(""),
      };
    },
    readPageProbe: async () => null,
  });
  assert.ok(getFallback);
  assert.equal(fetchedUrl, "https://mp.weixin.qq.com/s?__biz=MzA1&mid=42&idx=1&sn=xyz");
  assert.equal(getFallback.title, "嵌套结构文章");
  assert.ok(getFallback.text.includes("嵌套多层容器里的第一段。"));
  assert.ok(getFallback.text.includes("第二段依然完整保留。"));
  assert.equal(getFallback.text.includes("PC扫码关注"), false);
  assert.equal(getFallback.text.includes("赞赏作者"), false);
  assert.equal(getFallback.text.includes("关注该公众号"), false);
  assert.ok(getFallback.totalChars > getFallback.text.length, "truncated WeChat fetch must report partial totalChars");

  assert.equal(extractElementInnerHtmlById('<div id="js_content"><div>A</div><div>B</div></div><div>Outside</div>', "js_content"), "<div>A</div><div>B</div>");
  assert.equal(stripWeChatFooters("正文第一段\n正文第二段\n阅读原文\n赞赏"), "正文第一段\n正文第二段");

  const missingContent = await runSiteFetchers(defaultSiteFetchers, {
    url: "https://mp.weixin.qq.com/s/deletedArticle",
    title: "Deleted",
    max: 10_000,
    fetchSameSession: async req => okResponse(req.url, "<html><body><p>该内容已被发布者删除</p></body></html>", "text/html"),
    readPageProbe: async () => null,
  });
  assert.equal(missingContent, null);
});

test("Zhihu question/answers (uncollapsed, featured order, 20-answer cap), Zhuanlan article, and silent fallback", async () => {
  const manyAnswers = Array.from({ length: 20 }, (_, index) => index + 4).map(i => ({
    id: String(i),
    questionId: "1001",
    authorName: `User${i}`,
    voteupCount: i * 10,
    updatedTime: 1733000000,
    contentHtml: `<p>Full uncollapsed answer body #${i} beyond fold.</p>`,
  }));
  const questionRes = await runSiteFetchers(defaultSiteFetchers, {
    url: "https://www.zhihu.com/question/1001/answer/5",
    title: "Zhihu Q",
    max: 50_000,
    fetchSameSession: async () => null,
    readPageProbe: async <T,>(probe: SitePageProbe): Promise<T | null> => {
      assert.equal(probe.kind, "zhihu-initial-data");
      return {
        question: {
          id: "1001",
          title: "如何评价确定性站点抓取？",
          detailHtml: "<p>希望能绕过登录弹窗和展开全文。</p>",
          answerCount: 23,
        },
        answers: manyAnswers,
        answersTruncated: true,
      } as T;
    },
  });
  assert.ok(questionRes);
  assert.equal(questionRes.fetcherId, "zhihu");
  assert.equal(questionRes.title, "如何评价确定性站点抓取？");
  assert.ok(questionRes.text.includes("希望能绕过登录弹窗和展开全文。"));
  assert.ok(questionRes.text.includes("User5 (50 upvotes, 2024-11-30) [Featured]"));
  assert.ok(questionRes.text.indexOf("answer body #5") < questionRes.text.indexOf("answer body #23"));
  assert.equal(questionRes.text.match(/### Answer /g)?.length, 20);
  assert.ok(questionRes.totalChars > questionRes.text.length, "20-answer cap must mark result partial");

  const zhuanlanRes = await runSiteFetchers(defaultSiteFetchers, {
    url: "https://zhuanlan.zhihu.com/p/889900",
    title: "Zhuanlan",
    max: 10_000,
    fetchSameSession: async () => null,
    readPageProbe: async <T,>(): Promise<T | null> => ({
      article: {
        id: "889900",
        title: "专栏技术深度复盘",
        authorName: "专栏作者",
        voteupCount: 321,
        updated: 1733500000,
        contentHtml: "<h2>背景</h2><p>这是完整的专栏正文。</p>",
      },
    } as T),
  });
  assert.ok(zhuanlanRes);
  assert.equal(zhuanlanRes.title, "专栏技术深度复盘");
  assert.ok(zhuanlanRes.text.includes("Author: 专栏作者 | Upvotes: 321"));
  assert.ok(zhuanlanRes.text.includes("## 背景"));
  assert.ok(zhuanlanRes.text.includes("这是完整的专栏正文。"));

  const emptyZhihu = await runSiteFetchers(defaultSiteFetchers, {
    url: "https://www.zhihu.com/question/404",
    title: "Empty Zhihu",
    max: 10_000,
    fetchSameSession: async () => null,
    readPageProbe: async () => null,
  });
  assert.equal(emptyZhihu, null);
});

test("arXiv /abs and /html extraction, LaTeX math noise cleaning, GET fallback, and partial handling", async () => {
  const absHtml = [
    "<html><body>",
    '<h1 class="title mathjax"><span class="descriptor">Title:</span>Fast Deterministic Reading</h1>',
    '<div class="authors"><span class="descriptor">Authors:</span><a href="/a/1">Alice Smith</a>, <a href="/a/2">Bob Lee</a></div>',
    '<div class="dateline">[Submitted on 10 Dec 2026]</div>',
    '<table><tr><td class="tablecell comments">12 pages, 4 figures</td></tr>',
    '<tr><td class="tablecell subjects">Computation and Language (cs.CL)</td></tr></table>',
    '<blockquote class="abstract mathjax"><span class="descriptor">Abstract:</span>We present a low-latency reader for structured web pages.</blockquote>',
    '<a href="/html/2612.01234">HTML</a>',
    "</body></html>",
  ].join("");

  const absRes = await runSiteFetchers(defaultSiteFetchers, {
    url: "https://arxiv.org/abs/2612.01234",
    title: "[2612.01234]",
    max: 10_000,
    fetchSameSession: async req => okResponse(req.url, absHtml, "text/html"),
    readPageProbe: async () => null,
  });
  assert.ok(absRes);
  assert.equal(absRes.fetcherId, "arxiv");
  assert.equal(absRes.title, "Fast Deterministic Reading");
  assert.ok(absRes.text.includes("# Fast Deterministic Reading"));
  assert.equal(absRes.text.includes("Title:Fast"), false);
  assert.ok(absRes.text.includes("Authors: Alice Smith, Bob Lee"));
  assert.ok(absRes.text.includes("Submitted: [Submitted on 10 Dec 2026]"));
  assert.ok(absRes.text.includes("Subjects: Computation and Language (cs.CL)"));
  assert.ok(absRes.text.includes("Comments: 12 pages, 4 figures"));
  assert.ok(absRes.text.includes("We present a low-latency reader for structured web pages."));
  assert.deepEqual(absRes.links, [
    { text: "PDF", href: "https://arxiv.org/pdf/2612.01234" },
    { text: "HTML", href: "https://arxiv.org/html/2612.01234" },
  ]);

  const noisyLatexHtml = [
    '<article class="ltx_document">',
    '<nav class="ltx_TOC"><ul><li>TOC Noise</li></ul></nav>',
    '<h1 class="ltx_title ltx_title_document">Scaling Sparse Readers</h1>',
    '<div class="ltx_authors"><span class="ltx_personname">Carol Wu</span><span class="ltx_personname">Dan Park</span></div>',
    '<div class="ltx_abstract"><h6>Abstract</h6><p>We verify bounds <math alttext="a &lt; b &lt; c"><semantics><mrow><mi>a</mi><mo>&lt;</mo><mi>b</mi></mrow><annotation encoding="application/x-tex">a &lt; b &lt; c</annotation><annotation encoding="application/x-llamapun">italic_a less italic_b</annotation></semantics></math> cleanly.</p></div>',
    '<section class="ltx_section"><h2>1 Introduction</h2><p>Energy satisfies <math><semantics><mrow><mi>E</mi><mo>=</mo><mi>m</mi><msup><mi>c</mi><mn>2</mn></msup></mrow><annotation encoding="application/x-tex">E = mc^{2}</annotation><annotation encoding="application/x-llamapun">italic_E = italic_m italic_c start_POSTSUPERSCRIPT 2 end_POSTSUPERSCRIPT</annotation></semantics></math> in all frames.</p></section>',
    "</article>",
  ].join("");

  const htmlRes = await runSiteFetchers(defaultSiteFetchers, {
    url: "https://arxiv.org/html/2612.01234v1",
    title: "Scaling Sparse Readers",
    max: 10_000,
    fetchSameSession: async req => ({ ...okResponse(req.url, noisyLatexHtml, "text/html"), truncated: true }),
    readPageProbe: async () => null,
  });
  assert.ok(htmlRes);
  assert.equal(htmlRes.title, "Scaling Sparse Readers");
  assert.ok(htmlRes.text.includes("Authors: Carol Wu, Dan Park"));
  assert.ok(htmlRes.text.includes("We verify bounds a < b < c cleanly."));
  assert.ok(htmlRes.text.includes("## 1 Introduction"));
  assert.ok(htmlRes.text.includes("Energy satisfies E = mc^{2} in all frames."));
  assert.equal(htmlRes.text.includes("italic_E"), false);
  assert.equal(htmlRes.text.includes("start_POSTSUPERSCRIPT"), false);
  assert.equal(htmlRes.text.includes("TOC Noise"), false);
  assert.ok(htmlRes.totalChars > htmlRes.text.length, "truncated arXiv HTML must report partial totalChars");

  const mathFallback = htmlToCleanText(
    cleanArxivMathHtml('<p>Check <math><semantics><mrow><mi>x</mi><mo>+</mo><mn>1</mn></mrow><annotation encoding="application/x-llamapun">italic_x + 1</annotation></semantics></math></p>'),
  );
  assert.ok(mathFallback.includes("x+1"));
  assert.equal(mathFallback.includes("italic_x"), false);

  const emptyArxiv = await runSiteFetchers(defaultSiteFetchers, {
    url: "https://export.arxiv.org/abs/2612.99999",
    title: "Not Found",
    max: 10_000,
    fetchSameSession: async () => null,
    readPageProbe: async () => null,
  });
  assert.equal(emptyArxiv, null);
});

test("a removed block takes its own closing tag with it and nothing after, and a cell's | is escaped once", () => {
  assert.equal(removeElements('<p>前</p><div class="ad"><div>内</div >广告</div\n><p>后</p>', /<(div) class="ad">/i), "<p>前</p> <p>后</p>");
  assert.equal(removeElements('<p>前</p><div class="ad">没有结尾', /<(div) class="ad">/i), '<p>前</p><div class="ad">没有结尾');
  assert.equal(formatMarkdownTable([["a|b"], ["c"]]), "| a\\|b |\n| --- |\n| c |");
});

test("GitHub 文件只拿到开头时改读全文，读不到就标明不完整", async () => {
  const read = (raw: SiteFetchResponse | null) => runSiteFetchers(defaultSiteFetchers, {
    url: "https://github.com/org/repo/blob/main/big.txt", title: "big.txt", max: 100_000,
    fetchSameSession: async () => raw,
    readPageProbe: async <T,>() => ({ blobRawLines: ["第一行", "第二行"], blobTruncated: true } as T),
  });
  const whole = await read(okResponse("https://github.com/org/repo/raw/main/big.txt", "第一行\n第二行\n第三行"));
  assert.ok(whole?.text.includes("第三行") && whole.totalChars === whole.text.length);
  const part = await read(null);
  assert.ok(part?.text.includes("第二行") && part.totalChars > part.text.length);
});

test("GitHub 议题的内置数据没有评论时，用页面上看得到的评论和正文补上", async () => {
  const result = await runSiteFetchers(defaultSiteFetchers, {
    url: "https://github.com/org/repo/issues/5", title: "T", max: 10_000, fetchSameSession: async () => null,
    readPageProbe: async <T,>() => ({ embeddedPayloads: [{ payload: { issue: { title: "标题" } } }], body: "页面正文", comments: [{ author: "bob", body: "页面评论" }] } as T),
  });
  assert.ok(result?.text.includes("页面正文") && result.text.includes("页面评论"));
});

test("GitHub 页面上的评论比内置数据多时用页面的；没读完要标明", async () => {
  const read = (extra: object) => runSiteFetchers(defaultSiteFetchers, {
    url: "https://github.com/org/repo/issues/5", title: "T", max: 10_000, fetchSameSession: async () => null,
    readPageProbe: async <T,>() => ({ embeddedPayloads: [{ payload: { issue: { title: "标题", comments: [{ body: "early" }, { body: "**middle**" }] } } }], comments: [{ body: "middle" }, { body: "late" }], ...extra } as T),
  });
  const whole = await read({});
  assert.deepEqual(["early", "middle", "late"].map(word => whole!.text.split(word).length - 1), [1, 1, 1]);
  assert.equal(whole!.totalChars, whole!.text.length);
  const cut = await read({ conversationTruncated: true });
  assert.ok(cut && cut.totalChars > cut.text.length);
});

test("htmlToCleanText handles unclosed/truncated blocks linearly and preserves Turkish U+0130 and nested heading semantics", () => {
  const unicodeNested = "<html><body><p>İstanbul \u0130 ok</p><h2>outer <h1>inner</h1> tail</h2><script/><table><tr><td>A<td>B</td></tr></table></body></html>";
  const cleaned = htmlToCleanText(unicodeNested);
  assert.ok(cleaned.includes("İstanbul \u0130 ok"));
  assert.ok(cleaned.includes("## outer inner tail"));
  assert.ok(cleaned.includes("| A B |"));

  const truncated = `<html><body>${"<script>".repeat(800)}${"<!-- c ".repeat(500)}${"<table>".repeat(400)}${"a".repeat(200_000)}</body></html>`;
  const started = performance.now();
  const out = htmlToCleanText(truncated);
  assert.ok(performance.now() - started < 150, "unclosed HTML tags must not trigger quadratic backtracking");
  assert.equal(out.length, 200_000);
  const tailUnclosed = `<html><body><p>keep</p>${"<".repeat(500)}${"b".repeat(100_000)}`;
  const t2 = performance.now();
  const tailOut = htmlToCleanText(tailUnclosed);
  assert.ok(performance.now() - t2 < 150, "unclosed < tail must not backtrack");
  assert.ok(tailOut.startsWith("keep\n"));
});

test("GitHub 对不同纯表情和标点分别保留，对同一条重复评论去重", async () => {
  const result = await runSiteFetchers(defaultSiteFetchers, {
    url: "https://github.com/org/repo/issues/5", title: "T", max: 10_000, fetchSameSession: async () => null,
    readPageProbe: async <T,>() => ({ embeddedPayloads: [{ payload: { issue: { title: "讨论", comments: [{ body: "🙂" }] } } }], comments: [{ body: "🙂" }, { body: "🙃" }, {body:"!!!"}] } as T),
  });
  assert.ok(result);
  for (const text of ["🙂", "🙃", "!!!"]) assert.equal(result.text.split(text).length, 2);
});

test("Notion 后续分块失败时保留已读正文，明确只读到一部分", async () => {
  const id = "01234567-89ab-cdef-0123-456789abcdef";
  const chunk = {recordMap:{block:{
    [id]: { value: {id, type:"page", properties:{title:[["试读"]]},content:["part"]} },
    part: { value: {id:"part",type:"text",properties:{title:[["第一段正文"]]}} },
  }},cursor:{stack:[{id}]}};
  for (const second of [null,"{","[]","{}"]) {
    let calls = 0;
    const result = await runSiteFetchers(defaultSiteFetchers, {
      url:"https://acme.notion.site/0123456789abcdef0123456789abcdef",title:"T",max:10000,
      fetchSameSession: async req => ++calls === 1 ? okResponse(req.url, JSON.stringify(chunk)) : second == null ? null : okResponse(req.url,second),
      readPageProbe: async () => null,
    });
    assert.equal(calls,2);
    assert.ok(result && result.text.includes("第一段正文"));
    assert.ok(result.totalChars > result.text.length);
  }
});
