import { createServer } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createChecks, REPO, launchRealPath, requireHeadless, siteAddress, sleep, until, walk, type DomNode, type Json } from "./harness.mts";
import { startScriptedModel } from "./scripted-model.mts";
import { controlsPage } from "../control-variety.mjs";

requireHeadless();
const out = join(REPO, "out/acceptance/real-path", new Date().toISOString().replace(/[:.]/g, "-") + "-translate-paragraphs");
await mkdir(out, { recursive: true });
const page = '<article><h1>Weather notes</h1><p id="first">The north station <em>opened in April</em>.</p><p id="second">The harbor received <a href="/data">the second instrument</a> on Friday.</p><p id="third" style="color: teal;">The river rose after midnight.</p><p>Shared note.</p><p>Shared note.</p></article>';
const originals = [
  "This domain is for use in documentation examples without needing permission. This is not a service; avoid relying on it for testing and monitoring purposes.",
  "هذا النطاق مُخصص للاستخدام في أمثلة التوثيق دون الحاجة إلى إذن. هذه ليست خدمة، يُرجى تجنب الاعتماد عليها لأغراض الاختبار والمراقبة.",
  "该域名仅用于文档示例，无需获得许可。这并非一项服务，请勿将其用于测试和监控目的。",
  "L’usage de ce domaine est réservé à des exemples de documentation, sans autorisation préalable.  Il ne s’agit pas d’un service ; son utilisation à des fins de test ou de surveillance est à éviter.",
  "Данный домен предназначен для использования в примерах документации без необходимости получения предварительного разрешения. Это не сервис; не рекомендуется его использование для тестирования и мониторинга.",
  "Este dominio está destinado al uso en ejemplos de documentación sin necesidad de permiso. Esto no es un servicio; evitar utilizarlo para realizar pruebas o monitoreos.",
  "OpenAI",
  "https://example.com/"
];
const firstAnswers = ["这个域名用于在文档示例中使用，无需许可。这不是服务；请避免用于测试和监控目的。", "这个范围用于示例文献记录，无需许可。这不是服务，建议不要用于测试和监控。"];
const multilingual = '<article>' + originals.map(text => '<p>' + text + '</p>').join('') + '</article>';
const letterless = '<article><p id="first">Hello world.</p><p id="dash">None.</p></article>';
const chapterList = [
  [0, "Intro", "Why the harbour survey exists and what this film covers."],
  [14, "What is a tide table?", "The uneven edge of a shoreline, and what makes one hard to read."],
  [82, "Doing it by hand", "Adjusting soundings and line breaks on a chart of two hundred pages."],
  [132, "The result, and your own taste", "It can look a little too perfect, so loosen the lines yourself."],
] as const;
const clock = (at: number) => `${Math.floor(at / 60)}:${String(at % 60).padStart(2, "0")}`;
const chapters = `<main id="chapters"><div id="player"><video></video><div id="cover"></div></div><ol>${chapterList.map(([at, title, about]) => `<li><button type="button" data-t="${at}"><time>${clock(at)}</time><span><b>${title}</b>${about}</span></button></li>`).join("")}</ol><section><h2><button type="button" id="faq" aria-expanded="false">How are the soundings corrected?<i></i></button></h2><ul><li id="row"><time>2024</time><a href="/data">The northern harbour opened a second station</a><i></i></li></ul><div id="shelf"><div id="tight">Quarterly report of the harbour</div></div><button type="button" id="pay">Pay $20 now and keep the printed harbour chart</button><button type="button" id="remove">Yes, delete my harbour account permanently</button><button type="button" id="wipe" aria-label="Delete harbour">Remove this harbour and all of its data</button><button type="button" id="order">Order of the soundings explained step by step</button><button type="button" id="captions">Captions on</button></section></main>`;
const chapterStyle = '<style>body{margin:0}main{display:grid;grid-template-columns:600px 340px;gap:32px;padding:20px;font:16px/1.3 sans-serif}#player{position:relative;height:420px}#cover{position:absolute;inset:0}video{width:600px;height:420px;background:#234}ol{list-style:none;margin:0;padding:0;height:420px;overflow:auto}ol button{display:grid;grid-template-columns:40px 1fr;gap:8px;width:100%;padding:10px;border:0;background:none;font:inherit;text-align:left}ol b{display:block}#row{display:flex;gap:8px;width:320px}#row i{flex:0 0 24px}#faq{display:flex;gap:8px;width:420px}#faq i{flex:0 0 16px}#shelf{display:flex;width:260px}#tight{display:flex;white-space:nowrap}</style><script>window.jumps=[];addEventListener("click",e=>{const b=e.target.closest("[data-t]");if(b)window.jumps.push(b.dataset.t)})</script>';
const spell = (word: string) => [...word].map(letter => `<span>${letter}</span>`).join("");
const icon = (title: string) => `<svg width="9" height="9"><title>${title}</title></svg>`;
const actions = `<main id="actions"><button type="button" id="letters">${spell("Publish")}</button><button type="button" id="drop"><u>D</u>elete the harbour record for good</button><button type="button" id="short">${spell("Captions")}</button><div role="button" id="act"><u>D</u>elete this harbour</div><div><a href="#" id="hash">Publish</a></div><div><a id="bare">Pay now</a></div><div><a href="/cart" id="buy">Buy now</a></div><button type="button" id="grow">How are old records cleared out here?</button><div role="button" id="fold">Corrections to the soundings</div><div><a href="/story" id="story">Delete key worn out after ten years at sea</a></div><a href="/pay-gap" id="card"><h3>Pay gap</h3><p>What harbour crews earn.</p></a><div><a href="#erase" id="jump">Delete a record</a></div><p id="erase">Learn how to <a href="/help">delete records</a>.</p><p id="sentence">You can create, <a href="/docs/delete">delete</a>, and list the records.</p><ul role="menu"><li role="menuitem" id="menu">${icon("Trash icon")}Delete<br>this comment</li></ul><div><a href="#gone" id="comment">${icon("Bin")}Delete this comment</a></div><div><a href="#gone" id="focus">Delete</a></div></main><script>window.done=[];addEventListener("click",e=>{const at=e.target.closest("#menu,#comment,#focus,#grow,#fold");if(at)window.done.push(at.id)})</script>`;
const ACTIONS_KEPT = "Publish|Delete the harbour record for good|Captions";
// WHY: 标签 12px 的字占 21px 高，上下各有约 4px 空白，空白碰到邻行不算压字。
const LABEL_LEADING = 4;
const KEPT = "Pay $20 now and keep the printed harbour chart|Yes, delete my harbour account permanently|Remove this harbour and all of its data|Captions on";
let continuing = false;
let russianCalls = 0;
let dashCalls = 0;
let remaining: number | undefined;
let lastResult = "";
let menuRef = "";
const clickOn = (match: string, target: string) => ({ match, steps: [{ tool: { name: "click", args: { target } } }, { text: match + "已处理。" }] });
const continuedSources: string[] = [];
function textFor(source: string): string {
  if (source === "How are old records cleared out here?" || source === "Corrections to the soundings") return "删除旧记录的办法";
  if (source.trim() === "None.") { dashCalls++; return "—"; }
  const index = originals.indexOf(source);
  if (index < 0) return `中文译文：${source}`;
  if (continuing) continuedSources.push(source);
  if (index === 4 && ++russianCalls > 1 || continuing && (index === 3 || index === 5)) return originals[2]!;
  return firstAnswers[index] ?? source;
}
const server = createServer((req, res) => res.writeHead(200, { "content-type": "text/html;charset=utf-8" }).end(req.url === "/chapters" ? chapterStyle + chapters : req.url === "/actions" ? actions : req.url === "/controls" ? controlsPage : req.url === "/multilingual" ? multilingual : req.url === "/letterless" ? letterless : page));
await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
const url = `http://plain-site.test:${siteAddress(server).port}/article`;
const scope = (quotes: string[], source = url) => ({ url: source, quotes });
const paragraphs = ["north station opened in April", "the second instrument on Friday"];
const attempt = (match: string, args: { scope?: ReturnType<typeof scope>; mode?: "bilingual" | "translated" }) => ({
  match,
  steps: [{ tool: { name: "page_translation", args: { action: "translate", ...args } } }, { text: match + "已处理。" }],
});
let holdTranslation: Promise<void> | undefined;
let releaseTranslation: (() => void) | undefined;
const hold = () => {
  holdTranslation = new Promise<void>(resolve => { releaseTranslation = resolve; });
};
const release = () => { releaseTranslation?.(); holdTranslation = undefined; };
const model = await startScriptedModel([
  attempt("只在页面翻译前两段", { scope: scope(paragraphs) }),
  attempt("核对不唯一的段落", { scope: scope(["river rose after midnight", "Shared note."]) }),
  attempt("核对缺少的段落", { scope: scope(["river rose after midnight", "Absent paragraph."]) }),
  attempt("核对另一篇文章", { scope: scope(["river rose after midnight"], url + "-old") }),
  attempt("继续翻译整篇", {}),
  attempt("把多语网页整页翻译成中文", {}),
  attempt("继续翻译多语网页剩余段落", {}),
  attempt("核对将要更正的原文", { scope: scope(["The morning observation was provisional."]) }),
  attempt("处理将要重载的段落", { scope: scope(["The afternoon tide turned at dusk."]) }),
  attempt("处理中途停止的段落", { scope: scope(["The evening reading has just arrived."]) }),
  attempt("只保留译文翻译无字母译文段落", { mode: "translated" }),
  ...([["把译文改成紫色宋体大字", { color: "purple", fontFamily: "songti", fontSize: 22 }], ["网页上只留译文", { mode: "translated" }], ["换成一个不存在的颜色", { color: "purplish" }]] as const).map(([match, args]) => ({ match, steps: [{ tool: { name: "page_translation", args: { action: "display", ...args } } }, { text: match + "已处理。" }] })),
  attempt("把右边的章节目录翻译成中文", { scope: scope(chapterList.flatMap(([, title, about]) => [title, about]), new URL("/chapters", url).href) }),
  attempt("只翻译一章", { scope: scope(["0:14 What is a tide table? The uneven edge of a shoreline"], new URL("/chapters", url).href) }),
  attempt("把目录所在网页整页翻译", {}),
  attempt("目录网页只留译文", { mode: "translated" }),
  attempt("按钮换了用途后接着翻译", { mode: "translated" }),
  attempt("操作网页只留译文", { mode: "translated" }),
  attempt("操作网页再接着翻译", { mode: "translated" }),
  attempt("操作网页的按钮变了", { mode: "translated" }),
  attempt("操作网页改成对照", { mode: "bilingual" }),
  attempt("控件网页对照翻译", { mode: "bilingual" }),
  attempt("控件网页只留译文", { mode: "translated" }),
  clickOn("点已译的菜单项", "#menu"),
  clickOn("点已译的长链接", "#comment"),
  clickOn("点看着像删除的折叠标题", "#fold"),
  clickOn("点译文里的链接", "div:has(> #comment) [data-bys-translation] a"),
  { match: "按编号点菜单项", steps: [{ tool: { name: "snapshot", args: {} } }, { tool: { name: "click", args: { get target() { return menuRef; } } } }, { text: "按编号点菜单项已处理。" }] },
  { match: "在已译的链接上按回车", steps: [{ tool: { name: "press_key", args: { key: "Enter" } } }, { text: "在已译的链接上按回车已处理。" }] },
  { match: "给两章加旁注", steps: [{ tool: { name: "page_skim", args: { points: [{ id: "a", quote: chapterList[0][2], note: "开场介绍这部短片会讲些什么内容。" }, { id: "b", quote: "Doing it by hand", note: "手动调整水深数字和换行。" }] } } }, { text: "给两章加旁注已处理。" }] },
  { match: "清掉旁注", steps: [{ tool: { name: "page_skim", args: { clear: true } } }, { text: "清掉旁注已处理。" }] },
  { match: "给章节标题加标注", steps: [{ tool: { name: "mark", args: { target: "ol li:nth-child(1) b", label: "导言" } } }, { tool: { name: "mark", args: { target: "ol li:nth-child(3) b", label: "手动调整水深" } } }, { tool: { name: "mark", args: { target: "ol li:nth-child(2) b", label: "什么是潮汐表，第一次看的人又该怎样读懂它的每一栏" } } }, { text: "给章节标题加标注已处理。" }] },
  { match: "还原网页原文", steps: [{ tool: { name: "page_translation", args: { action: "restore" } } }, { text: "还原网页原文已处理。" }] },
], { delayMs: 100, textFor }, async payload => {
  const lastTool = payload.messages?.filter(m => m.role === "tool").at(-1);
  if (typeof lastTool?.content === "string") lastResult = lastTool.content;
  const item = /\[ref=(\d+)\] menuitem/.exec(lastResult);
  if (item) menuRef = "@" + item[1];
  if (typeof lastTool?.content === "string" && lastTool.content.startsWith("{")) {
    // WHY: 用户动过网页时，工具结果后面会另起几行附上这些操作，只有第一行是数据。
    const result = JSON.parse(lastTool.content.split("\n")[0]!);
    if (typeof result.remaining === "number") remaining = result.remaining;
  }
  if (payload.messages?.some(m => m.role === "system" && typeof m.content === "string" && m.content.startsWith("Translate the supplied webpage text"))) await holdTranslation;
});
const rp = await launchRealPath({ chromeArgs: ["--host-resolver-rules=MAP plain-site.test 127.0.0.1", "--no-proxy-server"] });
let panel = "";
const { checks, check } = createChecks<Json>();
try {
  const work = await rp.attach((await rp.targets()).find(t => t.url === "about:blank")!.targetId);
  await rp.cdp.send("Page.navigate", { url }, work);
  await until(async () => await rp.evaluate(work, 'document.querySelectorAll("p").length === 5'), 15000, "练习页就绪");
  panel = await rp.attach(await rp.openSidePanel());
  await rp.evaluate(panel, `chrome.storage.local.set(${JSON.stringify({ inproc_model_config: { provider: "custom", modelId: "fixture", baseUrl: model.baseUrl }, "inproc_cred:custom": { type: "api_key", key: "local-fixture" } })}).then(() => true)`);
  const ready = 'document.querySelector("#conversation-new")?.disabled === false && document.querySelector("#send-btn")?.disabled === false && !document.querySelector("#status-pill")?.classList.contains("running")';
  await until(async () => await rp.evaluate(panel, ready), 60000, "侧栏就绪");
  await rp.cdp.send("Page.bringToFront", {}, work);
  const send = async (text: string) => {
    await rp.click(panel, "#input"); await rp.typeText(panel, text); await rp.pressEnter(panel);
  };
  const delivered = (text: string) => until(async () => await rp.evaluate(panel, `${ready} && (() => { const user = [...document.querySelectorAll("#messages .msg.user")].at(-1); return user?.innerText.includes(${JSON.stringify(text)}) && [...document.querySelectorAll("#messages .msg.assistant")].some(n => (user.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING) && n.innerText.includes(${JSON.stringify(text + "已处理。")})); })()`), 60000, text);
  const say = async (text: string) => { await send(text); await delivered(text); };
  const state = () => rp.evaluate(work, `[...document.querySelectorAll('article [data-bys-translation="true"]')].map(el => el.parentElement.id || el.parentElement.tagName)`) as Promise<string[]>;
  const firstTwo = (ids: string[]) => ids.join(",") === "first,second";
  await rp.evaluate(work, `window.outsideWrites = []; new MutationObserver(records => {
    for (const r of records) if (r.type === "childList" && Array.from(r.addedNodes).some(n => n.nodeType === 1 && n.hasAttribute("data-bys-translation")) && !r.target.closest("#first,#second")) window.outsideWrites.push(r.target.nodeName);
  }).observe(document.querySelector("article"), { childList: true, subtree: true }); true`);
  await say("只在页面翻译前两段");
  const first = await state();
  const outside = await rp.evaluate(work, "window.outsideWrites");
  check("只写入两段，段落以外未出现译文或翻译占位", firstTwo(first) && Array.isArray(outside) && outside.length === 0, { first, outside });
  check("两段都有译文，内联链接仍可核对", await rp.evaluate(work, `[...document.querySelectorAll('#first [data-bys-translation=true],#second [data-bys-translation=true]')].filter(n=>n.textContent.includes("中文译文")).length === 2 && !!document.querySelector('#second [data-bys-translation=true] a[href$="/data"]')`) === true, first);
  for (const text of ["核对不唯一的段落", "核对缺少的段落", "核对另一篇文章"]) {
    await say(text);
    const after = await state();
    const outside = await rp.evaluate(work, "window.outsideWrites");
    check(text + "时不扩大翻译范围", firstTwo(after) && Array.isArray(outside) && outside.length === 0, { after, outside });
  }
  await say("继续翻译整篇");
  const all = await state();
  check("整页操作可以接着翻译剩余四段", all.length === 6 && all.includes("third"), all);
  const looks = (selector: string) => rp.evaluate(work, `[...document.querySelectorAll(${JSON.stringify(selector)})].map(el => { const s = getComputedStyle(el); return [s.color, s.fontFamily.includes("Songti SC"), s.fontSize].join(); })`) as Promise<string[]>;
  const purple = (seen: string[], count: number) => seen.length === count && seen.every(look => look === "rgb(128, 0, 128),true,22px");
  await say("把译文改成紫色宋体大字");
  const styled = await looks('[data-bys-translation=true],[data-bys-translation=true] a');
  check("译文和译文里的链接一起换成紫色宋体大字", purple(styled, 7), styled);
  await say("换成一个不存在的颜色");
  await say("网页上只留译文");
  const only = await looks("#first,#second,#second a,#third");
  check("只看译文时样式照旧，不认识的颜色不会改动网页", purple(only, 4), only);
  await say("还原网页原文");
  const restored = await rp.evaluate(work, "document.querySelector('article').outerHTML");
  check("还原了全部原文、链接和段落结构", restored === page, restored);

  await rp.evaluate(work, 'document.querySelector("#first").textContent = "The morning observation was provisional."');
  hold();
  await send("核对将要更正的原文");
  await until(async () => await rp.evaluate(work, `!!document.querySelector('#first [data-bys-translation="pending"]')`), 15000, "正在处理第一段");
  await rp.evaluate(work, 'document.querySelector("#first").textContent = "A corrected morning observation."');
  release();
  await delivered("核对将要更正的原文");
  const changed = await rp.evaluate(work, `document.querySelector('#first').textContent === "A corrected morning observation." && !document.querySelector('[data-bys-translation]')`);
  check("页面改写原文后拒绝迟到的译文", changed === true, changed);

  await rp.evaluate(work, 'document.querySelector("#third").textContent = "The afternoon tide turned at dusk."; window.reloadDocOld = true');
  hold();
  await send("处理将要重载的段落");
  await until(async () => await rp.evaluate(work, `!!document.querySelector('#third [data-bys-translation="pending"]')`), 15000, "正在处理将重载的第三段");
  await rp.cdp.send("Page.navigate", { url }, work);
  await until(async () => await rp.evaluate(work, `!window.reloadDocOld && document.readyState === "complete" && document.querySelectorAll("p").length === 5`), 15000, "重载后的练习页就绪");
  release();
  await delivered("处理将要重载的段落");
  const reloadedClean = await rp.evaluate(work, `document.querySelector('article').outerHTML === ${JSON.stringify(page)} && !document.querySelector('[data-bys-translation]')`);
  check("同网址页面重载后拒绝迟到的译文", reloadedClean === true, reloadedClean);

  await rp.evaluate(work, 'document.querySelector("#second").textContent = "The evening reading has just arrived."');
  hold();
  await send("处理中途停止的段落");
  await until(async () => await rp.evaluate(work, `!!document.querySelector('#second [data-bys-translation="pending"]')`), 15000, "正在处理第二段");
  await rp.click(panel, "#send-btn");
  release();
  await until(async () => await rp.evaluate(panel, `${ready} && !document.querySelector("#send-btn").classList.contains("stopping")`), 15000, "已停止");
  await until(async () => await rp.evaluate(work, `!document.querySelector('[data-bys-translation="pending"]')`), 10000, "已清除占位");
  const stopped = await rp.evaluate(work, `document.querySelector('#second').textContent === "The evening reading has just arrived." && !document.querySelector('[data-bys-translation]')`);
  check("用户停止后保留原文并清理占位", stopped === true, stopped);

  await rp.cdp.send("Page.navigate", { url: new URL("/multilingual", url).href }, work);
  await until(async () => await rp.evaluate(work, "document.querySelectorAll('article p').length === 8"), 15000, "多语网页就绪");
  const translations = () => rp.evaluate(work, `[...document.querySelectorAll('article p')].map(p => p.querySelector('[data-bys-translation=true]')?.textContent ?? null)`) as Promise<Array<string | null>>;
  await say("把多语网页整页翻译成中文");
  const partial = await translations();
  const expected = [firstAnswers[0], firstAnswers[1], originals[2], null, originals[2], null, originals[6], originals[7]];
  check("法语和西语保留原文，俄语重试成功，剩余两段", remaining === 2 && JSON.stringify(partial) === JSON.stringify(expected), { remaining: remaining ?? null, partial });
  continuing = true;
  await say("继续翻译多语网页剩余段落");
  const completed = await translations();
  check("继续后只补齐原先漏译的两段，剩余零段", Number(remaining) === 0 && JSON.stringify(completed) === JSON.stringify(expected.map(t => t ?? originals[2])) && new Set(continuedSources).size === 2 && continuedSources.every(t => t === originals[3] || t === originals[5]), { remaining: remaining ?? null, completed, continuedSources });
  await say("还原网页原文");
  await until(async () => await rp.evaluate(work, "document.querySelector('article').outerHTML") === multilingual, 15000, "还原多语原文");

  await rp.cdp.send("Page.navigate", { url: new URL("/letterless", url).href }, work);
  await until(async () => await rp.evaluate(work, "document.querySelectorAll('article p').length === 2"), 15000, "纯译文练习页就绪");
  await send("只保留译文翻译无字母译文段落");
  const settled = await until(async () => await rp.evaluate(panel, `${ready} && [...document.querySelectorAll("#messages .msg.assistant")].some(n => n.innerText.includes("只保留译文翻译无字母译文段落已处理。"))`), 10000, "纯译文模式无字母译文不进入死循环").then(() => true, () => false);
  const dashText = await rp.evaluate(work, "document.querySelector('#dash')?.textContent ?? null");
  check("纯译文模式译出无字母符号时正常结束并保留译文", settled && dashText === "—" && dashCalls === 1, { settled, dashText, dashCalls });
  if (settled) {
    await send("还原网页原文");
    await until(async () => await rp.evaluate(work, "document.querySelector('article').outerHTML") === letterless, 15000, "还原无字母译文原文");
    await delivered("还原网页原文");
  }

  await rp.cdp.send("Emulation.setDeviceMetricsOverride", { width: 1040, height: 800, deviceScaleFactor: 1, mobile: false }, work);
  await rp.cdp.send("Page.navigate", { url: new URL("/chapters", url).href }, work);
  await until(async () => await rp.evaluate(work, "document.querySelectorAll('#chapters ol button').length === 4"), 15000, "章节目录就绪");
  const placed = () => rp.evaluate(work, `(() => {
    const video = document.querySelector("video").getBoundingClientRect();
    return [...document.querySelectorAll('[data-bys-translation="true"]')].map(el => {
      const r = el.getBoundingClientRect(), box = el.closest("button,li,#tight,h2")?.getBoundingClientRect(), em = parseFloat(getComputedStyle(el).fontSize);
      return { text: el.textContent, chapter: el.closest("[data-t]")?.dataset.t ?? null, owner: el.closest("[id]")?.id ?? null, ems: Math.round(r.width / em * 10) / 10, inBox: !!box && r.left >= box.left - 1 && r.right <= box.right + 1, onVideo: r.left < video.right && r.bottom > video.top && r.top < video.bottom };
    });
  })()`) as Promise<Array<{ text: string; chapter: string | null; owner: string | null; ems: number; inBox: boolean; onVideo: boolean }>>;
  const readable = (at: { ems: number; inBox: boolean; onVideo: boolean }) => at.ems >= 6 && at.inBox && !at.onVideo;
  const clean = async () => await rp.evaluate(work, "document.querySelector('#chapters').outerHTML") === chapters;
  await say("把右边的章节目录翻译成中文");
  const listed = await placed();
  check("可点击目录的标题和简介都在各自章节里译出，不成窄条、不压视频", listed.length === 8 && listed.every(readable) && chapterList.every(([at, title, about]) => listed.filter(x => x.chapter === String(at)).map(x => x.text).join("|") === `中文译文：${title}|中文译文：${about}`), listed);
  const times = await rp.evaluate(work, "[...document.querySelectorAll('ol time')].map(t => t.textContent).join()");
  await rp.evaluate(work, "document.querySelector('ol li:nth-child(3)').scrollIntoView({ block: 'center' }); true");
  await rp.click(work, "ol li:nth-child(3) button");
  await rp.evaluate(work, "document.querySelector('ol li:nth-child(2)').scrollIntoView({ block: 'center' }); true");
  await rp.click(work, 'ol li:nth-child(2) b');
  const jumps = await rp.evaluate(work, "window.jumps.join()");
  check("时间戳不变，点章节仍会跳转", times === chapterList.map(([at]) => clock(at)).join() && jumps === "82,14", { times, jumps });
  await say("还原网页原文");
  check("清除后目录和原来一模一样", await clean(), null);
  await say("只翻译一章");
  const one = await placed();
  check("摘录连着时间、标题和简介时，只翻译那一章", one.length === 2 && one.every(x => x.chapter === "14" && readable(x)), one);
  await say("还原网页原文");
  await say("把目录所在网页整页翻译");
  const whole = await placed();
  const receipt = JSON.parse(lastResult.split("\n")[0]!) as { controls?: number; unsupported?: number };
  const buttonsKept = await rp.evaluate(work, "['pay', 'remove', 'wipe', 'captions'].map(id => document.getElementById(id).textContent).join('|')");
  check("整页翻译带上目录、折叠问题和横排条目，每处都读得清", whole.filter(x => x.chapter).length === 8 && whole.find(x => x.text.includes("How are the soundings"))?.owner === "faq" && !!whole.find(x => x.owner === "row") && whole.every(x => x.ems >= 6 && !x.onVideo), whole);
  check("付款和操作按钮保持原文，留下的按钮与放不下的段落都如实报数", buttonsKept === KEPT && receipt.controls === 4 && receipt.unsupported === 1 && !whole.some(x => x.owner === "tight"), { buttonsKept, receipt });
  await say("还原网页原文");
  check("整页还原后目录和原来一模一样", await clean(), null);
  await say("目录网页只留译文");
  const only2 = await rp.evaluate(work, "({ kept: ['pay', 'remove', 'wipe', 'captions'].map(id => document.getElementById(id).textContent).join('|'), order: document.querySelector('#order').textContent, title: document.querySelector('ol b').textContent })") as { kept: string; order: string; title: string };
  check("只留译文时，付款和删除按钮的字不变，正文按钮照常译出", only2.kept === KEPT && only2.order.startsWith("中文译文：") && only2.title === "中文译文：Intro", only2);
  await rp.evaluate(work, "document.querySelector('#order').textContent = 'Submit your harbour application right now'; true");
  await say("按钮换了用途后接着翻译");
  const reused = await rp.evaluate(work, "document.querySelector('#order').textContent + '|' + document.querySelector('ol b').textContent");
  check("网页把正文按钮改成提交按钮后，它不再被翻译，其余译文还在", reused === "Submit your harbour application right now|中文译文：Intro", reused);
  await say("还原网页原文");
  await rp.evaluate(work, "document.querySelector('#order').textContent = 'Order of the soundings explained step by step'; true");

  await say("给两章加旁注");
  const noteBoxes = await rp.evaluate(work, `[...document.querySelectorAll('[data-sideagent-skim="note"]')].map(el => { const r = el.getBoundingClientRect(); return { chapter: el.closest("[data-t]")?.dataset.t ?? null, width: Math.round(r.width) }; })`) as Array<{ chapter: string | null; width: number }>;
  check("旁注不掉进时间戳那一列", noteBoxes.length === 2 && noteBoxes.every(n => n.width >= 200) && noteBoxes.map(n => n.chapter).join() === "0,82", noteBoxes);
  check("没有放在页边时，不说成页边旁注", /below/.test(lastResult) && !/each with its margin note/.test(lastResult), lastResult.slice(0, 400));
  await say("清掉旁注");
  check("清掉旁注后目录复原", await clean(), null);

  await say("给章节标题加标注");
  const { root } = await rp.cdp.send("DOM.getDocument", { depth: -1, pierce: true }, work) as { root: DomNode };
  const labels: DomNode[] = [];
  walk(root, node => { if (node.attributes?.some(a => a.includes("mark-label"))) labels.push(node); return false; });
  const labelBoxes: Array<{ left: number; top: number; right: number; bottom: number }> = [];
  for (const { backendNodeId } of labels) {
    const { model: box } = await rp.cdp.send("DOM.getBoxModel", { backendNodeId }, work) as { model: { border: number[] } };
    labelBoxes.push({ left: box.border[0]!, top: box.border[1]! + LABEL_LEADING, right: box.border[4]!, bottom: box.border[5]! - LABEL_LEADING });
  }
  const spots = await rp.evaluate(work, `(boxes => { const hit = (a, b) => a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1; const texts = [...document.querySelectorAll("ol time, ol b, ol span")].flatMap(el => [...el.childNodes].filter(n => n.nodeType === 3).flatMap(n => { const r = document.createRange(); r.selectNodeContents(n); return [...r.getClientRects()]; })); return boxes.map(b => ({ ...b, onVideo: hit(b, document.querySelector("video").getBoundingClientRect()), onText: texts.some(t => hit(b, t)) })); })(${JSON.stringify(labelBoxes)})`) as Array<{ onVideo: boolean; onText: boolean }>;
  check("章节标注贴着自己的标题，不落到视频上，也不压住文字", spots.length === 3 && spots.slice(0, 2).every(s => !s.onVideo && !s.onText), spots);
  check("标签放不下、只能压住视频时如实告诉助手，播放器盖着透明层也一样", !spots[2]!.onVideo || /picture or video/.test(lastResult), { spot: spots[2], lastResult });

  await rp.cdp.send("Page.navigate", { url: new URL("/actions", url).href }, work);
  await until(async () => await rp.evaluate(work, "!!document.querySelector('#erase a')"), 15000, "操作网页就绪");
  const wording = (ids: string[]) => rp.evaluate(work, `${JSON.stringify(ids)}.map(id => document.getElementById(id).textContent).join("|")`) as Promise<string>;
  const acting = ["letters", "drop", "short"];
  await say("操作网页只留译文");
  const actingText = await wording(acting);
  check("拆成一个个字母的按钮保持原文", actingText === ACTIONS_KEPT, actingText);
  const reading = await wording(["grow", "fold", "act", "buy", "story", "card", "jump", "erase", "sentence", "menu", "comment"]);
  check("折叠标题、链接、卡片、句子和菜单项照常译出", reading === "删除旧记录的办法|删除旧记录的办法|中文译文：D中文译文：elete this harbour|中文译文：Buy now|中文译文：Delete key worn out after ten years at sea|中文译文：Pay gap中文译文：What harbour crews earn.|中文译文：Delete a record|中文译文：Learn how to 中文译文：delete records.|中文译文：You can create, 中文译文：delete中文译文：, and list the records.|Trash icon中文译文：Delete中文译文：this comment|Bin中文译文：Delete this comment", reading);
  await say("操作网页再接着翻译");
  check("译文看着像删除按钮时，仍按原文判断，译文还在", await wording(["grow"]) === "删除旧记录的办法", await wording(["grow"]));
  await rp.evaluate(work, "document.querySelector('#grow').insertAdjacentHTML('afterbegin', '<u>D</u>elete: '); true");
  await say("操作网页的按钮变了");
  const grown = await wording(["grow"]);
  check("已译按钮被网页改成删除按钮后，换回原文", grown === "Delete: How are old records cleared out here?", grown);

  const clicked = () => rp.evaluate(work, "window.done.join()") as Promise<string>;
  const card = `[...document.querySelectorAll('.send-confirm[data-state="open"]')].at(-1)`;
  const answerFor = async (text: string, agree: boolean) => {
    await rp.evaluate(work, "window.done.length = 0; true");
    await send(text);
    let over = false;
    const finished = delivered(text).finally(() => { over = true; });
    finished.catch(() => {});
    let asked = "";
    while (!over && !(asked = await rp.evaluate(panel, `${card}?.innerText ?? ""`) as string)) await sleep(100);
    const early = await clicked();
    if (asked) {
      const button = agree ? "yes" : "no", id = await rp.evaluate(panel, `${card}.dataset.sendConfirm`);
      if (agree) await until(() => rp.evaluate(panel, `!!document.querySelector('[data-send-confirm="${id}"] .send-confirm-yes[data-armed]')`), 10000, "确认按钮可点");
      await rp.click(panel, `[data-send-confirm="${id}"] .send-confirm-${button}`);
    }
    await finished;
    return { asked, early, done: await clicked() };
  };
  const declined = (hit: { asked: string; early: string; done: string }) => hit.asked.includes("Delete") && !hit.early && !hit.done;
  const quiet = async (name: string) => { const hit = await answerFor("点看着像删除的折叠标题", false); check(name, !hit.asked && hit.done === "fold", hit); };
  const keyed = async (name: string) => {
    await rp.evaluate(work, "window.done.length = 0; document.querySelector('#focus').focus(); true");
    await say("在已译的链接上按回车");
    check(name, await clicked() === "" && lastResult.includes("「Delete」"), { done: await clicked(), lastResult });
  };
  for (const [mode, pick] of [["只留译文", 0], ["对照", 1]] as const) {
    if (pick) await say("操作网页改成对照");
    const menu = await answerFor("点已译的菜单项", false);
    check(mode + "时点已译的删除菜单项，先弹确认，拒绝后没有点下去", declined(menu), menu);
    const byRef = await answerFor("按编号点菜单项", false);
    check(mode + "时按编号点同一项，也先弹确认", declined(byRef) && !!menuRef, { ...byRef, menuRef, lastResult: lastResult.slice(0, 300) });
    const link = await answerFor(pick ? "点译文里的链接" : "点已译的长链接", false);
    check(mode + "时点已译的删除链接，先弹确认，拒绝后没有点下去", declined(link), link);
    await keyed(mode + "时在已译的删除链接上按回车，仍被拦下");
    await rp.evaluate(work, "document.querySelector('#menu').replaceWith(document.querySelector('#menu').cloneNode(true)); true");
    const copied = await answerFor("点已译的菜单项", false);
    check(mode + "时网页把已译的删除菜单项换成复制品，点了照样先弹确认", declined(copied), copied);
    await quiet(mode + "时译文看着像删除、原文不是的标题，点了不问");
  }
  const agreed = await answerFor("点已译的菜单项", true);
  check("同意后才真的点到菜单项", !!agreed.asked && !agreed.early && agreed.done === "menu", agreed);
  await say("还原网页原文");

  const worlds = new Set<number>();
  rp.cdp.onEvent("Runtime.executionContextCreated", (m: { sessionId?: string; params: { context: { id: number; origin: string; auxData?: { type?: string } } } }) => {
    if (m.sessionId === work && m.params.context.auxData?.type === "isolated" && m.params.context.origin.startsWith("chrome-extension://")) worlds.add(m.params.context.id);
  });
  rp.cdp.onEvent("Runtime.executionContextsCleared", (m: { sessionId?: string }) => { if (m.sessionId === work) worlds.clear(); });
  await rp.cdp.send("Runtime.enable", {}, work);
  const inExtension = async (expression: string) => {
    for (const contextId of worlds) {
      const read = await rp.cdp.send("Runtime.evaluate", { expression: `globalThis.__bysTranslation && (${expression})`, contextId, returnByValue: true }, work).catch(() => null) as { result?: { value?: Json }; exceptionDetails?: Json } | null;
      if (read?.exceptionDetails) return JSON.stringify(read.exceptionDetails);
      if (read?.result?.value) return read.result.value;
    }
    return null;
  };
  // WHY: 数学字母在屏幕上是另一套字形，字还是那个字。
  const reading2 = `const plain = text => (text ?? "").normalize("NFKC").replace(/\\s+/g, " ").trim(); const all = [...document.querySelectorAll("main > div *")];`;
  for (const [name, command] of [["对照", "控件网页对照翻译"], ["只留译文", "控件网页只留译文"]] as const) {
    await rp.cdp.send("Page.navigate", { url: new URL("/controls", url).href }, work);
    await until(async () => await rp.evaluate(work, "document.readyState === 'complete' && !!document.querySelector('#v0') && !document.querySelector('[data-bys-translation]')"), 15000, "控件网页就绪");
    const before = await rp.evaluate(work, `(() => { ${reading2} return all.map(el => plain(el.innerText || el.textContent)); })()`) as string[];
    await say(command);
    // WHY: 助手自己的浮动标签会在这段时间淡出并改自己的属性，那不是网页被碰到；网页自己的节点仍一处都不能变。
    await rp.evaluate(work, "window.seen = 0; new MutationObserver(r => { const own = n => n.nodeType === 1 && n.hasAttribute('data-sideagent-overlay'); window.seen += r.filter(m => !own(m.target) && !(m.type === 'childList' && [...m.addedNodes, ...m.removedNodes].every(own))).length; }).observe(document, { subtree: true, childList: true, characterData: true, attributes: true }); document.addEventListener('selectionchange', () => window.seen++); true");
    const read = await inExtension(`(() => { ${reading2} const before = ${JSON.stringify(before)}; const mine = all.filter(el => !el.closest("[data-bys-translation]")); const wrong = []; let ours = 0; mine.forEach((el, i) => { const words = globalThis.__bysTranslation.wordsOf(el); if (words) ours++; const text = typeof words === "string" ? words : (words ?? el).innerText || (words ?? el).textContent; if (plain(text) !== before[i] || words?.others?.length) wrong.push([el.closest("main > div").id, el.tagName, before[i], plain(text), words?.others ?? []]); }); return { ours, count: mine.length, expected: before.length, wrong }; })()`) as { ours: number; count: number; expected: number; wrong: Json[] } | null;
    await sleep(200);
    const touched = await rp.evaluate(work, "window.seen");
    check(name + "时，各式控件译后读到的原文和译前浏览器显示的一字不差，读的时候网页毫无察觉", !!read && read.ours > 80 && read.count === read.expected && read.wrong.length === 0 && touched === 0, { read, touched });
  }
  await say("还原网页原文");
} catch (error) {
  check("流程完成", false, String(error));
  if (panel) {
    await rp.screenshot(panel, join(out, "failure.png")).catch(() => {});
    console.log("失败时侧栏", JSON.stringify(await rp.evaluate(panel, '({ text: document.body.innerText.slice(-900), input: document.querySelector("#input")?.value, stopping: document.querySelector("#send-btn")?.classList.contains("stopping"), running: document.querySelector("#status-pill")?.className })').catch(String)));
    console.log("模型请求", JSON.stringify(model.requests.slice(-8)));
  }
} finally {
  release();
  await writeFile(join(out, "result.json"), JSON.stringify({ checks, passed: checks.length > 0 && checks.every(c => c.pass) }, null, 2));
  await rp.close(); await rp.remove(); await model.close(); await new Promise<void>(resolve => server.close(() => resolve()));
}
if (checks.some(c => !c.pass)) process.exitCode = 1;
console.log(out);
