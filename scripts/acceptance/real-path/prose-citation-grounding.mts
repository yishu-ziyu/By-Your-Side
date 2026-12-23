import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { REPO, launchRealPath, requireHeadless, siteAddress, sleep, until } from "./harness.mts";
import { startScriptedModel, type Rule } from "./scripted-model.mts";

requireHeadless();

const out = join(REPO, "out/acceptance/real-path", `${new Date().toISOString().replace(/[:.]/g, "-")}-prose-citation-grounding`);
await mkdir(out, { recursive: true });

const filler = (n: number) => Array.from({ length: n }, (_, i) => `<p>Timeline filler item ${i}. General discussion unrelated to the target post.</p>`).join("");
const HOME_HTML = `<!doctype html><meta charset="utf-8"><title>首页 / X</title><style>body{margin:40px;font:16px/1.6 sans-serif}article{padding:20px;border-bottom:1px solid #ddd}</style>
<main>
  <article><strong>Calendar Demo</strong><div><span>18</span></div></article>
  <article id="aiden-tweet"><strong>Aiden Bai</strong> <span>@aidenybai</span> · <time id="aiden-time">18h</time><p>I used this prompt to find 1,000+ bugs in open source code.</p><div id="aiden-likes">18</div></article>
</main>`;

const POST_HTML = `<!doctype html><meta charset="utf-8"><title>Lily 原帖 / X</title><style>body{margin:40px;font:16px/1.6 sans-serif}p{margin:18px 0}</style>
<main>
  <h1>Lily Dev Update</h1>
  ${filler(28)}
  <article id="lily-post">
    <p id="target-sentence">Dec 18 update: spending the winter break on lily. Still a work in progress, hoping some designers jump in.</p>
    <p id="noise-replies">Comments: 18 replies</p>
  </article>
  ${filler(12)}
</main>`;

const site = createServer((req, res) => {
  const html = req.url?.startsWith("/status/19001") ? POST_HTML : HOME_HTML;
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(html);
});
await new Promise<void>(resolve => site.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${siteAddress(site).port}`;
const homeUrl = `${origin}/home`;
const postUrl = `${origin}/status/19001`;

const ask = "查一下 lily 最新进度";
const rule: Rule = {
  match: ask,
  steps: [
    {
      tool: {
        name: "browser_run",
        args: {
          label: "读取 lily 原帖",
          code: `const opened = await browser.tabs({ action: "open", url: ${JSON.stringify(postUrl)} });
const snap = await browser.snapshot({ tabId: opened.tabId });
return { post: (snap.text || "").slice(0, 6000) };`,
        },
      },
    },
    { text: "" },
  ],
};

let observedPostSourceId = "";
const model = await startScriptedModel([rule], undefined, payload => {
  if (!payload.tools?.length) return;
  const toolRaw = (payload.messages ?? [])
    .filter(m => m.role === "tool")
    .flatMap(m => (typeof m.content === "string" ? [m.content] : (m.content ?? []).map(v => v.text ?? "")))
    .join("\n");
  const matches = [...toolRaw.matchAll(/\[source:(s[0-9a-f]{8,16})\]\s*([\s\S]{0,16000})/g)];
  const hit = matches.find(m => m[2]!.includes("spending the winter break on lily"));
  if (hit?.[1]) observedPostSourceId = hit[1];
  if (observedPostSourceId) {
    rule.steps[1] = {
      text: `他自己确认的状态是「寒假攻坚 + 准备开放协作」：<cite source="${observedPostSourceId}" anchor="spending the winter break on lily">12 月 18 日</cite>他发长文说 "spending the winter break on lily"（[原帖](${postUrl})），<cite source="sdeadbeef" anchor="not in any observed document">12 月 14 日</cite>有演示，12 月 9 日也有更新。`,
    };
  }
});

const rp = await launchRealPath();
const checks: Array<{ name: string; pass: boolean; detail: unknown }> = [];
const check = (name: string, pass: boolean, detail: unknown) => {
  checks.push({ name, pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"} ${name}`, JSON.stringify(detail));
};

