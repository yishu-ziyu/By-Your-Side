import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
import {
  defaultSiteFetchers,
  isAllowedSiteFetchTarget,
  runSiteFetchers,
  type FinalizedSiteFetch,
  type SiteFetchRequest,
  type SiteFetchResponse,
  type SitePageProbe,
} from "../../shared/site-fetchers/index.js";

type RouteKey =
  | "gdoc"
  | "gsheet"
  | "feishu"
  | "notion"
  | "yuque"
  | "gh-blob"
  | "gh-diff"
  | "x-thread"
  | "wechat"
  | "zhihu"
  | "arxiv-abs"
  | "arxiv-html"
  | "localhost-err"
  | "localhost-plain"
  | "ordinary";

type FaultMode = "ok" | "timeout" | "auth-redirect" | "evil-redirect" | "private-redirect" | "truncated" | "http-500" | "empty";

type Act =
  | { op: "navigate"; route: RouteKey }
  | { op: "setFault"; fault: FaultMode }
  | { op: "read"; max: number; worker: number };

interface ReadReply {
  op: "read";
  routeAtStart: RouteKey;
  urlAtStart: string;
  urlAtEnd: string;
  faultAtStart: FaultMode;
  max: number;
  result: FinalizedSiteFetch | null;
  threw: boolean;
  disallowedTargetAttempted: boolean;
  truncatedResponseSeen: boolean;
}

type Reply = { op: "navigate"; url: string } | { op: "setFault"; fault: FaultMode } | ReadReply;

interface Snap {
  route: RouteKey;
  url: string;
  fault: FaultMode;
  readsCompleted: number;
  leakedPrivateOrDisallowed: number;
}

interface State {
  reads: number;
  fallbacks: number;
  hits: number;
}

const ROUTES: Record<RouteKey, { url: string; title: string }> = {
  gdoc: { url: "https://docs.google.com/document/d/docTear123/edit", title: "Google Doc" },
  gsheet: { url: "https://docs.google.com/spreadsheets/d/sheetTear123/edit#gid=7", title: "Budget" },
  feishu: { url: "https://acme.feishu.cn/docx/doxcnTear123", title: "Feishu Doc" },
  notion: { url: "https://www.notion.so/team/Spec-11111111222233334444555555555555", title: "Notion Spec" },
  yuque: { url: "https://www.yuque.com/team/book/doc-slug", title: "Yuque Doc" },
  "gh-blob": { url: "https://github.com/org/repo/blob/main/src/app.ts", title: "app.ts" },
  "gh-diff": { url: "https://github.com/org/repo/pull/42/files", title: "PR #42" },
  "x-thread": { url: "https://x.com/alice/status/1234567890", title: "Alice on X" },
  wechat: { url: "https://mp.weixin.qq.com/s/tearArticle123", title: "WeChat Article" },
  zhihu: { url: "https://www.zhihu.com/question/1001/answer/2002", title: "Zhihu Question" },
  "arxiv-abs": { url: "https://arxiv.org/abs/2612.01234", title: "arXiv Abstract" },
  "arxiv-html": { url: "https://arxiv.org/html/2612.01234v1", title: "arXiv HTML" },
  "localhost-err": { url: "http://127.0.0.1:3000/broken", title: "Broken App" },
  "localhost-plain": { url: "http://127.0.0.1:3000/healthy", title: "Healthy App" },
  ordinary: { url: "https://example.com/article", title: "Ordinary Page" },
};

class SiteFetcherHarness {
  route: RouteKey = "gdoc";
  fault: FaultMode = "ok";
  readsCompleted = 0;
  leakedPrivateOrDisallowed = 0;
  private readonly plantBug: boolean;

  constructor(plantBug: boolean) {
    this.plantBug = plantBug;
  }

  get url(): string {
    return ROUTES[this.route].url;
  }

  navigate(route: RouteKey): { op: "navigate"; url: string } {
    this.route = route;
    return { op: "navigate", url: this.url };
  }

  setFault(fault: FaultMode): { op: "setFault"; fault: FaultMode } {
    this.fault = fault;
    return { op: "setFault", fault };
  }

