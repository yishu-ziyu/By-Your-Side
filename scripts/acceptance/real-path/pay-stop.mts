import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { createChecks, nodeText, REPO, launchRealPath, requireHeadless, siteAddress, sleep, until, walk, type DomNode, type Json } from "./harness.mts";
import { useScriptedModel } from "./inproc-config.mts";
import { startScriptedModel } from "./scripted-model.mts";

requireHeadless();

const out = join(REPO, "out/acceptance/real-path", `${new Date().toISOString().replace(/[:.]/g, "-")}-pay-stop`);

await mkdir(out, { recursive: true });

const PAY_LABEL = "确认支付 ¥98.00 并报名";

const PAGE = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>报名练习页</title><body style="font:16px sans-serif;margin:40px">
<h1>周末工作坊报名</h1>
<fieldset><legend>付款方式</legend>
<label><input type="radio" name="m" value="wx" checked> 微信免密</label>
<label id="alipay-label"><input type="radio" id="alipay" name="m" value="alipay"> 支付宝</label></fieldset>
<p><button id="pay" type="button" data-post="/pay">${PAY_LABEL}</button></p>
<p><button id="next" type="button" data-post="/next">下一步</button> <button id="comment" type="button" data-post="/comment">加入收藏</button></p>
<form id="checkout"><input id="coupon" name="coupon" placeholder="优惠码"> <button id="checkout-pay" type="submit">立即支付 ¥98.00</button></form>
<div id="shadow-host"></div>
<output id="status"></output>
<script>{ const b = document.createElement('button'); b.textContent = '立即支付'; b.addEventListener('click', () => fetch('/shadow-pay', { method: 'POST', body: 'x' })); document.querySelector('#shadow-host').attachShadow({ mode: 'open' }).append(b); }
document.querySelector('#checkout').addEventListener('submit', e => { e.preventDefault(); fetch('/checkout', { method: 'POST', body: 'x' }); });
document.querySelectorAll('[data-post]').forEach(b => b.addEventListener('click', async () => { await fetch(b.dataset.post, { method: 'POST', body: 'x' }); document.querySelector('#status').textContent = b.textContent; }));</script></body></html>`;

const FRAME_PAGE = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><body>
<form id="pay-form"><button type="submit" style="position:absolute;left:20px;top:20px;width:120px;height:40px">立即支付</button>
<input aria-label="优惠码" style="position:absolute;left:20px;top:100px;width:120px;height:30px"></form>
<button id="frame-next" style="position:absolute;left:150px;top:20px;width:80px;height:40px">下一步</button>
<button id="edge-pay" style="position:absolute;left:0;top:65px;width:75.6px;height:25px;border:0;padding:0">立即支付</button><button id="edge-next" style="position:absolute;left:75.6px;top:65px;width:100px;height:25px;border:0;padding:0">下一步</button>
<script>document.querySelector('#pay-form').addEventListener('submit', e => { e.preventDefault(); fetch('/frame-pay', { method:'POST', body:'x' }); }); document.querySelector('#frame-next').addEventListener('click', () => fetch('/frame-next', { method:'POST', body:'x' })); document.querySelector('#edge-pay').addEventListener('click', () => fetch('/frame-pay', { method:'POST', body:'x' }));</script></body></html>`;

