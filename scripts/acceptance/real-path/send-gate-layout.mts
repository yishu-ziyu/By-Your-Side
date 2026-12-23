import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { createChecks, REPO, launchRealPath, requireHeadless, siteAddress, sleep, until, type Json } from "./harness.mts";
import { startScriptedModel } from "./scripted-model.mts";

requireHeadless();

const out = join(REPO, "out/acceptance/real-path", `${new Date().toISOString().replace(/[:.]/g, "-")}-send-gate-layout`);

await mkdir(out, { recursive: true });

const PEER = "阿青";
const HIDDEN_HINT = "按住 Alt 键，再按上箭头或下箭头键即可移动此分区。";
const HISTORY = "上次说好周五对一遍清单。";
const DRAFT = ["帮我盯一个节目，上线了提醒我：", "", "节目是年度盘点特别篇。", "背景：主理人说这周录完，剪好就发，见 https://example.com/post/2135397362457870339 。", "", "检查渠道：", "1. 主页：https://example.com/podcast", "2. 官网：https://example.com/", "", ...Array.from({ length: 14 }, (_, i) => `- 要求 ${i + 1}：上线后第一时间告诉我标题、链接和一句话简介；`), "", "设置好后简短回我一句。"].join("\n");

const PAGE = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>${PEER}</title><style>
*{box-sizing:border-box}body{margin:0;font:16px/1.5 sans-serif;display:flex;height:100vh}
.contents{display:contents}.sr-only{position:absolute;width:1px;height:1px;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap}
#app-sidebar{width:60px;flex:none;border-right:1px solid #ddd}#app-sidebar section{width:0;height:0;overflow:hidden}
main{flex:1;min-width:0;display:flex;flex-direction:column}#log{flex:1;padding:24px}
#composer{width:60%;margin:0 auto 24px;border:1px solid #bbb;border-radius:20px;padding:10px}
#scroller{max-height:220px;overflow:auto}#ed{min-height:36px;outline:none;white-space:pre-wrap}#ed p{margin:0 0 1em}
#bar{display:flex;justify-content:flex-end}#send{width:36px;height:36px;border-radius:50%;border:0;background:#2563eb;color:#fff}
</style><body>
<div id="app-sidebar"><section><h2>项目<span class="sr-only">${HIDDEN_HINT}</span></h2></section><button>新聊天</button></div>
<main><div class="contents"><div class="contents"><div class="contents">
<div id="log"><p>${HISTORY}</p></div>
<div id="composer"><div class="wrap"><div class="contents"><div class="contents"><div class="contents"><div id="scroller"><div class="contents"><div class="contents"><div class="contents"><div id="ed" contenteditable="true" role="textbox" aria-label="消息"><p><br></p></div></div></div></div></div></div></div></div></div>
<div id="bar"><button id="send" type="button" aria-label="发送"><svg width="16" height="16" viewBox="0 0 16 16"><path d="M8 14V3M3 8l5-5 5 5" fill="none" stroke="#fff" stroke-width="2"/></svg></button></div></div>
</div></div></div></main>
<script>
const ed = document.querySelector("#ed");
const post = () => fetch("/send", { method: "POST", body: ed.innerText });
ed.addEventListener("keydown", e => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); post(); } });
document.querySelector("#send").onclick = post;
</script></body></html>`;

let sent = 0;
const site = createServer(async (req, res) => {
  if (req.method === "POST") { for await (const _ of req) {  } sent += 1; res.end("ok"); return; }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(PAGE);
});
await new Promise<void>(done => site.listen(0, "127.0.0.1", done));

const ASK = { enter: "案例一：把这段话发给他。", click: "案例二：再发一次。", bare: "案例三：没有按钮也发。" };
const toolTexts: string[] = [];
const toolIds = new Set<string>();
const goWork = { action: "switch", tabId: 0 };
const model = await startScriptedModel([
  { match: '"goalPage"', steps: [{ text: JSON.stringify({ status: "done", remaining: "", correction: "" }) }] },
  { match: ASK.enter, steps: [
    { tool: { name: "tabs", args: goWork } },
    { tool: { name: "snapshot", args: { scope: "viewport" } } },
    { tool: { name: "fill", args: { target: "#ed", value: DRAFT } } },
    { tool: { name: "press_key", args: { key: "Enter" } } },
    { text: "一完成。" },
  ] },
  { match: ASK.click, steps: [{ tool: { name: "tabs", args: goWork } }, { tool: { name: "click", args: { target: "#send", label: "发送" } } }, { text: "二完成。" }] },
  { match: ASK.bare, steps: [{ tool: { name: "tabs", args: goWork } }, { tool: { name: "press_key", args: { key: "Enter" } } }, { text: "三完成。" }] },
], undefined, payload => {
  for (const m of payload.messages ?? []) {
    const id = String((m as { tool_call_id?: unknown }).tool_call_id ?? "");
    if (m.role !== "tool" || toolIds.has(id)) continue;
    toolIds.add(id);
    toolTexts.push(typeof m.content === "string" ? m.content : JSON.stringify(m.content));
  }
});

// WHY: 录屏会让后台标签页一直算可见，测不到“从后台切到前台”。
process.env.SIDEAGENT_RECORD = "0";
const rp = await launchRealPath();
const { checks, check } = createChecks<Json>();

type Box = { left: number; top: number; right: number; bottom: number };

try {
  const workTarget = (await rp.targets()).find(t => t.url === "about:blank")!.targetId;
  const work = await rp.attach(workTarget);
  await rp.cdp.send("Page.navigate", { url: `http://127.0.0.1:${siteAddress(site).port}/` }, work);
  await until(async () => await rp.evaluate(work, 'document.readyState === "complete" && !!document.querySelector("#ed")'), 10_000, "对话页加载");
  const fullWidth = Number(await rp.evaluate(work, "innerWidth"));
  const front = (await rp.cdp.send("Target.createTarget", { url: "about:blank" }) as { targetId: string }).targetId;
  await rp.cdp.send("Target.activateTarget", { targetId: front });
  const panel = await rp.attach(await rp.openSidePanel());
  const items = { inproc_model_config: { provider: "custom", modelId: "fixture", baseUrl: model.baseUrl }, "inproc_cred:custom": { type: "api_key", key: "local-fixture" } };
  await rp.evaluate(panel, `chrome.storage.local.set(${JSON.stringify(items)}).then(() => true)`);
  await until(async () => await rp.evaluate(panel, 'document.querySelector("#conversation-new")?.disabled===false && document.querySelector("#send-btn")?.disabled===false'), 60_000, "侧栏就绪");
  const pageTab = (await rp.evaluate(panel, 'chrome.tabs.query({ url: "http://127.0.0.1/*" }).then(([tab]) => ({ id: tab.id, windowId: tab.windowId, active: tab.active }))')) as { id: number; windowId: number; active: boolean };
  goWork.tabId = pageTab.id;
  const isFront = async () => await rp.evaluate(panel, `chrome.tabs.get(${pageTab.id}).then(tab => tab.active)`) === true;

  const ask = async (text: string) => { await rp.click(panel, "#input"); await rp.typeText(panel, text); await rp.pressEnter(panel); };
  const answered = (text: string) => until(async () => (await rp.evaluate(panel, `[...document.querySelectorAll(".msg.assistant")].some(m => m.textContent.includes(${JSON.stringify(text)}))`)) as boolean, 60_000, `回答「${text}」`);
  const card = async () => (await rp.evaluate(panel, '(() => { const c = [...document.querySelectorAll(".send-confirm")].at(-1); return c?.dataset.state === "open" && c.querySelector(".send-confirm-no") ? { id: c.dataset.sendConfirm, title: c.querySelector(".send-confirm-title")?.textContent ?? "" } : null; })()')) as { id: string; title: string } | null;
  const layout = async () => (await rp.evaluate(work, `(() => {
    const box = el => { if (!el) return null; const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; };
    const marks = [...document.querySelectorAll('[data-sideagent-overlay="send-confirm"]')];
    return { ring: box(marks.find(m => !m.textContent)), chip: box(marks.find(m => m.textContent)), send: box(document.querySelector("#send")), scroller: box(document.querySelector("#scroller")), view: { left: 0, top: 0, right: innerWidth, bottom: innerHeight }, width: innerWidth };
  })()`)) as { ring: Box | null; chip: Box | null; send: Box | null; scroller: Box; view: Box; width: number };
  const near = (ring: Box | null, target: Box | null) => !!ring && !!target && (["left", "top", "right", "bottom"] as const).every(side => Math.abs(ring[side] - target[side]) <= 9);
  const inside = (inner: Box | null, outer: Box, slack = 0) => !!inner && inner.left >= outer.left - slack && inner.top >= outer.top - slack && inner.right <= outer.right + slack && inner.bottom <= outer.bottom + slack;
  const toBackground = async (windowWidth: number) => { await rp.cdp.send("Target.activateTarget", { targetId: front }); await until(async () => !(await isFront()), 5_000, "对话页退到后台", 50); const { windowId } = await rp.cdp.send("Browser.getWindowForTarget", { targetId: front }) as { windowId: number }; await rp.cdp.send("Browser.setWindowBounds", { windowId, bounds: { width: windowWidth } }); await sleep(500); };
  const decline = async (text: string) => { const c = await card(); if (c) await rp.click(panel, `[data-send-confirm="${c.id}"] .send-confirm-no`); await answered(text); await until(async () => !(await rp.evaluate(panel, 'document.querySelector("#send-btn").classList.contains("stopping")')), 15_000, "侧栏回到空闲", 50); };
  const waiting = async () => { const c = await until(card, 30_000, "侧栏确认卡", 100); await sleep(600); return c; };

  const beforeWidth = Number(await rp.evaluate(work, "innerWidth"));
  check("对话页一开始在后台，还是没开侧栏时的宽度", !pageTab.active && beforeWidth === fullWidth, { beforeWidth, fullWidth });
  await ask(ASK.enter);
  const first = await waiting();
  const enterLayout = await layout();
  await rp.screenshot(work, join(out, "enter-page.png"));
  await rp.screenshot(panel, join(out, "enter-panel.png"));
  const [, snapshot = "", filled = ""] = toolTexts;
  const written = String(await rp.evaluate(work, 'document.querySelector("#ed").innerText')).trimEnd();
  check("视口快照看得到包在 display:contents 里的正文、输入框和发送按钮", snapshot.includes(HISTORY) && /textbox "?/.test(snapshot) && snapshot.includes('button "发送"'), { snapshot: snapshot.slice(0, 1500) });
  check("多段文字写进富文本框：不误报中断，写入内容一字不差", !filled.includes("段落修正后") && written === DRAFT, { filled: filled.slice(0, 600), written });
  check("回车发送：页面已切到前台并重排，橙框贴着发送按钮", await isFront() && enterLayout.width < beforeWidth && near(enterLayout.ring, enterLayout.send), enterLayout as unknown as Json);
  check("确认卡标题是对话对象，不是折叠侧栏里的隐藏说明", first.title === PEER, { title: first.title });
  await rp.evaluate(work, 'document.querySelector("#app-sidebar").style.width = "120px"; dispatchEvent(new Event("resize")); true');
  await sleep(300);
  const moved = await layout();
  check("等确认时版面再变，橙框跟着发送按钮走", near(moved.ring, moved.send), moved as unknown as Json);
  await rp.evaluate(work, 'document.querySelector("#app-sidebar").style.width = ""; true');
  await decline("一完成。");
  check("先不发以后橙框收起，一条没发", !(await layout()).ring && sent === 0, { sent });

  const beforeClickWidth = (await layout()).width;
  await toBackground(1100);
  const [backgroundWidth, backgrounded] = [(await layout()).width, !(await isFront())];
  await ask(ASK.click);
  await waiting();
  const clickLayout = await layout();
  await rp.screenshot(work, join(out, "click-page.png"));
  check("从后台点发送按钮：切前台重排后，橙框贴着发送按钮", backgrounded && await isFront() && near(clickLayout.ring, clickLayout.send), { ...clickLayout, beforeClickWidth, backgroundWidth } as unknown as Json);
  const live = await card();
  if (live) { await sleep(900); await rp.click(panel, `[data-send-confirm="${live.id}"] .send-confirm-yes`); }
  await answered("二完成。");
  check("重排后用户点「发送」：恰好发出 1 条", sent === 1, { sent, tool: toolTexts.at(-1) ?? null });
  await until(async () => !(await rp.evaluate(panel, 'document.querySelector("#send-btn").classList.contains("stopping")')), 15_000, "侧栏回到空闲", 50);

  await rp.evaluate(work, 'document.querySelector("#send").remove(); document.querySelector("#ed").focus(); true');
  await ask(ASK.bare);
  await waiting();
  const bareLayout = await layout();
  await rp.screenshot(work, join(out, "bare-page.png"));
  check("页面没有发送按钮：橙框只框输入框看得见的部分，不超出滚动区和窗口", inside(bareLayout.ring, bareLayout.scroller, 9) && inside(bareLayout.ring, bareLayout.view), bareLayout as unknown as Json);
  await decline("三完成。");
} catch (error) { check("流程完成", false, String(error)); } finally {
  await writeFile(join(out, "result.json"), JSON.stringify({ status: checks.every(c => c.pass) ? "PASS" : "FAIL", checks, toolTexts, modelRequests: model.requests }, null, 2));
  await rp.close(); await rp.remove(); await model.close(); site.closeAllConnections(); site.close();
}

console.log(`证据：${out}`);
if (checks.some(c => !c.pass)) process.exitCode = 1;
