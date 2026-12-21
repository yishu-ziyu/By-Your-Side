import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { REPO, launchRealPath, requireHeadless, siteAddress, until } from "./harness.mts";
import { startScriptedModel } from "./scripted-model.mts";

requireHeadless();

const out = join(REPO, "out/acceptance/real-path", `${new Date().toISOString().replace(/[:.]/g, "-")}-collector-columns`);
await mkdir(out, { recursive: true });

const ITEMS = [
  { name: "山茶灯", price: "¥129", rating: "4.8", warranty: "两年" },
  { name: "云杉灯", price: "¥199", rating: "4.5", warranty: "三年" },
  { name: "石榴灯", price: "¥89", rating: "", warranty: "一年" },
];

const site = createServer((req, res) => {
  const item = ITEMS[Number(/item\/(\d)/.exec(req.url ?? "")?.[1] ?? 0)]!;
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(`<!doctype html><meta charset="utf-8"><title>${item.name}</title><main><h1>${item.name}</h1><span class="price">${item.price}</span><p>一盏适合床头的灯</p>${item.rating ? `<dl><dt>评分</dt><dd>${item.rating}</dd></dl>` : ""}<ul><li><span>保修：</span><b>${item.warranty}</b></li></ul></main>`);
});
await new Promise<void>((done) => site.listen(0, "127.0.0.1", done));
const origin = `http://127.0.0.1:${siteAddress(site).port}`;
const model = await startScriptedModel([]);
const rp = await launchRealPath();

try {
  const blank = await until(async () => (await rp.targets()).find((t) => t.type === "page" && t.url === "about:blank"), 10_000, "初始标签页");
  const first = await rp.attach(blank.targetId);
  await rp.cdp.send("Page.navigate", { url: `${origin}/item/0` }, first);
  const tabs = [first];

  for (const n of [1, 2]) tabs.push(await rp.attach((await rp.cdp.send("Target.createTarget", { url: `${origin}/item/${n}` })).targetId));

  for (const tab of tabs) await until(async () => await rp.evaluate(tab, 'document.readyState === "complete" && !!document.querySelector("h1")') || undefined, 15_000, "商品页打开");
  const panel = await rp.attach(await rp.openSidePanel());
  await rp.evaluate(panel, `chrome.storage.local.set(${JSON.stringify({ inproc_model_config: { provider: "custom", modelId: "demo-model", baseUrl: model.baseUrl }, "inproc_cred:custom": { type: "api_key", key: "local-demo-no-secret" } })}).then(() => true)`);
  await until(async () => await rp.evaluate(panel, 'document.querySelector("#send-btn")?.disabled === false') || undefined, 60_000, "侧栏就绪");
  await until(async () => await rp.evaluate(panel, `!!document.querySelector('[data-offer="collector:open"]')`) || undefined, 20_000, "边逛边吸按钮");
  await rp.click(panel, '[data-offer="collector:open"]');
  await rp.evaluate(panel, 'document.querySelector("#collector-card .bys-tray-input").select(), document.querySelector("#collector-card .bys-tray-input").focus(), true');
  await rp.typeText(panel, "评分, 名称, 保修, 价格");
  await rp.click(panel, "#collector-card .bys-tray-btn.primary");
  const rows = () => rp.evaluate(panel, '[...document.querySelectorAll("#collector-card tbody tr")].map((tr) => [...tr.cells].map((td) => td.textContent))') as Promise<string[][]>;

  for (const tab of tabs) {
    await rp.cdp.send("Page.bringToFront", {}, tab);
    await until(async () => (await rows()).length > tabs.indexOf(tab) || undefined, 10_000, `收进第 ${tabs.indexOf(tab) + 1} 行`).catch(() => undefined);
  }

  await rp.screenshot(panel, join(out, "table.png"));
  const got = await rows();
  console.log(JSON.stringify(got));
  assert.deepEqual(got.toSorted((a, b) => a[1]!.localeCompare(b[1]!)), ITEMS.map((i) => [i.rating || "—", i.name, i.warranty, i.price]).toSorted((a, b) => a[1]!.localeCompare(b[1]!)), "每一列收的是列名对应的内容，页面没有的填 —");
  console.log(`通过。截图：${out}`);
} finally {
  await rp.close(); await rp.remove(); await model.close(); await new Promise<void>((done) => site.close(() => done()));
}
