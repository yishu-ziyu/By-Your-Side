import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { launchRealPath, REPO, requireHeadless, siteAddress, sleep, until } from "./harness.mts";
import { configureViaSettings } from "./inproc-config.mts";
import { startScriptedModel } from "./scripted-model.mts";

requireHeadless();
const out = join(REPO, "out/acceptance/real-path", `${new Date().toISOString().replace(/[:.]/g, "-")}-page-pick`);
await mkdir(out, { recursive: true });
const PAGE = await readFile(join(REPO, "scripts/acceptance/fixtures/page-pick.html"), "utf8");
const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkaPhfDwAEhQGAk0u9GQAAAABJRU5ErkJggg==", "base64");
const site = createServer((req, res) => {
  if (req.url?.endsWith(".png")) return void res.writeHead(200, { "content-type": "image/png" }).end(PIXEL);
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(PAGE);
});
await new Promise<void>(done => site.listen(0, "127.0.0.1", done));
const url = `http://127.0.0.1:${siteAddress(site).port}/board`;

const TASK = "这两个分别说明了什么";
const ANSWER = "第一处是进店人数，第二处是各渠道销量。";
type Part = { type?: string; text?: string };
let sentText = "", sentImages = 0;
const model = await startScriptedModel([{ match: TASK, steps: [{ text: ANSWER }] }, { match: "", steps: [{ text: "{}" }] }], undefined, payload => {
  for (const message of payload.messages ?? []) {
    const content = (message as { content?: string | Part[] }).content;
    const text = Array.isArray(content) ? content.map(part => part.text ?? "").join("\n") : content ?? "";
    if ((message as { role?: string }).role !== "user" || !text.includes("<picked") || !text.includes(TASK)) continue;
    sentText = text;
    sentImages = Array.isArray(content) ? content.filter(part => part.type === "image_url").length : 0;
  }
});

const rp = await launchRealPath();