const overlayBox = async (session: string, overlayKind: "sonar" | "cite-peek") => {
  const { root } = await rp.cdp.send("DOM.getDocument", { depth: -1, pierce: true }, session);
  const walk = (n: any, inside: boolean): string | null => {
    const attrs = (n.attributes ?? []).join(" ");
    const here = inside || attrs.includes(`data-sideagent-overlay ${overlayKind}`);
    if (overlayKind === "sonar" && here && n.nodeName === "path") return n.attributes[n.attributes.indexOf("d") + 1];
    if (overlayKind === "cite-peek" && here && n.nodeName === "DIV" && !(n.attributes ?? []).includes("data-sideagent-overlay")) {
      return n.attributes[n.attributes.indexOf("style") + 1];
    }
    for (const c of [...(n.shadowRoots ?? []), ...(n.children ?? [])]) {
      const found = walk(c, here);
      if (found) return found;
    }
    return null;
  };
  const found = walk(root, false);
  if (!found) return null;
  if (overlayKind === "sonar") {
    const xy = (found.match(/-?[\d.]+/g) ?? []).map(Number);
    const xs = xy.filter((_, i) => i % 2 === 0);
    const ys = xy.filter((_, i) => i % 2 === 1);
    return { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) };
  }
  const px = (k: string) => Number(found.match(new RegExp(`(?:^|;)\\s*${k}:\\s*(-?[\\d.]+)px`))?.[1]);
  return { left: px("left"), top: px("top"), right: px("left") + px("width"), bottom: px("top") + px("height") };
};

const sentenceBox = (session: string, phrase: string) =>
  rp.evaluate(session, `(() => {
    const p = document.querySelector("#target-sentence");
    if (!p) return null;
    const t = p.firstChild;
    const at = t?.data?.indexOf(${JSON.stringify(phrase)}) ?? -1;
    if (at < 0) return null;
    const r = document.createRange();
    r.setStart(t, at);
    r.setEnd(t, at + ${phrase.length});
    const b = r.getBoundingClientRect();
    return { x: b.left + b.width / 2, y: b.top + b.height / 2, top: b.top, bottom: b.bottom, visible: document.visibilityState === "visible", scrollY };
  })()`) as Promise<{ x: number; y: number; top: number; bottom: number; visible: boolean; scrollY: number } | null>;

