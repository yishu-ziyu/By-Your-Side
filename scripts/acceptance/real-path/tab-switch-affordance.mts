import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { createChecks, REPO, launchRealPath, requireHeadless, siteAddress, sleep, until, type Json } from "./harness.mts";
import { startScriptedModel } from "./scripted-model.mts";

requireHeadless();

const out = join(REPO, "out/acceptance/real-path", `${new Date().toISOString().replace(/[:.]/g, "-")}-tab-switch-affordance`);
await mkdir(out, { recursive: true });

const MINIMAL_PDF = Buffer.from(
  "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/MediaBox[0 0 300 200]/Parent 2 0 R>>endobj\nxref\n0 4\n0000000000 65535 f \n0000000009 00000 n \n0000000054 00000 n \n0000000105 00000 n \ntrailer<</Size 4/Root 1 0 R>>\nstartxref\n171\n%%EOF\n",
  "utf8",
);

const SITE_LOGO_SVG = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#2563eb"/><path d="M9 22L16 9l7 13h-4.5l-2.5-5-2.5 5z" fill="#fff"/></svg>');

const ARTICLE_HTML = `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>论文笔记页</title></head>
<body style="font:16px/1.6 -apple-system,sans-serif;max-width:720px;margin:48px auto;padding:0 24px">
  <h2>参考文献</h2>
  <p id="citation">
    6. <strong>Michael C. Jensen &amp; William H. Meckling (1976)</strong>, Theory of the Firm: Managerial Behavior,
    Agency Costs and Ownership Structure:
    <a id="pdf-link" href="/redirect" target="_blank" rel="noopener">馆藏论文全文 PDF</a>
    |
    <a id="site-link" href="/site-ref" target="_blank" rel="noopener">研究主页</a>
  </p>
</body>
</html>`;

const SITE_REF_HTML = `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>经典论文研究站</title><link rel="icon" href="${SITE_LOGO_SVG}"></head>
<body style="font:16px/1.6 -apple-system,sans-serif;margin:48px"><h1>经典论文研究站</h1></body>
</html>`;

const pdfHost = createServer((req, res) => {
  if (req.url === "/paper.pdf") {
    res.writeHead(200, { "content-type": "application/pdf", "content-disposition": 'inline; filename="jensen-1976.pdf"' }).end(MINIMAL_PDF);
    return;
  }
  if (req.url === "/research-site") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(SITE_REF_HTML);
    return;
  }
  res.writeHead(404).end();
});
await new Promise<void>(done => pdfHost.listen(0, "127.0.0.1", done));
const pdfPort = siteAddress(pdfHost).port;
const pdfUrl = `http://127.0.0.1:${pdfPort}/paper.pdf`;
const siteRefUrl = `http://127.0.0.1:${pdfPort}/research-site`;

const articleHost = createServer((req, res) => {
  if (req.url === "/redirect") {
    res.writeHead(302, { location: pdfUrl }).end();
    return;
  }
  if (req.url === "/site-ref") {
    res.writeHead(302, { location: siteRefUrl }).end();
    return;
  }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(ARTICLE_HTML);
});
await new Promise<void>(done => articleHost.listen(0, "127.0.0.1", done));
const articleUrl = `http://127.0.0.1:${siteAddress(articleHost).port}/article`;

const ASK_OPEN = "打开原文";
const ASK_BG = "帮我先点这个链接留着稍后看";
const ASK_SITE = "帮我先点研究主页留着稍后看";
const REPLY_OPEN = "已经在新标签页打开了论文原文 PDF。";
const REPLY_BG = "已经在新标签页打开了论文原文 PDF，你可以直接切过去阅读。";
const REPLY_SITE = "已经在新标签页打开了研究主页，你可以随时切过去看。";

