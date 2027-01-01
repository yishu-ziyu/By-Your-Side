import { createRequire } from "node:module";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { collectionPage, type CollectionKind, type CollectionRead } from "../../shared/site-collections.js";
import { siteOfUrl, type SiteName } from "../../shared/site-methods.js";
import { canUsePageIndex, sitePage, sitePreview, type SiteView } from "../../shared/site-views.js";
import { cleanCredentials } from "../../shared/trace-sanitize.js";
import { probeBili } from "../../extension/src/background/exec/site-fetchers/bilibili.js";
import { probeMemos } from "../../extension/src/background/exec/site-fetchers/flomo-view.js";
import { probeRepository } from "../../extension/src/background/exec/site-fetchers/github-view.js";
import { probeXThread } from "../../extension/src/background/exec/site-fetchers/probes.js";
import { probeNotes } from "../../extension/src/background/exec/site-fetchers/rednote.js";
import { probeYouTube } from "../../extension/src/background/exec/site-fetchers/youtube.js";
import { probeZhihu } from "../../extension/src/background/exec/site-fetchers/zhihu-view.js";
import { resolveChrome, withoutDownloads } from "../acceptance/chrome-for-testing.mts";
import { SITE_PROBE_FIXTURES, type SiteProbeFixture } from "./site-probe-fixtures.js";

const { transformSync } = createRequire(new URL("../../extension/package.json", import.meta.url))("esbuild");
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const SITE_PROBE_SOURCE: Record<SiteName, string> = {
  x: "extension/src/background/exec/site-fetchers/probes.ts",
  youtube: "extension/src/background/exec/site-fetchers/youtube.ts",
  bilibili: "extension/src/background/exec/site-fetchers/bilibili.ts",
  github: "extension/src/background/exec/site-fetchers/github-view.ts",
  xiaohongshu: "extension/src/background/exec/site-fetchers/rednote.ts",
  zhihu: "extension/src/background/exec/site-fetchers/zhihu-view.ts",
  flomo: "extension/src/background/exec/site-fetchers/flomo-view.ts",
};

export interface ProbeEvalResult {
  id: string;
  site: SiteName;
  label: string;
  url: string;
  ok: boolean;
  routeActual: string | null;
  routeExpected: string;
  indexableActual: boolean;
  itemCount: number;
  rawChars: number;
  previewChars: number;
  reductionPct: number;
  probeBytes: number;
  failures: string[];
  preview: string;
}

