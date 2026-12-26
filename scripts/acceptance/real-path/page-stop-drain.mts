import { createServer } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createChecks, launchRealPath, requireHeadless, REPO, siteAddress, sleep, until, type Json } from "./harness.mts";
import { useScriptedModel } from "./inproc-config.mts";
import { startScriptedModel } from "./scripted-model.mts";

requireHeadless();

const out = join(REPO, "out/acceptance/page-stop-drain");
await mkdir(out, { recursive: true });

type Rect = { x: number; y: number; width: number; height: number };
type Tab = { shown: boolean; tone: string | null; a: string; b: string; end: string | null; endEnabled: boolean; rect: Rect | null; button: Rect | null };

const PAGE = `<!doctype html><meta charset="utf-8"><title>备注 · 订单 1024</title><style>body{margin:40px;font:15px/1.8 -apple-system,"PingFang SC",sans-serif;max-width:560px}textarea{width:100%;height:120px}</style>
<h1>订单 1024</h1><label>备注<textarea id="note" oninput="writeLog.push(Date.now())"></textarea></label><button id="save" onclick="fetch('/save')">记下</button><button id="busy" onclick="const x=new XMLHttpRequest();x.open('GET','/busy',false);x.send();const t=Date.now();while(Date.now()-t<25000);">整理</button><script>window.writeLog=[]</script>`;

const saves: number[] = [];
let frozen = false;

const site = createServer((q, r) => {
  if ((q.url ?? "").startsWith("/save")) saves.push(Date.now());
  if (q.url === "/busy") frozen = true;
  r.writeHead(200, { "content-type": "text/html;charset=utf-8" }).end(PAGE);
});