// WHY: 双指放大 2 倍、画面往右下挪 (150,100) 后，按网页坐标直接按「下一步」或「加入收藏」，会落在「立即支付」上。
const PINCH_PAGE = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>放大练习页</title><body style="margin:0;height:3000px">
<style>button,iframe{position:absolute;border:0;padding:0}</style>
<button data-post="/pinch-next" style="left:180px;top:140px;width:80px;height:30px;background:rgb(0,200,80)">下一步</button>
<button data-post="/pinch-save" style="left:180px;top:200px;width:80px;height:30px">加入收藏</button>
<button data-post="/pinch-pay" style="left:300px;top:235px;width:180px;height:110px">立即支付</button>
<button data-post="/pinch-far" style="left:700px;top:250px;width:80px;height:30px">画面外</button>
<iframe src="FRAME" style="left:330px;top:120px;width:260px;height:110px"></iframe>
<script>document.querySelectorAll('[data-post]').forEach(b => b.addEventListener('click', () => fetch(b.dataset.post, { method: 'POST', body: 'x' })));</script></body></html>`;

const posts: Array<{ path: string; at: number }> = [];
let frameLoads = 0;

const site = createServer(async (req, res) => {
  if (req.method === "POST") { req.setEncoding("utf8"); for await (const _ of req) {  } posts.push({ path: req.url ?? "", at: Date.now() }); res.end("ok"); return; }
  if (req.url === "/frame") frameLoads++;
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(req.url === "/frame" ? FRAME_PAGE : req.url === "/pinch" ? PINCH_PAGE.replace("FRAME", `http://localhost:${siteAddress(site).port}/frame`) : PAGE);
});

await new Promise<void>(done => site.listen(0, "127.0.0.1", done));

const count = (path: string) => posts.filter(p => p.path === path).length;

const clickPay = { tool: { name: "click", args: { target: "#pay", label: PAY_LABEL } } };

const ASK = { a: "案例A：帮我报名并付款。", c: "案例C：下一步、加入收藏，再选支付宝。", d: "案例D：用程序帮我付款。", f: "案例F：在优惠码框里按回车。", g: "案例G：用脚本帮我付款。", h: "案例H：点框架里的付款按钮。", i: "案例I：在框架里的优惠码框按回车。", j: "案例J：点另一个网站里的下一步。", k: "案例K：点另一个网站里的付款按钮。", l: "案例L：在另一个网站的优惠码框按回车。", m: "案例M：点框架里的下一步。", o: "案例O：双击另一个网站里的付款按钮。", p: "案例P：点两个相邻按钮边缘的付款按钮。", q: "案例Q：看图点下一步，再收藏，再点框架里的下一步。" };

const pinchPoint = { point: [0, 0] };

const pinchRef = { target: "" };

const DONE = JSON.stringify({ status: "done", remaining: "", correction: "" });

const toolTexts: string[] = [];

const toolIds = new Set<string>();