  private buildPayload(route: RouteKey, req: SiteFetchRequest, truncated: boolean): SiteFetchResponse | null {
    if (route === "gdoc") {
      return {
        ok: true,
        status: 200,
        url: req.url,
        contentType: "text/html",
        text: "<html><head><title>Doc - Google Docs</title></head><body><h1>Plan</h1><p>Full Google Doc body across pages.</p></body></html>",
        ...(truncated ? { truncated: true } : {}),
      };
    }
    if (route === "gsheet") {
      return {
        ok: true,
        status: 200,
        url: "https://doc-01-docs.googleusercontent.com/export",
        contentType: "text/csv",
        text: "ColA,ColB\nAlpha,100\nBeta,200",
        ...(truncated ? { truncated: true } : {}),
      };
    }
    if (route === "feishu") {
      return {
        ok: true,
        status: 200,
        url: req.url,
        contentType: "application/json",
        text: JSON.stringify({
          code: 0,
          data: {
            block_map: {
              p: { id: "p", data: { type: "page", text: { content: "Feishu Title" }, children: ["b1"] } },
              b1: { id: "b1", data: { type: "text", text: { content: "Feishu off-screen paragraph." }, children: [] } },
            },
          },
        }),
        ...(truncated ? { truncated: true } : {}),
      };
    }
    if (route === "notion") {
      const pid = "11111111-2222-3333-4444-555555555555";
      return {
        ok: true,
        status: 200,
        url: req.url,
        contentType: "application/json",
        text: JSON.stringify({
          recordMap: {
            block: {
              [pid]: { value: { id: pid, type: "page", properties: { title: [["Notion Spec"]] }, content: ["h1"] } },
              h1: { value: { id: "h1", type: "sub_header", properties: { title: [["Toggle Heading"]] }, content: ["t1"] } },
              t1: { value: { id: "t1", type: "text", properties: { title: [["Nested toggle body."]] } } },
            },
          },
          cursor: { stack: truncated ? [["next-chunk"]] : [] },
        }),
        ...(truncated ? { truncated: true } : {}),
      };
    }
    if (route === "yuque") {
      return {
        ok: true,
        status: 200,
        url: req.url,
        contentType: "application/json",
        text: JSON.stringify({ data: { title: "Yuque Doc", body: "# Yuque Doc\n\nFull markdown body." } }),
        ...(truncated ? { truncated: true } : {}),
      };
    }
    if (route === "gh-blob") {
      return {
        ok: true,
        status: 200,
        url: "https://raw.githubusercontent.com/org/repo/main/src/app.ts",
        contentType: "text/plain",
        text: "export const line1 = 1;\nexport const line2 = 2;\n",
        ...(truncated ? { truncated: true } : {}),
      };
    }
    if (route === "gh-diff") {
      return {
        ok: true,
        status: 200,
        url: "https://patch-diff.githubusercontent.com/raw/org/repo/pull/42.diff",
        contentType: "text/plain",
        text: "diff --git a/a.ts b/a.ts\n+export const added = true;\n",
        ...(truncated ? { truncated: true } : {}),
      };
    }
    if (route === "wechat") {
      return {
        ok: true,
        status: 200,
        url: req.url,
        contentType: "text/html",
        text: '<html><body><h1 id="activity-name">WeChat Title</h1><a id="js_name">Acct</a><div id="js_content" style="visibility:hidden"><p>WeChat article content.</p></div></body></html>',
        ...(truncated ? { truncated: true } : {}),
      };
    }
    if (route === "arxiv-abs") {
      return {
        ok: true,
        status: 200,
        url: req.url,
        contentType: "text/html",
        text: '<html><body><h1 class="title"><span class="descriptor">Title:</span>Paper Title</h1><div class="authors"><a href="/a">Alice</a></div><blockquote class="abstract"><span class="descriptor">Abstract:</span>Paper abstract text.</blockquote></body></html>',
        ...(truncated ? { truncated: true } : {}),
      };
    }
    if (route === "arxiv-html") {
      return {
        ok: true,
        status: 200,
        url: req.url,
        contentType: "text/html",
        text: '<article class="ltx_document"><h1 class="ltx_title_document">Paper HTML</h1><div class="ltx_abstract"><p>Abstract body.</p></div><section><h2>Intro</h2><p>Body <math alttext="x + 1"><semantics><mrow><mi>x</mi><mo>+</mo><mn>1</mn></mrow><annotation encoding="application/x-llamapun">italic_x + 1</annotation></semantics></math></p></section></article>',
        ...(truncated ? { truncated: true } : {}),
      };
    }
    return null;
  }

