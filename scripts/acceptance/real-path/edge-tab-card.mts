import { createServer } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createChecks, launchRealPath, requireHeadless, REPO, siteAddress, sleep, until, type Json } from "./harness.mts";
import { configureViaSettings } from "./inproc-config.mts";
import { startScriptedModel } from "./scripted-model.mts";

requireHeadless();
const out = join(REPO, "out/acceptance/real-path", `${new Date().toISOString().replace(/[:.]/g, "-")}-edge-tab-card`);
await mkdir(out, { recursive: true });
const html = `<!doctype html><meta charset="utf-8"><title>报名表</title><body style="font:15px system-ui;padding:40px"><h2>活动报名</h2>${[1, 2, 3, 4, 5].map(i => `<p><label>第 ${i} 项 <input id="f${i}"></label></p>`).join("")}${"<p>说明文字。</p>".repeat(40)}</body>`;
const site = createServer((_q, r) => r.writeHead(200, { "content-type": "text/html;charset=utf-8" }).end(html));
await new Promise<void>(r => site.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${siteAddress(site).port}/`;
const GOAL = "帮我把报名表五项都填上";
const STEER = "第五项填周六下午";
const fill = (i: number, delayMs = 0) => ({ tool: { name: "fill", args: { target: `#f${i}`, value: `值${i}` } }, delayMs });
const payloads: string[] = [];
const model = await startScriptedModel([{ match: "报名表五项", steps: [fill(1), fill(2, 1500), fill(3, 9000), fill(4, 15000), fill(5, 45000), { text: "五项都填好了。" }] }], undefined, p => { payloads.push(JSON.stringify(p.messages)); });
const rp = await launchRealPath();
const { checks, check } = createChecks<Json>();
const MID_Y = 84;
type Rect = { x: number; y: number; width: number; height: number };
type Tab = { shown: boolean; tone: string | null; a: string; rect: Rect | null; button: Rect | null; offset: number | null; slim: boolean; b: string; task: boolean; card: { rect: Rect; input: Rect; goal: string; steps: number; placeholder: string } | null };

try {
  const work = await rp.attach((await rp.targets()).find(t => t.url === "about:blank")!.targetId);
  const isolated = new Map<string, Set<number>>();
  rp.cdp.onEvent("Runtime.executionContextCreated", (m: { sessionId?: string; params: { context: { id: number; origin: string; auxData?: { type?: string } } } }) => {
    if (m.sessionId && m.params.context.auxData?.type === "isolated" && m.params.context.origin.startsWith("chrome-extension://")) { const set = isolated.get(m.sessionId) ?? new Set(); set.add(m.params.context.id); isolated.set(m.sessionId, set); }
  });
  rp.cdp.onEvent("Runtime.executionContextsCleared", (m: { sessionId?: string }) => { if (m.sessionId) isolated.get(m.sessionId)?.clear(); });
  const tab = async (session = work): Promise<Tab | null> => {
    for (const id of [...(isolated.get(session) ?? [])]) {
      const res = await rp.cdp.send("Runtime.evaluate", { expression: "globalThis.__sideagent?.edgeTab?.() ?? undefined", contextId: id, returnByValue: true }, session).catch(() => null) as { result?: { value?: Tab } } | null;
      if (res?.result?.value !== undefined) return res.result.value;
    }
    return null;
  };
  const load = async (session: string) => {
    await rp.cdp.send("Runtime.enable", {}, session);
    await rp.cdp.send("Page.navigate", { url: origin }, session);
    await until(async () => await rp.evaluate(session, "document.readyState === 'complete'") || null, 15_000, "页面载入");
    await sleep(1500);
  };
  await load(work);
  const width = await rp.evaluate(work, "document.documentElement.clientWidth") as number;
  const height = await rp.evaluate(work, "innerHeight") as number;
  const x = width - 5;
  const atEdge = (session: string, y: number) => rp.evaluate(session, `document.elementFromPoint(${x}, ${y})?.getAttribute("data-sideagent-overlay") ?? ""`);
  const mouse = (session: string, type: string, mx: number, my: number, held = false) => rp.cdp.send("Input.dispatchMouseEvent", { type, x: mx, y: my, button: type === "mouseMoved" && !held ? "none" : "left", buttons: held || type === "mousePressed" ? 1 : 0, clickCount: 1 }, session);
  const drag = async (session: string, from: number, to: number) => {
    await mouse(session, "mouseMoved", x, from); await sleep(400);
    await mouse(session, "mousePressed", x, from);
    for (let y = from; Math.abs(to - y) > 1; y += Math.sign(to - y) * Math.min(30, Math.abs(to - y))) { await mouse(session, "mouseMoved", x, y, true); await sleep(16); }
    await mouse(session, "mouseMoved", x, to, true);
    await mouse(session, "mouseReleased", x, to);
    await sleep(600);
  };
  const shot = async (session: string, name: string, y = 0, h = height) => {
    const r = await rp.cdp.send("Page.captureScreenshot", { format: "png", clip: { x: width - 340, y, width: 340, height: h, scale: 2 } }, session) as { data: string };
    await writeFile(join(out, name), Buffer.from(r.data, "base64"));
  };

  check("a0 默认停在原位", await atEdge(work, MID_Y) === "edge-tab", await atEdge(work, MID_Y));
  await drag(work, MID_Y, MID_Y + 300);
  const translated = await rp.evaluate(work, "!!document.querySelector('[data-bys-translation]')");
  await mouse(work, "mouseMoved", width - 400, 300);
  const rested = await until(async () => { const t = await tab(); return t && !t.shown ? t : null; }, 3000, "收回窄条").then(() => true, () => false);
  await shot(work, "a-dragged.png");
  check("a 拖下 300px：停在新位置、不算点、移开收回", await atEdge(work, MID_Y + 300) === "edge-tab" && await atEdge(work, MID_Y) !== "edge-tab" && translated === false && rested, { at: await atEdge(work, MID_Y + 300), translated, rested });

  const otherId = (await rp.cdp.send("Target.createTarget", { url: "about:blank" }) as { targetId: string }).targetId;
  const other = await rp.attach(otherId);
  await load(other);
  check("b 新开一页停在拖过的高度", await atEdge(other, MID_Y + 300) === "edge-tab", await atEdge(other, MID_Y + 300));
  const otherHeight = await rp.evaluate(other, "innerHeight") as number;
  await drag(other, MID_Y + 300, otherHeight - 1);
  const otherBottom = otherHeight - 8 - 20;
  const bottom = Math.min(height, otherHeight) - 8 - 20;
  check("c 拖到窗口底不出界", await atEdge(other, otherBottom) === "edge-tab", { height, otherHeight, otherWidth: await rp.evaluate(other, "document.documentElement.clientWidth") as number, width, at: await atEdge(other, otherBottom) });
  await sleep(500);
  check("b2 第一页跟着同步", await atEdge(work, bottom) === "edge-tab", await atEdge(work, bottom));
  await rp.cdp.send("Target.closeTarget", { targetId: otherId });

  await rp.cdp.send("Page.bringToFront", {}, work);
  const panel = await rp.attach(await rp.openSidePanel());
  await until(async () => await rp.evaluate(panel, `document.querySelector("#conversation-new")?.disabled === false && document.querySelector("#send-btn")?.disabled === false`) || undefined, 30_000, "侧栏可发送");
  await configureViaSettings(rp, panel, { providerId: "custom", modelId: "demo-model", credential: { type: "api_key", key: "test-key" } }, { baseUrl: model.baseUrl });
  await rp.cdp.send("Page.bringToFront", {}, work);
  await rp.click(panel, "#input"); await rp.typeText(panel, GOAL); await rp.pressEnter(panel);
  await until(async () => await rp.evaluate(work, `document.querySelector("#f2").value === "值2"`) || undefined, 30_000, "前两项已填");
  await rp.cdp.send("Target.closeTarget", { targetId: (await rp.targets()).find(t => t.url.includes("sidepanel"))!.targetId });
  const stopButton = async () => {
    const t = await tab();
    return t?.shown && t.tone === "work" && t.task && t.button && t.rect && t.button.x - 30 >= t.rect.x ? t.button : null;
  };
  await until(stopButton, 10_000, "工作中的胶囊显示停止键");
  await shot(work, "d0-collapsed.png");
  const beforeButton = await until(async () => {
    const first = await stopButton();
    await sleep(120);
    const second = await stopButton();
    return first && second && Math.abs(first.y - second.y) < 0.1 ? second : null;
  }, 10_000, "悬停前停止键停稳");
  await mouse(work, "mouseMoved", beforeButton.x - 30, beforeButton.y + beforeButton.height / 2);
  await until(async () => (await tab())?.card || null, 3000, "进度卡展开").catch(() => null);
  await sleep(600);
  const opened = await tab();
  await shot(work, "d-card.png");
  const c = opened?.card;
  const stayed = Math.abs((opened?.button?.y ?? -99) - beforeButton.y) < 2;
  check("d 悬停展开成进度卡：目标、做过的步骤；在窗口里，停止键没挪", Boolean(c && c.goal.includes("报名表") && c.steps >= 2 && c.rect.y >= 0 && c.rect.y + c.rect.height <= height) && stayed, { card: c ?? null, before: beforeButton, after: opened?.button ?? null });

  if (c) {
    await mouse(work, "mouseMoved", c.input.x + 40, c.input.y + c.input.height / 2);
    await mouse(work, "mousePressed", c.input.x + 40, c.input.y + c.input.height / 2);
    await mouse(work, "mouseReleased", c.input.x + 40, c.input.y + c.input.height / 2);
    await rp.cdp.send("Input.insertText", { text: STEER }, work);
    await mouse(work, "mouseMoved", width - 600, 300);
    await sleep(900);
    const kept = Boolean((await tab())?.card);
    await shot(work, "e-typed.png");
    const before = payloads.length;
    await rp.cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" }, work);
    await rp.cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 }, work);
    await sleep(500);
    const placeholder = (await tab())?.card?.placeholder ?? "";
    await shot(work, "e-sent.png");
    const delivered = await until(async () => payloads.slice(before).some(p => p.includes(STEER)) || null, 30_000, "模型收到补的一句").then(() => true, () => false);
    const leaked = await rp.evaluate(work, `[1,2,3,4,5].some(i => document.querySelector("#f"+i).value.includes("周六"))`);
    check("e 补一句：打字时不收起、卡上说已交给助手、模型收到、没漏进网页", kept && placeholder.includes("已交给助手") && delivered && leaked === false, { kept, placeholder, delivered, leaked });

    await rp.evaluate(work, "document.activeElement?.blur?.(); true");
    await mouse(work, "mouseMoved", width - 600, 320);
    const closed = await until(async () => { const t = await tab(); return t && !t.card ? true : null; }, 4000, "收起").then(() => true, () => false);

    await rp.cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }, { name: "prefers-reduced-motion", value: "reduce" }] }, work);
    const again = await until(async () => { const t = await tab(); return t?.rect && t.rect.height < 41 && t.button ? t : null; }, 3000, "缩回一行").catch(() => null);
    const beforeDark = again ? { tone: again.tone, task: again.task, button: again.button } : null;
    if (again?.button) await mouse(work, "mouseMoved", again.button.x - 30, again.button.y + again.button.height / 2);
    const darkCard = await until(async () => (await tab())?.card || null, 3000, "深色下展开").catch(() => null);
    await sleep(400);
    await shot(work, "f-dark-reduced.png");
    check("f 发完移开收回；深色加减少动态效果照样展开", closed && Boolean(darkCard?.goal), { closed, beforeDark, darkCard: darkCard ?? null });
  }

  // WHY: the page is changed under a running status, as a real page does; it must give way without being touched.
  await rp.cdp.send("Emulation.setEmulatedMedia", { features: [] }, work);
  await mouse(work, "mouseMoved", width - 600, 320);
  const settledTab = (label: string, ok: (t: Tab) => boolean) => until(async () => { const t = await tab(); return t?.shown && t.tone === "work" && !t.card && ok(t) ? t : null; }, 20_000, label, 100);
  const still = await settledTab("进行中的提示", t => !!t.rect && !t.slim && t.rect.height < 41);
  const spot = still.rect!;
  await rp.evaluate(work, `(() => { window.hits = 0; const c = document.createElement("div"), b = document.createElement("button"); c.id = "cover"; b.textContent = "虚构按钮"; b.onclick = () => { window.hits += 1; }; c.style.cssText = "position:fixed;right:8px;top:${Math.round(spot.y + 4)}px;width:96px;height:32px"; b.style.cssText = "width:100%;height:100%"; c.attachShadow({ mode: "closed" }).append(b); const roll = document.createElement("div"); roll.style.cssText = "width:120px;height:20px;overflow:auto"; roll.innerHTML = "<div style='width:9000px;height:10px'></div>"; document.body.append(c, roll); setInterval(() => { roll.scrollLeft = (roll.scrollLeft + 3) % 5000; }, 50); })()`);
  const apart = (t: Tab, r: Rect) => !!t.rect && (t.rect.y >= r.y + r.height || t.rect.y + t.rect.height <= r.y || t.rect.x >= r.x + r.width);
  const button = await rp.evaluate(work, `(({ x, y, width, height }) => ({ x, y, width, height }))(document.querySelector("#cover").getBoundingClientRect())`) as Rect;
  const moved = await settledTab("给网页按钮让位", t => apart(t, button)).catch(() => null);
  const places: number[] = [];
  for (let i = 0; i < 12; i++) { await sleep(300); const t = await tab(); if (t?.rect) places.push(Math.round(t.rect.y)); }
  const steady = places.length === 12 && new Set(places.slice(2)).size === 1;
  const [bx, by] = [button.x + button.width / 2, button.y + button.height / 2];
  await mouse(work, "mouseMoved", bx, by); await mouse(work, "mousePressed", bx, by); await mouse(work, "mouseReleased", bx, by);
  await shot(work, "g-gave-way.png");
  check("g 网页一直有东西在滚动时，也从封闭组件里的按钮上让开并停稳：文字和停止键都在，点按钮由网页收到", Boolean(moved && !moved.slim && moved.a && moved.button) && steady && await rp.evaluate(work, "window.hits") === 1, { moved, button, places, hits: await rp.evaluate(work, "window.hits") });

  await rp.evaluate(work, `(() => { const d = document.createElement("div"); d.id = "crowd"; d.style.cssText = "position:fixed;inset:0 14px 0 auto;width:460px;background:#fff;font:14px/18px system-ui;text-align:right;overflow:hidden"; d.innerHTML = "虚构文字，写满整列，一直到右边。<br>".repeat(120); document.body.append(d); })()`);
  await mouse(work, "mouseMoved", 40, 320);
  const slim = await settledTab("没有空处时收成窄标", t => t.slim && !!t.rect && t.rect.width < 14).catch(() => null);
  await shot(work, "h-slim.png");
  const edge = await rp.evaluate(work, "document.documentElement.clientWidth") as number;
  const readable = slim?.rect ? slim.rect.x >= edge - 14 : false;
  const inset = (px: number) => rp.evaluate(work, `document.querySelector("#crowd").style.right = "${px}px"; true`);
  await inset(5);
  const thin = await settledTab("文字再靠边时收成细条", t => t.slim && !!t.rect && t.rect.width < 3.5).catch(() => null);
  await shot(work, "h-thin.png");
  await inset(14);
  if (slim?.rect) await mouse(work, "mouseMoved", slim.rect.x + slim.rect.width / 2, slim.rect.y + slim.rect.height / 2);
  const opened2 = await until(async () => { const t = await tab(); return t && !t.slim && t.button && t.rect && t.rect.width > 60 ? t : null; }, 4000, "指上去展开").catch(() => null);
  await mouse(work, "mouseMoved", 40, 320);
  const back = await settledTab("移开收回窄标", t => t.slim).catch(() => null);
  check("h 整列都有内容时收成窄标，不压文字；指上去看得到状态和停止键，移开收回", readable && Boolean(thin?.rect && thin.rect.x >= edge - 5) && Boolean(opened2?.a) && Boolean(back), { slim, thin, opened2, back: back?.rect ?? null });

  await rp.evaluate(work, "document.activeElement?.blur?.(); true");
  const steps: Array<{ tone: string | null; slim: boolean; a: string }> = [];
  for (let i = 0; i < 8 && !(steps.length > 1 && !steps.at(-1)!.slim); i++) {
    const key = { key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, modifiers: 8 };
    await rp.cdp.send("Input.dispatchKeyEvent", { type: "keyDown", ...key }, work); await rp.cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...key }, work);
    await sleep(700);
    const t = await tab();
    if (t?.shown) steps.push({ tone: t.tone, slim: t.slim, a: t.a });
  }
  const focused = await rp.evaluate(work, "document.activeElement?.getAttribute?.('data-sideagent-overlay') ?? ''");
  await shot(work, "i-keyboard.png");
  check("i 用键盘操作时窄标不变宽，走到它上面才展开，读得到状态", steps.some(step => step.slim) && steps.at(-1)?.slim === false && Boolean(steps.at(-1)?.a) && focused === "edge-tab", { steps, focused });
  await rp.evaluate(work, `document.activeElement?.blur?.(); document.querySelector("#crowd").remove(); document.querySelector("#cover").remove(); true`);
  const again2 = await settledTab("空出来后恢复", t => !t.slim).catch(() => null);
  check("j 网页空出来以后恢复成完整提示", Boolean(again2?.a && again2.button), { again2 });
} catch (error) { check("流程完成", false, String(error)); } finally {
  await writeFile(join(out, "result.json"), JSON.stringify({ status: checks.every(c => c.pass) ? "pass" : "fail", checks, dependency: "real isolated extension, real side panel; local form page; scripted model" }, null, 2));
  await rp.close(); await rp.remove(); await model.close(); site.close();
}

console.log(JSON.stringify({ status: checks.every(c => c.pass) ? "pass" : "fail", out }));
if (checks.some(c => !c.pass)) process.exitCode = 1;