try {
  const workTarget = (await rp.targets()).find(t => t.url === "about:blank")!.targetId;
  const work = await rp.attach(workTarget);
  await rp.cdp.send("Page.enable", {}, work);
  await rp.cdp.send("Page.navigate", { url }, work);
  await until(() => rp.evaluate(work, 'document.readyState==="complete"&&!!document.querySelector("[data-sideagent-ask]")') as Promise<boolean>, 15_000, "网页就绪");
  const panel = await rp.attach(await rp.openSidePanel());
  await until(() => rp.evaluate(panel, 'document.querySelector("#conversation-new")?.disabled===false') as Promise<boolean>, 60_000, "侧栏就绪");
  const settings = await configureViaSettings(rp, panel, { providerId: "custom", modelId: "pick-model", credential: { type: "api_key", key: "local-fixture" } }, { baseUrl: model.baseUrl });
  await rp.cdp.send("Target.closeTarget", { targetId: settings.settingsTargetId }).catch(() => {});
  await rp.cdp.send("Target.activateTarget", { targetId: workTarget });

  const mouse = (type: string, x: number, y: number, extra: Record<string, unknown> = {}) => rp.cdp.send("Input.dispatchMouseEvent", { type, x, y, ...extra }, work);
  const at = async (selector: string) => {
    const point = await rp.evaluate(work, `(()=>{const e=document.querySelector(${JSON.stringify(selector)});e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2,left:r.x,top:r.y,width:r.width,height:r.height}})()`) as { x: number; y: number; left: number; top: number; width: number; height: number };
    await sleep(120);

    return point;
  };
  const pickAt = async (x: number, y: number) => {
    await mouse("mouseMoved", x, y);
    await sleep(60);
    await mouse("mousePressed", x, y, { button: "left", clickCount: 1 });
    await mouse("mouseReleased", x, y, { button: "left", clickCount: 1 });
  };
  const chips = () => rp.evaluate(panel, '[...document.querySelectorAll(".mt-item[data-kind=attachment]")].map(c=>c.title)') as Promise<string[]>;
  const active = () => rp.evaluate(panel, 'document.querySelector("#pick-btn").getAttribute("aria-pressed")==="true"') as Promise<boolean>;
  const picking = () => rp.evaluate(work, '!!document.querySelector("[data-sideagent-page-pick]")') as Promise<boolean>;
  const start = async () => { await rp.click(panel, "#pick-btn"); await until(picking, 5_000, "进入选取"); };
  const escape = async (session: string) => { for (const type of ["keyDown", "keyUp"]) await rp.cdp.send("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, session); };

  await rp.screenshot(panel, join(out, "1-panel-idle.png"));
  await start();
  assert.match(String(await rp.evaluate(panel, 'document.querySelector("#input").placeholder')), /Esc 退出/, "输入框说明正在选取");
  const gap = await at("#sec-table");
  await pickAt(gap.x, gap.top - 9);
  await sleep(700);
  assert.equal((await chips()).length, 0, "点在两块之间的空隙不会选中整页");
  const chart = await at("#trend");
  await mouse("mouseMoved", chart.x, chart.y);
  await sleep(150);
  await rp.screenshot(work, join(out, "2-hover.png"));
  await rp.screenshot(panel, join(out, "2-panel-active.png"));
  await pickAt(chart.x, chart.y);
  await until(async () => (await chips()).length === 1, 8_000, "图表变成标签");
  assert.match((await chips())[0]!, /本周每日进店人数/, "图表标签用旁边的标题命名");
  assert.equal(await active(), true, "选一处后继续停在选取状态");

  const sales = await at("#sales");
  await pickAt(sales.x, sales.y);
  await until(async () => (await chips()).length === 2, 8_000, "第二处变成标签");
  assert.ok(!(await chips()).some(name => name.includes("含密钥")), "没有密钥的地方不误报");
  assert.deepEqual((await chips()).map(name => name.slice(0, 2)), ["1.", "2."], "两处按先后编号");
  await sleep(500);
  await rp.evaluate(work, 'scrollTo(0,0)');
  await sleep(400);
  await rp.screenshot(work, join(out, "3-two-picked.png"));
  await rp.screenshot(panel, join(out, "3-panel-two.png"));

  const again = await at("#trend");
  await pickAt(again.x, again.y);
  await until(async () => (await chips()).length === 1, 5_000, "再点同一处就取消");
  await sleep(300);
  await pickAt(again.x, again.y);
  await until(async () => (await chips()).length === 2, 8_000, "重新选回图表");
  assert.equal(await rp.evaluate(work, "window.__clicks ?? 0"), 0, "选取时网页自己收不到点击");

  const box = await at("#trend");
  await mouse("mouseMoved", box.left + 280, box.top + 4);
  await mouse("mousePressed", box.left + 280, box.top + 4, { button: "left", clickCount: 1 });
  await mouse("mouseMoved", box.left + 340, box.top + 80, { buttons: 1 });
  await mouse("mouseMoved", box.left + 400, box.top + 214, { buttons: 1 });
  await sleep(80);
  await rp.screenshot(work, join(out, "4-drag.png"));
  await mouse("mouseReleased", box.left + 400, box.top + 214, { button: "left", clickCount: 1 });
  await until(async () => (await chips()).length === 3, 8_000, "拖动框选变成第三个标签");

  const inner = await at("#scroller");
  await mouse("mouseMoved", inner.x, inner.y);
  await mouse("mouseWheel", inner.x, inner.y, { deltaX: 0, deltaY: 80 });
  await until(() => rp.evaluate(work, 'document.querySelector("#scroller").scrollTop>0') as Promise<boolean>, 3_000, "选取时网页里的小滚动区仍能滚动");

  const line = await at("#line2");
  await pickAt(line.x, line.y);
  await until(async () => (await chips()).length === 4, 8_000, "排版表格里的一行变成标签");
  const lineTitle = (await chips())[3]!;
  assert.ok(lineTitle.includes("第二条热帖") && !lineTitle.includes("第一条"), `用表格排版的网页只选中那一行，实际：${lineTitle}`);

  const secret = await at("#secret");
  await pickAt(secret.x, secret.y);
  await until(async () => (await chips()).some(name => name.includes("含密钥或卡号")), 8_000, "含密钥的一处有提醒");
  await escape(work);
  await until(async () => !(await active()) && !(await picking()), 5_000, "网页里按 Esc 两边都退出");
  await rp.screenshot(panel, join(out, "5-panel-secret.png"));

  await start();
  await escape(panel);
  await until(async () => !(await active()) && !(await picking()), 5_000, "侧栏里按 Esc 两边都退出");
  assert.equal((await chips()).length, 5, "退出后标签还在");

  for (let i = 0; i < 5 && (await chips()).length > 2; i++) {
    const before = (await chips()).length;
    await rp.evaluate(panel, `(()=>{const all=[...document.querySelectorAll('.mt-item[data-kind=attachment]')];const drop=all.find(c=>c.dataset.secret!==undefined)??all[2];drop.querySelector('.mt-item-remove').click()})()`);
    await until(async () => (await chips()).length < before, 5_000, "移出一处");
  }

  const names = await chips();
  assert.equal(names.length, 2);
  await rp.focusForTyping(panel, "#input");
  await rp.typeText(panel, TASK);
  await start();
  await rp.pressEnter(panel);
  await until(async () => !(await active()) && !(await picking()), 5_000, "发送后自动退出选取");
  await until(() => rp.evaluate(panel, `document.querySelector('#messages').innerText.includes(${JSON.stringify(ANSWER)})`) as Promise<boolean>, 60_000, "回答显示");
  await sleep(600);
  await rp.screenshot(panel, join(out, "6-answer.png"));
  assert.equal(await rp.evaluate(panel, 'document.querySelectorAll(".msg.user .user-msg-pick").length'), 2, "发出的消息下留着两处");
  await writeFile(join(out, "sent.txt"), sentText);
  assert.ok(sentText.includes('<picked number="1">') && sentText.includes('<picked number="2">'), "模型收到两处的编号");
  assert.ok(sentText.includes("18,900") && sentText.includes("本周每日进店人数"), "模型收到表格文字和图表标题");
  assert.match(sentText, /locator: #(trend|sales)/, "模型收到能找回这一处的位置");
  assert.ok(sentImages === 2 || sentText.includes("cannot see images"), "能看图的模型收到两张画面，不能看图的如实说明");

  await start();
  const other = await rp.cdp.send("Target.createTarget", { url: "about:blank" });
  await until(async () => !(await active()), 5_000, "切换标签页后退出选取");
  await rp.click(panel, "#pick-btn");
  await until(() => rp.evaluate(panel, 'document.querySelector("#messages").innerText.includes("这个页面不能选取")') as Promise<boolean>, 5_000, "不能选取的页面会说明");
  await rp.cdp.send("Target.closeTarget", { targetId: other.targetId });
  console.log("PASS 从网页选取：点选、框选、取消、退出、发送");
} finally {
  await rp.close();
  await rp.remove();
  await model.close();
  site.closeAllConnections();
  site.close();
}
console.log("证据目录", out);