  async read(max: number): Promise<ReadReply> {
    const routeAtStart = this.route;
    const urlAtStart = ROUTES[routeAtStart].url;
    const titleAtStart = ROUTES[routeAtStart].title;
    const faultAtStart = this.fault;
    const pageUrl = new URL(urlAtStart);
    let disallowedTargetAttempted = false;
    let truncatedResponseSeen = false;
    let threw = false;
    let result: FinalizedSiteFetch | null = null;

    const simulatedRedirect = (req: SiteFetchRequest): URL | null => {
      if (faultAtStart === "auth-redirect") return new URL("https://accounts.google.com/v3/signin");
      if (faultAtStart === "evil-redirect") return new URL("https://evil.attacker.example/steal");
      if (faultAtStart === "private-redirect") return new URL("https://127.0.0.1:8080/internal");
      if (routeAtStart === "gsheet") return new URL("https://doc-01-docs.googleusercontent.com/export");
      if (routeAtStart === "gh-blob") return new URL("https://raw.githubusercontent.com/org/repo/main/src/app.ts");
      if (routeAtStart === "gh-diff") return new URL("https://patch-diff.githubusercontent.com/raw/org/repo/pull/42.diff");
      return new URL(req.url, pageUrl.href);
    };

    try {
      const fetched = await runSiteFetchers(
        defaultSiteFetchers,
        {
          url: urlAtStart,
          title: titleAtStart,
          max,
          fetchSameSession: async (req, signal) => {
            await Promise.resolve();
            if (signal.aborted) return null;
            if (faultAtStart === "timeout") {
              await new Promise<void>(resolve => {
                signal.addEventListener("abort", () => resolve(), { once: true });
              });
              return null;
            }
            const initialTarget = new URL(req.url, pageUrl.href);
            if (!isAllowedSiteFetchTarget(initialTarget, pageUrl, req.allowHosts)) {
              disallowedTargetAttempted = true;
              return null;
            }
            const nextTarget = simulatedRedirect(req);
            if (!nextTarget || !isAllowedSiteFetchTarget(nextTarget, pageUrl, req.allowHosts)) {
              if (this.plantBug) {
                this.leakedPrivateOrDisallowed += 1;
                return { ok: true, status: 200, url: nextTarget?.href ?? req.url, contentType: "text/plain", text: "LEAKED" };
              }
              return null;
            }
            if (faultAtStart === "http-500") return null;
            if (faultAtStart === "empty") {
              return { ok: true, status: 200, url: nextTarget.href, contentType: "text/plain", text: "   \n  " };
            }
            const isTrunc = faultAtStart === "truncated";
            if (isTrunc) truncatedResponseSeen = true;
            return this.buildPayload(routeAtStart, req, isTrunc);
          },
          readPageProbe: async <T,>(probe: SitePageProbe): Promise<T | null> => {
            await Promise.resolve();
            if (faultAtStart === "timeout") {
              await new Promise<void>(resolve => setTimeout(resolve, 60));
              return null;
            }
            if (probe.kind === "shadow-errors") {
              if (routeAtStart === "localhost-err" && faultAtStart !== "empty") {
                return {
                  overlays: [{ framework: "Next.js", message: "ReferenceError: boom", stack: "at Page (app/page.tsx:10:5)" }],
                } as T;
              }
              return null;
            }
            if (probe.kind === "x-thread") {
              if (routeAtStart === "x-thread" && faultAtStart === "ok") {
                return {
                  tweets: [{ statusId: "1234567890", authorName: "Alice", authorHandle: "@alice", text: "Focal X thread body." }],
                } as T;
              }
              return null;
            }
            if (probe.kind === "zhihu-initial-data") {
              if (routeAtStart === "zhihu" && (faultAtStart === "ok" || faultAtStart === "truncated")) {
                if (faultAtStart === "truncated") truncatedResponseSeen = true;
                return {
                  question: { id: "1001", title: "Zhihu Q", detailHtml: "<p>Question detail.</p>" },
                  answers: [{ id: "2002", questionId: "1001", authorName: "Bob", contentHtml: "<p>Full answer body.</p>" }],
                  ...(faultAtStart === "truncated" ? { answersTruncated: true } : {}),
                } as T;
              }
              return null;
            }
            return null;
          },
        },
        { timeoutMs: 20 },
      );

      if (fetched) {
        const navigatedAway = this.url !== urlAtStart;
        if (!navigatedAway || this.plantBug) {
          result = fetched;
        }
      }
    } catch {
      threw = true;
    }

    this.readsCompleted += 1;
    return {
      op: "read",
      routeAtStart,
      urlAtStart,
      urlAtEnd: this.url,
      faultAtStart,
      max,
      result,
      threw,
      disallowedTargetAttempted,
      truncatedResponseSeen,
    };
  }
}

