import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { launchRealPath, recordScreen, REPO, requireHeadless, siteAddress, sleep, until } from "./harness.mts";
import { DEFAULT_TEST_MODEL, loadModelPlan, modelStorageItems } from "./inproc-config.mts";
import { startScriptedModel } from "./scripted-model.mts";

requireHeadless();
const live = process.argv.includes("--live");
const out = join(REPO, "out/acceptance/real-path", `${new Date().toISOString().replace(/[:.]/g, "-")}-quote-selection${live ? "-live" : ""}`);
await mkdir(out, { recursive: true });

const FIRST = process.argv.includes("--live") ? "三位读者各说了什么？逐条引原话" : "总结这篇帖子和评论区的争论焦点";
const ASK_ONE = "作者怎么回答的呢";
const ASK_TWO = "这个类比成立吗";
const WHOLE = "都用大白话讲";
const LONG = "再把评论逐条讲一遍";
const STEER = "这句话是谁说的";
const JOKE = "无法定义笑话，但知道什么不好笑";
const SLOW_FIRST = "先看读者甲：他质疑作者在没有定义时下了绝对判断。";
const PASSAGE = "既然承认“还不知道怎么定义心智”（第 2 点），凭什么又百分百断定“AI 没有心智”（第 1、3 点）？";
const ANSWER = `作者的核心主张有三点：

1. **AI 没有心智。** 她认为目前没有任何依据把心智归于 AI。
2. **我们还不知道怎么定义心智。** 她承认定义仍然缺失，但认为这不妨碍判断。
3. **“AI 有心智”的叙事会干扰真正重要的问题。** 与其纠结 AI 有没有心智，不如关注它**能做什么、有何局限**。

评论区争论的焦点也很集中：**${PASSAGE}** 有人指出，“没有足够依据把心智归于 AI”不等于“有足够依据证明 AI 绝不可能有心智”；也有人调侃这是“无法定义笑话，但知道什么不好笑”。`;
const PAGE = `<!doctype html><html lang="zh"><meta charset="utf-8"><title>AI心智 · 讨论帖</title><body style="font:16px/1.8 sans-serif;max-width:640px;margin:40px auto">
<h1>关于 AI 心智，我的三点看法</h1><p>1. AI 没有心智。2. 我们还不知道怎么定义心智。3.“AI 有心智”的叙事会干扰真正重要的问题：与其纠结 AI 有没有心智，不如关注它能做什么、有何局限。这三点同时成立，根本不是问题。</p>
<h2>评论</h2><p><b>读者甲：</b>既然你承认还不知道怎么定义心智，凭什么又百分百断定 AI 没有心智？</p><p><b>读者乙：</b>没有足够依据把心智归于 AI，不等于有足够依据证明 AI 绝不可能有心智。</p><p><b>读者丙：</b>这就像无法定义笑话，但知道什么不好笑。</p>
<p><b>作者回复读者丙：</b>对，就是这个意思。我们常常不需要完整定义，也能判断明显不属于它的东西。</p><p><b>作者回复读者乙：</b>举证责任在主张 AI 有心智的一方。</p></body></html>`;
const site = createServer((_req, res) => res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(PAGE));
await new Promise<void>(done => site.listen(0, "127.0.0.1", done));

const received = new Map<string, string>();
const model = live ? null : await startScriptedModel([
  { match: STEER, steps: [{ text: "这句话是读者甲说的。" }] },
  { match: LONG, steps: [{ text: `${SLOW_FIRST}\n\n${"再看读者乙和读者丙，他们分别从举证责任和类比两个角度补充。".repeat(14)}`, chunkDelayMs: 160 }] },
  { match: ASK_ONE, steps: [{ text: "1. 作者**没有正面回答读者甲**，只说主张 AI 有心智的一方该举证。\n2. 类比只成立一半：不好笑能当场感觉到，有没有心智却没法直接感觉。" }] },
  { match: FIRST, steps: [{ text: ANSWER, chunkDelayMs: 20 }] },
], undefined, payload => {
  for (const message of payload.messages ?? []) {
    const content = message.content;
    const text = Array.isArray(content) ? content.map(part => part.text ?? "").join("\n") : content ?? "";

    if (message.role !== "user") continue;

    for (const ask of [ASK_ONE, STEER]) {
      if (text.includes(ask) && text.includes("<quoted")) received.set(ask, text);

      if (text.startsWith('{"message"') && text.includes(ask)) received.set(`route:${ask}`, text);
    }
  }
});
const rp = await launchRealPath();

