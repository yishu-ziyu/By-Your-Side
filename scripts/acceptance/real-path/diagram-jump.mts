import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { REPO, launchRealPath, requireHeadless, sleep, until } from "./harness.mts";
import { startScriptedModel, type Rule } from "./scripted-model.mts";

requireHeadless();

const wiki = process.argv.includes("--wiki");
const artifacts = join(REPO, "out/acceptance/real-path", `${new Date().toISOString().replace(/[:.]/g, "-")}-diagram-jump${wiki ? "-wiki" : ""}`);

await mkdir(artifacts, { recursive: true });

const filler = (n: number) => Array.from({ length: n }, (_, i) => `<p>Background paragraph ${i}. A careful reader compares every claim with the page before trusting a summary of it.</p>`).join("");
const LOCAL = `<title>跳转验收</title><article><h1>跳转验收</h1><p id="first">The early summary says the rule is simple. It continues with other remarks.</p>${filler(30)}<p id="split">The optimal <i>cutoff</i> tends to <span><span>n</span>/<span>e</span></span> as the list grows.</p>${filler(30)}<p id="again">Later we repeat that the rule is simple. This time the proof follows.</p>${filler(30)}<p id="tall">${"Long explanation without any break keeps going. ".repeat(260)}The needle sentence sits here in the middle. ${"Long explanation without any break keeps going. ".repeat(260)}</p>${filler(10)}</article>`;

const LOCAL_CITES = [
  { node: "A", anchor: "The optimal cutoff tends to n/e", probe: "tends to n/e" },
  { node: "B", anchor: "The early summary says the rule is simple", probe: "The early summary says" },
  { node: "C", anchor: "The needle sentence sits here", probe: "The needle sentence sits here" },
];
const WIKI_CITES = [
  { node: "T", anchor: "select the single best applicant", probe: "select the single best applicant" },
  { node: "C", anchor: "is an exploration–exploitation dilemma", probe: "exploration–exploitation dilemma" },
  { node: "S", anchor: "the decision must be made immediately", probe: "the decision must be made immediately" },
  { node: "W", anchor: "rejects the first r", probe: "the interviewer rejects the first" },
  { node: "F", anchor: "the optimal x is equal to 1/e", probe: "is equal to 1/" },
  { node: "Q1", anchor: "selects a suboptimal candidate before the best", probe: "selects a suboptimal candidate before the best" },
  { node: "Q2", anchor: "the last candidate is selected", probe: "the last candidate is selected" },
  { node: "Q3", anchor: "about 37% of the time", probe: "about 37% of the time" },
  { node: "R", anchor: "selected with probability 1/e", probe: "selected with probability 1/" },
  { node: "M", anchor: "must be known in advance", probe: "must be known in advance" },
  { node: "D", anchor: "the optimal cutoff tends to n/e", probe: "the optimal cutoff tends to" },
  { node: "U", anchor: "wait and observe all applicants up to time", probe: "wait and observe all applicants up to time" },
];
const cites = wiki ? WIKI_CITES : LOCAL_CITES;
const server = createServer((_req, res) => res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(LOCAL));
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const address = server.address();

if (!address || typeof address === "string") throw new Error("fixture address missing");
const url = wiki ? "https://en.wikipedia.org/wiki/Secretary_problem" : `http://127.0.0.1:${address.port}/`;

const rule: Rule = { match: "跳转验收", steps: [{ text: "" }] };
const model = await startScriptedModel([rule], undefined, (payload) => {
  if (!payload.tools?.length) return;
  const input = JSON.stringify(payload.messages ?? []);
  const source = /\[source:(s[0-9a-f]{8,16})\]/.exec(input)?.[1] ?? "";
  rule.steps = [{ text: `逻辑如下。<card title="跳转"><diagram>flowchart TB\n${cites.map((c, i) => ` ${c.node}["方块${i + 1}"]${i ? `\n ${cites[i - 1]!.node} --> ${c.node}` : ""}`).join("\n")}</diagram>${cites.map((c) => `<cite node="${c.node}" source="${source}" anchor="${c.anchor}"></cite>`).join("")}</card>` }];
});
const rp = await launchRealPath();
const evidence: Record<string, unknown> = { url };
let failure: string | null = null;