const model = await startScriptedModel([
  { match: '"goalPage"', steps: [{ text: JSON.stringify({ status: "done", remaining: "", correction: "" }) }] },
  { match: `${ASK_OPEN}","page":`, steps: [{ text: "@@agent\n@@end" }] },
  { match: `${ASK_BG}","page":`, steps: [{ text: "@@agent\n@@end" }] },
  { match: `${ASK_SITE}","page":`, steps: [{ text: "@@agent\n@@end" }] },
  {
    match: ASK_OPEN,
    steps: [
      { tool: { name: "click", args: { target: "#pdf-link", label: "馆藏论文全文 PDF" } } },
      { text: REPLY_OPEN },
    ],
  },
  {
    match: ASK_BG,
    steps: [
      { tool: { name: "click", args: { target: "#pdf-link", label: "馆藏论文全文 PDF" } } },
      { text: REPLY_BG },
    ],
  },
  {
    match: ASK_SITE,
    steps: [
      { tool: { name: "click", args: { target: "#site-link", label: "研究主页" } } },
      { text: REPLY_SITE },
    ],
  },
]);

type DomNode = { backendNodeId: number; attributes?: string[]; children?: DomNode[]; shadowRoots?: DomNode[] };
const findPickShadow = (node: DomNode): DomNode | null => {
  if ((node.attributes ?? []).includes("data-sideagent-page-pick") && node.shadowRoots?.length) return node.shadowRoots[0]!;
  for (const child of [...(node.children ?? []), ...(node.shadowRoots ?? [])]) {
    const hit = findPickShadow(child);
    if (hit) return hit;
  }
  return null;
};

const rp = await launchRealPath();
const { checks, check } = createChecks<Json>();