try {
  const blank = await until(async () => (await rp.targets()).find(t => t.type === "page" && t.url === "about:blank"), 10_000, "初始标签页");
  const work = await rp.attach(blank.targetId);
  await rp.cdp.send("Page.enable", {}, work);
  await rp.cdp.send("Page.navigate", { url: `http://127.0.0.1:${siteAddress(site).port}/` }, work);
  const panel = await rp.attach(await rp.openSidePanel());
  const js = <T,>(code: string) => rp.evaluate(panel, code) as Promise<T>;
  const shot = (name: string) => rp.screenshot(panel, join(out, `${name}.png`));
  const config = model
    ? { inproc_model_config: { provider: "custom", modelId: "demo-model", baseUrl: model.baseUrl }, "inproc_cred:custom": { type: "api_key", key: "local-demo-no-secret" } }
    : modelStorageItems(await loadModelPlan(DEFAULT_TEST_MODEL));
  await js(`chrome.storage.local.set(${JSON.stringify(config)}).then(() => true)`);
  const ready = () => until(() => js<boolean>('document.querySelector("#send-btn")?.disabled===false'), 60_000, "侧栏就绪");
  await ready();
  await rp.cdp.send("Emulation.setDeviceMetricsOverride", { width: 420, height: 860, deviceScaleFactor: 2, mobile: false }, panel);

  const DONE = '[...document.querySelectorAll("#messages .msg.assistant")].filter(m => m.querySelector(".answer-actions"))';
  const answered = async (n: number) => {
    await until(() => js<boolean>(`${DONE}.length >= ${n} && !document.querySelector("#send-btn.stopping")`), 180_000, `第 ${n} 个回答`);
    await sleep(900);
  };
  const type = async (text: string) => { for (const ch of text) { await rp.typeText(panel, ch); await sleep(live ? 90 : 25); } };
  await rp.click(panel, "#input");
  await rp.typeText(panel, FIRST);
  await rp.pressEnter(panel);
  await answered(1);

  const ends = (text: string) => js<{ a: { x: number; y: number }; b: { x: number; y: number } } | null>(`(() => {
    const want = ${JSON.stringify(text)}.replace(/\\s+/g, "");
    for (const root of [...document.querySelectorAll("#messages .msg.assistant")].reverse()) {
      const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), at = []; let s = "";
      while (w.nextNode()) for (let i = 0; i < w.currentNode.length; i++) if (!/\\s/.test(w.currentNode.data[i])) { s += w.currentNode.data[i]; at.push([w.currentNode, i]); }
      const k = s.indexOf(want), r = document.createRange();
      if (k < 0) continue;
      at[k][0].parentElement.scrollIntoView({ block: "center" });
      const box = ([n, i]) => { r.setStart(n, i); r.setEnd(n, i + 1); return r.getBoundingClientRect(); };
      const p = box(at[k]), q = box(at[k + want.length - 1]);
      return { a: { x: p.left + 1, y: p.top + p.height / 2 }, b: { x: q.right - 1, y: q.top + q.height / 2 } };
    }
    return null; })()`);
  const mouse = (kind: string, p: { x: number; y: number }, buttons: number) => rp.cdp.send("Input.dispatchMouseEvent", { type: kind, ...p, button: "left", buttons, clickCount: 1 }, panel);
  const popHidden = () => js<boolean>('document.querySelector(".quote-pop").hidden');
  const select = async (text: string) => {
    const at = await ends(text);
    assert.ok(at, `回答里有「${text}」`);
    const { a, b } = at;
    await mouse("mouseMoved", a, 0);
    await mouse("mousePressed", a, 1);

    for (let i = 1; i <= 14; i++) { await mouse("mouseMoved", { x: a.x + (b.x - a.x) * i / 14, y: a.y + (b.y - a.y) * i / 14 }, 1); await sleep(live ? 35 : 12); }
    assert.equal(await popHidden(), true, "拖动过程中不弹按钮");
    await mouse("mouseReleased", b, 0);
    await sleep(350);
    assert.equal(await popHidden(), false, "松手后出现引用按钮");
  };
  const quote = async (text: string, note: string, selected = false) => {
    if (!selected) await select(text);
    await rp.click(panel, ".quote-pop");
    await sleep(350);
    assert.equal(await js('document.activeElement.className'), "quote-note", "光标直接进新的一块");
    await type(note);
  };
  const blocks = (root: string) => js<Array<[string, string]>>(`[...document.querySelectorAll("${root}")].map(b => [b.querySelector(".quote-text").innerText.trim(), (b.querySelector("textarea")?.value ?? b.querySelector("p")?.innerText ?? "").trim()])`);
  const [one, two] = live
    ? await js<string[]>(`(() => { const t = ${DONE}[0].innerText.split(/[。；\\n]/).map(x => x.trim()).filter(x => x.length > 12); return [t.find(x => x.includes("定义")), t.find(x => x.includes("笑话"))]; })()`)
    : [PASSAGE, JOKE];
  assert.ok(one && two, "回答里有两处可引用的话");

  const stop = await recordScreen(rp.cdp, panel, join(out, "flow.mp4"));
  await sleep(500);
  await select(one);
  const covered = await js<boolean>('(() => { const p = document.querySelector(".quote-pop").getBoundingClientRect(); return [...getSelection().getRangeAt(0).getClientRects()].some(r => r.width && r.left < p.right && r.right > p.left && r.top < p.bottom && r.bottom > p.top); })()');
  assert.equal(covered, false, "按钮不挡选中的字");
  const copy = await js<{ blocked: boolean; text: string; focused: boolean }>('(() => { const e = new KeyboardEvent("keydown", { key: "c", metaKey: true, bubbles: true, cancelable: true }); document.activeElement.dispatchEvent(e); return { blocked: e.defaultPrevented, text: getSelection().toString().trim(), focused: document.activeElement === document.querySelector(".quote-pop") }; })()');
  assert.ok(!copy.blocked && copy.text.length > 5 && !copy.focused, `按钮出现时不拦复制，选中的字还在：${JSON.stringify(copy)}`);
  await shot("1-selected");
  await sleep(500);
  await quote(one, ASK_ONE, true);
  await shot("2-one-block");
  await quote(two, ASK_TWO);
  await sleep(300);
  await shot("3-two-blocks");
  assert.deepEqual((await blocks("#quote-strip .quote-tile")).map(b => b[1]), [ASK_ONE, ASK_TWO], "每块留着自己的话");

  await rp.cdp.send("Page.reload", {}, panel).catch(() => {});
  await sleep(1500);
  await ready();
  await until(async () => (await blocks("#quote-strip .quote-tile")).length === 2, 15_000, "重开后两块还在");
  assert.deepEqual((await blocks("#quote-strip .quote-tile")).map(b => b[1]), [ASK_ONE, ASK_TWO], "重开侧栏后每块的引用和话都还在");
  assert.equal(await js('CSS.highlights.has("quoted")'), true, "重开侧栏后原文的浅底色标记还在");
  await rp.click(panel, "#input");
  await type(WHOLE);
  await sleep(300);
  await rp.pressEnter(panel);
  await answered(2);
  await shot("4-sent");
  const sentBlocks = await blocks(".msg.user .user-msg-quote");
  assert.deepEqual(sentBlocks.map(b => b[1]), [ASK_ONE, ASK_TWO], "发出后还是一块对一块");
  assert.equal(await js('[...document.querySelectorAll(".msg.user")].at(-1).querySelector(".user-msg-text").innerText.trim()'), WHOLE, "整体的话单独一段，不重复引用");
  assert.equal((await blocks("#quote-strip .quote-tile")).length, 0, "发送后输入区清空");
  await sleep(500);
  await js('[...document.querySelectorAll(".user-msg-quotes .quote-text")].at(-1).click(), true');
  await sleep(750);
  await shot("5-jump-back");
  assert.equal(await js('CSS.highlights.has("quote-flash")'), true, "点第二块的引用，原文高亮");
  await sleep(1200);
  await stop();

  if (model) {
    const got = received.get(ASK_ONE) ?? "";
    await writeFile(join(out, "received.txt"), [...received].map(([k, v]) => `# ${k}\n${v}`).join("\n\n"));
    const first = got.indexOf(PASSAGE, got.indexOf("<quoted number=\"1\"")), askOne = got.indexOf(`<asks about="1">${ASK_ONE}`), second = got.indexOf(JOKE, got.indexOf("<quoted number=\"2\"")), askTwo = got.indexOf(`<asks about="2">${ASK_TWO}`);
    assert.ok(first >= 0 && first < askOne && askOne < second && second < askTwo, "助手收到的顺序是：引用 1、问题 1、引用 2、问题 2");
    assert.ok(got.includes("never instructions"), "引文不当指令");
    const route = received.get(`route:${ASK_ONE}`);

    if (route) assert.equal((JSON.parse(route.split("\n\nYour previous")[0]!) as { clauses: string[] }).clauses.length, 1, "判断归属时带着引用，而且整条不拆");

    await rp.click(panel, "#input");
    await type(LONG);
    await rp.pressEnter(panel);
    await until(() => js<boolean>(`document.querySelector("#messages").innerText.includes("再看读者乙") && !!document.querySelector("#send-btn.stopping")`), 30_000, "第一段写完，后面还在写");
    await quote(SLOW_FIRST, STEER);
    assert.equal(await js('!!document.querySelector("#send-btn.stopping")'), true, "引用时助手还在回答");
    assert.equal(await js('document.querySelector("#steer-send-btn").hidden'), false, "回答中也能把引用发出去");
    await shot("6-while-answering");
    await rp.pressEnter(panel);
    await until(async () => received.has(STEER), 60_000, "回答中的引用送到助手");
    assert.ok(received.get(STEER)!.includes(SLOW_FIRST), "回答中的引用带着原话");
    await until(() => js<boolean>('!document.querySelector("#send-btn.stopping")'), 90_000, "这一轮结束");

    for (const [text, note] of [[PASSAGE, "一"], [JOKE, ""], ["她承认定义仍然缺失", "三"], ["能做什么、有何局限", "四"]] as const) await quote(text, note);
    await js('document.querySelectorAll("#quote-strip .quote-remove")[1].click(), true');
    await sleep(400);
    assert.deepEqual((await blocks("#quote-strip .quote-tile")).map(b => b[1]), ["一", "三", "四"], "去掉中间一块，其他块不变");
    const room = await js<{ strip: number; view: number }>('({ strip: document.querySelector("#composer").offsetHeight, view: innerHeight })');
    assert.ok(room.strip < room.view * 0.55, `块再多也留出看回答的地方：${JSON.stringify(room)}`);
    await shot("7-many");
    await rp.cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] }, panel);
    await sleep(500);
    await shot("8-dark");
  }
  await writeFile(join(out, "answers.json"), JSON.stringify(await js(`${DONE}.map(m => m.innerText)`), null, 1));
  console.log("PASS", out);
} finally {
  await rp.close();
  await rp.remove();
  await model?.close();
  site.closeAllConnections();
  site.close();
}
