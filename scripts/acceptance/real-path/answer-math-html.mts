import { createServer } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { REPO, createChecks, launchRealPath, requireHeadless, siteAddress, sleep, until, type Json } from "./harness.mts";
import { startScriptedModel } from "./scripted-model.mts";

requireHeadless();
const out = join(REPO, "out/acceptance/real-path", `${new Date().toISOString().replace(/[:.]/g, "-")}-answer-math-html`);
await mkdir(out, { recursive: true });

const FORMULAS = [
  String.raw`x = \frac{-b \pm \sqrt{b^2 - 4ac}}{2a}`,
  String.raw`\sum_{i=1}^{n} i = \frac{n(n+1)}{2}`,
  String.raw`\begin{aligned} a &= b + c \\ d &= e \end{aligned}`,
  String.raw`\begin{pmatrix} 1 & 2 \\ 3 & 4 \end{pmatrix}`,
  String.raw`\text{毛利率} = 62.4\%`,
];
const LINK = String.raw`\href{https://example.com}{y}`;
const BROKEN = String.raw`\frac{1`;
const math = (tex: string) => `Math(${JSON.stringify(tex)})`;
const MATH = `公式如下。
<ui title="公式">
root = Col([${[...FORMULAS, LINK, BROKEN].map((_, i) => `m${i}`).join(", ")}, inline])
${[...FORMULAS, LINK, BROKEN].map((tex, i) => `m${i} = ${math(tex)}`).join("\n")}
inline = Math("E = mc^2", true)
</ui>`;

let imageRequests = 0;
const imageSite = createServer((_req, res) => {
  imageRequests++;
  res.writeHead(200, { "Content-Type": "image/gif" }).end(Buffer.from("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==", "base64"));
});
await new Promise<void>(done => imageSite.listen(0, "127.0.0.1", done));
imageSite.unref();
const imageUrl = `http://127.0.0.1:${siteAddress(imageSite).port}/diagram.gif`;

const HTML = `网页片段如下。

<table><tr><th>项目</th><th>数值</th></tr><tr><td><b>毛利率</b></td><td>62.4%</td></tr></table>

<img src="x" onerror="window.__ran=1"><svg onload="window.__ran=2"><script>window.__ran=3</script></svg>

<a href="javascript:window.__ran=4">危险链接</a> <a href="https://example.com/ok">正常链接</a>

<form action="https://example.com"><button>提交</button></form><iframe srcdoc="<script>parent.__ran=5</script>"></iframe>

<img src="${imageUrl}" alt="图表">

片段结束。`;

const model = await startScriptedModel([{ match: "写公式", steps: [{ text: MATH }] }, { match: "网页片段", steps: [{ text: HTML }] }]);
const rp = await launchRealPath();
const { checks, check } = createChecks<Json>();

