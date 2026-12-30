import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";
import { chromium } from "playwright";
import type { Probe } from "./answer-sketch-page.js";

declare const probe: Probe;

const repo = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const side = join(repo, "extension/src/sidepanel");
const work = await mkdtemp(join(tmpdir(), "bys-answer-sketch-"));

const SOURCE = { id: "s1234abcd", from: "https://example.com/overlays", text: "A tooltip appears on hover or keyboard focus. A popover appears when its button is clicked." };
const CARD = `一句结论。

<card>
<sketch id="tip" kind="tooltip" name="Tooltip" opens="悬停或键盘聚焦" closes="移开就消失" trigger="复制" body="复制链接" note="一两行纯文字" />
<sketch id="pop" kind="popover" name="Popover" opens="点击按钮" closes="Esc 或点外面" trigger="工作区" heading="什么是工作区？" body="先点 <button> 再看，一组共享设置的项目。" link="了解更多" dismiss />
<cite node="tip" source="s1234abcd" anchor="appears on hover or keyboard focus"></cite>
<cite node="pop" source="s1234abcd" anchor="appears when its button is clicked"></cite>
</card>`;
const BARE = CARD.replace("<card>\n", "").replace("\n</card>", "");
const wide = (n: number) => "W".repeat(n);
const LONG = `<card><sketch kind="popover" name="${wide(24)}" opens="${wide(40)}" closes="${wide(60)}" trigger="${wide(16)}" heading="${wide(30)}" body="${wide(80)}" link="${wide(20)}" note="${wide(100)}" dismiss /><sketch kind="tooltip" name="坏字段" opens="悬停" trigger="复制" body="${wide(400)}<img src=https://evil.example/a.png onerror=alert(1)>" src="https://evil.example/b.png" /></card>`;
const TEXTS = [".msg.assistant > p", ".gc-sketch-name", ".gc-sketch-mark", ".gc-sketch-body", ".gc-sketch-heading", ".gc-sketch-link", ".gc-sketch-trigger", ".gc-sketch-facts dt", ".gc-sketch-facts dd", ".gc-sketch-origin .prose-cite"];

const HTML = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><link rel="stylesheet" href="styles.css"><script>
const event = { addListener() {}, removeListener() {} };
const area = { get: async () => ({}), set: async () => {}, remove: async () => {} };
window.chrome = { storage: { local: area, session: area, onChanged: event }, runtime: { getURL: (path) => path, onMessage: event, sendMessage: async () => undefined }, tabs: { query: async () => [], onUpdated: event, onActivated: event, onRemoved: event }, windows: { onFocusChanged: event } };
</script></head><body><div id="app"><div id="messages-frame"><div id="messages"></div></div></div><script type="module" src="page.js"></script></body></html>`;

await esbuild.build({ entryPoints: [join(repo, "scripts/probes/answer-sketch-page.ts")], outfile: join(work, "page.js"), bundle: true, format: "esm", platform: "browser", target: "chrome120", charset: "utf8", logLevel: "error" });

const server = createServer((request, response) => {
  const name = (request.url ?? "/").slice(1);
  const type = name.endsWith(".js") ? "text/javascript" : name.endsWith(".css") ? "text/css" : "text/html; charset=utf-8";
  const body = name === "sidepanel.html" ? Promise.resolve(HTML) : name === "page.js" ? readFile(join(work, name)) : /^[\w-]+\.css$/.test(name) ? readFile(join(side, name)) : Promise.reject(new Error("没有这个文件"));

  body.then((data) => response.writeHead(200, { "content-type": type }).end(data), () => response.writeHead(404).end());
});
await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
const address = server.address();
assert.ok(address && typeof address === "object");
const base = `http://127.0.0.1:${address.port}/`;
const browser = await chromium.launch({ headless: true, executablePath: process.env.SIDEAGENT_CHROMIUM || undefined });
const outside: string[] = [];
const errors: string[] = [];

async function open(width: number, dark = false, warm = false, motion = false) {
  const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: dark ? "dark" : "light", reducedMotion: motion ? "no-preference" : "reduce" });
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route((url) => !url.href.startsWith(base), (route) => { outside.push(route.request().url()); return route.abort(); });
  await page.goto(`${base}sidepanel.html`);
  await page.waitForFunction(() => "probe" in window);
  if (warm) await page.evaluate(() => { document.documentElement.dataset.tone = "warm"; });
  await page.evaluate((source) => probe.source(source), SOURCE);

  return page;
}

try {
  const narrow = await open(280);
  for (const [name, text, from] of [["有卡片外壳", CARD, CARD.indexOf("<card>") + 1], ["没有外壳", BARE, BARE.indexOf("<sketch")]] as const) {
    const { points, problems } = await narrow.evaluate(([whole, at]) => probe.cuts(whole, at), [text, from] as const);
    assert.deepEqual(problems.slice(0, 5), [], `${name}：${problems.length} 个问题`);
    console.log(`✓ ${name}：${points} 个中断位置，画面、复制和重开一致`);
  }
  await narrow.evaluate((text) => probe.show(text), LONG);
  assert.deepEqual(await narrow.evaluate(() => probe.overflow()), []);
  console.log("✓ 280 宽：最长的内容也不裁切、不横向溢出");

  const copied = await narrow.evaluate((text) => probe.copied(text), CARD);
  for (const part of ["出现：点击按钮", "示例：触发处「工作区」，标题「什么是工作区？」，正文「先点 <button> 再看，一组共享设置的项目。」，链接「了解更多」，带关闭按钮", "A popover appears when its button is clicked", "https://example.com/overlays"]) assert.ok(copied.includes(part), `复制少了「${part}」：${copied}`);
  assert.doesNotMatch(copied, /不能点|查看原文/);
  console.log("✓ 复制：带完整示例、原句和网址");

  const markdown = await narrow.evaluate((text) => probe.copied(text, true), CARD);
  for (const part of ["复制链接", "了解更多", "A popover appears when its button is clicked"]) assert.ok(markdown.includes(part), part);
  assert.equal(markdown.split(SOURCE.from).length - 1, 2);
  console.log("✓ 可见内容转 Markdown 时，两张示意及两条来源都保留");

  const moving = await open(360, false, false, true);
  const resumed = await moving.evaluate(([text, at]) => probe.resume(text, at), [CARD, CARD.indexOf("再看")] as const);
  assert.deepEqual(resumed, { marked: true, drawn: 2, cards: 1, unfinished: false });
  console.log("✓ 写到一半重开，再接着写完：只留一份，未完成的说明消失");

  for (const [name, dark, warm] of [["默认浅色", false, false], ["默认深色", true, false], ["暖纸浅色", false, true], ["暖纸深色", true, true]] as const) {
    const page = await open(360, dark, warm);
    await page.evaluate((text) => probe.show(text), CARD);
    const ratios = await Promise.all(TEXTS.map(async (selector) => [selector, await page.evaluate((s) => probe.contrast(s), selector)] as const));
    const lowest = ratios.reduce((a, b) => (b[1] < a[1] ? b : a));
    assert.ok(lowest[1] >= 4.5, `${name} ${lowest[0]} 只有 ${lowest[1].toFixed(2)}`);
    console.log(`✓ ${name}：最低对比度 ${lowest[1].toFixed(2)}（${lowest[0]}）`);
  }
  assert.deepEqual({ outside, errors }, { outside: [], errors: [] });
  console.log("✓ 没有外部请求，没有脚本错误");
} finally {
  await browser.close();
  server.close();
  await rm(work, { recursive: true, force: true });
}
