import { createServer } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { launchRealPath, requireHeadless, REPO, siteAddress, sleep, until, type Json } from "./harness.mts";

requireHeadless();

const out = join(REPO, "out/acceptance/real-path", `${new Date().toISOString().replace(/[:.]/g, "-")}-selection-more-menu`);
await mkdir(out, { recursive: true });

const MARKER = "The lighthouse keeper logged every storm in violet ink so that later sailors could trust the record.";
const HTML = `<!doctype html><html lang="zh"><head><meta charset="utf-8"><title>灯塔日志</title>
<style>
  html,body{margin:0;background:#fff}
  @media (prefers-color-scheme: dark){html,body{background:#111620;color:#dde4ef}}
  article{max-width:36rem;margin:56px 0 80px 72px;font:17px/1.75 Georgia,serif;color:inherit}
  h1{font:600 28px/1.3 -apple-system,sans-serif;margin:0 0 18px}
  p{margin:0 0 16px}
</style></head><body><article>
  <h1>灯塔日志</h1>
  <p>沿海的镇子在国家气象局出现之前，就各自记着天气。</p>
  <p id="para"><span id="para-text">${MARKER}</span> 紫色是因为普通黑墨在盐雾里几个冬天就褪了，而这种紫染料几十年后仍清楚可读。</p>
  <p>River shoreline: bank means the edge of a river.</p>
  ${"<p>河流沿岸的记录与航道。</p>".repeat(12)}
</article></body></html>`;

const site = createServer((_req, res) => {
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(HTML);
});
await new Promise<void>((done) => site.listen(0, "127.0.0.1", done));
const port = siteAddress(site).port;

