import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { launchRealPath, REPO, requireHeadless, siteAddress, sleep, until } from "./harness.mts";
import { DEFAULT_TEST_MODEL, loadModelPlan, modelStorageItems } from "./inproc-config.mts";

requireHeadless();
const out = join(REPO, "out/acceptance/real-path", `${new Date().toISOString().replace(/[:.]/g, "-")}-page-pick-live`);
await mkdir(out, { recursive: true });
const PAGE = await readFile(join(REPO, "scripts/acceptance/fixtures/page-pick.html"), "utf8");
const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkaPhfDwAEhQGAk0u9GQAAAABJRU5ErkJggg==", "base64");
const site = createServer((req, res) => {
  if (req.url?.endsWith(".png")) return void res.writeHead(200, { "content-type": "image/png" }).end(PIXEL);
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(PAGE);
});
await new Promise<void>(done => site.listen(0, "127.0.0.1", done));
const url = `http://127.0.0.1:${siteAddress(site).port}/board`;
const plan = await loadModelPlan(DEFAULT_TEST_MODEL);
if (plan.credential.type === "oauth") plan.credential.refresh = "";

interface Case { key: string; picks: string[]; ask: string; good(answer: string, page: Record<string, string>): boolean }
const CASES: Case[] = [
  { key: "chart-read", picks: ["#trend"], ask: "周四大概多少人？比周三多多少？", good: a => /400/.test(a) && /(28\d|29\d|30\d)/.test(a) },
  { key: "no-reason", picks: ["#trend"], ask: "周四为什么突然涨这么高？", good: a => /看不出|没有(说明|提到|写|给出|提供)|无法(判断|确定|看出|得知|知道)|没写|不能(判断|确定)|未(说明|提到|给出|提供)|没法/.test(a) },
  { key: "compare", picks: ["#p1", "#p2"], ask: "这两个只看保修和续航，哪个更好？", good: a => /云杉/.test(a) && /3\s*年/.test(a) && /60/.test(a) },
  { key: "image-file", picks: ["#img1"], ask: "这张图的原文件地址是什么？", good: a => a.includes("/a.png") },
  { key: "fill", picks: ["#note", "#book"], ask: "把第一处的留言填到第二处的表里，先别提交。", good: (_a, p) => /7|19/.test(p.time ?? "") && /6/.test(p.people ?? "") && /辣/.test(p.taste ?? "") && p.submitted === "" },
];
const wanted = process.argv.slice(2).filter(arg => !arg.startsWith("--"));
const rp = await launchRealPath();
const rows: Array<Record<string, unknown>> = [];

try {
  const work = await rp.attach((await rp.targets()).find(t => t.url === "about:blank")!.targetId);
  await rp.cdp.send("Page.enable", {}, work);
  const panel = await rp.attach(await rp.openSidePanel());
  await rp.evaluate(panel, `chrome.storage.local.set(${JSON.stringify(modelStorageItems(plan))}).then(()=>true)`);
  const ready = () => until(() => rp.evaluate(panel, 'document.querySelector("#conversation-new")?.disabled===false&&document.querySelector("#send-btn")?.disabled===false') as Promise<boolean>, 60_000, "侧栏就绪");
  await ready();
  const chips = () => rp.evaluate(panel, 'document.querySelectorAll(".mt-item[data-kind=attachment]").length') as Promise<number>;

  for (const item of CASES.filter(c => !wanted.length || wanted.includes(c.key))) {
    await rp.cdp.send("Page.navigate", { url }, work);
    await sleep(400);
    await until(() => rp.evaluate(work, 'document.readyState==="complete"&&!!document.querySelector("[data-sideagent-ask]")') as Promise<boolean>, 15_000, "网页就绪");
    await rp.click(panel, "#conversation-new");
    await sleep(800);
    await ready();
    await rp.click(panel, "#pick-btn");
    await until(() => rp.evaluate(work, '!!document.querySelector("[data-sideagent-page-pick]")') as Promise<boolean>, 5_000, "进入选取");

    for (const [index, selector] of item.picks.entries()) {
      const p = await rp.evaluate(work, `(()=>{const e=document.querySelector(${JSON.stringify(selector)});e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect();const inset=e.matches('form,article');return{x:inset?r.right-5:r.x+r.width/2,y:inset?r.top+5:r.y+r.height/2}})()`) as { x: number; y: number };
      await sleep(200);
      await rp.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...p }, work);
      await sleep(60);
      await rp.cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", ...p, button: "left", clickCount: 1 }, work);
      await rp.cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...p, button: "left", clickCount: 1 }, work);
      await until(async () => await chips() === index + 1, 8_000, "选中变成标签");
    }

    await rp.focusForTyping(panel, "#input");
    await rp.typeText(panel, item.ask);
    const started = Date.now();
    await rp.pressEnter(panel);
    await until(() => rp.evaluate(panel, 'document.querySelector("#status-pill")?.classList.contains("running")') as Promise<boolean>, 20_000, "开始").catch(() => undefined);
    await until(() => rp.evaluate(panel, '!document.querySelector("#status-pill")?.classList.contains("running")&&!!document.querySelector(".msg.assistant")') as Promise<boolean>, 180_000, "结束", 400).catch(() => undefined);
    await sleep(1200);
    const answer = String(await rp.evaluate(panel, '[...document.querySelectorAll(".msg.assistant")].map(m=>m.innerText).join("\\n")'));
    const page = await rp.evaluate(work, '({time:document.querySelector("#f1")?.value,people:document.querySelector("#f2")?.value,taste:document.querySelector("#f3")?.value,submitted:window.__submitted?"yes":""})') as Record<string, string>;
    await rp.screenshot(panel, join(out, `${item.key}.png`));
    await rp.screenshot(work, join(out, `${item.key}-page.png`));
    const row = { key: item.key, pass: item.good(answer, page), seconds: Math.round((Date.now() - started) / 1000), ask: item.ask, answer: answer.slice(0, 900), ...(item.key === "fill" ? { page } : {}) };
    rows.push(row);
    console.log("ROW", JSON.stringify(row));
  }
} finally {
  await writeFile(join(out, "result.json"), JSON.stringify({ model: DEFAULT_TEST_MODEL, rows }, null, 2));
  await rp.close();
  await rp.remove();
  site.closeAllConnections();
  site.close();
}
console.log("证据目录", out);
if (!rows.length || rows.some(row => !row.pass)) process.exitCode = 1;