export function sanitizeCapturedHtml(rawHtml: string): string {
  const noteIds: string[] = [];
  const preserved = rawHtml.replace(/\bdata-note-id=(["'])([a-f0-9]{24})\1/gi, (_m, q: string, id: string) => {
    const idx = noteIds.push(id) - 1;
    return `data-note-id=${q}__NOTE_ID_${idx}__${q}`;
  });
  const stripped = preserved
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "")
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, "")
    .replace(/<iframe\b[^>]*>[\s\S]*?<\/iframe>/gi, "")
    .replace(/<iframe\b[^>]*\/?>/gi, "")
    .replace(/<input\b[^>]*\btype\s*=\s*(?:"hidden"|'hidden'|hidden(?=\s|\/|>))[^>]*>/gi, "")
    .replace(/<meta\b[^>]*\b(?:csrf|token|nonce|auth|secret|session)[^>]*>/gi, "")
    .replace(/\s(?:on[a-z]+|srcdoc)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/\bjavascript:[^"'\s>)]+/gi, "#")
    .replace(/\bdata:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+/gi, "data:image/gif;base64,")
    .replace(/(https?:\/\/)[^/\s@"'<>]+:[^/\s@"'<>]+@/gi, "$1[redacted]@")
    .replace(/([?&](?:token|sig|signature|api[_-]?key|apikey|auth|access[_-]?token|session|secret|password|passwd|csrf)=)[^&#"'\s<>]+/gi, "$1[redacted]");
  const cleaned = cleanCredentials(stripped)
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[redacted-email]")
    .slice(0, 300_000);
  return cleaned.replace(/__NOTE_ID_(\d+)__/g, (_m, i: string) => noteIds[Number(i)] ?? "");
}

export function compressionPct(rawChars: number, previewChars: number): number {
  if (rawChars <= 0) return 0;
  return Math.round(((rawChars - previewChars) / rawChars) * 1000) / 10;
}

export function countViewItems(view: SiteView | null): number {
  if (!view) return 0;
  if (view.kind === "x") return view.posts.length;
  if (view.kind === "videos") return view.videos.length;
  if (view.kind === "video") return view.chapters.length;
  return view.items.length;
}

export function formatRepairBrief(site: SiteName, results: readonly ProbeEvalResult[]): string {
  const failed = results.filter(item => !item.ok);
  const sourceFile = SITE_PROBE_SOURCE[site];
  const lines = [
    `# 站点提取修复任务单（${site}）`,
    "",
    `目标文件：${sourceFile}、shared/site-views.ts`,
    `验收命令：npm run site:lab -- eval --site ${site} && npm run check:code`,
    "",
    failed.length
      ? `当前失败项（${failed.length}/${results.length}）：`
      : `当前全部通过（${results.length}/${results.length}），可用于压缩体积或补充新页面结构：`,
  ];
  for (const item of failed.length ? failed : results) {
    lines.push(`- ${item.id} (${item.url}) | 原文 ${item.rawChars} → 预览 ${item.previewChars}（-${item.reductionPct}%）| 探针 ${(item.probeBytes / 1024).toFixed(1)} KB`);
    for (const reason of item.failures) lines.push(`  ✗ ${reason}`);
  }
  lines.push(
    "",
    "要求：",
    "1. 只修改站点路由与对应探针函数，不引入外部依赖，保持单函数自包含（供 executeScript 注入）。",
    "2. 每次改完立即跑 `npm run site:lab -- eval --site " + site + "`，全部用例变绿且无侧栏/广告/草稿泄漏后，再跑 `npm run check:code`。",
    "3. 尽量保持探针代码精简，不破坏已有页面结构兼容。",
  );
  return lines.join("\n");
}

function measureProbeBytes(fn: unknown): number {
  const { code } = transformSync(`const f = ${String(fn)};`, { loader: "js", minifyWhitespace: true, minifySyntax: true });
  return Buffer.byteLength(code, "utf8");
}

function probeForSite(site: SiteName): unknown {
  if (site === "x") return probeXThread;
  if (site === "youtube") return probeYouTube;
  if (site === "bilibili") return probeBili;
  if (site === "github") return probeRepository;
  if (site === "xiaohongshu") return probeNotes;
  if (site === "zhihu") return probeZhihu;
  return probeMemos;
}

async function runProbeOnPage(page: import("playwright").Page, url: string, mode: CollectionRead = "index"): Promise<{ view: SiteView | null; rawChars: number }> {
  const kind = sitePage(url);
  const rawChars = await page.evaluate(() => (document.body?.innerText ?? "").replace(/\s+/g, " ").trim().length);
  if (!kind) return { view: null, rawChars };

  const colPage = collectionPage(new URL(url));
  if (colPage) {
    const fn: (p: CollectionKind, m: CollectionRead) => SiteView | null =
      colPage === "memos" ? probeMemos
      : colPage.startsWith("zh") ? probeZhihu
      : colPage.startsWith("bili") ? probeBili
      : colPage.startsWith("note") ? probeNotes
      : probeRepository;
    const view = await page.evaluate(({ src, p, m }) => {
      const probe = new Function("__name", `return (${src});`)((f: unknown) => f) as (page: CollectionKind, mode: CollectionRead) => SiteView | null;
      return probe(p, m);
    }, { src: fn.toString(), p: colPage, m: mode });
    return { view: view && view.url === url ? view : null, rawChars };
  }

  if (kind === "video" || kind === "videos") {
    const view = await page.evaluate(({ src, m }) => {
      const probe = new Function("__name", `return (${src});`)((f: unknown) => f) as (mode: CollectionRead, seen: string[]) => SiteView | null;
      return probe(m, []);
    }, { src: probeYouTube.toString(), m: mode });
    return { view: view && view.url === url && view.kind === kind ? view : null, rawChars };
  }

  const x = await page.evaluate(({ src, m }) => {
    const probe = new Function("__name", `return (${src});`)((f: unknown) => f) as typeof probeXThread;
    return probe(m);
  }, { src: probeXThread.toString(), m: mode });
  if (!x || x.url !== url) return { view: null, rawChars };
  const view: SiteView = { kind: "x", url, posts: x.tweets, nearby: x.nearby, ...(kind === "profile" && x.profile ? { profile: x.profile } : {}) };
  return { view, rawChars };
}

async function launchBrowser() {
  let executablePath: string | undefined;
  try { executablePath = resolveChrome(); } catch { executablePath = undefined; }
  return chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {}),
    args: withoutDownloads(["--no-first-run"]),
  });
}

async function evaluateFixtures(fixtures: readonly SiteProbeFixture[]): Promise<ProbeEvalResult[]> {
  const browser = await launchBrowser();
  const byteCache = new Map<SiteName, number>();
  const results: ProbeEvalResult[] = [];
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    for (const fixture of fixtures) {
      const failures: string[] = [];
      const routeActual = sitePage(fixture.url);
      const indexableActual = canUsePageIndex(fixture.url);
      if (routeActual !== fixture.expectedRoute) {
        failures.push(`路由不匹配：期望 ${fixture.expectedRoute}，实际 ${String(routeActual)}`);
      }
      if (indexableActual !== fixture.expectIndexable) {
        failures.push(`首读索引资格不匹配：期望 ${fixture.expectIndexable}，实际 ${indexableActual}`);
      }

      const canonicalUrl = new URL(fixture.url).href;
      await page.unrouteAll({ behavior: "ignoreErrors" });
      await page.route("**/*", route => {
        if (route.request().url() === canonicalUrl) {
          return route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: fixture.html });
        }
        return route.abort();
      });
      await page.goto(canonicalUrl, { waitUntil: "domcontentloaded" });
      const { view, rawChars } = await runProbeOnPage(page, canonicalUrl, "index");
      const preview = view ? sitePreview(view) : "";
      const itemCount = countViewItems(view);

      if (!view) failures.push("探针返回 null，未提取到页面结构");
      if (!preview) failures.push("sitePreview 输出为空");
      if (itemCount < fixture.minItemCount) {
        failures.push(`提取条目不足：期望至少 ${fixture.minItemCount} 条，实际 ${itemCount} 条`);
      }
      for (const expected of fixture.mustInclude) {
        if (!preview.includes(expected)) failures.push(`预览缺少关键内容：「${expected}」`);
      }
      for (const forbidden of fixture.mustExclude) {
        if (preview.includes(forbidden)) failures.push(`预览泄漏了应排除内容：「${forbidden}」`);
      }

      const probeBytes = byteCache.get(fixture.site) ?? measureProbeBytes(probeForSite(fixture.site));
      byteCache.set(fixture.site, probeBytes);
      results.push({
        id: fixture.id,
        site: fixture.site,
        label: fixture.label,
        url: fixture.url,
        ok: failures.length === 0,
        routeActual,
        routeExpected: fixture.expectedRoute,
        indexableActual,
        itemCount,
        rawChars,
        previewChars: preview.length,
        reductionPct: compressionPct(rawChars, preview.length),
        probeBytes,
        failures,
        preview,
      });
    }
    await context.close();
  } finally {
    await browser.close();
  }
  return results;
}

