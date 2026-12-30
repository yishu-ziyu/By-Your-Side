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

const TABLES = `表格如下。

| 机制 | 价值 | 代价 | 验证 |
| --- | --- | --- | --- |
| Compaction with reasons | 保存决策依据与被拒绝的方案 | 摘要可能丢失上下文中的细节 | 比较恢复后重复决策的次数 |
| Acknowledgement receipt | 确认消息已经送达并被处理 | 增加一次往返和等待的时间 | 统计未确认消息的重发次数 |

| 项目 | 状态 | 数量 | 结果 |
| --- | --- | --- | --- |
| 编辑 | 完成 | 3 | 通过 |
| 校对 | 进行 | 5 | 待定 |

| 状态 | 负责 | 说明 | 校验值 |
| --- | --- | --- | --- |
| 已完成 | 米娅 | 这一列的说明比较长，窄栏里要折成几行才放得下 | ${"9f86d081884c7d65".repeat(4)} |

表格结束。`;

const MIXED_TABLES = `混合表格如下。

<card title="合计">
<stat id="months" label="月数" value="=7*2" />
</card>

| 项目 | 状态 | 数量 | 结果 |
| --- | --- | --- | --- |
| 编辑 | 完成 | {=months} | 通过 |

| 机制 | 价值 | 来源 | 验证 |
| --- | --- | --- | --- |
| Compaction<br>Acknowledgement | 保存决策依据与被拒绝的方案 | Acknowledgement https://example.com/a/very/long/path | Acknowledgement receipt {=months} |

| 指标 | 季度收入 | 同比增长 | 完成情况 | 负责人员 | 更新状态 |
| --- | --- | --- | --- | --- | --- |
| 甲 | 已达标 | 百分之五 | 进行中 | 米娅 | 已更新 |

| 权限 | 说明 |
| --- | --- |
| Read/Write/Execute/Administration | Authentication,Authorization,Accounting |

混合结束。`;

const CARD_TABLE = `卡片表格如下。

<card title="对比">
<stat id="ack" label="Acknowledgement receipt" value="=7*2" note="确认消息已经送达" />
<table cols="机制|价值|代价|验证"><tr cells="Compaction with reasons|保存决策依据与被拒绝的方案|摘要可能丢失上下文中的细节|比较恢复后重复决策的次数" /><tr cells="Acknowledgement receipt|确认消息已经送达并被处理|增加一次往返和等待的时间|统计未确认消息的重发次数" /></table>
<table cols="项目|状态|结果"><tr cells="编辑|完成|通过" /></table>
</card>

卡片结束。`;

const COUNTS = `计数表格如下。

| 检查项 | 改前 | 改后 | 说明 |
| --- | --- | --- | --- |
| 截图时页面保持原样 | 0/20 | 20/20 | 连续截图二十次，画面没有缩到左上角 |
| 前台标签页不受影响 | 3/10 | 10/10 | 切换标签后继续操作，页面没有空白 |

计数结束。`;

const WIDE_COLUMNS = [..."甲乙丙丁戊己庚辛壬癸子丑寅卯"];
const WIDE_TABLE = [WIDE_COLUMNS, WIDE_COLUMNS.map(() => "---"), ...[1, 2, 3, 4, 5].map(n => WIDE_COLUMNS.map(() => String(n)))].map(cells => "| " + cells.join(" | ") + " |").join("\n");
const WIDE_ANSWER = "宽表如下。\n\n" + WIDE_TABLE + "\n\n" + "表格后面的正文还在继续写。".repeat(8) + "宽表结束。";

