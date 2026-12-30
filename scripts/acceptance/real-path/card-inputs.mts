import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { REPO, finishCase, launchRealPath, requireHeadless, siteAddress, sleep, until } from "./harness.mts";
import { startScriptedModel } from "./scripted-model.mts";

requireHeadless();

const artifacts = join(REPO, "out/acceptance/real-path", `${new Date().toISOString().replace(/[:.]/g, "-")}-card-inputs`);

await mkdir(artifacts, { recursive: true });

const TASK = "订阅按月数算一共多少，几个人分";

const ANSWER = `按 {=months} 算，一共花 {=total}。共 {=months} 个月，每人 {=pace} 次/月。
<card title="订阅按月数算">
<input id="months" label="月数" value="12" min="1" max="20" unit="个月" />
<input id="people" label="人数" value="2" min="1" max="50" unit="人" />
<stat label="Notion" value="=68*months" unit="¥" note="月付" />
<stat id="annual" label="Duolingo" value="398" unit="¥" />
<stat id="total" label="合计" value="=68*months+annual" unit="¥" />
<stat label="每人（{=people}）" value="=total/people" unit="¥" note="{=total} 由 {=people}分" />
<option name="Notion 年付" value="=48*months" unit="¥" why="折合每月 48" />
<table cols="订阅|费用"><tr cells="Notion|=68*months" /><tr cells="Duolingo|398" /></table>
<checklist><check text="取消 Calm" /><check text="Notion 改年付" /></checklist>
</card>
另外：
<card title="别的清单"><stat id="pace" label="每人每月" value="3" unit="次/月" /><checklist><check text="另一张卡的项" /></checklist></card>`;

const LIVE_TASK = "会员费边写边算";

const LIVE_ANSWER = `<card title="会员费">
<input id="months" label="月数" value="6" min="1" max="36" unit="个月" />
<stat id="total" label="合计" value="=14*months" unit="元" />
</card>

开头先写 {=months}，${"这一段还在继续往下写。".repeat(14)}到这里合计 {=total}。

| 项目 | 数值 |
| --- | --- |
| 月数 | {=months} |
| 合计 | {=total} |
| 备注 | ${"表格也还在写".repeat(6)} |

最后按 {=months} 算，合计 {=total}。边写边算结束。`;

const site = createServer((_req, res) => res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(`<!doctype html><title>订阅</title><h1>订阅</h1><p>Notion ¥68/月；Duolingo ¥398/年</p>`));

await new Promise<void>(resolve => site.listen(0, "127.0.0.1", resolve));

const model = await startScriptedModel([{ match: LIVE_TASK, steps: [{ text: LIVE_ANSWER, chunkDelayMs: 200 }] }, { match: TASK, steps: [{ text: ANSWER, chunkDelayMs: 40 }] }]);

const rp = await launchRealPath();

let error: string | null = null;

const evidence: Record<string, unknown> = {};

type Seen = { months: string; people: string; slider: string | null; monthsSlider: boolean; stats: string[]; notes: string[]; labels: string[]; formula: string; option: string; cells: string[]; evidence: string[]; prose: string; checks: boolean[]; otherChecks: boolean[] };

const SEEN = `(() => {
  const a = [...document.querySelectorAll("#messages .msg.assistant")].find(m => m.querySelector(".gen-card"));
  const [card, other] = a?.querySelectorAll(".gen-card") ?? [];
  const num = id => card?.querySelector('.gc-num[data-gc-var="' + id + '"]');
  return {
    months: num("months")?.value, people: num("people")?.value,
    slider: card?.querySelector('.gc-range[data-gc-var="people"]')?.value ?? null,
    monthsSlider: !!card?.querySelector('.gc-range[data-gc-var="months"]'),
    stats: [...card.querySelectorAll(".gc-stat .v")].map(v => v.textContent),
    formula: [...card.querySelectorAll(".gc-evidence td.f")].map(td => td.textContent).join(" | "),
    notes: [...card.querySelectorAll(".gc-stat .n")].map(n => n.textContent),
    labels: [...card.querySelectorAll(".gc-stat .k")].map(n => n.textContent),
    option: card.querySelector(".gc-option .price")?.textContent,
    cells: [...card.querySelectorAll(".gc-table td")].map(td => td.textContent),
    evidence: [...card.querySelectorAll(".gc-evidence td.r")].map(td => td.textContent),
    prose: [...a.children].filter(n => !n.classList.contains("gen-card") && !n.classList.contains("answer-actions")).map(n => n.textContent).join(" "),
    checks: [...card.querySelectorAll(".gc-check input")].map(i => i.checked),
    otherChecks: [...(other?.querySelectorAll(".gc-check input") ?? [])].map(i => i.checked),
  };
})()`;

const yuan = (n: number) => `¥${n.toLocaleString("zh-CN", { maximumFractionDigits: 2 })}`;