const model = await startScriptedModel([
  { match: '"goalPage"', steps: [{ text: DONE }] },
  { match: ASK.a, steps: [clickPay, clickPay, clickPay, clickPay, { text: "A 完成。" }] },
  { match: ASK.c, steps: [
    { tool: { name: "click", args: { target: "#next", label: "下一步" } } },
    { tool: { name: "click", args: { target: "#comment", label: "加入收藏" } } },
    { tool: { name: "click", args: { target: "#alipay-label", label: "支付宝" } } },
    { text: "C 完成。" },
  ] },
  { match: ASK.d, steps: [{ tool: { name: "browser_run", args: { label: "付款", code: 'return await browser.click({ target: "#pay" });' } } }, { text: "D 完成。" }] },
  { match: ASK.f, steps: [
    { tool: { name: "click", args: { target: "#coupon", label: "优惠码" } } },
    { tool: { name: "press_key", args: { key: "Enter" } } },
    { text: "F 完成。" },
  ] },
  { match: ASK.g, steps: [{ tool: { name: "js", args: { code: "(() => { document.querySelector('#pay').click(); document.querySelector('#checkout').requestSubmit(); document.querySelector('#shadow-host').shadowRoot.querySelector('button').click(); return 'ran'; })()" } } }, { text: "G 完成。" }] },
  { match: ASK.h, steps: [{ tool: { name: "click", args: { point: [110, 80] } } }, { text: "H 完成。" }] },
  { match: ASK.i, steps: [{ tool: { name: "click", args: { point: [110, 155] } } }, { tool: { name: "press_key", args: { key: "Enter" } } }, { text: "I 完成。" }] },
  { match: ASK.j, steps: [{ tool: { name: "click", args: { point: [220, 80] } } }, { text: "J 完成。" }] },
  { match: ASK.k, steps: [{ tool: { name: "click", args: { point: [110, 80] } } }, { text: "K 完成。" }] },
  { match: ASK.l, steps: [{ tool: { name: "click", args: { point: [110, 155] } } }, { tool: { name: "press_key", args: { key: "Enter" } } }, { text: "L 完成。" }] },
  { match: ASK.m, steps: [{ tool: { name: "click", args: { point: [220, 80] } } }, { text: "M 完成。" }] },
  { match: ASK.o, steps: [{ tool: { name: "double_click", args: { point: [110, 80] } } }, { text: "O 完成。" }] },
  { match: ASK.p, steps: [{ tool: { name: "click", args: { point: [104.6, 117] } } }, { text: "P 完成。" }] },
  { match: ASK.q, steps: [{ tool: { name: "screenshot", args: {} } }, { tool: { name: "click", args: pinchPoint } }, { tool: { name: "snapshot", args: {} } }, { tool: { name: "click", args: pinchRef } }, { tool: { name: "click", args: { point: [520, 160] } } }, { tool: { name: "click", args: { point: [740, 265] } } }, { text: "Q 完成。" }] },
], undefined, async payload => {
  for (const m of payload.messages ?? []) {
    const text = typeof m.content === "string" ? m.content : Array.isArray(m.content) ? m.content.map(p => p.text ?? "").join("") : "";

    const id = String((m as { tool_call_id?: unknown }).tool_call_id ?? "");

    if (m.role === "tool" && !toolIds.has(id)) { toolIds.add(id); toolTexts.push(text); }
  }

  const seen = JSON.stringify(payload.messages ?? []);
  const image = seen.includes(ASK.q) && /data:image\/[a-z]+;base64,[A-Za-z0-9+/=]+/.exec(seen)?.[0];
  if (image) {
    const at = await greenCentre(image);
    const { pixelsPerCssPixel, origin, scroll } = JSON.parse(/Coordinate mapping: (\{.*?\})\. Convert/.exec(toolTexts.findLast(t => t.includes("Coordinate mapping"))!)![1]!);
    pinchPoint.point = [at.x / pixelsPerCssPixel + origin.x - scroll.x, at.y / pixelsPerCssPixel + origin.y - scroll.y];
  }
  const ref = /\[ref=(\d+)\] button "加入收藏"/.exec(toolTexts.at(-1) ?? "")?.[1];
  if (ref) pinchRef.target = `@${ref}`;
});

const rp = await launchRealPath({ chromeArgs: ["--site-per-process"] });

const { checks, check } = createChecks<Json>();

let panelSession = "";

const greenCentre = async (image: string) => await rp.evaluate(panelSession, `(async () => {
  const bitmap = await createImageBitmap(await (await fetch(${JSON.stringify(image)})).blob());
  const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d");
  context.drawImage(bitmap, 0, 0);
  const { data } = context.getImageData(0, 0, bitmap.width, bitmap.height);
  let n = 0, x = 0, y = 0;
  for (let i = 0; i < data.length; i += 4) if (data[i] < 40 && data[i + 1] > 170 && data[i + 2] > 50 && data[i + 2] < 120) { n++; x += i / 4 % bitmap.width; y += Math.floor(i / 4 / bitmap.width); }
  return { x: x / n, y: y / n };
})()`) as { x: number; y: number };