type DomNode = { backendNodeId: number; attributes?: string[]; children?: DomNode[]; shadowRoots?: DomNode[] };
const checks: Array<{ name: string; pass: boolean; detail?: unknown }> = [];
const check = (name: string, pass: boolean, detail?: unknown) => {
  checks.push({ name, pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail === undefined ? "" : `  ${JSON.stringify(detail)}`}`);
};

const rp = await launchRealPath({ outDir: out });

try {
  const workTargetId = (await rp.targets()).find((t) => t.url === "about:blank")!.targetId;
  const work = await rp.attach(workTargetId);
  await rp.cdp.send("Page.enable", {}, work);
  await rp.cdp.send("DOM.enable", {}, work);
  await rp.cdp.send("Page.navigate", { url: `http://127.0.0.1:${port}/blank` }, work);
  await until(async () => (await rp.evaluate(work, `location.href.includes("/blank") && document.readyState === "complete" && !!document.querySelector("[data-sideagent-ask]")`)) || undefined, 15_000, "练习页");
  await rp.cdp.send("Page.bringToFront", {}, work);
  await rp.cdp.send("Emulation.setDeviceMetricsOverride", { width: 1180, height: 820, deviceScaleFactor: 1, mobile: false }, work);
  await rp.cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true }, work);
  await rp.cdp.send("Browser.grantPermissions", { origin: `http://127.0.0.1:${port}`, permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"] }).catch(() => {});

  const findShadow = (node: DomNode): DomNode | null => {
    if ((node.attributes ?? []).includes("data-sideagent-ask") && node.shadowRoots?.length) return node.shadowRoots[0]!;
    for (const child of [...(node.children ?? []), ...(node.shadowRoots ?? [])]) {
      const hit = findShadow(child);
      if (hit) return hit;
    }
    return null;
  };

  const shadowId = async () => {
    const { root } = await rp.cdp.send("DOM.getDocument", { depth: -1, pierce: true }, work) as { root: DomNode };
    const shadow = findShadow(root);
    if (!shadow) throw new Error("找不到划词浮层");
    return String((await rp.cdp.send("DOM.resolveNode", { backendNodeId: shadow.backendNodeId }, work)).object.objectId);
  };

  const inCard = async <T,>(fn: string): Promise<T> => {
    const reply = await rp.cdp.send("Runtime.callFunctionOn", { objectId: await shadowId(), functionDeclaration: fn, returnByValue: true }, work);
    if (reply.exceptionDetails) throw new Error(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text);
    return reply.result.value as T;
  };

  const pointOf = (selector: string) => inCard<{ x: number; y: number } | null>(`function(){const e=this.querySelector(${JSON.stringify(selector)});if(!e||e.closest("[hidden]"))return null;const r=e.getBoundingClientRect();return r.width?{x:r.x+r.width/2,y:r.y+Math.min(r.height/2,18)}:null}`);
  const click = async (point: { x: number; y: number }) => {
    for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
      await rp.cdp.send("Input.dispatchMouseEvent", { type, button: "left", clickCount: 1, ...point }, work);
    }
  };
  const drag = async (from: { x: number; y: number }, to: { x: number; y: number }) => {
    await rp.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...from }, work);
    await rp.cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", buttons: 1, clickCount: 1, ...from }, work);
    for (let i = 1; i <= 6; i++) {
      await rp.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", button: "left", buttons: 1, x: from.x + (to.x - from.x) * i / 6, y: from.y + (to.y - from.y) * i / 6 }, work);
    }
    await rp.cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", clickCount: 1, ...to }, work);
  };
  const shot = async (name: string) => {
    const { data } = await rp.cdp.send("Page.captureScreenshot", { format: "png" }, work) as { data: string };
    await writeFile(join(out, `${name}.png`), Buffer.from(data, "base64"));
  };

  const selectMarker = async () => {
    await rp.evaluate(work, "getSelection().removeAllRanges()");
    const span = await rp.evaluate(work, `(() => {
      const el = document.querySelector("#para-text");
      const r = el.getBoundingClientRect();
      return { x1: r.left + 4, y1: r.top + 8, x2: r.left + Math.min(r.width - 8, 220), y2: r.top + 8 };
    })()`) as { x1: number; y1: number; x2: number; y2: number };
    await drag({ x: span.x1, y: span.y1 }, { x: span.x2, y: span.y2 });
    await until(() => pointOf('[data-act="more"]'), 5_000, "划词工具条出现");
  };

  await selectMarker();
  await click(await until(() => pointOf('[data-act="more"]'), 5_000, "更多按钮"));
  await sleep(240);

  const info = await inCard<{
    duplicateTranslate: number;
    legacyMenuRows: number;
    menuLabels: number;
    promptsWithIconInsideButton: boolean;
    firstItemPrompt: string | null;
    copyText: string;
    width: number;
    height: number;
    muteSameRow: boolean;
    muteLabels: [string, string];
    origin: string;
  }>(`function(){
    const m = this.querySelector('.menu');
    const r = m.getBoundingClientRect();
    const prompts = [...m.querySelectorAll('button[data-prompt]')];
    const visibleItems = [...m.querySelectorAll('button[role="menuitem"]')].filter(b => !b.closest('[hidden]'));
    const mp = m.querySelector('[data-act="mute-page"]');
    const ma = m.querySelector('[data-act="mute-all"]');
    const rmp = mp?.getBoundingClientRect();
    const rma = ma?.getBoundingClientRect();
    return {
      duplicateTranslate: m.querySelectorAll('[data-prompt="translate"]').length,
      legacyMenuRows: m.querySelectorAll('.menu-row').length,
      menuLabels: m.querySelectorAll('.menu-label').length,
      promptsWithIconInsideButton: prompts.length === 4 && prompts.every(b => !!b.querySelector('svg')),
      firstItemPrompt: visibleItems[0]?.getAttribute('data-prompt') ?? null,
      copyText: m.querySelector('[data-act="copy-selection"]')?.textContent?.trim() ?? '',
      width: Math.round(r.width),
      height: Math.round(r.height),
      muteSameRow: !!rmp && !!rma && Math.abs(rmp.top - rma.top) < 4,
      muteLabels: [mp?.getAttribute('aria-label') ?? '', ma?.getAttribute('aria-label') ?? ''],
      origin: m.style.transformOrigin || '',
    };
  }`);

  check("菜单里不再重复出现翻译", info.duplicateTranslate === 0, info.duplicateTranslate);
  check("问法图标全在按钮内且无冗余分组标题", info.legacyMenuRows === 0 && info.menuLabels === 0 && info.promptsWithIconInsideButton, { legacyMenuRows: info.legacyMenuRows, menuLabels: info.menuLabels, promptsWithIconInsideButton: info.promptsWithIconInsideButton });
  check("常用问法置顶且复制文案为复制原文", info.firstItemPrompt === "define" && info.copyText.includes("复制原文"), { firstItemPrompt: info.firstItemPrompt, copyText: info.copyText });
  check("菜单尺寸紧凑不遮挡大片正文", info.width <= 220 && info.height <= 290, { width: info.width, height: info.height });
  check("底部不再弹出两项压缩为同一行并保留完整无障碍名称", info.muteSameRow && info.muteLabels[0].includes("此页") && info.muteLabels[1].includes("所有网页"), { muteSameRow: info.muteSameRow, muteLabels: info.muteLabels });
  check("菜单按触发位置设置缩放锚点", info.origin.includes("right") || info.origin.includes("left"), info.origin);
  await shot("1-light-blue");

  await inCard<void>(`function(){ this.host.dataset.tone = "warm"; }`);
  await sleep(120);
  await shot("2-light-warm");

  await rp.cdp.send("Emulation.setEmulatedMedia", {
    features: [
      { name: "prefers-color-scheme", value: "dark" },
      { name: "prefers-reduced-motion", value: "reduce" },
    ],
  }, work);
  await inCard<void>(`function(){ this.host.dataset.tone = "blue"; }`);
  await sleep(150);
  const reduced = await inCard<string>(`function(){ return getComputedStyle(this.querySelector('.menu')).animationName; }`);
  check("深色与减弱动效下菜单无入场动画", reduced === "none", reduced);
  await shot("3-dark-reduced-motion");

  await rp.cdp.send("Emulation.setEmulatedMedia", { features: [] }, work);
  await click(await until(() => pointOf('.menu [data-act="copy-selection"]'), 3_000, "复制原文"));
  await sleep(150);
  const copied = await rp.evaluate(work, "navigator.clipboard.readText().catch(() => '')") as string;
  check("点击复制原文写入剪贴板", copied.includes("lighthouse keeper"), copied.slice(0, 60));

  await sleep(600);
  await selectMarker();
  await click(await until(() => pointOf('[data-act="more"]'), 3_000, "再次打开更多"));
  await sleep(150);
  await click(await until(() => pointOf('.menu [data-act="mute-page"]'), 3_000, "此页不再自动显示"));
  await sleep(200);
  const span = await rp.evaluate(work, `(() => {
    getSelection().removeAllRanges();
    const el = document.querySelector("#para-text");
    const r = el.getBoundingClientRect();
    return { x1: r.left + 4, y1: r.top + 8, x2: r.left + 120, y2: r.top + 8 };
  })()`) as { x1: number; y1: number; x2: number; y2: number };
  await drag({ x: span.x1, y: span.y1 }, { x: span.x2, y: span.y2 });
  await sleep(450);
  const stayedHidden = await inCard<boolean>(`function(){ return !!this.querySelector('.surface')?.hidden; }`);
  check("点此页隐藏后再次划词不自动弹出", stayedHidden, stayedHidden);
} finally {
  await rp.close();
  site.close();
  await writeFile(join(out, "result.json"), JSON.stringify({ checks } as Json, null, 2));
}

const failed = checks.filter((item) => !item.pass);
console.log(`\n证据目录：${out}`);
console.log(`合计：${checks.length - failed.length}/${checks.length} 通过`);
if (failed.length) process.exit(1);
