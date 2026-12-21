import { createServer } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createChecks, launchRealPath, requireHeadless, REPO, siteAddress, until, type Json } from "./harness.mts";
import { startScriptedModel } from "./scripted-model.mts";

requireHeadless();
const out = join(REPO, "out/acceptance/real-path", `${new Date().toISOString().replace(/[:.]/g, "-")}-translate-restore-pill`);
await mkdir(out, { recursive: true });

const pageA = '<article><h1>Weather notes</h1><p id="first">The north station <em>opened in April</em>.</p><p id="second">The harbor received <a href="/data">the second instrument</a> on Friday.</p></article>';
const pageB = '<article><h1>Quiet harbor</h1><p id="only">The southern beacon stayed dark all night.</p></article>';
const server = createServer((req, res) => res.writeHead(200, { "content-type": "text/html;charset=utf-8" }).end(req.url?.startsWith("/b") ? pageB : pageA));
await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${siteAddress(server).port}`;
const urlA = `${base}/a`;
const urlB = `${base}/b`;

const model = await startScriptedModel([
  {
    match: "在页面上翻译",
    steps: [
      { tool: { name: "page_translation", args: { action: "translate", mode: "bilingual", scope: { url: urlA, quotes: ["north station opened in April"] } } } },
      { text: "第一段已双语写入。" },
    ],
  },
  {
    match: "只保留译文覆盖第一段",
    steps: [
      { tool: { name: "page_translation", args: { action: "translate", mode: "translated", scope: { url: urlA, quotes: ["north station opened in April"] } } } },
      { text: "第一段已纯译文覆盖。" },
    ],
  },
], { delayMs: 80 });

const rp = await launchRealPath();
const { checks, check } = createChecks<Json>();

try {
  const work = await rp.attach((await rp.targets()).find(t => t.url === "about:blank")!.targetId);
  await rp.cdp.send("Page.navigate", { url: urlA }, work);
  await until(async () => await rp.evaluate(work, 'document.querySelectorAll("article p").length === 2'), 15_000, "页面 A 就绪");

  const panel = await rp.attach(await rp.openSidePanel());
  await rp.evaluate(panel, `chrome.storage.local.set(${JSON.stringify({ inproc_model_config: { provider: "custom", modelId: "fixture", baseUrl: model.baseUrl }, "inproc_cred:custom": { type: "api_key", key: "local-fixture" } })}).then(() => true)`);
  const ready = 'document.querySelector("#conversation-new")?.disabled === false && document.querySelector("#send-btn")?.disabled === false && !document.querySelector("#status-pill")?.classList.contains("running")';
  await until(async () => await rp.evaluate(panel, ready), 60_000, "侧栏就绪");
  await rp.cdp.send("Page.bringToFront", {}, work);

  const btnState = (session: string) => rp.evaluate(session, `(() => {
    const btn = document.querySelector("#translate-btn");
    const bar = document.querySelector("#composer-bar");
    const r = btn?.getBoundingClientRect();
    const rb = bar?.getBoundingClientRect();
    return {
      active: btn?.classList.contains("is-translated") === true,
      pressed: btn?.getAttribute("aria-pressed"),
      text: btn?.innerText.trim() ?? "",
      title: btn?.title ?? "",
      width: Math.round(r?.width ?? 0),
      height: Math.round(r?.height ?? 0),
      inBar: !!r && !!rb && r.right <= rb.right + 1 && r.top >= rb.top - 2 && r.bottom <= rb.bottom + 2,
    };
  })()`) as Promise<{ active: boolean; pressed: string | null; text: string; title: string; width: number; height: number; inBar: boolean }>;

  const say = async (request: string, answer: string) => {
    await rp.click(panel, "#input");
    await rp.typeText(panel, request);
    await rp.pressEnter(panel);
    await until(async () => await rp.evaluate(panel, `${ready} && [...document.querySelectorAll("#messages .msg.assistant")].some(n => n.innerText.includes(${JSON.stringify(answer)}))`), 60_000, answer);
  };

  const initial = await btnState(panel);
  check("未翻译时侧栏按钮为紧凑图标态", !initial.active && initial.pressed === "false" && initial.text === "", initial);

  await say("在页面上翻译", "第一段已双语写入。");
  const afterBilingual = await until(async () => {
    const s = await btnState(panel);
    return s.active ? s : null;
  }, 10_000, "双语翻译后侧栏展开还原胶囊");
  await rp.screenshot(panel, join(out, "1-light-restore-pill.png"));
  check("对话双语写页后侧栏按钮原位展开「还原」胶囊且不溢出", afterBilingual.active && afterBilingual.pressed === "true" && afterBilingual.text === "还原" && afterBilingual.width > 45 && afterBilingual.inBar, afterBilingual);

  const worker = await rp.attach((await until(() => rp.serviceWorker(), 10_000, "扩展后台就绪")).targetId);
  const tabBId = await rp.evaluate(worker, `chrome.tabs.create({ url: ${JSON.stringify(urlB)}, active: true }).then(t => t.id)`) as number;
  const tabAId = await rp.evaluate(worker, `chrome.tabs.query({}).then(ts => ts.find(t => t.url === ${JSON.stringify(urlA)}).id)`) as number;
  const onUntranslatedTab = await until(async () => {
    const s = await btnState(panel);
    return !s.active ? s : null;
  }, 10_000, "切到未翻译标签页收回胶囊");
  check("切到未翻译标签页后侧栏按钮自动收回", !onUntranslatedTab.active && onUntranslatedTab.text === "", onUntranslatedTab);

  await rp.evaluate(worker, `chrome.tabs.update(${tabAId}, { active: true }).then(() => true)`);
  const backOnTranslatedTab = await until(async () => {
    const s = await btnState(panel);
    return s.active ? s : null;
  }, 10_000, "切回已翻译标签页重新展开胶囊");
  check("切回已翻译标签页后侧栏按钮自动重新展开「还原」", backOnTranslatedTab.active && backOnTranslatedTab.text === "还原", backOnTranslatedTab);

  const secondWindow = await rp.evaluate(worker, `chrome.windows.create({ url: ${JSON.stringify(urlB)}, focused: false }).then(w => w.id)`) as number;
  const beforePanels = new Set((await rp.targets()).filter(t => t.type === "page" && t.url.startsWith(`chrome-extension://${rp.extensionId}/sidepanel.html`)).map(t => t.targetId));
  await rp.openSidePanel(secondWindow);
  const panel2Target = await until(async () => (await rp.targets()).find(t => t.type === "page" && t.url.startsWith(`chrome-extension://${rp.extensionId}/sidepanel.html`) && !beforePanels.has(t.targetId)), 15_000, "第二窗口侧栏打开");
  const panel2 = await rp.attach(panel2Target.targetId);
  await until(async () => await rp.evaluate(panel2, '!!document.querySelector("#translate-btn") && document.querySelector("#send-btn")?.disabled === false'), 30_000, "第二窗口侧栏就绪");
  const panel2State = await btnState(panel2);
  const panel1StillActive = await btnState(panel);
  check("双窗口各自开侧栏时翻译状态按窗口隔离互不串台", panel1StillActive.active && !panel2State.active, { panel1: panel1StillActive.active, panel2: panel2State.active });
  await rp.evaluate(worker, `chrome.windows.remove(${secondWindow}).then(() => true)`).catch(() => {});
  await rp.evaluate(worker, `chrome.tabs.remove(${tabBId}).then(() => true)`).catch(() => {});
  await rp.cdp.send("Page.bringToFront", {}, work);

  await rp.click(panel, "#translate-btn");
  const afterRestore = await until(async () => {
    const html = await rp.evaluate(work, "document.querySelector('article').outerHTML");
    const s = await btnState(panel);
    return html === pageA && !s.active ? s : null;
  }, 10_000, "点侧栏还原胶囊一键还原");
  check("点击侧栏「还原」胶囊后网页还原原文且按钮收回", !afterRestore.active && afterRestore.pressed === "false" && afterRestore.text === "", afterRestore);

  await rp.cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }, { name: "prefers-reduced-motion", value: "reduce" }] }, panel);
  await say("只保留译文覆盖第一段", "第一段已纯译文覆盖。");
  const darkTranslated = await until(async () => {
    const s = await btnState(panel);
    return s.active ? s : null;
  }, 10_000, "深色纯译文模式展开还原胶囊");
  await rp.screenshot(panel, join(out, "2-dark-reduced-motion-restore-pill.png"));
  check("深色与减弱动态效果下纯译文模式同样展开「还原」胶囊且不溢出", darkTranslated.active && darkTranslated.text === "还原" && darkTranslated.inBar, darkTranslated);

  await rp.click(panel, "#translate-btn");
  const restoredDark = await until(async () => await rp.evaluate(work, "document.querySelector('article').outerHTML") === pageA || null, 10_000, "纯译文一键还原").then(() => true, () => false);
  check("深色纯译文模式下点侧栏「还原」胶囊完整恢复原文", restoredDark, { restoredDark });
} catch (error) {
  check("流程完成", false, String(error));
} finally {
  await writeFile(join(out, "result.json"), JSON.stringify({ status: checks.every(c => c.pass) ? "PASS" : "FAIL", checks }, null, 2));
  await rp.close();
  await rp.remove();
  await model.close();
  await new Promise<void>(resolve => server.close(() => resolve()));
}

console.log(`证据：${out}`);
if (checks.some(c => !c.pass)) process.exitCode = 1;