await new Promise<void>(r => site.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${siteAddress(site).port}`;

const GOAL = "把备注慢慢写完再保存";
const FROZEN_GOAL = "点一下整理按钮";
const program = `let text = "";
for (let i = 1; i <= 8; i++) { text += "第" + i + "段；"; await browser.fill({ target: "#note", value: text }); await browser.sleep({ ms: 500 }); }
await browser.click({ target: "#save" });
return "saved";`;

const model = await startScriptedModel([
  { match: GOAL, steps: [{ tool: { name: "browser_run", args: { label: "写备注", code: program } }, delayMs: 300 }, { text: "备注写好并保存了。" }] },
  { match: FROZEN_GOAL, steps: [{ tool: { name: "click", args: { target: "#busy" } }, delayMs: 300 }, { text: "整理好了。" }] },
]);

const rp = await launchRealPath();
const { checks, check } = createChecks<Json>();

const asJson = (v: unknown) => v as Json;
const timeline: Array<{ at: number; tone: string | null; a: string; end: string | null }> = [];

try {
  const work = await rp.attach((await rp.targets()).find(t => t.url === "about:blank")!.targetId);
  const isolated = new Set<number>();

  rp.cdp.onEvent("Runtime.executionContextCreated", (m: { sessionId?: string; params: { context: { id: number; origin: string; auxData?: { type?: string } } } }) => {
    if (m.sessionId === work && m.params.context.auxData?.type === "isolated" && m.params.context.origin.startsWith("chrome-extension://")) isolated.add(m.params.context.id);
  });
  rp.cdp.onEvent("Runtime.executionContextDestroyed", (m: { sessionId?: string; params: { executionContextId: number } }) => { if (m.sessionId === work) isolated.delete(m.params.executionContextId); });

  const inExtension = async <T,>(expression: string): Promise<T | null> => {
    for (const contextId of [...isolated]) {
      const res = await rp.cdp.send("Runtime.evaluate", { expression: `(() => { const ns = globalThis.__sideagent; return ns?.cursor ? (${expression}) : undefined; })()`, contextId, returnByValue: true }, work).catch(() => null) as { result?: { value?: T } } | null;

      if (res?.result && res.result.value !== undefined) return res.result.value;
    }

    return null;
  };

  const tab = () => inExtension<Tab | null>("ns.edgeTab?.() ?? null");

  // WHY: 刷新后按钮先有了坐标，但胶囊还没展开到能点。用容器实际范围判断，避免在裁剪区外点击。
  const clickable = (t: Tab | null, end: string) => {
    if (!t?.shown || t.end !== end || !t.endEnabled || !t.button || !t.rect) return null;
    const r = t.rect, b = t.button;
    const x = b.x + b.width / 2, y = b.y + b.height / 2;
    return b.width > 0 && b.height > 0 && x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height ? t : null;
  };

  const mouseClick = async (r: Rect) => {
    const at = { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    await rp.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...at, button: "none" }, work);

    for (const type of ["mousePressed", "mouseReleased"]) await rp.cdp.send("Input.dispatchMouseEvent", { type, ...at, button: "left", clickCount: 1 }, work);
  };

  await rp.cdp.send("Runtime.enable", {}, work);
  await rp.cdp.send("Page.enable", {}, work);
  await rp.cdp.send("Emulation.setDeviceMetricsOverride", { width: 1100, height: 640, deviceScaleFactor: 1, mobile: false }, work);
  await rp.cdp.send("Page.navigate", { url: origin }, work);
  await until(async () => (await inExtension<boolean>("true")) ?? null, 15000, "备注页加载、扩展脚本就位");

  const panel = await rp.attach(await rp.openSidePanel());
  await useScriptedModel(rp, panel, model.baseUrl);
  await rp.cdp.send("Page.bringToFront", {}, work);
  const ask = async (text: string) => { await rp.focusForTyping(panel, "#input"); await rp.typeText(panel, text); await rp.pressEnter(panel); };

  const stopMidway = async (label: string, waitMs: number) => {
    const before = Number(await rp.evaluate(work, "window.writeLog.length"));
    await until(async () => Number(await rp.evaluate(work, "window.writeLog.length")) >= before + 2 || null, 30000, `${label}：脚本开始往备注里写`);
    const states = new Set<string>();
    for (const end = Date.now() + 1500; Date.now() < end; await sleep(40)) { const t = await tab(); states.add(t?.shown && t.end === "stop" ? "有停止键" : `${t?.a ?? ""}：没有停止键`); }
    check(`${label}：一步接一步做的时候，停止键一直都在`, states.size === 1 && states.has("有停止键"), asJson([...states]));
    const stopTab = await until(async () => { return clickable(await tab(), "stop"); }, 5000, "胶囊上有停止键").catch(() => null);
    check(`${label}：脚本在写时胶囊上有停止键`, !!stopTab, asJson(stopTab));

    if (!stopTab) throw new Error("没有停止键可点");
    const clickedAt = Date.now();
    await mouseClick(stopTab.button!);
    let handAt: number | null = null;

    while (Date.now() - clickedAt < waitMs) {
      const t = await tab();

      if (t) timeline.push({ at: Date.now() - clickedAt, tone: t.tone, a: t.a, end: t.end });

      if (t?.a === "现在归你") { handAt = Date.now(); break; }
      await sleep(40);
    }

    check(`${label}：点停后出现「现在归你」`, handAt !== null, asJson({ ms: handAt === null ? null : handAt - clickedAt }));

    return { clickedAt, handAt };
  };

  await ask(GOAL);
  const { handAt } = await stopMidway("4 秒的脚本", 15000);

  if (handAt === null) throw new Error("没等到现在归你");
  await sleep(4500);
  const writes = await rp.evaluate(work, "window.writeLog") as number[];
  const lateWrites = writes.filter(at => at > handAt!).map(at => at - handAt!);
  const lateSaves = saves.filter(at => at > handAt!).map(at => at - handAt!);
  check("「现在归你」出现以后，备注框不再被助手改", lateWrites.length === 0, asJson({ lateWritesMs: lateWrites, writes: writes.length }));
  check("「现在归你」出现以后，站点不再收到保存", lateSaves.length === 0, asJson({ lateSavesMs: lateSaves, saves: saves.length }));
  await rp.screenshot(work, join(out, "handed.png"));

  const hand = await tab();
  check("「现在归你」带可点的「继续」", hand?.a === "现在归你" && hand.end === "继续" && hand.endEnabled && !!hand.button, asJson(hand));

  await rp.cdp.send("Page.reload", {}, work);
  const back = await until(async () => { const t = await tab(); return t?.a === "现在归你" ? clickable(t, "继续") : null; }, 10000, "刷新后的交还入口").catch(() => null);
  check("刷新这一页后，「现在归你」和「继续」还在", !!back, asJson(back));

  if (back?.button) {
    await mouseClick(back.button);
    const done = await until(async () => (await rp.evaluate(panel, '!!document.querySelector("#messages")?.innerText.includes("备注写好并保存了")')) || null, 30000, "交还后接着做完").catch(() => null);
    check("点「继续」交还后，助手接着做完", !!done, asJson({ done: !!done }));
  }

  await ask(FROZEN_GOAL);
  await until(async () => (await rp.evaluate(panel, '!document.querySelector("#takeover-btn")?.hidden')) || null, 15000, "可以接管");
  await until(async () => frozen || null, 15000, "点了整理，网页卡住");
  const frozenAt = Date.now();
  await rp.click(panel, "#takeover-btn");
  const said = await until(async () => (await rp.evaluate(panel, '!!document.body.innerText.includes("这一页可能还会被它改动")')) || null, 20000, "侧栏提示").catch(() => null);
  const waited = said ? Date.now() - frozenAt : null;
  check("网页卡住、那一步一直不结束时，停止等到上限就交给用户，并如实说「这一页可能还会被它改动」", waited !== null && waited >= 8000 && waited <= 18000, asJson({ waitedMs: waited }));
} catch (error) {
  check("流程完成", false, String(error));
} finally {
  await writeFile(join(out, "result.json"), JSON.stringify({ checks, timeline, saves, notCovered: ["真实网站", "真实模型", "两个窗口同时开侧栏", "超时后那一步仍会继续改页面（取消不了，只如实提示）"], modelRequests: model.requests }, null, 2));
  await rp.close(); await rp.remove(); await model.close(); await new Promise<void>(r => site.close(() => r()));
}

if (checks.some(c => !c.pass)) process.exitCode = 1;