try {
  const panel = await rp.attach(await rp.openSidePanel());
  await rp.evaluate(panel, `chrome.storage.local.set(${JSON.stringify({ inproc_model_config: { provider: "custom", modelId: "demo-model", baseUrl: model.baseUrl }, "inproc_cred:custom": { type: "api_key", key: "local-demo-no-secret" } })}).then(() => true)`);
  const ready = 'document.querySelector("#send-btn")?.disabled===false && document.querySelector("#conversation-new")?.disabled===false';
  await until(async () => await rp.evaluate(panel, ready) || undefined, 60_000, "侧栏就绪");
  await rp.click(panel, "#input"); await rp.typeText(panel, "写公式"); await rp.pressEnter(panel);
  const frame = await until(async () => (await rp.targets()).findLast(t => t.type === "iframe" && t.url.includes("answer-ui.html")), 60_000, "公式界面出现");
  const inside = await rp.attach(frame.targetId);
  await until(async () => await rp.evaluate(inside, `document.querySelectorAll(".iui-math").length === ${FORMULAS.length + 3}`) || undefined, 20_000, "公式画完");
  await rp.evaluate(inside, "document.fonts.ready.then(() => true)");
  await sleep(500);
  const seen = await rp.evaluate(inside, `(() => {
    const blocks = [...document.querySelectorAll(".iui-math")];
    return {
      drawn: blocks.map(b => { const r = b.querySelector(".katex-html")?.getBoundingClientRect(); return !!r && r.width > 8 && r.height > 8; }),
      errors: blocks.map(b => !!b.querySelector(".katex-error")),
      sourceHidden: blocks.filter(b => b.querySelector(".katex-mathml")).every(b => b.querySelector(".katex-mathml").getBoundingClientRect().width <= 1),
      fonts: [...document.fonts].filter(f => f.family.includes("KaTeX") && f.status === "loaded").length,
      links: document.querySelectorAll(".iui-math a[href]").length,
      fraction: blocks[0].getBoundingClientRect().height,
      lineHeight: blocks.at(-1).getBoundingClientRect().height,
    };
  })()`) as { drawn: boolean[]; errors: boolean[]; sourceHidden: boolean; fonts: number; links: number; fraction: number; lineHeight: number };
  await rp.screenshot(panel, join(out, "math.png"));
  const good = [...FORMULAS.map((_, i) => i), FORMULAS.length + 2];
  check("分式、求和、多行、矩阵、中文与行内公式都画出来", good.every(i => seen.drawn[i] && !seen.errors[i]), seen);
  check("分式上下叠放，公式字体已载入，源码不露在界面上", seen.fraction > seen.lineHeight * 1.5 && seen.fonts > 0 && seen.sourceHidden, seen);
  check("公式里的链接命令不变成可点的链接", seen.links === 0, seen.links);
  check("写错的公式标成错误，不影响其他公式", seen.errors[FORMULAS.length + 1] === true, seen.errors);

  await until(async () => await rp.evaluate(panel, ready) || undefined, 30_000, "上一轮结束");
  await rp.click(panel, "#input"); await rp.typeText(panel, "网页片段"); await rp.pressEnter(panel);
  await until(async () => await rp.evaluate(panel, 'document.querySelector("#messages .msg.assistant:last-of-type")?.innerText.includes("片段结束") || [...document.querySelectorAll("#messages .msg.assistant")].some(m => m.innerText.includes("片段结束"))') || undefined, 30_000, "网页片段显示");
  await sleep(1500);
  const page = await rp.evaluate(panel, `(() => {
    const answer = [...document.querySelectorAll("#messages .msg.assistant")].findLast(m => m.innerText.includes("片段结束"));
    const all = [...answer.querySelectorAll("*")];
    const link = [...answer.querySelectorAll("a")].find(a => a.textContent.includes("正常链接"));
    return {
      ran: window.__ran ?? null,
      cells: [...answer.querySelectorAll("td")].map(c => c.textContent.trim()),
      handlers: all.filter(el => [...el.attributes].some(a => /^on/i.test(a.name))).length,
      dangerous: all.filter(el => /^(script|form|iframe)$/i.test(el.tagName) || /^javascript:/i.test(el.getAttribute("href") ?? "")).length,
      link: link ? { href: link.href, rel: link.rel, target: link.target } : null,
    };
  })()`) as { ran: number | null; cells: string[]; handlers: number; dangerous: number; link: { href: string; rel: string; target: string } | null };
  await rp.screenshot(panel, join(out, "html.png"));
  check("回答里的脚本、事件、表单和内嵌网页都不生效", page.ran === null && page.handlers === 0 && page.dangerous === 0, page);
  check("表格和正常链接照常显示，链接在新页打开", page.cells.includes("毛利率") && page.link?.href === "https://example.com/ok" && page.link.target === "_blank" && page.link.rel.includes("noopener"), page);
  const gate = ".msg.assistant button[data-answer-image]";
  const blocked = await rp.evaluate(panel, `document.querySelector('${gate}')?.checkVisibility() && !document.querySelector('img[src="${imageUrl}"]')`);
  check("点击前外链图片仅显示加载按钮，没有发出请求", !!blocked && imageRequests === 0, imageRequests);
  await rp.evaluate(panel, `document.querySelector('${gate}').scrollIntoView({ block: "center" })`);
  await rp.click(panel, gate);
  await until(async () => await rp.evaluate(panel, `document.querySelector('img[src="${imageUrl}"]')?.naturalWidth === 1`) || undefined, 5000, "图片加载");
  check("点开后显示该张图片", imageRequests > 0, imageRequests);
} catch (error) {
  const panel = (await rp.targets()).find(t => t.url.includes("sidepanel"));
  if (panel) await rp.screenshot(await rp.attach(panel.targetId), join(out, "failure.png")).catch(() => {});
  check("流程完成", false, String(error)); } finally {
  await writeFile(join(out, "result.json"), JSON.stringify(checks, null, 2));
  imageSite.close();
  await rp.close(); await rp.remove(); await model.close();
}

console.log(`证据：${out}`);
if (checks.length < 6 || checks.some(c => !c.pass)) process.exitCode = 1;