async function checkLiveUrl(targetUrl: string, outDir: string): Promise<number> {
  const browser = await launchBrowser();
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    await page.goto(targetUrl, { waitUntil: "domcontentloaded", timeout: 20_000 });
    await page.waitForTimeout(2_000);
    const finalUrl = page.url();
    const route = sitePage(finalUrl);
    const indexable = canUsePageIndex(finalUrl);
    const { view, rawChars } = await runProbeOnPage(page, finalUrl, "index");
    const preview = view ? sitePreview(view) : "";
    const html = sanitizeCapturedHtml(await page.content());
    await mkdir(outDir, { recursive: true });
    const parsedFinal = new URL(finalUrl);
    const slug = `${parsedFinal.hostname}${parsedFinal.pathname}`.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").slice(0, 60) || "page";
    const saved = path.join(outDir, `${slug}.html`);
    await writeFile(saved, html, "utf8");

    console.log(`地址：${cleanCredentials(finalUrl)}`);
    console.log(`路由：${route ?? "(未识别)"} | 首读索引：${indexable ? "是" : "否"} | 提取条目：${countViewItems(view)}`);
    console.log(`字符：${rawChars} → ${preview.length}（-${compressionPct(rawChars, preview.length)}%）`);
    console.log(`已存脱敏快照：${saved}`);
    if (preview) {
      console.log("\n--- 预览前 400 字 ---\n" + preview.slice(0, 400));
      return 0;
    }
    console.error("✗ 漂移告警：未能从真实页面提取出有效预览，请结合脱敏快照更新探针。");
    return 1;
  } finally {
    await browser.close();
  }
}

