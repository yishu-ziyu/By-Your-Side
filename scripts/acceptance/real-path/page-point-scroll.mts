import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { launchRealPath, REPO, requireHeadless, siteAddress, sleep, until } from "./harness.mts";
import { configureViaSettings } from "./inproc-config.mts";

requireHeadless();
const out = join(REPO, "out/acceptance/real-path", new Date().toISOString().replace(/[:.]/g, "-") + "-page-point-scroll");
await mkdir(out, { recursive: true });
const PAGE = await readFile(join(REPO, "scripts/acceptance/fixtures/page-pick.html"), "utf8");
const LONG_ANSWER = [
  "@@answer",
  "本周进店人数在周四出现明显峰值，随后两天逐步回落到常规高位。",
  "",
  ...Array.from({ length: 16 }, (_, i) => `- 第 ${i + 1} 项观察：周四前后客流变化与周边活动、促销节奏和午晚高峰叠加高度相关，建议结合当天菜单和翻台率继续核对明细。`),
  "@@end",
].join("\n");

const site = createServer((req, res) => {
  if (req.url?.startsWith("/v1/")) {
    let raw = "";
    req.on("data", chunk => { raw += chunk; });
    req.on("end", () => void (async () => {
      if (req.method === "GET") return void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ object: "list", data: [{ id: "point-model", object: "model" }] }));
      const reply = raw.includes("@@answer") ? LONG_ANSWER : "OK";
      if (!JSON.parse(raw).stream) return void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ id: "x", object: "chat.completion", choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: reply } }] }));
      res.writeHead(200, { "content-type": "text/event-stream" });
      const send = (delta: object, finish: string | null = null) => res.write("data: " + JSON.stringify({ id: "x", object: "chat.completion.chunk", model: "point-model", choices: [{ index: 0, delta, finish_reason: finish }] }) + "\n\n");
      for (let i = 0; i < reply.length && !res.destroyed; i += 6) { send({ content: reply.slice(i, i + 6) }); await sleep(18); }
      send({}, "stop");
      res.end("data: [DONE]\n\n");
    })());
    return;
  }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(PAGE);
});
await new Promise<void>(done => site.listen(0, "127.0.0.1", done));
const origin = "http://127.0.0.1:" + siteAddress(site).port;
const rp = await launchRealPath();

type DomNode = { backendNodeId: number; attributes?: string[]; children?: DomNode[]; shadowRoots?: DomNode[] };
const find = (node: DomNode): DomNode | null => {
  if ((node.attributes ?? []).includes("data-sideagent-page-pick") && node.shadowRoots?.length) return node.shadowRoots[0]!;
  for (const child of [...(node.children ?? []), ...(node.shadowRoots ?? [])]) { const hit = find(child); if (hit) return hit; }
  return null;
};