try {
  const blank = await until(async () => (await rp.targets()).find(t => t.type === "page" && t.url === "about:blank"), 10_000, "初始标签页");
  const work = await rp.attach(blank.targetId);
  await rp.cdp.send("Page.enable", {}, work);
  await rp.cdp.send("Page.navigate", { url: `http://127.0.0.1:${siteAddress(site).port}/subs` }, work);
  const panel = await rp.attach(await rp.openSidePanel());
  await rp.evaluate(panel, `chrome.storage.local.set(${JSON.stringify({ inproc_model_config: { provider: "custom", modelId: "demo-model", baseUrl: model.baseUrl }, "inproc_cred:custom": { type: "api_key", key: "local-demo-no-secret" } })}).then(() => true)`);
  await until(async () => await rp.evaluate(panel, 'document.querySelector("#send-btn")?.disabled===false') || undefined, 60_000, "sidebar ready");
  await rp.click(panel, "#input");
  await rp.typeText(panel, TASK);
  await rp.pressEnter(panel);
  await until(async () => await rp.evaluate(panel, `!!document.querySelector("#messages .msg.assistant .answer-actions") && !!document.querySelector("#messages .gen-card[data-gc-card] .gc-num") && !document.querySelector("#messages .msg.assistant.streaming")`) || undefined, 60_000, "回答写完");
  await sleep(500);
  const seen = async () => await rp.evaluate(panel, SEEN) as Seen;
  const tap = async (selector: string) => {
    await rp.evaluate(panel, `document.querySelector(${JSON.stringify("#messages " + selector)})?.scrollIntoView({ block: "center" }), true`);
    await sleep(100);
    await rp.click(panel, `#messages ${selector}`);
  };

  const first = await seen();
  evidence.first = first;
  await rp.screenshot(panel, join(artifacts, "1-drawn.png"));
  assert.equal(first.months, "12", "R1: months input drawn with its value");
  assert.equal(first.people, "2", "R1: people input drawn");
  assert.ok(!first.monthsSlider && first.slider === "2", `R1: slider only for the input with many steps: ${JSON.stringify(first)}`);
  assert.deepEqual(first.stats, ["¥816", "¥398", "¥1,214", "¥607"], "R1: initial values computed");
  assert.ok(first.notes[3]?.startsWith("¥1,214 由 2 人分"), `R1: note refs filled: ${first.notes[3]}`);
  assert.ok(first.prose.includes("共 12 个月，每人 3 次/月。"), `R1: unit not doubled: ${first.prose}`);

  const plus = '.gen-card .gc-input:nth-child(1) .gc-bump[data-gc-bump="1"]';
  await tap(plus);
  await tap(plus);
  await sleep(200);
  const after = await seen();
  evidence.after = after;
  await rp.screenshot(panel, join(artifacts, "2-months-14.png"));
  assert.equal(after.months, "14", "R1: plus twice gives 14");
  assert.deepEqual(after.stats, ["¥952", "¥398", "¥1,350", "¥675"], `R2: stats recomputed, 合计仍是 ${after.stats[2]}`);
  assert.ok(after.formula.includes("68 × 14 + 398"), `R2: formula follows the input: ${after.formula}`);
  assert.equal(after.option, "¥672", "R2: option value recomputed");
  assert.deepEqual(after.cells, ["Notion", "952", "Duolingo", "398"], "R2: table cell recomputed");
  assert.ok(after.evidence.includes("¥1,350"), `R2: evidence face recomputed: ${after.evidence}`);
  assert.ok(after.prose.includes("按 14 个月 算，一共花 ¥1,350"), `R2: prose {=months} {=total} recomputed: ${after.prose}`);
  assert.ok(after.notes[3]?.startsWith("¥1,350 由 2 人分"), `R2: note follows the input: ${after.notes[3]}`);
  await rp.evaluate(panel, `(() => { window.__copied = ""; navigator.clipboard.writeText = async (text) => { window.__copied = text; }; return true; })()`);
  await rp.click(panel, "#messages .msg.assistant .answer-command-btn");
  await until(async () => await rp.evaluate(panel, `!![...document.querySelectorAll("#answer-command-menu .answer-command-item")].find(el => el.textContent.includes("复制为 Markdown"))`), 5000, "复制菜单");
  await rp.evaluate(panel, `(() => { [...document.querySelectorAll("#answer-command-menu .answer-command-item")].find(el => el.textContent.includes("复制为 Markdown")).id = "copy-current-calculation"; return true; })()`);
  await rp.click(panel, "#copy-current-calculation");
  const copied = await until(async () => await rp.evaluate(panel, "window.__copied || undefined"), 5000, "复制当前结果") as string;
  evidence.copied = copied;
  assert.ok(copied.includes("¥1,350"), `复制必须使用修改后的计算结果：${copied}`);
  assert.ok(!copied.includes("¥1,214"), "复制不能回到默认值");


  const months = '.gen-card .gc-num[data-gc-var="months"]';
  const typeInto = async (text: string) => {
    await tap(months);
    await rp.evaluate(panel, `document.querySelector(${JSON.stringify(months)}).select(), true`);
    await rp.typeText(panel, text);
    await tap(".gen-card .gc-title");
    await sleep(200);
  };
  await typeInto("99");
  assert.equal((await seen()).months, "20", "R1: typed 99 clamps to max 20");
  await tap(plus);
  await sleep(200);
  assert.equal((await seen()).months, "20", "R1: plus at max stays 20");
  await typeInto("14");
  assert.equal((await seen()).stats[2], "¥1,350", "R2: typed value recomputes");

  await tap('.gen-card .gc-range[data-gc-var="people"]');
  await sleep(200);
  const slid = await seen();
  evidence.slid = slid;
  const people = Number(slid.people);
  assert.ok(people > 2 && slid.slider === slid.people, `R2: slider moves the number: ${JSON.stringify(slid)}`);
  assert.equal(slid.stats[3], yuan(Math.round(1350 / people * 100) / 100), "R2: per person follows the slider");
  assert.ok(slid.notes[3]?.startsWith(`¥1,350 由 ${people} 人分`), `R2: note follows the slider: ${slid.notes[3]}`);
  assert.equal(slid.labels[3], `每人（${people} 人）`, `R2: label follows the slider: ${slid.labels[3]}`);

  await tap(".gen-card .gc-check:first-child label");
  await sleep(500);
  assert.deepEqual((await seen()).checks, [true, false], "R3: ticked");
  await rp.cdp.send("Page.reload", {}, panel);
  await until(async () => await rp.evaluate(panel, `!!document.querySelector("#messages .gen-card .gc-num")`).catch(() => false) || undefined, 30_000, "重开后卡片回放");
  await sleep(1_000);
  const replay = await seen();
  evidence.replay = replay;
  await rp.screenshot(panel, join(artifacts, "3-reopened.png"));
  assert.equal(replay.months, "14", "R3: months kept after reopening");
  assert.equal(replay.people, String(people), "R3: people kept after reopening");
  assert.equal(replay.stats[2], "¥1,350", "R3: total recomputed after reopening");
  assert.ok(replay.notes[3]?.startsWith(`¥1,350 由 ${people} 人分`), `R3: note recomputed after reopening: ${replay.notes[3]}`);
  assert.ok(replay.prose.includes("按 14 个月 算，一共花 ¥1,350"), `R3: prose recomputed after reopening: ${replay.prose}`);
  assert.deepEqual(replay.checks, [true, false], "R3: tick kept after reopening");
  assert.deepEqual(replay.otherChecks, [false], "R3: the other card is untouched");
  await rp.cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] }, panel);
  await rp.evaluate(panel, `document.querySelector("#messages .gen-card .gc-inputs")?.scrollIntoView({ block: "start" }), true`);
  await sleep(300);
  await rp.screenshot(panel, join(artifacts, "4-dark.png"));

  await rp.cdp.send("Emulation.setEmulatedMedia", { features: [] }, panel);
  await until(async () => await rp.evaluate(panel, 'document.querySelector("#send-btn")?.disabled===false') || undefined, 30_000, "重开后可以提问");
  await rp.click(panel, "#input");
  await rp.typeText(panel, LIVE_TASK);
  await rp.pressEnter(panel);
  const LIVE = '[...document.querySelectorAll("#messages .msg.assistant")].findLast(m => m.textContent.includes("会员费") && m.querySelector(".gc-num"))';
  await until(async () => await rp.evaluate(panel, `${LIVE}?.textContent.includes("开头先写") ?? false`) || undefined, 30_000, "正文正在写");
  const changedEarly = await rp.evaluate(panel, `(() => { const plus = ${LIVE}.querySelector('.gc-bump[data-gc-bump="1"]'); for (let i = 0; i < 6; i++) plus.click(); return !${LIVE}.textContent.includes("边写边算结束"); })()`);
  await until(async () => await rp.evaluate(panel, `${LIVE}.textContent.includes("边写边算结束")`) || undefined, 60_000, "边写边算写完");
  await sleep(1_000);
  const live = await rp.evaluate(panel, `(() => { const m = ${LIVE}; return { months: m.querySelector(".gc-num").value, total: m.querySelector(".gc-stat .v").textContent, prose: [...m.querySelectorAll(":scope > p")].map(p => p.textContent).join(" "), cells: [...m.querySelectorAll(":scope > table td")].map(c => c.textContent) }; })()`) as { months: string; total: string; prose: string; cells: string[] };
  evidence.live = live;
  assert.ok(changedEarly, "R4: 改数字时正文还没写完");
  assert.equal(live.months, "12", "R4: 生成途中改到 12 个月");
  assert.ok(live.total.includes("168"), `R4: 卡片合计跟着改：${live.total}`);
  assert.ok(!/6 个月|84/.test(live.prose + live.cells.join()) && live.prose.includes("最后按 12 个月 算") && live.cells[1] === "12 个月" && live.cells[3]!.includes("168"), `R4: 写完后正文和表格都是改过的数字：${JSON.stringify(live)}`);
} catch (caught) {
  error = caught instanceof Error ? caught.stack ?? caught.message : String(caught);
}

await finishCase({ artifacts, error, rp, model, site, result: { evidence } });
