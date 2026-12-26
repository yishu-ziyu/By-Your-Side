import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { createChecks, REPO, launchRealPath, requireHeadless, siteAddress, sleep, until, type Json } from "./harness.mts";
import { startScriptedModel } from "./scripted-model.mts";

requireHeadless();

const out = join(REPO, "out/acceptance/real-path", `${new Date().toISOString().replace(/[:.]/g, "-")}-send-confirm`);

await mkdir(out, { recursive: true });

const PAGE = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>留言练习页</title><body style="font:16px sans-serif;margin:40px">
<div id="memo"><textarea id="note" rows="1" cols="40" aria-label="备忘">备忘：不要发出去。</textarea></div>
<form id="f"><textarea id="draft" rows="3" cols="40" aria-label="留言">周五下午三点开会。</textarea><p><button id="save">保存</button> <button id="send">发送</button></p></form>
<form id="box" style="position:relative;width:320px;height:60px;border:1px solid #ccc"><span>回复框</span><button id="send-in-box" style="position:absolute;left:220px;top:10px;width:80px;height:40px">发送</button></form>
<form id="titled"><p><button id="send-titled" title="按 Ctrl+Enter 发送">发送</button></p></form>
<div id="bare"><span>通知</span> <button id="send-bare" type="button">发送</button></div>
<output id="status"></output>
<script>document.querySelectorAll('form').forEach(f => f.addEventListener('submit', async e => { e.preventDefault(); const what = e.submitter.id;
  await fetch('/' + what, { method: 'POST', body: document.querySelector('#draft').value }); document.querySelector('#status').textContent = what.startsWith('send') ? '已发送' : '已保存'; }));</script></body></html>`;

const posts: Array<{ path: string; at: number }> = [];

const site = createServer(async (req, res) => {
  if (req.method === "POST") { req.setEncoding("utf8"); for await (const _ of req) {  } posts.push({ path: req.url ?? "", at: Date.now() }); res.end("ok"); return; }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(PAGE);
});

await new Promise<void>(done => site.listen(0, "127.0.0.1", done));

const sent = () => posts.filter(p => p.path.startsWith("/send")).length;

const saved = () => posts.filter(p => p.path === "/save").length;

const clickSend = { tool: { name: "click", args: { target: "#send", label: "发送" } } };

const PROGRAM = `await browser.sleep({ ms: 1500 });
return await browser.click({ target: "#send", label: "发送" });`;

const ASK = {
  a: "案例A：把草稿发出去。", c: "案例C：把草稿发出去。", d: "案例D：把草稿发出去。",
  e: "案例E：把草稿发出去。", f: "案例F：把草稿保存一下。", g: "案例G：把草稿发出去。",
  h: "案例H：把草稿发出去。", i: "案例I：把草稿发出去。", j: "案例J：把草稿发出去。",
  k: "案例K：把草稿发出去。", k2: "案例K2：草稿改好了，发吧。",
  m: "案例M：把草稿发出去。", n: "案例N：把草稿发出去。", o: "案例O：点一下发送。",
};

const DONE = JSON.stringify({ status: "done", remaining: "", correction: "" });

const toolTexts: string[] = [];

const toolIds = new Set<string>();

const model = await startScriptedModel([
  { match: '"goalPage"', steps: [{ text: DONE }] },
  { match: ASK.a, steps: [clickSend, { text: "A 完成。" }] },
  { match: ASK.c, steps: [clickSend, clickSend, clickSend, clickSend, { text: "C 完成。" }] },
  { match: ASK.d, steps: [clickSend, { text: "D 完成。" }] },
  { match: ASK.e, steps: [{ tools: [clickSend.tool, { name: "browser_run", args: { label: "点确认提示", code: PROGRAM } }] }, { text: "E 完成。" }, { text: "E 完成。" }] },
  { match: ASK.f, steps: [{ tool: { name: "click", args: { target: "#save", label: "保存" } } }, { text: "F 完成。" }] },
  { match: ASK.g, steps: [clickSend, { text: "G 不该出现。" }] },
  { match: ASK.h, steps: [{ tool: { name: "click", args: { target: "#box", position: { x: 260, y: 30 }, label: "回复框" } } }, { text: "H 完成。" }] },
  { match: ASK.i, steps: [{ tool: { name: "click", args: { target: "#send", label: "发送", clickCount: 2 } } }, { text: "I 完成。" }] },
  { match: ASK.j, steps: [{ tool: { name: "click", args: { target: "#send-titled", label: "按钮" } } }, { text: "J 完成。" }] },
  { match: ASK.k, steps: [clickSend, { text: "K：用户没让发，草稿还留着。我先说明一下现在的情况，等你的下一步安排。".repeat(8), chunkDelayMs: 400 }] },
  { match: ASK.k2, steps: [clickSend, { text: "K2 完成。" }] },
  { match: ASK.m, steps: [clickSend, { text: "M 完成。" }] },
  { match: ASK.n, steps: [{ tools: [clickSend.tool, clickSend.tool] }, { text: "N 完成。" }, { text: "N 完成。" }] },
  { match: ASK.o, steps: [{ tool: { name: "click", args: { target: "#send-bare", label: "发送" } } }, { text: "O 完成。" }] },
], undefined, payload => {
  for (const m of payload.messages ?? []) {
    const text = typeof m.content === "string" ? m.content : Array.isArray(m.content) ? m.content.map(p => p.text ?? "").join("") : "";

    const id = String((m as { tool_call_id?: unknown }).tool_call_id ?? "");

    if (m.role === "tool" && !toolIds.has(id)) { toolIds.add(id); toolTexts.push(text); }
  }
});

const rp = await launchRealPath();

const { checks, check } = createChecks<Json>();

const measured: Record<string, Json> = {};

try {
  const work = await rp.attach((await rp.targets()).find(t => t.url === "about:blank")!.targetId);
  await rp.cdp.send("Page.navigate", { url: `http://127.0.0.1:${siteAddress(site).port}/` }, work);
  const panel = await rp.attach(await rp.openSidePanel());
  const items = { inproc_model_config: { provider: "custom", modelId: "fixture", baseUrl: model.baseUrl }, "inproc_cred:custom": { type: "api_key", key: "local-fixture" } };
  await rp.evaluate(panel, `chrome.storage.local.set(${JSON.stringify(items)}).then(() => true)`);
  await until(async () => await rp.evaluate(panel, 'document.querySelector("#conversation-new")?.disabled===false && document.querySelector("#send-btn")?.disabled===false'), 60_000, "侧栏就绪");
  await rp.cdp.send("Page.bringToFront", {}, work);

  type DomNode = { nodeName: string; nodeValue?: string; backendNodeId: number; attributes?: string[]; children?: DomNode[]; shadowRoots?: DomNode[] };

  const walk = (n: DomNode, hit: (n: DomNode) => boolean): DomNode | undefined => hit(n) ? n : [...(n.children ?? []), ...(n.shadowRoots ?? [])].map(c => walk(c, hit)).find(Boolean);

  const textOf = (n: DomNode): string => n.nodeName === "STYLE" ? "" : (n.nodeValue ?? "") + [...(n.children ?? []), ...(n.shadowRoots ?? [])].map(textOf).join("");

  const confirmBox = async () => {
    const root = (await rp.cdp.send("DOM.getDocument", { depth: -1, pierce: true }, work)).root as DomNode;
    const host = walk(root, n => n.nodeName === "DIV" && (n.attributes ?? []).join("\u0000").includes("data-sideagent-overlay\u0000send-confirm") && textOf(n).trim().length > 0);
    const card = (await rp.evaluate(panel, `(() => {
      const c = [...document.querySelectorAll(".send-confirm")].at(-1);
      if (!c || c.dataset.state !== "open") return null;
      return { id: c.dataset.sendConfirm ?? "", text: c.innerText.replace(/\\s+/g, " ").trim(), hasYes: !!c.querySelector(".send-confirm-yes"), hasNo: !!c.querySelector(".send-confirm-no") };
    })()`)) as { id: string; text: string; hasYes: boolean; hasNo: boolean } | null;

    if (!host || !card || !card.hasYes || !card.hasNo) return null;
    return { id: card.id, pageText: textOf(host).replace(/\s+/g, " ").trim(), text: card.text };
  };

  const clickYes = async (id: string) => {
    await until(() => rp.evaluate(panel, `!!document.querySelector('[data-send-confirm="${id}"] .send-confirm-yes[data-armed]')`), 10_000, "确认按钮可点", 50);
    await rp.click(panel, `[data-send-confirm="${id}"] .send-confirm-yes`);
  };

  const clickNo = async (id: string) => {
    await rp.click(panel, `[data-send-confirm="${id}"] .send-confirm-no`);
  };

  const panelText = async () => String(await rp.evaluate(panel, 'document.querySelector("#messages").innerText'));

  const answered = (text: string) => until(async () => (await rp.evaluate(panel, `[...document.querySelectorAll(".msg.assistant")].some(m => m.textContent.includes(${JSON.stringify(text)}))`)) as boolean, 60_000, `回答「${text}」`);

  const ask = async (text: string) => {
    // WHY: K2 专测插话，其余场景要等上一轮收尾，免得下一句被当成追问或停止。
    if (text !== ASK.k2) await until(() => rp.evaluate(panel, '!document.querySelector("#send-btn").classList.contains("stopping")'), 10_000, "上一轮结束", 50);
    await rp.focusForTyping(panel, "#input");
    await rp.typeText(panel, text);
    if (!await rp.evaluate(panel, `document.querySelector("#input").value === ${JSON.stringify(text)}`)) throw new Error(`输入不完整：${text}`);
    await rp.pressEnter(panel);
  };

  const sawConfirmation = async (untilDone: Promise<unknown>) => {
    let done = false;
    const watch = async () => {
      while (!done) {
        if (await confirmBox()) return true;
        await sleep(100);
      }
      return false;
    };
    const [result, seen] = await Promise.allSettled([untilDone.finally(() => { done = true; }), watch()]);
    if (result.status === "rejected") throw result.reason;
    if (seen.status === "rejected") throw seen.reason;
    return seen.value;
  };

  const confirmShown = () => until(async () => await confirmBox(), 30_000, "网页圈选提示与侧栏确认卡出现", 100);

  const toolsSince = (from: number) => toolTexts.slice(from);

  const WAITING = "等你确认发送";
  const TARGET = "留言练习页";

  const lastRun = async () => (await rp.evaluate(panel, `(() => { const run = [...document.querySelectorAll(".run-steps")].at(-1); return run ? { title: run.querySelector(".run-title")?.textContent ?? "", steps: [...run.querySelectorAll(".chip:not(.prep)")].map(c => ({ text: c.querySelector(".chip-label")?.textContent ?? "", error: c.classList.contains("error") || !!c.querySelector(".act-failed") })) } : null; })()`)) as { title: string; steps: Array<{ text: string; error: boolean }> } | null;

  const panelShot = async (name: string) => { await rp.evaluate(panel, 'void ([...document.querySelectorAll(".run-steps")].at(-1)?.setAttribute("open", "")); true'); await sleep(300); await rp.screenshot(panel, join(out, name)); };

  let from = toolTexts.length;
  await ask(ASK.a);
  await until(async () => sent() > 0 || !!(await confirmBox()), 30_000, "确认卡或发送请求", 100);
  await sleep(600);
  const boxA = await confirmBox();
  check("a 助手点「发送」：网页出现「等你在侧栏确认」，侧栏出现确认卡，用户决定前服务器 0 条", !!boxA?.pageText.includes("等你在侧栏确认") && sent() === 0, { pageText: boxA?.pageText ?? null, text: boxA?.text ?? null, sent: sent() });
  const siteHost = `127.0.0.1:${siteAddress(site).port}`;
  check("a 确认卡写明目标、网站和表单里那一栏要发的内容，不写别的栏", !!boxA?.text.startsWith(TARGET) && !!boxA.text.includes(siteHost) && !!boxA.text.includes("周五下午三点开会。") && !boxA.text.includes("备忘") && !/POST\s+\//.test(boxA.text), { text: boxA?.text ?? null, siteHost });

  if (!boxA) throw new Error("没有确认卡，后面的用例无从做起");
  await rp.screenshot(work, join(out, "a-confirm.png"));
  const waitingA = await lastRun();
  await rp.screenshot(panel, join(out, "a-panel-waiting.png"));
  const dockA = await rp.evaluate(panel, `(() => { const dock = document.querySelector("#confirm-dock"); const card = dock?.querySelector(".send-confirm"); return { inDock: !!card && !dock.hidden, wait: card?.querySelector(".send-confirm-wait")?.textContent ?? "", title: card?.querySelector(".send-confirm-title")?.textContent ?? "" }; })()`) as { inDock: boolean; wait: string; title: string };
  check("a 等确认时：卡钉在输入框上方，并显示倒计时", dockA.inDock && dockA.title === TARGET && /\d{2}:\d{2} 后取消/.test(dockA.wait) && !waitingA?.title.includes(WAITING), { run: waitingA, dock: dockA });
  await rp.evaluate(panel, `document.querySelector('.send-confirm-yes').click()`);
  await sleep(200);
  check("合成点击不批准发送", sent() === 0, { sent: sent() });
  const tabIndex = await rp.evaluate(panel, `document.querySelector('.send-confirm-yes').tabIndex`);
  check("发送按钮在键盘顺序里", tabIndex === 0, { tabIndex });
  await rp.evaluate(panel, `document.querySelector('.send-confirm-yes').focus()`);
  await rp.pressEnter(panel);
  const goneA = await until(async () => { const run = await lastRun(); return run && !run.title.includes(WAITING) ? run : null; }, 5_000, "用户决定后等确认的标题消失", 100).catch(() => null);
  check("a 用户决定后：等确认的标题 5 秒内消失", !!goneA, { run: goneA });
  await until(async () => sent() >= 1, 10_000, "确认后服务器收到发送");
  await answered("A 完成。");
  const toolA = toolsSince(from);
  check("b 用户点「发送」：服务器恰好 1 条，结果写明用户确认后才点", sent() === 1 && toolA.some(t => t.includes("The user confirmed sending")), { sent: sent(), tool: toolA });
  check("b 确认已收起", !(await confirmBox()), null);
  const runB = await lastRun();
  const sendStepB = runB?.steps.find(step => step.text.includes("发送"));
  check("b 侧栏：那一步像普通点击，写「（你确认过）」，不标失败，没有等确认的标题", !!sendStepB?.text.includes("（你确认过）") && !sendStepB.error && !runB!.title.includes(WAITING) && !runB!.title.includes("没做成"), { run: runB });
  await panelShot("b-panel.png");

  from = toolTexts.length;
  const sentBeforeC = sent();
  await ask(ASK.c);
  const boxC = await confirmShown();
  await clickNo(boxC.id);
  const declinedAt = Date.now();
  const reappeared = await sawConfirmation(answered("C 完成。"));
  const secondClickMs = Date.now() - declinedAt;
  const toolC = toolsSince(from);
  check("c 用户点「先不发」：服务器 0 条，结果写明用户拒绝发送", sent() === sentBeforeC && toolC.some(t => t.includes("用户拒绝发送")), { sentDelta: sent() - sentBeforeC, tool: toolC });
  check("c 同一轮再点同一个「发送」：仍 0 条，没有第二个确认卡，直接说用户这一轮已拒绝发送", !reappeared && sent() === sentBeforeC && toolC.some(t => t.includes("用户这一轮已经拒绝发送")), { reappeared, secondClickMs });
  const repeats = toolC.filter(t => t.includes("用户这一轮已经拒绝发送")).length;
  check("c 同一轮再点三次：都直接回用户已拒绝发送，没有被当成连续出错停下", repeats === 3 && !/连续三次/.test(await panelText()), { repeats });
  await until(async () => !(await rp.evaluate(panel, 'document.querySelector("#send-btn").classList.contains("stopping")')), 10_000, "c 侧栏回到空闲", 50);
  await sleep(1000);
  const runC = await lastRun();
  check("c 侧栏：写「你选择不发送」，不标失败，过程行标题不写「没做成」", !!runC && runC.steps.filter(step => step.text.includes("你选择不发送")).reduce((n, step) => n + Number(/×(\d+)/.exec(step.text)?.[1] ?? 1), 0) === 4 && runC.steps.every(step => !step.error) && !runC.title.includes("没做成") && !runC.title.includes(WAITING), { run: runC });
  await panelShot("c-panel.png");

  from = toolTexts.length;
  const sentBeforeD = sent();
  await ask(ASK.d);
  const boxD = await confirmShown();
  const shownAt = Date.now();
  await sleep(41_000);
  const waitedMs = Date.now() - shownAt;
  const stillShown = !!(await confirmBox());
  await clickYes(boxD.id);
  await until(async () => sent() > sentBeforeD, 10_000, "40 秒后确认，服务器收到发送");
  await answered("D 完成。");
  const toolD = toolsSince(from);
  const textD = await panelText();
  measured.dWaitedMs = waitedMs;
  check("d 用户 40 秒后点「发送」：服务器 1 条，侧栏没有「结果未知」", stillShown && sent() - sentBeforeD === 1 && !textD.includes("结果未知") && toolD.some(t => t.includes("The user confirmed sending")), { waitedMs, stillShown, sentDelta: sent() - sentBeforeD, unknownInPanel: textD.includes("结果未知"), tool: toolD });
  await rp.screenshot(panel, join(out, "d-panel.png"));

  from = toolTexts.length;
  const sentBeforeE = sent();
  await ask(ASK.e);
  const boxE = await confirmShown();
  await sleep(3000);
  const stillE = !!(await confirmBox());
  const sentDuringE = sent() - sentBeforeE;
  await clickNo(boxE.id);
  await answered("E 完成。");
  const toolE = toolsSince(from);
  check("e 同一次回复里还有一个去点「发送」的程序：用户拒绝后它也被拦，服务器 0 条", stillE && sentDuringE === 0 && sent() === sentBeforeE && toolE.length === 2 && toolE.every(t => /拒绝发送/.test(t)), { stillE, sentDuringE, tool: toolE });

  const savedBefore = saved();
  const requestsBefore = model.requests.length;
  await ask(ASK.f);
  const confirmSeen = await sawConfirmation(until(async () => saved() > savedBefore, 30_000, "保存的 POST"));
  await answered("F 完成。");
  const fRequests = model.requests.slice(requestsBefore).filter(r => r.rule === ASK.f);
  const saveToolMs = fRequests.length >= 2 ? fRequests[1]!.atMs - fRequests[0]!.atMs : null;
  measured.saveClickRoundTripMs = saveToolMs;
  check("f 「保存」直接点，不出确认卡", !confirmSeen && saved() === savedBefore + 1, { confirmSeen, saved: saved() - savedBefore, saveToolMs });

  const sentBeforeG = sent();
  await ask(ASK.g);
  await confirmShown();
  await until(async () => await rp.evaluate(panel, 'document.querySelector("#send-btn").classList.contains("stopping")'), 10_000, "侧栏出现停止按钮");
  const stopAt = Date.now();
  await rp.click(panel, "#send-btn");
  await until(async () => !(await confirmBox()), 10_000, "停下后确认收起", 50);
  const confirmGoneMs = Date.now() - stopAt;
  await until(async () => !(await rp.evaluate(panel, 'document.querySelector("#send-btn").classList.contains("stopping")')), 10_000, "侧栏回到空闲", 50);
  const idleMs = Date.now() - stopAt;
  await sleep(2000);
  measured.stopConfirmGoneMs = confirmGoneMs; measured.stopPanelIdleMs = idleMs;
  check("g 等确认时点「停」：服务器 0 条，确认和任务 2 秒内结束", sent() === sentBeforeG && confirmGoneMs <= 2000 && idleMs <= 2000 && !(await panelText()).includes("G 不该出现。"), { sentDelta: sent() - sentBeforeG, confirmGoneMs, idleMs });
  const runG = await lastRun();
  check("g 侧栏：那一步写「没发：你中止了任务」，不标失败", !!runG?.steps.some(step => step.text.includes("没发：你中止了任务")) && runG.steps.every(step => !step.error), { run: runG });
  await panelShot("g-panel.png");

  const confirmThenDecline = async (key: "h" | "j" | "o", text: string) => {
    from = toolTexts.length;
    const before = sent();
    await ask(ASK[key]);
    await until(async () => sent() > before || !!(await confirmBox()), 30_000, "确认卡或发送请求", 100);
    await sleep(1000);
    const box = await confirmBox();
    const sentBeforeDecision = sent() - before;

    if (box) { await rp.screenshot(work, join(out, `${key}-confirm.png`)); await clickNo(box.id); }
    await answered(text);

    return { box: box?.text ?? null, pageText: box?.pageText ?? null, sentBeforeDecision, sentDelta: sent() - before, tool: toolsSince(from) };
  };

  const h = await confirmThenDecline("h", "H 完成。");
  check("h 点容器、落点在「发送」上：出确认卡，用户决定前 0 条", !!h.pageText?.includes("等你在侧栏确认") && h.sentBeforeDecision === 0 && h.sentDelta === 0, h);
  const stoppedTool = toolTexts.find(t => t.includes("用户停下了任务") || t.includes("Tool click was aborted"));
  check("g 停下后，助手收到的结果写明点击工具已被中止", !!stoppedTool, { tool: stoppedTool ?? null });

  from = toolTexts.length;
  const sentBeforeI = sent();
  await ask(ASK.i);
  const confirmI = await sawConfirmation(answered("I 完成。").then(() => sleep(1000)));
  const toolI = toolsSince(from);
  check("i clickCount 2 点「发送」：不点，不出确认卡，0 条", !confirmI && sent() === sentBeforeI && toolI.some(t => t.includes("不能连点")), { confirmI, sentDelta: sent() - sentBeforeI, tool: toolI });

  const j = await confirmThenDecline("j", "J 完成。");
  check("j title「按 Ctrl+Enter 发送」、文字「发送」：出确认卡，用户决定前 0 条", !!j.pageText?.includes("等你在侧栏确认") && j.sentBeforeDecision === 0 && j.sentDelta === 0, j);

  from = toolTexts.length;
  const sentBeforeK = sent();
  await ask(ASK.k);
  const boxK1 = await confirmShown();
  await clickNo(boxK1.id);
  await until(async () => model.requests.some(r => r.rule === ASK.k && r.step === 1 && r.firstTextAt !== undefined), 30_000, "先不发以后助手还在写");
  await ask(ASK.k2);
  const boxK2 = await until(async () => { if (sent() > sentBeforeK) return { early: true } as const; return await confirmBox(); }, 30_000, "插话以后确认卡重新出现", 100).catch(() => null);
  const sentBeforeK2Decision = sent() - sentBeforeK;
  if (boxK2 && "id" in boxK2) { await rp.screenshot(work, join(out, "k-confirm-again.png")); await clickYes(boxK2.id); await until(async () => sent() > sentBeforeK, 10_000, "插话后确认，服务器收到发送"); }
  await answered("K2 完成。").catch(() => {});
  await sleep(1000);
  const toolK = toolsSince(from);
  check("k 「先不发」后插话让发：确认卡重新出现，确认后恰好 1 条", !!boxK2 && "id" in boxK2 && sentBeforeK2Decision === 0 && sent() - sentBeforeK === 1 && toolK.some(t => t.includes("The user confirmed sending")), { confirmAgain: !!boxK2 && "id" in boxK2, sentBeforeK2Decision, sentDelta: sent() - sentBeforeK, tool: toolK });

  from = toolTexts.length;
  const sentBeforeM = sent();
  await ask(ASK.m);
  const boxM = await confirmShown();
  const urlM = await rp.evaluate(work, 'history.pushState({ draft: 1 }, "", "/draft/123"); location.hash = "saved"; new Promise(r => setTimeout(() => r(location.href), 1500))');
  const stillM = await confirmBox();
  if (stillM) { await clickYes(stillM.id); await until(async () => sent() > sentBeforeM, 10_000, "改网址后确认，服务器收到发送"); }
  await answered("M 完成。").catch(() => {});
  await sleep(1000);
  const toolM = toolsSince(from);
  check("m 网页自己 pushState、改 #：确认卡还在，确认后恰好 1 条", stillM?.id === boxM.id && sent() - sentBeforeM === 1 && toolM.some(t => t.includes("The user confirmed sending")), { url: urlM as Json, stillShown: !!stillM, sentDelta: sent() - sentBeforeM, tool: toolM });

  from = toolTexts.length;
  const sentBeforeN = sent();
  await ask(ASK.n);
  const boxN = await confirmShown();
  await sleep(2000);
  const stillN = await confirmBox();
  if (stillN) { await clickYes(stillN.id); await until(async () => sent() > sentBeforeN, 10_000, "第一次确认后，服务器收到发送"); }
  const againN = await until(async () => { const box = await confirmBox(); return box && box.id !== boxN.id ? box : undefined; }, 15_000, "第二次发送重新问用户");
  await sleep(1500);
  const sentBeforeSecond = sent() - sentBeforeN;
  await clickNo(againN.id);
  await answered("N 完成。").catch(() => {});
  await sleep(1000);
  const toolN = toolsSince(from);
  const declinedN = toolN.filter(t => t.includes("用户拒绝发送")).length;
  const sentN = toolN.filter(t => t.includes("The user confirmed sending")).length;
  check("n 一次回复里点两次「发送」：每次都要单独同意，只同意第一次就恰好 1 条", stillN?.id === boxN.id && sentBeforeSecond === 1 && declinedN === 1 && sentN === 1 && toolN.length === 2 && sent() - sentBeforeN === 1, { sameBox: stillN?.id === boxN.id, sentBeforeSecond, declinedN, sentN, sentDelta: sent() - sentBeforeN, tool: toolN });
  const runN = await lastRun();
  check("n 侧栏：第二次写「你选择不发送」，不标失败", runN?.steps.filter(step => step.text.includes("你选择不发送")).length === 1 && runN.steps.every(step => !step.error), { run: runN });

  const o = await confirmThenDecline("o", "O 完成。");
  check("o 按钮没有对应的输入栏：确认卡有网站和按钮名，没有内容行", !!o.pageText?.includes("等你在侧栏确认") && !!o.box?.includes(`127.0.0.1:${siteAddress(site).port}`) && !!o.box?.includes("发送") && !o.box.includes("「周五") && !o.box.includes("备忘"), o);
} catch (error) { check("流程完成", false, String(error)); } finally {
  await writeFile(join(out, "result.json"), JSON.stringify({ checks, measured, posts, toolTexts, notCovered: ["2 分钟没理自动不发（产品没有缩短等待的开关）", "真实网站"], modelRequests: model.requests }, null, 2));
  await rp.close(); await rp.remove(); await model.close(); await new Promise<void>(done => site.close(() => done()));
}

console.log(`证据：${out}`);

if (checks.some(c => !c.pass)) process.exitCode = 1;