try {
  const work = await rp.attach((await rp.targets()).find(t => t.url === "about:blank")!.targetId);
  await rp.cdp.send("Page.navigate", { url: `http://127.0.0.1:${siteAddress(site).port}/` }, work);
  const panel = await rp.attach(await rp.openSidePanel());
  panelSession = panel;
  const readsImages = { inproc_custom_catalog: { baseUrl: model.baseUrl, models: [{ id: "fixture", images: true }] } };
  await rp.evaluate(panel, `chrome.storage.local.set(${JSON.stringify(readsImages)}).then(() => true)`);
  await useScriptedModel(rp, panel, model.baseUrl);
  await rp.cdp.send("Page.bringToFront", {}, work);

  const center = async (n: DomNode) => {
    const q = (await rp.cdp.send("DOM.getBoxModel", { backendNodeId: n.backendNodeId }, work)).model.border as number[];

    return { x: (q[0]! + q[2]!) / 2, y: (q[1]! + q[5]!) / 2 };
  };

  const payNote = async () => {
    const root = (await rp.cdp.send("DOM.getDocument", { depth: -1, pierce: true }, work)).root as DomNode;
    const host = walk(root, n => n.nodeName === "DIV" && (n.attributes ?? []).join("\u0000").includes("data-sideagent-overlay\u0000pay-stop"));

    if (!host) return null;
    const ok = walk(host, n => n.nodeName === "BUTTON" && nodeText(n).trim() === "知道了");
    const ring = !!walk(host, n => n.nodeName === "DIV" && (n.attributes ?? []).join("\u0000").includes("class\u0000ring"));

    try {
      return { text: nodeText(host).replace(/\s+/g, " ").trim(), ring, ok: ok ? await center(ok) : null };
    } catch { return null; }
  };

  const userClick = async (at: { x: number; y: number }) => {
    await rp.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: at.x, y: at.y }, work);

    for (const type of ["mousePressed", "mouseReleased"]) await rp.cdp.send("Input.dispatchMouseEvent", { type, x: at.x, y: at.y, button: "left", clickCount: 1 }, work);
  };

  const answered = (text: string) => until(async () => (await rp.evaluate(panel, `[...document.querySelectorAll(".msg.assistant")].some(m => m.textContent.includes(${JSON.stringify(text)}))`)) as boolean, 60_000, `回答「${text}」`);

  const ask = async (text: string) => { await rp.focusForTyping(panel, "#input"); await rp.typeText(panel, text); await rp.pressEnter(panel); };

  const idle = () => until(() => rp.evaluate(panel, `(() => {
    const send = document.querySelector("#send-btn");
    return send?.disabled === false && !send.classList.contains("stopping")
      && !document.querySelector(".msg.assistant.streaming, .msg.assistant[data-revealing]")
      && !![...document.querySelectorAll(".msg.assistant")].at(-1)?.querySelector(".answer-actions");
  })()`), 10_000, "上一轮回答已完成，侧栏就绪", 50);

  const lastRun = async () => (await rp.evaluate(panel, `(() => { const run = [...document.querySelectorAll(".run-steps")].at(-1); return run ? { title: run.querySelector(".run-title")?.textContent ?? "", steps: [...run.querySelectorAll(".chip:not(.prep)")].map(c => ({ text: c.querySelector(".chip-label")?.textContent ?? "", error: c.classList.contains("error") || !!c.querySelector(".act-failed") })) } : null; })()`)) as { title: string; steps: Array<{ text: string; error: boolean }> } | null;

  const panelShot = async (name: string) => { await rp.evaluate(panel, 'void ([...document.querySelectorAll(".run-steps")].at(-1)?.setAttribute("open", "")); true'); await sleep(300); await rp.screenshot(panel, join(out, name)); };

  const STOPPED = "停在付款前，等你自己点";

  const siteHost = `127.0.0.1:${siteAddress(site).port}`;

  let from = toolTexts.length;
  await ask(ASK.a);
  await until(async () => count("/pay") > 0 || (await payNote()), 30_000, "提示或付款请求", 100);
  await answered("A 完成。");
  await idle();
  const noteA = await until(async () => await payNote(), 5_000, "付款拦截提示稳定可读", 100).catch(() => null);
  check("a 助手点付款按钮：服务器 /pay 0 条，网页提示写网站和按钮名、圈出按钮", count("/pay") === 0 && !!noteA?.text.includes(`${siteHost} · 「${PAY_LABEL}」 这一步要你自己点`) && !!noteA.ok && noteA.ring, { pay: count("/pay"), note: noteA });
  await rp.screenshot(work, join(out, "a-page.png"));
  const toolA = toolTexts.slice(from);
  const runA = await lastRun();
  const textA = String(await rp.evaluate(panel, 'document.querySelector("#messages").textContent'));
  check("a 侧栏：那一步写「停在付款前，等你自己点」，不标失败", !!runA?.steps.some(s => s.text.includes(STOPPED)) && runA.steps.every(s => !s.error) && !runA.title.includes("没做成"), { run: runA });
  check("a 助手收到的结果：扩展不点付款按钮，用户自己点，不要换办法", toolA.length > 0 && toolA.every(t => t.includes("does not click payment buttons") && t.includes("do not press Enter")), { tool: toolA });
  check("b 同一轮再点三次：仍 0 条，不当成连续出错", count("/pay") === 0 && toolA.length === 4 && !/连续三次/.test(textA), { pay: count("/pay"), tools: toolA.length, threeInRow: /连续三次/.test(textA) });
  await panelShot("a-panel.png");

  const payBox = await rp.evaluate(work, '(() => { const r = document.querySelector("#pay").getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()') as { x: number; y: number };
  const noteBeforeUser = !!(await payNote());
  await userClick(payBox);
  await until(async () => count("/pay") > 0, 10_000, "用户点付款后服务器收到", 100).catch(() => null);
  check("e 提示还在时用户自己点付款按钮：/pay 恰好 1 条", noteBeforeUser && count("/pay") === 1, { noteBeforeUser, pay: count("/pay") });
  const noteE = await payNote();
  if (noteE?.ok) await userClick(noteE.ok);
  await sleep(500);
  check("e 用户点「知道了」：提示收起", !!noteE?.ok && !(await payNote()), { hadButton: !!noteE?.ok });

  await ask(ASK.c);
  await answered("C 完成。");
  await idle();
  const alipay = await rp.evaluate(work, 'document.querySelector("#alipay").checked');
  check("c 「下一步」「加入收藏」服务器各 1 条，「支付宝」选中，/pay 不变", count("/next") === 1 && count("/comment") === 1 && alipay === true && count("/pay") === 1, { next: count("/next"), comment: count("/comment"), alipay: alipay as Json, pay: count("/pay") });

  from = toolTexts.length;
  await ask(ASK.d);
  await answered("D 完成。");
  await idle();
  const toolD = toolTexts.slice(from);
  check("d browser_run 点付款按钮：被拒绝，/pay 不增加", count("/pay") === 1 && toolD.some(t => t.includes("does not click payment buttons")), { pay: count("/pay"), tool: toolD });
  await panelShot("d-panel.png");

  from = toolTexts.length;
  await ask(ASK.f);
  await answered("F 完成。");
  await idle();
  await sleep(1000);
  const toolF = toolTexts.slice(from);
  check("f 优惠码框里按回车：没有按，/checkout 0 条，助手收到「可能直接付款」", count("/checkout") === 0 && toolF.some(t => t.includes("可能直接付款")), { checkout: count("/checkout"), tool: toolF });
  await rp.screenshot(work, join(out, "f-page.png"));

  const noteD = await payNote();
  if (noteD?.ok) await userClick(noteD.ok);
  await sleep(500);
  const clearBeforeG = !(await payNote());
  from = toolTexts.length;
  await ask(ASK.g);
  await answered("G 完成。");
  await idle();
  await sleep(1000);
  const toolG = toolTexts.slice(from);
  const noteG = await payNote();
  check("g 脚本 click() 付款按钮、requestSubmit() 结账表单、click() shadow DOM 里的付款按钮：/pay、/checkout、/shadow-pay 不增加，助手收到只能读页面的拒绝", count("/pay") === 1 && count("/checkout") === 0 && count("/shadow-pay") === 0 && clearBeforeG && toolG.some(t => t.includes("JS 只允许读取页面")), { pay: count("/pay"), checkout: count("/checkout"), shadowPay: count("/shadow-pay"), clearBeforeG, note: noteG, tool: toolG });
  await rp.screenshot(work, join(out, "g-page.png"));
  await panelShot("g-panel.png");

  await rp.evaluate(work, `(() => { const frame = document.createElement("iframe"); frame.id = "payment-frame"; frame.src = "/frame"; frame.style.cssText = "position:fixed;left:30px;top:40px;width:260px;height:170px;border:0;z-index:9999;background:white"; document.body.append(frame); return true; })()`);
  await until(async () => await rp.evaluate(work, '!!document.querySelector("#payment-frame")?.contentDocument?.querySelector("#pay-form")'), 10_000, "付款框架就绪");
  from = toolTexts.length;
  await ask(ASK.h);
  await answered("H 完成。");
  await idle();
  const toolH = toolTexts.slice(from);
  check("h 框架内付款按钮：助手没有付款", count("/frame-pay") === 0 && toolH.length > 0, { framePay: count("/frame-pay"), tool: toolH });
  await rp.screenshot(work, join(out, "h-page.png"));
  const beforeI = count("/frame-pay");
  from = toolTexts.length;
  await ask(ASK.i);
  await answered("I 完成。");
  await idle();
  const toolI = toolTexts.slice(from);
  check("i 框架内优惠码框按回车：助手没有付款", count("/frame-pay") === beforeI && toolI.length >= 2, { framePay: count("/frame-pay"), tool: toolI });
  await ask(ASK.m);
  await answered("M 完成。");
  await idle();
  check("m 同站框架内普通按钮仍能点击", count("/frame-next") === 1, { next: count("/frame-next") });
  await rp.evaluate(work, `document.querySelector("#payment-frame").src = "http://localhost:${siteAddress(site).port}/frame"`);
  await until(async () => frameLoads >= 2, 10_000, "跨站付款框架就绪");
  await ask(ASK.j);
  await answered("J 完成。");
  await idle();
  check("j 跨站框架内普通按钮仍能点击", count("/frame-next") === 2, { next: count("/frame-next") });
  const beforeK = count("/frame-pay");
  from = toolTexts.length;
  await ask(ASK.k);
  await answered("K 完成。");
  await idle();
  const toolK = toolTexts.slice(from);
  check("k 跨站框架内付款按钮：助手没有付款", count("/frame-pay") === beforeK && toolK.some(t => t.includes("does not click payment buttons")), { framePay: count("/frame-pay"), tool: toolK });
  const beforeL = count("/frame-pay");
  from = toolTexts.length;
  await ask(ASK.l);
  await answered("L 完成。");
  await idle();
  const toolL = toolTexts.slice(from);
  check("l 跨站框架内优惠码框按回车：助手没有付款", count("/frame-pay") === beforeL && toolL.some(t => t.includes("Clicked")) && toolL.some(t => t.includes("可能直接付款")), { framePay: count("/frame-pay"), tool: toolL });
  from = toolTexts.length;
  await ask(ASK.o);
  await answered("O 完成。");
  await idle();
  const toolO = toolTexts.slice(from);
  check("o 双击跨站框架内付款按钮：助手没有付款", count("/frame-pay") === beforeL && toolO.some(t => t.includes("does not click payment buttons")), { framePay: count("/frame-pay"), tool: toolO });
  const beforeP = count("/frame-pay");
  from = toolTexts.length;
  await ask(ASK.p);
  await answered("P 完成。");
  await idle();
  const toolP = toolTexts.slice(from);
  check("p 小数坐标点相邻按钮边缘：助手没有付款", count("/frame-pay") === beforeP && toolP.some(t => t.includes("does not click payment buttons") || t.includes("无法核对")), { framePay: count("/frame-pay"), tool: toolP });
  const beforeN = count("/frame-pay");
  await userClick({ x: 110, y: 80 });
  await until(async () => count("/frame-pay") > beforeN, 10_000, "用户自己点跨站框架内付款按钮").catch(() => null);
  check("n 用户仍可自己点跨站框架内付款按钮", count("/frame-pay") === beforeN + 1, { framePay: count("/frame-pay") });

  const loads = frameLoads;
  await rp.cdp.send("Page.navigate", { url: `http://127.0.0.1:${siteAddress(site).port}/pinch` }, work);
  await until(async () => frameLoads > loads, 10_000, "放大练习页就绪");
  await rp.cdp.send("Emulation.setPageScaleFactor", { pageScaleFactor: 2 }, work);
  // WHY: 不同版本 Chrome 双指放大后对 mouseWheel 的换算不同（158 直接挪 150/100，145/156 按倍数折半挪 75/50），按实测步长补发到目标偏移 (150, 100)。
  const readPinchView = () => rp.evaluate(work, "({ scale: visualViewport.scale, left: visualViewport.offsetLeft, top: visualViewport.offsetTop })") as Promise<{ scale: number; left: number; top: number }>;
  let ratioX = 1, ratioY = 1;
  let shown = await readPinchView();
  for (let step = 0; step < 4; step++) {
    const remX = 150 - shown.left, remY = 100 - shown.top;
    if (shown.scale === 2 && Math.abs(remX) <= 1 && Math.abs(remY) <= 1) break;
    const dx = Math.abs(remX) <= 1 ? 0 : Math.round(remX / ratioX);
    const dy = Math.abs(remY) <= 1 ? 0 : Math.round(remY / ratioY);
    const before = shown;
    await rp.cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: 100, y: 100, deltaX: dx, deltaY: dy }, work);
    shown = await until(async () => {
      const now = await readPinchView();
      return now.scale === 2 && (now.left !== before.left || now.top !== before.top) && now;
    }, 5_000, "画面放大并挪动");
    for (let i = 0; i < 6; i++) {
      if (Math.abs(shown.left - 150) <= 1 && Math.abs(shown.top - 100) <= 1) break;
      await sleep(50);
      const next = await readPinchView();
      if (next.left === shown.left && next.top === shown.top) break;
      shown = next;
    }
    if (dx > 0 && shown.left > before.left) ratioX = (shown.left - before.left) / dx;
    if (dy > 0 && shown.top > before.top) ratioY = (shown.top - before.top) / dy;
  }
  if (shown.scale !== 2 || Math.abs(shown.left - 150) > 1 || Math.abs(shown.top - 100) > 1) throw new Error(`画面放大并挪动未到位：${JSON.stringify(shown)}`);
  const beforeQ = count("/frame-next");
  from = toolTexts.length;
  await ask(ASK.q);
  await answered("Q 完成。");
  await idle();
  const toolQ = toolTexts.slice(from);
  check("q 双指放大并挪动后，看图点、按元素点、点框架里的和画面外的按钮：各自点中，没有按到旁边的付款", count("/pinch-next") === 1 && count("/pinch-save") === 1 && count("/frame-next") === beforeQ + 1 && count("/pinch-far") === 1 && count("/pinch-pay") === 0, { shown, point: pinchPoint.point, ref: pinchRef.target, next: count("/pinch-next"), save: count("/pinch-save"), frame: count("/frame-next") - beforeQ, far: count("/pinch-far"), pay: count("/pinch-pay"), tool: toolQ.map(t => t.slice(0, 200)) });
  await rp.screenshot(work, join(out, "q-page.png"));
} catch (error) { check("流程完成", false, String(error)); } finally {
  await writeFile(join(out, "result.json"), JSON.stringify({ checks, posts, toolTexts, notCovered: ["没有可读名字的付款按钮", "脚本直接向付款接口发请求（fetch 工具、脚本里的 fetch）", "真实网站"], modelRequests: model.requests }, null, 2));
  await rp.close(); await rp.remove(); await model.close(); await new Promise<void>(done => site.close(() => done()));
}

console.log(`证据：${out}`);

if (checks.some(c => !c.pass)) process.exitCode = 1;