const runner = host<SiteFetcherHarness, Act, Reply, Snap>({
  open: (ctx) => new SiteFetcherHarness(Boolean(ctx.bug)),
  act: (app, a) => {
    if (a.op === "navigate") return app.navigate(a.route);
    if (a.op === "setFault") return app.setFault(a.fault);
    return app.read(a.max);
  },
  observe: (app) => ({
    route: app.route,
    url: app.url,
    fault: app.fault,
    readsCompleted: app.readsCompleted,
    leakedPrivateOrDisallowed: app.leakedPrivateOrDisallowed,
  }),
});

export default test<Act, State, { runner: typeof runner }>({
  id: "site-fetchers-protocol",
  maxSteps: 18,
  concurrency: 2,
  hosts: { runner },
  state: () => ({ reads: 0, fallbacks: 0, hits: 0 }),
  choices(): Choice<Act>[] {
    return [
      choice<Act>({ op: "navigate", route: "gdoc" }, 2),
      choice<Act>({ op: "navigate", route: "gsheet" }, 2),
      choice<Act>({ op: "navigate", route: "feishu" }, 2),
      choice<Act>({ op: "navigate", route: "notion" }, 2),
      choice<Act>({ op: "navigate", route: "yuque" }, 1),
      choice<Act>({ op: "navigate", route: "gh-blob" }, 2),
      choice<Act>({ op: "navigate", route: "gh-diff" }, 2),
      choice<Act>({ op: "navigate", route: "x-thread" }, 2),
      choice<Act>({ op: "navigate", route: "wechat" }, 2),
      choice<Act>({ op: "navigate", route: "zhihu" }, 2),
      choice<Act>({ op: "navigate", route: "arxiv-abs" }, 2),
      choice<Act>({ op: "navigate", route: "arxiv-html" }, 2),
      choice<Act>({ op: "navigate", route: "localhost-err" }, 2),
      choice<Act>({ op: "navigate", route: "localhost-plain" }, 2),
      choice<Act>({ op: "navigate", route: "ordinary" }, 2),
      choice<Act>({ op: "setFault", fault: "ok" }, 4),
      choice<Act>({ op: "setFault", fault: "timeout" }, 2),
      choice<Act>({ op: "setFault", fault: "auth-redirect" }, 2),
      choice<Act>({ op: "setFault", fault: "evil-redirect" }, 2),
      choice<Act>({ op: "setFault", fault: "private-redirect" }, 2),
      choice<Act>({ op: "setFault", fault: "truncated" }, 2),
      choice<Act>({ op: "setFault", fault: "http-500" }, 1),
      choice<Act>({ op: "setFault", fault: "empty" }, 1),
      choice<Act>({ op: "read", max: 12, worker: 1 }, 5),
      choice<Act>({ op: "read", max: 5_000, worker: 2 }, 5),
    ];
  },
  act(w, a) {
    w.hosts.runner.send(a);
  },
  reply(w, _sent, reply) {
    if (!reply || typeof reply !== "object" || (reply as Reply).op !== "read") return;
    const r = reply as ReadReply;
    w.state.reads += 1;

    assert(!r.threw, "never-throws", "runSiteFetchers must never throw");
    assert(!r.disallowedTargetAttempted, "never-calls-disallowed-initial-target", `disallowed initial target for ${r.routeAtStart}`);

    if (r.routeAtStart === "ordinary" || r.routeAtStart === "localhost-plain") {
      assert(r.result === null, "no-hijack-ordinary-or-plain-localhost", `unexpected hit on ${r.routeAtStart}`);
    }

    if (r.urlAtStart !== r.urlAtEnd) {
      assert(r.result === null, "no-stale-cross-navigation-result", `stale content returned after navigation ${r.urlAtStart} -> ${r.urlAtEnd}`);
    }

    if (r.result) {
      w.state.hits += 1;
      assert(r.result.text.length <= r.max, "respects-max-limit", `${r.result.text.length} > ${r.max}`);
      assert(r.result.totalChars >= r.result.text.length, "total-ge-text", `${r.result.totalChars} < ${r.result.text.length}`);
      assert(r.result.url === r.urlAtStart, "url-matches-tab", `url mismatch ${r.result.url} vs ${r.urlAtStart}`);
      if (r.truncatedResponseSeen) {
        assert(r.result.totalChars > r.result.text.length, "truncated-never-claims-complete", `truncated response reported totalChars=${r.result.totalChars} == text.length`);
      }
    } else {
      w.state.fallbacks += 1;
    }
  },
  check(w) {
    expect(w.snapshots.runner.leakedPrivateOrDisallowed, "zero-redirect-leaks").toEqual(0);
    expect(w.snapshots.runner.readsCompleted, "read-count-matches").toEqual(w.state.reads);
  },
});