try {
  const workTarget = (await rp.targets()).find(t => t.url === "about:blank")!.targetId;
  const work = await rp.attach(workTarget);
  await rp.cdp.send("Page.enable", {}, work);
  await rp.cdp.send("Page.navigate", { url: articleUrl }, work);
  await until(() => rp.evaluate(work, 'document.readyState==="complete"&&!!document.querySelector("#pdf-link")') as Promise<boolean>, 15_000, "论文笔记页就绪");

  const panel = await rp.attach(await rp.openSidePanel());
  await rp.evaluate(panel, `chrome.storage.local.set(${JSON.stringify({ inproc_model_config: { provider: "custom", modelId: "demo-model", baseUrl: model.baseUrl }, "inproc_cred:custom": { type: "api_key", key: "local-fixture" } })}).then(() => true)`);
  const panelReady = 'document.querySelector("#conversation-new")?.disabled===false && document.querySelector("#send-btn")?.disabled===false && !document.querySelector("#status-pill")?.classList.contains("running")';
  await until(async () => await rp.evaluate(panel, panelReady), 60_000, "侧栏就绪");
  await until(() => rp.evaluate(work, '!!document.querySelector("[data-sideagent-ask]")') as Promise<boolean>, 15_000, "网页脚本就绪");
  await rp.cdp.send("Target.activateTarget", { targetId: workTarget });
  await rp.cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true }, work);

  const activeTab = async () => (await rp.evaluate(panel, `chrome.tabs.query({ active: true, currentWindow: true }).then(ts => ts[0] ? { id: ts[0].id, url: ts[0].url, title: ts[0].title } : null)`)) as { id: number; url: string; title: string } | null;
  const articleTabId = (await activeTab())!.id;

  const inside = async <T,>(body: string): Promise<T | null> => {
    const { root } = await rp.cdp.send("DOM.getDocument", { depth: -1, pierce: true }, work) as { root: DomNode };
    const shadow = findPickShadow(root);
    if (!shadow) return null;
    const { object } = await rp.cdp.send("DOM.resolveNode", { backendNodeId: shadow.backendNodeId }, work) as { object: { objectId: string } };
    const reply = await rp.cdp.send("Runtime.callFunctionOn", { objectId: object.objectId, functionDeclaration: `function(){${body}}`, returnByValue: true }, work);
    return (reply.result?.value ?? null) as T | null;
  };
  const key = async (name: string, code: string, vk: number, modifiers = 0) => {
    for (const type of ["keyDown", "keyUp"]) await rp.cdp.send("Input.dispatchKeyEvent", { type, key: name, code, windowsVirtualKeyCode: vk, modifiers, ...(name === "Enter" && type === "keyDown" ? { text: "\r" } : {}) }, work);
  };
  const pointAndAsk = async (question: string) => {
    await rp.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 180, y: 120 }, work);
    await key("j", "KeyJ", 74, process.platform === "darwin" ? 4 : 2);
    await until(() => rp.evaluate(work, '!!document.querySelector("[data-sideagent-page-pick]")') as Promise<boolean>, 5_000, "打开指针输入框");
    const pt = (await rp.evaluate(work, '(()=>{const e=document.querySelector("#citation");const r=e.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()')) as { x: number; y: number };
    await sleep(200);
    await rp.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...pt }, work);
    await sleep(60);
    for (const type of ["mousePressed", "mouseReleased"]) await rp.cdp.send("Input.dispatchMouseEvent", { type, ...pt, button: "left", clickCount: 1 }, work);
    await until(async () => (await inside<number>("return this.querySelectorAll('.token').length")) === 1, 8_000, "选中论文引用块");
    await rp.typeText(work, question);
    await key("Enter", "Enter", 13);
  };

  await pointAndAsk(ASK_OPEN);
  await until(async () => await rp.evaluate(panel, `[...document.querySelectorAll(".msg.assistant")].some(m => m.textContent.includes(${JSON.stringify(REPLY_OPEN)}))`) || undefined, 60_000, "打开原文回答");
  await until(async () => await rp.evaluate(panel, panelReady), 60_000, "第一轮结束");
  const afterOpen = await until(async () => {
    const t = await activeTab();
    return t?.url === pdfUrl ? t : undefined;
  }, 5_000, "论文 PDF 切到眼前").catch(activeTab);
  check("A 明确说「打开原文」点链接开 PDF：自动切到论文页", afterOpen?.url === pdfUrl, { afterOpen, pdfUrl });

  const resetBubble = async () => {
    await rp.evaluate(panel, `chrome.tabs.update(${articleTabId}, { active: true }).then(() => true)`);
    await rp.cdp.send("Target.activateTarget", { targetId: workTarget });
    await rp.cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true }, work);
    await inside("this.querySelector('.close')?.click()");
    await until(() => rp.evaluate(work, '!document.querySelector("[data-sideagent-page-pick]")') as Promise<boolean>, 5_000, "关闭上一轮悬浮泡");
  };

  await resetBubble();

  await pointAndAsk(ASK_BG);
  await until(async () => await rp.evaluate(panel, `[...document.querySelectorAll(".msg.assistant")].some(m => m.textContent.includes(${JSON.stringify(REPLY_BG)}))`) || undefined, 60_000, "后台留页回答");
  await until(async () => await rp.evaluate(panel, panelReady), 60_000, "第二轮结束");
  await until(async () => (await inside<boolean>("return !!this.querySelector('.acts')")) || undefined, 10_000, "悬浮泡显示结果");

  const stayed = await activeTab();
  check("B 非明确打开指令点链接开 PDF：原页保持在眼前", stayed?.id === articleTabId, { stayed, articleTabId });

  const panelBtn = await until(async () => (await rp.evaluate(panel, `(() => { const b = document.querySelector(".answer-latest .answer-show-tab"); const g = b?.querySelector(".answer-source-glyph"); return b ? { text: b.textContent?.trim(), tabId: Number(b.dataset.tabId), fileKind: g?.dataset.fileKind ?? null, hasSvg: !!g?.querySelector("svg") } : null; })()`)) || undefined, 5_000, "侧栏出现切过去看按钮").catch(() => null) as { text: string; tabId: number; fileKind: string | null; hasSvg: boolean } | null;
  check("B 侧栏最新回答显示「切过去看」按钮且 PDF 显示文件类型图标", !!panelBtn && panelBtn.text.includes("切过去看") && Number.isFinite(panelBtn.tabId) && panelBtn.fileKind === "pdf" && panelBtn.hasSvg, { panelBtn });

  const bubbleBtn = await until(async () => (await inside<{ text: string; visible: boolean; fileKind: string | null; hasSvg: boolean } | null>("const b=this.querySelector('.acts .open-tab');const g=b?.querySelector('.tab-glyph');return b?{text:b.textContent.trim(),visible:b.getBoundingClientRect().width>0,fileKind:g?.dataset.fileKind??null,hasSvg:!!g?.querySelector('svg')}:null")) || undefined, 5_000, "悬浮泡出现切过去看按钮").catch(() => null);
  check("B 网页悬浮泡显示「切过去看」按钮且 PDF 显示文件类型图标", !!bubbleBtn && bubbleBtn.visible && bubbleBtn.text.includes("切过去看") && bubbleBtn.fileKind === "pdf" && bubbleBtn.hasSvg, { bubbleBtn });

  await rp.screenshot(work, join(out, "b-pdf-bubble.png"));
  await rp.screenshot(panel, join(out, "b-pdf-panel.png"));

  if (bubbleBtn?.visible) {
    await inside("this.querySelector('.acts .open-tab')?.click()");
    const switched = await until(async () => {
      const t = await activeTab();
      return t?.url === pdfUrl ? t : undefined;
    }, 5_000, "点悬浮泡切到论文页").catch(activeTab);
    check("B 点击悬浮泡「切过去看」直接切换到论文 PDF 标签页", switched?.url === pdfUrl, { switched, pdfUrl });

    const panelBtnGone = await until(async () => await rp.evaluate(panel, "!document.querySelector('.answer-latest .answer-show-tab')") || undefined, 3_000, "切过去后侧栏按钮收起").catch(() => false);
    check("B 切过去后侧栏「切过去看」自动消失", panelBtnGone === true, { panelBtnGone });
  } else {
    check("B 点击悬浮泡「切过去看」直接切换到论文 PDF 标签页", false, "悬浮泡缺少 .open-tab 按钮");
    check("B 切过去后侧栏「切过去看」自动消失", false, "前置按钮缺失");
  }

  await resetBubble();

  await pointAndAsk(ASK_SITE);
  await until(async () => await rp.evaluate(panel, `[...document.querySelectorAll(".msg.assistant")].some(m => m.textContent.includes(${JSON.stringify(REPLY_SITE)}))`) || undefined, 60_000, "网站后台留页回答");
  await until(async () => await rp.evaluate(panel, panelReady), 60_000, "第三轮结束");
  await until(async () => (await inside<boolean>("return !!this.querySelector('.acts')")) || undefined, 10_000, "悬浮泡显示网站结果");

  const sitePanelIcon = await until(async () => (await rp.evaluate(panel, `(() => { const img = document.querySelector(".answer-latest .answer-show-tab .answer-source-glyph img"); return img && img.complete && img.naturalWidth > 0 ? { src: img.src.slice(0, 60), w: img.naturalWidth } : null; })()`)) || undefined, 5_000, "侧栏显示网站真实 Logo").catch(() => null);
  check("C 网站后台页：侧栏「切过去看」显示真实网站 Logo", !!sitePanelIcon && sitePanelIcon.w > 0, { sitePanelIcon });

  const siteBubbleIcon = await until(async () => (await inside<{ src: string; w: number } | null>("const img=this.querySelector('.acts .open-tab .tab-glyph img');return img&&img.complete&&img.naturalWidth>0?{src:img.src.slice(0,60),w:img.naturalWidth}:null")) || undefined, 5_000, "悬浮泡显示网站真实 Logo").catch(() => null);
  check("C 网站后台页：网页悬浮泡「切过去看」显示真实网站 Logo", !!siteBubbleIcon && siteBubbleIcon.w > 0, { siteBubbleIcon });

  await rp.screenshot(work, join(out, "c-site-bubble.png"));
  await rp.screenshot(panel, join(out, "c-site-panel.png"));
} catch (error) {
  check("流程完成", false, String(error));
} finally {
  await writeFile(join(out, "result.json"), JSON.stringify({ status: checks.length > 0 && checks.every(c => c.pass) ? "PASS" : "FAIL", checks }, null, 2));
  await rp.close();
  await rp.remove();
  await model.close();
  pdfHost.closeAllConnections();
  pdfHost.close();
  articleHost.closeAllConnections();
  articleHost.close();
}

console.log(`证据：${out}`);
console.log(JSON.stringify({ status: checks.length > 0 && checks.every(c => c.pass) ? "PASS" : "FAIL", checks }, null, 2));
if (checks.length === 0 || checks.some(c => !c.pass)) process.exitCode = 1;