const model = await startScriptedModel([{ match: "慢慢列宽表", steps: [{ text: WIDE_ANSWER, chunkDelayMs: 150 }] }, { match: "列计数表格", steps: [{ text: COUNTS, chunkDelayMs: 120 }] }, { match: "列卡片表格", steps: [{ text: CARD_TABLE }] }, { match: "列混合表格", steps: [{ text: MIXED_TABLES }] }, { match: "列四列表格", steps: [{ text: TABLES }] }, { match: "写公式", steps: [{ text: MATH }] }, { match: "网页片段", steps: [{ text: HTML }] }]);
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

  await until(async () => await rp.evaluate(panel, ready) || undefined, 30_000, "上一轮结束");
  await rp.click(panel, "#input"); await rp.typeText(panel, "列四列表格"); await rp.pressEnter(panel);
  const ANSWER = '[...document.querySelectorAll("#messages .msg.assistant")].findLast(m => m.innerText.includes("表格结束"))';
  await until(async () => await rp.evaluate(panel, `!!${ANSWER}`) || undefined, 30_000, "四列表格显示");
  await until(async () => await rp.evaluate(panel, ready) || undefined, 30_000, "表格回答结束");
  await sleep(1000);
  type Table = { client: number; scroll: number; height: number; columns: number[]; rows: number[]; split: string[] };
  const tablesAt = async (width: number, answer = ANSWER, name = "tables") => {
    await rp.cdp.send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 2, mobile: false }, panel);
    await sleep(300);
    await rp.evaluate(panel, `[...${answer}.querySelectorAll("table")].find(t => !t.closest(".gen-card")).scrollIntoView({ block: "start" })`);
    await sleep(200);
    await rp.screenshot(panel, join(out, `${name}-${width}.png`));

    return await rp.evaluate(panel, `(() => {
      const lines = (cell) => { const r = document.createRange(); r.selectNodeContents(cell); return new Set([...r.getClientRects()].map(b => Math.round(b.top))).size; };
      const split = (table) => { const hit = []; const walk = document.createTreeWalker(table, NodeFilter.SHOW_TEXT);
        while (walk.nextNode()) for (const m of walk.currentNode.data.matchAll(/(?<![A-Za-z0-9])[A-Za-z]{2,}(?![A-Za-z0-9])/g)) { const r = document.createRange(); r.setStart(walk.currentNode, m.index); r.setEnd(walk.currentNode, m.index + m[0].length); if (new Set([...r.getClientRects()].map(b => Math.round(b.top))).size > 1) hit.push(m[0]); }
        return hit; };
      return {
        page: document.documentElement.scrollWidth <= innerWidth && document.querySelector("#messages").scrollWidth <= document.querySelector("#messages").clientWidth,
        tables: [...${answer}.querySelectorAll("table")].filter(t => !t.closest(".gen-card")).map(t => ({ client: t.clientWidth, scroll: t.scrollWidth, height: Math.round(t.getBoundingClientRect().height),
          columns: [...t.querySelectorAll("tbody tr:first-child td")].map(c => Math.round(c.getBoundingClientRect().width)), rows: [...t.querySelectorAll("tbody tr:first-child td")].map(lines), split: split(t) })),
      };
    })()`) as { page: boolean; tables: Table[] };
  };
  const wide = await tablesAt(420);
  check("宽栏四列表格不用横向滚动，单词不拆开", wide.page && wide.tables[0]!.scroll <= wide.tables[0]!.client && wide.tables[0]!.split.length === 0, wide);
  const narrow = await tablesAt(250);
  const [long, short, mixed] = narrow.tables as [Table, Table, Table];
  check("窄栏四列表格不拆开英文单词，中文每行至少五个字", long.split.length === 0 && long.rows.slice(1).every(rows => rows <= 3), long);
  check("窄栏表格在自己里面横向滚动，侧栏不被撑宽", narrow.page && long.scroll > long.client, narrow);
  check("窄栏短表照旧一眼看全", short.scroll <= short.client && short.rows.every(rows => rows === 1), short);
  check("长短混排时短格不竖排，长串不把表撑开", mixed.rows[0] === 1 && mixed.rows[1] === 1 && mixed.scroll <= mixed.client * 2, mixed);

  const at = `${ANSWER}.querySelector("table")`;
  const left = async () => Number(await rp.evaluate(panel, `Math.round(${at}.scrollLeft)`));
  const lastShown = `(() => { const t = ${at}.getBoundingClientRect(); const c = ${at}.querySelector("tbody td:last-child").getBoundingClientRect(); return c.left >= t.left - 1 && c.right <= t.right + 1; })()`;
  const bar = await rp.evaluate(panel, `${at}.offsetHeight - ${at}.clientHeight`);
  check("能横向滚动的表格用常显的细滚动条", bar === 5, bar);
  const point = await rp.evaluate(panel, `(() => { const r = ${at}.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + 60 }; })()`) as { x: number; y: number };
  await rp.cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", ...point, deltaX: 600, deltaY: 0 }, panel);
  await sleep(500);
  const swiped = { left: await left(), last: await rp.evaluate(panel, lastShown) };
  await rp.screenshot(panel, join(out, "tables-250-end.png"));
  check("触控板横滑能看到最后一列", swiped.left > 0 && swiped.last === true, swiped);
  const messagesTop = async () => Number(await rp.evaluate(panel, 'document.querySelector("#messages").scrollTop'));
  const topBefore = await messagesTop();
  await rp.cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", ...point, deltaX: 0, deltaY: -120 }, panel);
  await sleep(500);
  check("指针停在表格上时，上下滑仍然滚动对话", await messagesTop() < topBefore, { topBefore, topAfter: await messagesTop() });

  await rp.evaluate(panel, `${at}.scrollLeft = 0; document.querySelector("#input").focus(); true`);
  const press = async (key: string, code: number, modifiers = 0) => {
    await rp.cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key, code: key, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code, modifiers }, panel);
    await rp.cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key, code: key, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code, modifiers }, panel);
    await sleep(120);
  };
  const onTable = `document.activeElement === ${at}`;
  for (let i = 0; i < 15 && !await rp.evaluate(panel, onTable); i++) await press("Tab", 9, 8);
  const focus = await rp.evaluate(panel, `({ onTable: ${onTable}, outline: getComputedStyle(${at}).outlineStyle, tag: document.activeElement?.tagName })`) as { onTable: boolean; outline: string; tag: string };
  await rp.screenshot(panel, join(out, "tables-250-focus.png"));
  for (let i = 0; i < 12; i++) await press("ArrowRight", 39);
  await sleep(400);
  const keyed = { ...focus, left: await left(), last: await rp.evaluate(panel, lastShown) };
  check("按 Tab 能选中表格并看见焦点，方向键能走到最后一列", keyed.onTable && keyed.outline !== "none" && keyed.left > 0 && keyed.last === true, keyed);

  await rp.click(panel, "#input"); await rp.typeText(panel, "列混合表格"); await rp.pressEnter(panel);
  const MIXED = '[...document.querySelectorAll("#messages .msg.assistant")].findLast(m => m.innerText.includes("混合结束"))';
  await until(async () => await rp.evaluate(panel, `!!${MIXED}`) || undefined, 30_000, "混合表格显示");
  await until(async () => await rp.evaluate(panel, ready) || undefined, 30_000, "混合表格回答结束");
  await sleep(1000);
  const mixedNarrow = await tablesAt(250, MIXED, "mixed");
  const mixedWide = await tablesAt(420, MIXED, "mixed");
  const [withValue, withBreaks] = mixedNarrow.tables as [Table, Table];
  check("短表里带自动算出的数值时，窄栏仍一眼看全", withValue.scroll <= withValue.client && withValue.rows.every(rows => rows === 1), withValue);
  const [, , manyShort, joined] = mixedNarrow.tables as [Table, Table, Table, Table];
  check("六列短词表窄栏每格最多两行，不挤成一字一行", manyShort.rows.every(rows => rows <= 2) && mixedNarrow.page, manyShort);
  check("斜杠和逗号连写的英文只在符号后断开", joined.split.length === 0 && mixedWide.tables[3]!.split.length === 0, { narrow: joined, wide: mixedWide.tables[3]! });
  check("格子里有换行、网址或数值时，普通单词不拆开", withBreaks.split.length === 0 && mixedWide.tables[1]!.split.length === 0 && mixedNarrow.page, { narrow: withBreaks, wide: mixedWide.tables[1]! });

  await rp.click(panel, "#input"); await rp.typeText(panel, "列卡片表格"); await rp.pressEnter(panel);
  const CARDED = '[...document.querySelectorAll("#messages .msg.assistant")].findLast(m => m.innerText.includes("卡片结束"))';
  await until(async () => await rp.evaluate(panel, `!!${CARDED}`) || undefined, 30_000, "卡片表格显示");
  await until(async () => await rp.evaluate(panel, ready) || undefined, 30_000, "卡片回答结束");
  await sleep(1000);
  const cardAt = async (width: number, selector: string, name: string) => {
    await rp.cdp.send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 2, mobile: false }, panel);
    await rp.evaluate(panel, `${CARDED}.querySelector("${selector}").scrollIntoView({ block: "center" })`);
    await sleep(400);
    await rp.screenshot(panel, join(out, `${name}-${width}.png`));

    return await rp.evaluate(panel, `[...${CARDED}.querySelectorAll("${selector}")].map(t => {
      let box = t; while (box.parentElement && !box.matches(".gen-card") && box.scrollWidth <= box.clientWidth) box = box.parentElement;
      const split = []; const walk = document.createTreeWalker(t, NodeFilter.SHOW_TEXT);
      while (walk.nextNode()) for (const m of walk.currentNode.data.matchAll(/(?<![A-Za-z0-9])[A-Za-z]{2,}(?![A-Za-z0-9])/g)) { const r = document.createRange(); r.setStart(walk.currentNode, m.index); r.setEnd(walk.currentNode, m.index + m[0].length); if (new Set([...r.getClientRects()].map(b => Math.round(b.top))).size > 1) split.push(m[0]); }
      const card = t.closest(".gen-card");
      return { split, scrolls: !box.matches(".gen-card") && getComputedStyle(box).overflowX === "auto", table: Math.round(t.getBoundingClientRect().width), room: Math.round(t.closest(".gc-body, .gc-evidence").clientWidth) - 28, card: card.getBoundingClientRect().right <= innerWidth && document.documentElement.scrollWidth <= innerWidth };
    })`) as { split: string[]; scrolls: boolean; table: number; room: number; card: boolean }[];
  };
  const cardNarrow = await cardAt(250, ".gc-table", "card");
  const cardWide = await cardAt(420, ".gc-table", "card");
  check("卡片里的四列表格窄栏不拆单词，在卡片内横向滚动", cardNarrow[0]!.split.length === 0 && cardNarrow[0]!.scrolls && cardNarrow[0]!.card, cardNarrow);
  check("卡片表格宽栏不拆单词也不用滚动，短表仍铺满卡片", cardWide[0]!.split.length === 0 && !cardWide[0]!.scrolls && [...cardNarrow, ...cardWide].filter((_, i) => i % 2 === 1).every(t => !t.scrolls && Math.abs(t.table - t.room) <= 1), cardWide);
  await rp.cdp.send("Emulation.setDeviceMetricsOverride", { width: 250, height: 900, deviceScaleFactor: 2, mobile: false }, panel);
  await rp.evaluate(panel, `${CARDED}.querySelector('.gc-face[data-face="evidence"]').click()`);
  const evidenceNarrow = await cardAt(250, ".gc-evidence table", "evidence");
  check("卡片的依据表窄栏不拆单词，放得下时不出现滚动", evidenceNarrow[0]!.split.length === 0 && evidenceNarrow[0]!.card && !evidenceNarrow[0]!.scrolls, evidenceNarrow);

  await until(async () => await rp.evaluate(panel, ready) || undefined, 30_000, "卡片一轮收尾");
  await rp.evaluate(panel, `(() => { window.__counts = { samples: 0, split: [], frames: 0, shifted: 0, text: "", columns: "" }; window.__countsTimer = setInterval(() => {
    const table = [...document.querySelectorAll("#messages .msg.assistant")].findLast(m => m.textContent.includes("计数表格"))?.querySelector("table");
    if (table?.rows.length) { const seen = window.__counts, columns = [...table.rows[0].cells].map(c => c.getBoundingClientRect().width.toFixed(1)).join(); seen.frames++;
      if (table.textContent === seen.text && columns !== seen.columns) seen.shifted++; seen.text = table.textContent; seen.columns = columns; }
    for (const cell of table?.querySelectorAll("td") ?? []) { const text = cell.textContent.trim(); if (!/^\\d+\\/\\d+$/.test(text)) continue;
      const r = document.createRange(); r.selectNodeContents(cell); window.__counts.samples++;
      if (new Set([...r.getClientRects()].filter(b => b.width).map(b => Math.round(b.top))).size > 1) window.__counts.split.push(text); }
  }, 20); return true; })()`);
  await rp.click(panel, "#input"); await rp.typeText(panel, "列计数表格"); await rp.pressEnter(panel);
  const COUNTED = '[...document.querySelectorAll("#messages .msg.assistant")].findLast(m => m.innerText.includes("计数结束"))';
  await until(async () => await rp.evaluate(panel, `!!${COUNTED}`) || undefined, 30_000, "计数表格写完");
  const during = await rp.evaluate(panel, "(clearInterval(window.__countsTimer), window.__counts)") as { samples: number; split: string[]; frames: number; shifted: number };
  check("侧栏生成途中，20/20 这类短数字始终在一行", during.samples > 20 && during.split.length === 0, { samples: during.samples, split: during.split.slice(0, 6) });
  check("侧栏生成途中，文字没变时列宽不变", during.frames > 50 && during.shifted === 0, { frames: during.frames, shifted: during.shifted });
  await until(async () => await rp.evaluate(panel, ready) || undefined, 30_000, "计数回答收尾");
  await sleep(800);
  const counts = (await tablesAt(250, COUNTED, "counts")).tables[0]!;
  check("侧栏写完后，短数字在一行，说明列每行至少五个字", counts.rows[1] === 1 && counts.rows[2] === 1 && counts.rows[3]! <= 4, counts);

  await rp.click(panel, "#input"); await rp.typeText(panel, "慢慢列宽表"); await rp.pressEnter(panel);
  const WIDE_LIVE = '[...document.querySelectorAll("#messages .msg.assistant")].findLast(m => m.textContent.includes("宽表如下"))';
  const liveTable = `${WIDE_LIVE}?.querySelector("table")`;
  await until(async () => await rp.evaluate(panel, `(() => { const t = ${liveTable}; return !!t && t.scrollWidth - t.clientWidth >= 60; })()`) || undefined, 30_000, "生成中的宽表可以横滑");
  await rp.evaluate(panel, 'document.querySelector("#input").focus(); true');
  for (let i = 0; i < 15 && !await rp.evaluate(panel, `document.activeElement === ${liveTable}`); i++) await press("Tab", 9, 8);
  const kept = await rp.evaluate(panel, `new Promise(done => {
    const table = ${liveTable}, seen = { focused: document.activeElement === table, writing: table.rows.length < 6, samples: 0, positions: {}, moved: 0, unfocused: 0 };
    table.scrollLeft = 30;
    const timer = setInterval(() => {
      const now = ${liveTable}; seen.samples++;
      const left = Math.round(now.scrollLeft); seen.positions[left] = (seen.positions[left] ?? 0) + 1;
      if (left !== 30) seen.moved++;
      if (document.activeElement !== now) seen.unfocused++;
      if (${WIDE_LIVE}.textContent.includes("宽表结束")) { clearInterval(timer); done(seen); }
    }, 20);
  })`) as { focused: boolean; writing: boolean; samples: number; positions: Record<string, number>; moved: number; unfocused: number };
  check("侧栏生成途中，表格的横滑位置和键盘焦点一直保住", kept.focused && kept.writing && kept.samples > 50 && kept.moved === 0 && kept.unfocused === 0, kept);
} catch (error) {
  const panel = (await rp.targets()).find(t => t.url.includes("sidepanel"));
  if (panel) await rp.screenshot(await rp.attach(panel.targetId), join(out, "failure.png")).catch(() => {});
  check("流程完成", false, String(error)); } finally {
  await writeFile(join(out, "result.json"), JSON.stringify(checks, null, 2));
  imageSite.close();
  await rp.close(); await rp.remove(); await model.close();
}

console.log(`证据：${out}`);
if (checks.length < 28 || checks.some(c => !c.pass)) process.exitCode = 1;