try {
  const workTarget = (await rp.targets()).find(t => t.url === "about:blank")!.targetId;
  const work = await rp.attach(workTarget);
  await rp.cdp.send("Page.enable", {}, work);
  await rp.cdp.send("Page.navigate", { url: origin + "/board" }, work);
  await until(() => rp.evaluate(work, 'document.readyState==="complete"&&!!document.querySelector("[data-sideagent-ask]")') as Promise<boolean>, 15_000, "网页就绪");
  const panel = await rp.attach(await rp.openSidePanel());
  await until(() => rp.evaluate(panel, 'document.querySelector("#conversation-new")?.disabled===false') as Promise<boolean>, 60_000, "侧栏就绪");
  const settings = await configureViaSettings(rp, panel, { providerId: "custom", modelId: "point-model", credential: { type: "api_key", key: "local-fixture" } }, { baseUrl: origin + "/v1" });
  await rp.cdp.send("Target.closeTarget", { targetId: settings.settingsTargetId }).catch(() => {});
  await rp.cdp.send("Target.activateTarget", { targetId: workTarget });
  await rp.cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true }, work);

  const inside = async <T,>(body: string): Promise<T | null> => {
    const { root } = await rp.cdp.send("DOM.getDocument", { depth: -1, pierce: true }, work) as { root: DomNode };
    const shadow = find(root);
    if (!shadow) return null;
    const { object } = await rp.cdp.send("DOM.resolveNode", { backendNodeId: shadow.backendNodeId }, work) as { object: { objectId: string } };
    const reply = await rp.cdp.send("Runtime.callFunctionOn", { objectId: object.objectId, functionDeclaration: "function(){" + body + "}", returnByValue: true }, work);
    return (reply.result?.value ?? null) as T | null;
  };
  const key = async (name: string, code: string, vk: number, modifiers = 0) => {
    for (const type of ["keyDown", "keyUp"]) await rp.cdp.send("Input.dispatchKeyEvent", { type, key: name, code, windowsVirtualKeyCode: vk, modifiers, ...(name === "Enter" && type === "keyDown" ? { text: "\r" } : {}) }, work);
  };
  const clickAt = async (x: number, y: number) => {
    await rp.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y }, work);
    await sleep(60);
    for (const type of ["mousePressed", "mouseReleased"]) await rp.cdp.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 }, work);
  };

  await rp.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 200, y: 200 }, work);
  await key("j", "KeyJ", 74, process.platform === "darwin" ? 4 : 2);
  await until(() => rp.evaluate(work, '!!document.querySelector("[data-sideagent-page-pick]")') as Promise<boolean>, 5_000, "快捷键打开");

  const target = await rp.evaluate(work, '(()=>{const e=document.querySelector("#sec-chart");e.scrollIntoView({block:"start",behavior:"instant"});const r=e.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2,scrollY:window.scrollY}})()') as { x: number; y: number; scrollY: number };
  await sleep(200);
  await clickAt(target.x, target.y);
  await until(async () => (await inside<number>("return this.querySelectorAll('.token').length")) === 1, 8_000, "选中图表区块");
  await rp.typeText(work, "详细分析这段趋势");
  await key("Enter", "Enter", 13);

  await until(async () => {
    const info = await inside<{ overflow: number; done: boolean }>("const o=this.querySelector('.out');return{overflow:o?o.scrollHeight-o.clientHeight:0,done:!!this.querySelector('.acts')}");
    return !!info && info.overflow >= 240 && !info.done;
  }, 15_000, "生成中内容已超出可视高度", 40);

  const box = (await inside<{ x: number; y: number; right: number; top: number; bottom: number; height: number; barW: number }>(
    "const o=this.querySelector('.out');o.dataset.keep='1';const r=o.getBoundingClientRect();return{x:r.left+r.width/2,y:r.top+r.height/2,right:r.right,top:r.top,bottom:r.bottom,height:r.height,barW:o.offsetWidth-o.clientWidth}"
  ))!;

  // 1a. Mouse wheel scroll down while streaming
  await rp.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: box.x, y: box.y }, work);
  await rp.cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: box.x, y: box.y, deltaX: 0, deltaY: 110 }, work);
  await sleep(320);
  const mid = (await inside<{ scrollTop: number; kept: boolean; done: boolean; len: number; thumbY: number }>(
    "const o=this.querySelector('.out');const r=o.getBoundingClientRect();const th=Math.max(20,(o.clientHeight/o.scrollHeight)*r.height);const ty=r.top+(o.scrollTop/o.scrollHeight)*r.height+th/2;return{scrollTop:o?.scrollTop??-1,kept:o?.dataset.keep==='1',done:!!this.querySelector('.acts'),len:o?.innerText.length??0,thumbY:Math.min(r.bottom-12,Math.max(r.top+12,ty))}"
  ))!;
  assert.equal(mid.done, false, "测试滚动时仍在流式生成");
  assert.equal(mid.kept, true, "流式生成过程中不重建滚动容器");
  assert.ok(mid.scrollTop >= 60, `生成中滚轮下滑应保持位置，实际 scrollTop=${mid.scrollTop}`);

  // 1b. Grab the actual scrollbar thumb and drag down while more chunks arrive
  if (box.barW >= 6) {
    const bx = box.right - Math.max(3, box.barW / 2);
    const endY = box.bottom - 14;
    await rp.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: bx, y: mid.thumbY }, work);
    await rp.cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: bx, y: mid.thumbY, button: "left", buttons: 1, clickCount: 1 }, work);
    for (const frac of [0.35, 0.7, 1]) {
      const y = mid.thumbY + (endY - mid.thumbY) * frac;
      await rp.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: bx, y, button: "left", buttons: 1 }, work);
      await sleep(70);
    }
    await rp.cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: bx, y: endY, button: "left", clickCount: 1 }, work);
  } else {
    await rp.cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: box.x, y: box.y, deltaX: 0, deltaY: 160 }, work);
  }
  await sleep(320);
  const later = (await inside<{ scrollTop: number; kept: boolean; done: boolean; len: number }>(
    "const o=this.querySelector('.out');return{scrollTop:o?.scrollTop??-1,kept:o?.dataset.keep==='1',done:!!this.querySelector('.acts'),len:o?.innerText.length??0}"
  ))!;
  assert.ok(later.len > mid.len, "继续收到新内容");
  assert.equal(later.kept, true, "继续流式输出时滚动容器仍未重建");
  assert.ok(later.scrollTop > mid.scrollTop + 20, `继续往下滚/拖后 scrollTop 应增加：${mid.scrollTop} -> ${later.scrollTop}`);
  await rp.screenshot(work, join(out, "1-streaming-scrolled.png"));

  // 1c. Scroll position preserved when generation finishes
  await until(() => inside<boolean>("return !!this.querySelector('.acts')"), 20_000, "生成完成");
  const finished = (await inside<{ scrollTop: number; kept: boolean; locateVisible: boolean }>(
    "const o=this.querySelector('.out');const l=this.querySelector('.locate');return{scrollTop:o?.scrollTop??-1,kept:o?.dataset.keep==='1',locateVisible:!!l&&!l.hidden}"
  ))!;
  assert.equal(finished.kept, true, "生成完成切换动作条时不重建滚动容器");
  assert.ok(finished.scrollTop >= later.scrollTop - 10, `生成完成后不应跳回顶部：${later.scrollTop} -> ${finished.scrollTop}`);
  assert.equal(finished.locateVisible, false, "原位置还在视口内时不显示回到原处按钮");
  await rp.screenshot(work, join(out, "2-in-view.png"));

  // 2. Scroll away -> locate button appears -> click returns smoothly to target
  const settledBubble = async () => {
    let prev = "";
    await until(async () => {
      const r = await inside<{ x: number; y: number }>("const r=this.querySelector('.bubble').getBoundingClientRect();return{x:Math.round(r.x),y:Math.round(r.y)}");
      const cur = JSON.stringify(r);
      const steady = !!r && cur === prev;
      prev = cur;
      return steady;
    }, 3_000, "悬浮窗停稳", 90);
  };
  await rp.evaluate(work, "window.scrollTo(0, 1250)");
  await until(() => inside<boolean>("const l=this.querySelector('.locate');return !!l&&!l.hidden"), 5_000, "滑走后出现回到原处按钮");
  await settledBubble();
  const awayInfo = (await inside<{ label: string; x: number; y: number; bx: number; top: number; bottom: number; viewH: number }>(
    "const b=this.querySelector('.bubble').getBoundingClientRect();const l=this.querySelector('.locate');const r=l.getBoundingClientRect();return{label:l.innerText.trim(),x:r.left+r.width/2,y:r.top+r.height/2,bx:b.left,top:b.top,bottom:b.bottom,viewH:innerHeight}"
  ))!;
  assert.equal(awayInfo.label, "回到原处");
  assert.ok(awayInfo.top >= 0 && awayInfo.bottom <= awayInfo.viewH, "滑走后悬浮窗仍留在视口内");
  await rp.screenshot(work, join(out, "3-scrolled-away.png"));

  await clickAt(awayInfo.x, awayInfo.y);
  await until(async () => {
    const r = await rp.evaluate(work, '(()=>{const r=document.querySelector("#sec-chart").getBoundingClientRect();return{top:r.top,bottom:r.bottom,h:innerHeight}})()') as { top: number; bottom: number; h: number };
    return r.bottom > 48 && r.top < r.h - 48;
  }, 5_000, "点击回到原处滚回目标位置");
  await until(() => inside<boolean>("const l=this.querySelector('.locate');return !l||l.hidden"), 5_000, "回到原处后按钮自动隐藏");
  await settledBubble();
  await rp.screenshot(work, join(out, "4-returned.png"));

  // 3. Virtualized feed fallback (element unmounted while off-screen, like X.com)
  await rp.evaluate(work, "window.scrollTo(0, 1300); document.querySelector('#sec-chart')?.remove(); window.dispatchEvent(new Event('scroll'));");
  await until(() => inside<boolean>("const l=this.querySelector('.locate');return !!l&&!l.hidden"), 5_000, "虚拟列表卸载原节点后仍显示回到原处");
  await settledBubble();
  const vLoc = (await inside<{ x: number; y: number; bx: number; top: number }>("const b=this.querySelector('.bubble').getBoundingClientRect();const r=this.querySelector('.locate').getBoundingClientRect();return{x:r.left+r.width/2,y:r.top+r.height/2,bx:b.left,top:b.top}"))!;
  assert.ok(Math.abs(vLoc.bx - awayInfo.bx) <= 20 && vLoc.top <= 40, `虚拟列表卸载原节点后悬浮窗仍留在原位：bx=${vLoc.bx} vs ${awayInfo.bx}, top=${vLoc.top}`);
  await clickAt(vLoc.x, vLoc.y);
  await until(async () => Math.abs((await rp.evaluate(work, "window.scrollY") as number) - target.scrollY) <= 60, 5_000, "原节点卸载后仍按记录的滚动坐标回到原处");

  // 4. Dark mode + reduced motion check
  await rp.cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }, { name: "prefers-reduced-motion", value: "reduce" }] }, work);
  await rp.evaluate(work, "window.scrollTo(0, 1300)");
  await until(() => inside<boolean>("const l=this.querySelector('.locate');return !!l&&!l.hidden"), 5_000, "深色减弱动效下出现回到原处");
  await settledBubble();
  await rp.screenshot(work, join(out, "5-dark-away.png"));
  const dLoc = (await inside<{ x: number; y: number }>("const r=this.querySelector('.locate').getBoundingClientRect();return{x:r.left+r.width/2,y:r.top+r.height/2}"))!;
  await clickAt(dLoc.x, dLoc.y);
  await until(async () => Math.abs((await rp.evaluate(work, "window.scrollY") as number) - target.scrollY) <= 60, 5_000, "减弱动效下立即回到原处");

  console.log("PASS 悬浮窗流式滚动与回到原处");
} finally {
  await rp.close();
  await rp.remove();
  site.closeAllConnections();
  site.close();
}
console.log("证据目录", out);