const where = (probe: string) => `(() => {
  const w = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
  let hit = null;
  for (let e = w.nextNode(); e; e = w.nextNode()) if (/^(P|LI|FIGCAPTION|DIV)$/.test(e.tagName) && e.checkVisibility() && e.textContent.replace(/\\s+/g, " ").includes(${JSON.stringify(probe)})) { if (!hit || hit.contains(e)) hit = e; }
  if (!hit) return { found: false };
  const t = document.createTreeWalker(hit, NodeFilter.SHOW_TEXT);
  let box = hit.getBoundingClientRect();
  for (let n = t.nextNode(); n; n = t.nextNode()) { const at = n.data.indexOf(${JSON.stringify(probe)}); if (at >= 0) { const r = document.createRange(); r.setStart(n, at); r.setEnd(n, at + ${probe.length}); box = r.getBoundingClientRect(); } }
  return { found: true, seen: document.visibilityState === "visible" && box.top >= 0 && box.bottom <= innerHeight, top: Math.round(box.top), y: Math.round(scrollY), marked: !!document.querySelector('[data-sideagent-overlay="sonar"]') };
})()`;

try {
  const blank = (await rp.targets()).find((t) => t.type === "page" && t.url === "about:blank")!;
  const work = await rp.attach(blank.targetId);
  await rp.cdp.send("Page.navigate", { url }, work);
  await until(async () => await rp.evaluate(work, `document.readyState === "complete" && document.body.innerText.length > 2000`) || undefined, 30_000, "原网页加载");
  const panel = await rp.attach(await rp.openSidePanel());
  await rp.evaluate(panel, `chrome.storage.local.set(${JSON.stringify({ inproc_model_config: { provider: "custom", modelId: "jump-fixture", baseUrl: model.baseUrl }, "inproc_cred:custom": { type: "api_key", key: "local-fixture" } })}).then(() => true)`);
  await until(async () => await rp.evaluate(panel, `document.querySelector("#conversation-new")?.disabled === false && document.querySelector("#send-btn")?.disabled === false`) || undefined, 60_000, "侧栏就绪");
  await rp.click(panel, "#input");
  await rp.typeText(panel, "跳转验收：画出逻辑图");
  await rp.pressEnter(panel);
  await until(async () => await rp.evaluate(panel, `document.querySelectorAll(".gc-diagram svg [data-cited]").length === ${cites.length} && !!document.querySelector(".answer-actions")`) || undefined, 60_000, "每个方块都有出处");
  const pages = async () => (await rp.targets()).filter((t) => t.type === "page" && t.url.startsWith(url)).length;
  const press = async (selector: string) => {
    await rp.evaluate(panel, `document.querySelector(${JSON.stringify(selector)})?.scrollIntoView({ block: "center", inline: "center" }), true`);
    await rp.click(panel, selector);
  };
  const block = (node: string) => `.gc-diagram svg [data-id="${node}"] rect`;
  const landed = async (session: string, probe: string, name: string) => await until(async () => {
    const at = await rp.evaluate(session, where(probe)) as { found: boolean; seen?: boolean; marked?: boolean };

    return at.seen && at.marked ? at : undefined;
  }, 6_000, name);
  const jumps: unknown[] = [];
  evidence.jumps = jumps;

  for (const c of cites) {
    await rp.evaluate(work, `window.scrollTo({ top: document.body.scrollHeight, behavior: "instant" }), true`);
    await press(block(c.node));
    jumps.push({ node: c.node, ...await landed(work, c.probe, `点方块 ${c.node} 后原网页滚到「${c.probe}」并标出`) as object });

    if (c === cites[0]) { await sleep(500); await rp.screenshot(work, join(artifacts, "page-after-click.png")); await rp.screenshot(panel, join(artifacts, "panel-after-click.png")); }
    await sleep(100);
  }
  assert.equal(await pages(), 1, "一直用原来那个标签页，不另开");

  await rp.evaluate(work, `window.scrollTo({ top: 0, behavior: "instant" }), true`);
  const last = cites.at(-1)!;
  await press(".gc-source-link");
  evidence.link = await landed(work, last.probe, "点「查看原文」也跳到那一句");
  assert.equal(await pages(), 1, "点「查看原文」不另开标签页");

  await rp.evaluate(panel, `chrome.tabs.create({ url: "about:blank" }).then(() => true)`);
  await press(block(cites[0]!.node));
  evidence.returned = await landed(work, cites[0]!.probe, "人在别的标签页时切回原网页再跳");
  await rp.evaluate(panel, `chrome.tabs.query({ url: ${JSON.stringify(url + "*")} }).then((tabs) => chrome.tabs.remove(tabs.map((t) => t.id))).then(() => true)`);
  await press(block(cites[0]!.node));
  const reopened = await until(async () => (await rp.targets()).find((t) => t.type === "page" && t.url.startsWith(url)), 10_000, "原网页已关时重新打开");
  const again = await rp.attach(reopened.targetId);
  evidence.reopened = await until(async () => {
    const at = await rp.evaluate(again, where(cites[0]!.probe)).catch(() => null) as { seen?: boolean } | null;

    return at?.seen ? at : undefined;
  }, 20_000, "重新打开后仍跳到那一句");

  if (!wiki) {
    const tabId = await rp.evaluate(panel, `chrome.tabs.query({ url: ${JSON.stringify(url + "*")} }).then((tabs) => tabs[0].id)`) as number;
    const picked = await rp.evaluate(panel, `(async () => { const base = { type: "PINPOINT_DOM_TARGET", tabId: ${tabId} }; const id = await chrome.runtime.sendMessage({ ...base, action: "identity", url: ${JSON.stringify(url)} }); const found = await chrome.runtime.sendMessage({ ...base, action: "resolve", query: "the rule is simple", before: "Later we repeat that ", near: "the rule is simple", document: id.document, url: id.url }); return (await chrome.runtime.sendMessage({ ...base, action: "reveal", source: found.source })).ok; })()`);
    assert.equal(picked, true);
    evidence.repeated = await landed(again, "Later we repeat that the rule is simple", "同一短语出现两次时按前文选对那一处");
    await rp.evaluate(again, `(() => { const p = document.createElement("pre"); p.id = "huge"; p.textContent = "log line 12345 ok\\n".repeat(50000); document.body.append(p); return true; })()`);
    const started = Date.now();
    await press(block("C"));
    await landed(again, "The needle sentence sits here", "带近百万字日志的页面仍能跳转");
    evidence.hugePageMs = Date.now() - started;
    await rp.evaluate(again, `document.querySelector("#huge").remove(), true`);
    await rp.evaluate(again, `document.querySelector("#split").remove(), window.scrollTo({ top: 0, behavior: "instant" }), true`);
    await press(block("A"));
    evidence.missing = await until(async () => await rp.evaluate(panel, `document.querySelector(".source-toast")?.textContent`) || undefined, 8_000, "原文已不在时告诉用户");
    await rp.evaluate(again, `location.hash = "#/other", true`);
    await press(block("B"));
    evidence.hashRoute = await until(async () => await pages() === 2 || undefined, 8_000, "同站另一个前端路由不当成原网页");
  }
} catch (error) {
  failure = error instanceof Error ? error.stack ?? error.message : String(error);
} finally {
  await writeFile(join(artifacts, "result.json"), JSON.stringify({ status: failure ? "FAIL" : "PASS", evidence, error: failure }, null, 2));
  await rp.close();
  await rp.remove();
  await model.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

console.log(JSON.stringify({ status: failure ? "FAIL" : "PASS", artifacts, evidence, error: failure?.split("\n")[0] ?? null }, null, 1));

if (failure) process.exitCode = 1;