try {
  const home = await rp.attach((await rp.targets()).find(t => t.url === "about:blank")!.targetId);
  await rp.cdp.send("Page.navigate", { url: homeUrl }, home);
  await until(async () => await rp.evaluate(home, `document.querySelector("#aiden-time")?.textContent === "18h"`) || undefined, 15_000, "首页就绪");
  const panel = await rp.attach(await rp.openSidePanel());
  await rp.cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true }, panel);
  await rp.evaluate(panel, `chrome.storage.local.set(${JSON.stringify({ inproc_model_config: { provider: "custom", modelId: "fixture", baseUrl: model.baseUrl }, "inproc_cred:custom": { type: "api_key", key: "local" } })}).then(() => true)`);
  await until(async () => await rp.evaluate(panel, `document.querySelector("#conversation-new")?.disabled === false && document.querySelector("#send-btn")?.disabled === false`) || undefined, 60_000, "侧栏就绪");

  await rp.click(panel, "#input");
  await rp.typeText(panel, ask);
  await rp.pressEnter(panel);
  await until(async () => await rp.evaluate(panel, `!!document.querySelector(".answer-actions")`) || undefined, 45_000, "回答完成");
  await sleep(600);

  check("browser_run 跨页读到的原帖获得宿主 source 编号", /^s[0-9a-f]{8,16}$/.test(observedPostSourceId), observedPostSourceId);

  const rendered = await rp.evaluate(panel, `(() => {
    const msg = document.querySelector(".msg.assistant");
    return {
      numCites: [...document.querySelectorAll(".num-cite")].map(el => el.textContent),
      proseCites: [...document.querySelectorAll(".prose-cite")].map(el => ({ text: el.textContent, url: el.dataset.citeUrl, anchor: el.dataset.citeAnchor })),
      rawText: msg?.innerText ?? "",
      rawHtml: msg?.innerHTML ?? "",
    };
  })()`) as { numCites: string[]; proseCites: Array<{ text: string; url: string; anchor: string }>; rawText: string; rawHtml: string };

  check("跨页回答绝不在无关首页挂裸数字 .num-cite", rendered.numCites.length === 0, rendered.numCites);
  check("未验真的伪造 <cite> 降级为纯文本且不泄标签源码", rendered.rawText.includes("12 月 14 日") && !rendered.rawHtml.includes("<cite") && rendered.proseCites.length === 1 && rendered.proseCites[0]!.text === "12 月 18 日", rendered.proseCites);

  await rp.screenshot(panel, join(out, "panel.png"));

  await rp.click(panel, ".prose-cite");
  const postTarget = await until(async () => (await rp.targets()).find(t => t.type === "page" && t.url.startsWith(postUrl)), 10_000, "原帖标签页");
  const post = await rp.attach(postTarget.targetId);

  const circle = await until(async () => await overlayBox(post, "sonar") || undefined, 8_000, "原帖画圈");
  const target = await sentenceBox(post, "spending the winter break on lily");
  const homeSonar = await overlayBox(home, "sonar");
  await rp.screenshot(post, join(out, "post-circled.png"));

  check("点击 12 月 18 日切到真原帖并精准圈住对应原句，绝不圈首页 18h",
    !!circle && !!target && target.visible && circle.left < target.x && target.x < circle.right && circle.top < target.y && target.y < circle.bottom && homeSonar === null,
    { circle, target, homeSonar });

  await until(async () => (await overlayBox(post, "sonar")) === null || undefined, 5_000, "画圈淡出");

  const citePos = await rp.evaluate(panel, `(() => { const r = document.querySelector(".prose-cite").getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`) as { x: number; y: number };
  await rp.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 2, y: 2, button: "none", buttons: 0 }, panel);
  await sleep(100);
  const scrollBeforePeek = await rp.evaluate(post, "scrollY");
  await rp.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...citePos, button: "none", buttons: 0 }, panel);
  const peekBox = await until(async () => await overlayBox(post, "cite-peek") || undefined, 3_000, "悬停原句先亮");
  const scrollAfterPeek = await rp.evaluate(post, "scrollY");
  const targetForPeek = await sentenceBox(post, "spending the winter break on lily");
  check("悬停正文引用时原页对应原句先亮且不滚动",
    !!peekBox && !!targetForPeek && peekBox.left < targetForPeek.x && targetForPeek.x < peekBox.right && peekBox.top < targetForPeek.y && targetForPeek.y < peekBox.bottom && scrollBeforePeek === scrollAfterPeek,
    { peekBox, targetForPeek, scrollBeforePeek, scrollAfterPeek });
  await rp.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 2, y: 2, button: "none", buttons: 0 }, panel);
  await sleep(300);

  await rp.evaluate(post, "window.scrollTo({ top: 0, behavior: 'instant' }), true");
  await rp.click(panel, ".msg.assistant a[href]");
  const linkCircle = await until(async () => await overlayBox(post, "sonar") || undefined, 8_000, "点原帖链接圈原句");
  const targetAfterLink = await sentenceBox(post, "spending the winter break on lily");
  check("点 [原帖] 来源链接按引文短语圈原句而非乱圈 18 replies",
    !!linkCircle && !!targetAfterLink && linkCircle.left < targetAfterLink.x && targetAfterLink.x < linkCircle.right && linkCircle.top < targetAfterLink.y && targetAfterLink.y < linkCircle.bottom,
    { linkCircle, targetAfterLink });
  await until(async () => (await overlayBox(post, "sonar")) === null || undefined, 5_000, "链接画圈淡出");

  await rp.evaluate(post, `document.querySelector("#target-sentence").remove(), true`);
  await rp.click(panel, ".prose-cite");
  const toast = await until(async () => await rp.evaluate(panel, `document.querySelector(".source-toast")?.textContent`) || undefined, 6_000, "孤儿降级提示");
  const orphanCircle = await overlayBox(post, "sonar");
  check("原句消失后进入孤儿降级提示且不乱画圈", toast === "已打开来源页，没找到这句原文" && orphanCircle === null, { toast, orphanCircle });

  const homeTabId = await rp.evaluate(panel, `chrome.tabs.query({}).then(ts => ts.find(t => t.url === ${JSON.stringify(homeUrl)}).id)`) as number;
  const homeReject = await rp.evaluate(panel, `(async () => {
    const id = await chrome.runtime.sendMessage({ type: "PINPOINT_DOM_TARGET", action: "identity", tabId: ${homeTabId}, url: ${JSON.stringify(homeUrl)} });
    const bare = await chrome.runtime.sendMessage({ type: "PINPOINT_DOM_TARGET", action: "resolve", query: "18", tabId: ${homeTabId}, ...id });
    const ctx = await chrome.runtime.sendMessage({ type: "PINPOINT_DOM_TARGET", action: "resolve", query: "18", context: ["寒假", "攻坚", "lily"], strictContext: true, tabId: ${homeTabId}, ...id });
    return { bareOk: bare?.ok ?? false, ctxOk: ctx?.ok ?? false };
  })()`) as { bareOk: boolean; ctxOk: boolean };
  check("对含 18h 和裸 18 的无关首页强制拒配（误标率 0%）", !homeReject.bareOk && !homeReject.ctxOk, homeReject);

  await writeFile(join(out, "result.json"), JSON.stringify({ checks, out }, null, 2));
  assert.ok(checks.every(c => c.pass), "some checks failed");
} finally {
  await rp.close();
  await rp.remove();
  await model.close();
  await new Promise<void>(resolve => site.close(() => resolve()));
}
