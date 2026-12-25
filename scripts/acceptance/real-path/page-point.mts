import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { launchRealPath, REPO, requireHeadless, siteAddress, sleep, until } from "./harness.mts";
import { configureViaSettings } from "./inproc-config.mts";

requireHeadless();
const out = join(REPO, "out/acceptance/real-path", new Date().toISOString().replace(/[:.]/g, "-") + "-page-point");
await mkdir(out, { recursive: true });
const PAGE = await readFile(join(REPO, "scripts/acceptance/fixtures/page-pick.html"), "utf8");
const JUNK = "\n大发时时彩 </|assistant|>\n@@edit p1t_1\n不该出现的字\n";
const FILL = "@@edit p2f_1\n周六 19:00\n@@edit p2f_2\n6\n@@edit p2f_3\n不要放辣\n@@edit p9f_9\n越界\n@@say\n已填 3 项\n@@end" + JUNK;
let mode: "normal" | "noEnd" | "strayThenGood" = "normal";
const asks: string[] = [];
let calls = 0;
const site = createServer((req, res) => {
  if (req.url?.startsWith("/v1/")) {
    let raw = "";
    req.on("data", chunk => { raw += chunk; });
    req.on("end", () => void (async () => {
      if (req.method === "GET") return void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ object: "list", data: [{ id: "point-model", object: "model" }] }));
      const mine = raw.includes("@@edit");
      if (mine) { calls += 1; asks.push(raw); }
      const reply = !mine ? "OK" : mode === "noEnd" ? "@@edit p2f_1\n写了一半" : mode === "strayThenGood" && calls === 1 ? "delines and cannot be displayed" : FILL;
      if (!JSON.parse(raw).stream) return void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ id: "x", object: "chat.completion", choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: reply } }] }));
      res.writeHead(200, { "content-type": "text/event-stream" });
      const send = (delta: object, finish: string | null = null) => res.write("data: " + JSON.stringify({ id: "x", object: "chat.completion.chunk", model: "point-model", choices: [{ index: 0, delta, finish_reason: finish }] }) + "\n\n");
      for (let i = 0; i < reply.length && !res.destroyed; i += 4) { send({ content: reply.slice(i, i + 4) }); await sleep(12); }
      send({}, "stop");
      res.end("data: [DONE]\n\n");
    })());
    return;
  }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(PAGE);
});
await new Promise<void>(done => site.listen(0, "127.0.0.1", done));
const origin = "http://127.0.0.1:" + siteAddress(site).port;
const rp = await launchRealPath({ chromeArgs: ["--host-resolver-rules=MAP plain-site.test 127.0.0.1", "--no-proxy-server"] });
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
  await rp.cdp.send("Page.navigate", { url: origin.replace("127.0.0.1", "plain-site.test") + "/board" }, work);
  await until(() => rp.evaluate(work, 'document.readyState==="complete"&&!!document.querySelector("[data-sideagent-ask]")') as Promise<boolean>, 15_000, "网页就绪");
  await rp.evaluate(work, 'window.__keys=0;for(const t of ["keydown","keypress","keyup"])document.addEventListener(t,()=>{window.__keys++},true)');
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
  const key = async (name: string, code: string, vk: number, modifiers = 0) => { for (const type of ["keyDown", "keyUp"]) await rp.cdp.send("Input.dispatchKeyEvent", { type, key: name, code, windowsVirtualKeyCode: vk, modifiers, ...(name === "Enter" && type === "keyDown" ? { text: "\r" } : {}) }, work); };
  const open = async () => { await key("j", "KeyJ", 74, process.platform === "darwin" ? 4 : 2); await until(() => rp.evaluate(work, '!!document.querySelector("[data-sideagent-page-pick]")') as Promise<boolean>, 5_000, "快捷键打开"); };
  const pick = async (selector: string) => {
    const before = await inside<number>("return this.querySelectorAll('.token').length") ?? 0;
    const p = await rp.evaluate(work, "(()=>{const e=document.querySelector(" + JSON.stringify(selector) + ");e.scrollIntoView({block:'center',behavior:'instant'});const r=e.getBoundingClientRect();const inset=e.matches('form');return{x:inset?r.right-5:r.x+r.width/2,y:inset?r.top+5:r.y+r.height/2}})()") as { x: number; y: number };
    await sleep(250);
    await rp.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...p }, work);
    await sleep(80);
    for (const type of ["mousePressed", "mouseReleased"]) await rp.cdp.send("Input.dispatchMouseEvent", { type, ...p, button: "left", clickCount: 1 }, work);
    await until(async () => await inside<number>("return this.querySelectorAll('.token').length") === before + 1, 8_000, "选中变成句中标签");
  };
  const page = () => rp.evaluate(work, '({time:document.querySelector("#f1").value,people:document.querySelector("#f2").value,taste:document.querySelector("#f3").value,note:document.querySelector("#note").innerText,all:document.body.innerText,sent:window.__submitted?1:0})') as Promise<Record<string, string>>;
  const EMPTY = { time: "", people: "", taste: "" };
  const fields = async () => { const { time, people, taste } = await page(); return { time, people, taste }; };
  const text = () => inside<string>("return this.querySelector('.bubble')?.innerText ?? ''");
  const editor = () => inside<string>("return this.querySelector('.editor')?.innerText.replace(/\\s+/g,' ').trim() ?? ''");

  await rp.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 200, y: 200 }, work);
  await open();
  const spots: Array<{ x: number; y: number }> = [];
  for (const [x, y] of [[200, 200], [420, 330]] as const) { await rp.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y }, work); await sleep(500); spots.push((await inside<{ x: number; y: number }>("const r=this.querySelector('.bubble').getBoundingClientRect();return{x:r.x,y:r.y}"))!); }
  assert.ok(spots[1]!.x > spots[0]!.x + 150 && spots[1]!.y > spots[0]!.y + 80, "还没指之前，输入框跟着指针走");
  await rp.evaluate(work, "window.__keys=0");
  await key("s", "KeyS", 83);
  await key("Backspace", "Backspace", 8);
  await rp.typeText(work, "把");
  await pick("#note");
  await rp.typeText(work, "填到");
  await pick("#book");
  assert.match(await editor() ?? "", /^把 ?1 ?王姐.*填到 ?2 ?包间订座登记表/, "先写后指，标签落在句子里的光标处");
  const edges = await inside<{ right: number; view: number }>("const r=this.querySelector('.bubble').getBoundingClientRect();return{right:r.right,view:document.documentElement.clientWidth}");
  assert.ok(edges!.right <= edges!.view, "输入框没有超出网页右边");
  await rp.screenshot(work, join(out, "1-sentence.png"));

  // WHY: 在网页里记，不从外面隔一会儿看一眼：机器忙时会漏看中间几步。
  await rp.evaluate(work, "window.__steps=new Set();window.__watch=setInterval(()=>window.__steps.add(['f1','f2','f3'].map(id=>document.getElementById(id).value).join('|')),5);true");
  await key("Enter", "Enter", 13);
  await until(() => inside<boolean>("return !!this.querySelector('.acts')"), 20_000, "填完");
  const steps = await rp.evaluate(work, "clearInterval(window.__watch);window.__steps.size") as number;
  assert.ok(steps >= 4, "三格是陆续写出来的，不是一次跳变：" + steps);
  assert.deepEqual(await fields(), { time: "周六 19:00", people: "6", taste: "不要放辣" });
  const done = await page();
  assert.ok(!/大发|不该出现|越界/.test(done.all! + await text()), "结束记号之后的内容不进网页也不进输入框");
  assert.equal(done.sent, 0, "没有替用户提交");
  assert.equal(await rp.evaluate(work, "window.__keys"), 0, "打字没有触发网页自己的快捷键");
  assert.match(await text() ?? "", /已填 3 项.*还没有提交/s);
  const panelButton = () => inside<boolean>("return [...this.querySelectorAll('.acts button')].some(b => b.textContent.trim() === '侧栏' && b.getBoundingClientRect().width > 0)");
  assert.equal(await panelButton(), false, "侧栏已经开着时，不再显示「侧栏」按钮");
  await rp.screenshot(work, join(out, "2-filled.png"));
  await until(() => rp.evaluate(panel, 'document.querySelector("#messages").innerText.includes("到店时间：周六 19:00")') as Promise<boolean>, 10_000, "侧栏留下记录");
  await sleep(800);
  assert.ok(!String(await rp.evaluate(panel, 'document.querySelector("#messages").innerText')).includes("正在"), "侧栏记录已收尾");
  await inside("this.querySelector('.undo').click()");
  await sleep(200);
  assert.deepEqual(await fields(), EMPTY, "撤回后三格复原");
  await until(() => rp.evaluate(panel, 'document.querySelector("#messages").innerText.includes("已撤回，网页恢复原样")') as Promise<boolean>, 10_000, "侧栏也记下撤回");
  await key("Escape", "Escape", 27);
  assert.equal(await rp.evaluate(work, 'document.querySelector("[data-sideagent-page-pick]")'), null, "Esc 关闭");

  mode = "strayThenGood"; calls = 0;
  await open(); await rp.typeText(work, "把"); await pick("#note"); await rp.typeText(work, "填到"); await pick("#book");
  await key("Enter", "Enter", 13);
  await until(() => inside<boolean>("return !!this.querySelector('.acts')"), 20_000, "跑偏后自动重来");
  assert.equal(calls, 2, "第一次跑偏，第二次重来");
  assert.equal((await fields()).time, "周六 19:00");
  assert.ok(!/delines/.test(await text() ?? ""), "跑偏的话没有显示出来");
  await inside("this.querySelector('.undo').click()");
  await key("Escape", "Escape", 27);

  mode = "noEnd"; calls = 0;
  await open(); await rp.typeText(work, "把"); await pick("#note"); await rp.typeText(work, "填到"); await pick("#book");
  await key("Enter", "Enter", 13);
  await until(async () => /按回车重试/.test(await text() ?? ""), 30_000, "两次都没写完就报错");
  assert.deepEqual(await fields(), EMPTY, "没写完的内容自动还原");
  assert.match(await editor() ?? "", /把.*王姐.*填到.*登记表/, "写过的话还在");
  await rp.screenshot(work, join(out, "3-failed.png"));
  mode = "normal";
  await key("Enter", "Enter", 13);
  await until(() => inside<boolean>("return !!this.querySelector('.acts')"), 20_000, "按回车重试成功");
  assert.equal((await fields()).people, "6");
  await key("Escape", "Escape", 27);

  await open(); await pick("#secret"); await rp.typeText(work, "这是什么");
  const count = asks.length;
  await key("Enter", "Enter", 13);
  await until(async () => /再按一次回车/.test(await text() ?? ""), 5_000, "含密钥先提醒");
  assert.equal(asks.length, count, "提醒时还没有发给模型");
  await rp.screenshot(work, join(out, "4-secret.png"));
  await key("Escape", "Escape", 27);
  await open(); await pick("#pass"); await rp.typeText(work, "这是什么");
  await key("Enter", "Enter", 13);
  await until(async () => /密码.*再按一次回车/s.test(await text() ?? ""), 5_000, "直接点密码框也先提醒");
  assert.equal(asks.length, count, "提醒时还没有发给模型");
  assert.ok(!JSON.stringify(asks).includes("abc"), "密码框里的内容从不外发");
  await writeFile(join(out, "ask.json"), asks[0] ?? "");
  await key("Escape", "Escape", 27);

  await rp.evaluate(panel, "window.close()").catch(() => {});
  await until(async () => !(await rp.targets()).some(t => /sidepanel\.html/.test(t.url)), 10_000, "侧栏关掉");
  await open(); await rp.typeText(work, "把"); await pick("#note"); await rp.typeText(work, "填到"); await pick("#book");
  await key("Enter", "Enter", 13);
  await until(() => inside<boolean>("return !!this.querySelector('.acts')"), 20_000, "侧栏关着时也能填完");
  await until(async () => await panelButton() === true, 5_000, "侧栏关着时，显示「侧栏」按钮");
  await rp.screenshot(work, join(out, "5-panel-closed.png"));
  console.log("PASS 指针旁输入：先写后指、实时填写、撤回、跑偏重来、失败还原、密钥提醒");
} finally {
  await rp.close();
  await rp.remove();
  site.closeAllConnections();
  site.close();
}
console.log("证据目录", out);