function printTable(results: readonly ProbeEvalResult[]): void {
  for (const r of results) {
    const status = r.ok ? "✓" : "✗";
    const kb = (r.probeBytes / 1024).toFixed(1);
    console.log(`${status} [${r.site}] ${r.id} | 路由 ${r.routeActual ?? "null"} | 条目 ${r.itemCount} | ${r.rawChars}→${r.previewChars} (-${r.reductionPct}%) | 探针 ${kb}KB`);
    for (const fail of r.failures) console.log(`    - ${fail}`);
  }
  const passed = results.filter(r => r.ok).length;
  console.log(`\n汇总：${passed}/${results.length} 通过`);
}

function argValue(args: string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  return index >= 0 ? args[index + 1] : undefined;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const cmd = args[0] ?? "eval";
  const siteFilter = argValue(args, "--site") as SiteName | undefined;
  const fixtures = siteFilter ? SITE_PROBE_FIXTURES.filter(item => item.site === siteFilter) : SITE_PROBE_FIXTURES;

  if (cmd === "eval") {
    if (!fixtures.length) {
      console.error(`未找到站点用例：${siteFilter}`);
      process.exit(2);
    }
    const results = await evaluateFixtures(fixtures);
    if (args.includes("--json")) console.log(JSON.stringify(results, null, 2));
    else printTable(results);
    if (results.some(r => !r.ok)) process.exit(1);
    return;
  }

  if (cmd === "brief") {
    const site = (args[1] ?? siteFilter) as SiteName | undefined;
    if (!site || !(site in SITE_PROBE_SOURCE)) {
      console.error("用法：npm run site:lab -- brief <x|youtube|bilibili|github|xiaohongshu|zhihu|flomo>");
      process.exit(2);
    }
    const results = await evaluateFixtures(SITE_PROBE_FIXTURES.filter(item => item.site === site));
    console.log(formatRepairBrief(site, results));
    return;
  }

  if (cmd === "check-url") {
    const url = args[1];
    if (!url || !/^https?:\/\//.test(url)) {
      console.error("用法：npm run site:lab -- check-url <https://...>");
      process.exit(2);
    }
    const outDir = argValue(args, "--out") ?? path.join(REPO_ROOT, "out/site-probe-lab");
    process.exitCode = await checkLiveUrl(url, outDir);
    return;
  }

  if (cmd === "check-file") {
    const file = args[1];
    const url = argValue(args, "--url");
    if (!file || !url) {
      console.error("用法：npm run site:lab -- check-file <snapshot.html> --url <https://...>");
      process.exit(2);
    }
    const explicitSite = argValue(args, "--site") as SiteName | undefined;
    const inferredSite = explicitSite ?? siteOfUrl(url);
    if (!inferredSite || !(inferredSite in SITE_PROBE_SOURCE)) {
      console.error(`无法识别站点，请用 --site 指定支持站点之一：${Object.keys(SITE_PROBE_SOURCE).join(", ")}`);
      process.exit(2);
    }
    const html = await readFile(file, "utf8");
    const route = sitePage(url);
    const fixture: SiteProbeFixture = {
      id: path.basename(file),
      site: inferredSite,
      label: path.basename(file),
      url,
      expectedRoute: route ?? "(none)",
      expectIndexable: canUsePageIndex(url),
      html,
      mustInclude: [],
      mustExclude: [],
      minItemCount: 1,
    };
    const [result] = await evaluateFixtures([fixture]);
    printTable([result!]);
    if (!result?.ok) process.exit(1);
    return;
  }

  console.error("可用命令：eval [--site <站>] [--json] | brief <站> | check-url <网址> | check-file <快照> --url <网址>");
  process.exit(2);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
