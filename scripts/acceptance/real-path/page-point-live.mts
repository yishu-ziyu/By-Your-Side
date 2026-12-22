import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { launchRealPath, REPO, requireHeadless, siteAddress, sleep, until } from "./harness.mts";
import { DEFAULT_TEST_MODEL, loadModelPlan, modelStorageItems } from "./inproc-config.mts";

requireHeadless();
const out = join(REPO, "out/acceptance/real-path", new Date().toISOString().replace(/[:.]/g, "-") + "-page-point-live");
await mkdir(out, { recursive: true });
const PAGE = await readFile(join(REPO, "scripts/acceptance/fixtures/page-pick.html"), "utf8");
const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkaPhfDwAEhQGAk0u9GQAAAABJRU5ErkJggg==", "base64");
const site = createServer((req, res) => {
  if (req.url?.endsWith(".png")) return void res.writeHead(200, { "content-type": "image/png" }).end(PIXEL);
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(PAGE);
});
await new Promise<void>(done => site.listen(0, "127.0.0.1", done));
const url = "http://127.0.0.1:" + siteAddress(site).port + "/board";
const plan = await loadModelPlan(DEFAULT_TEST_MODEL);
if (plan.credential.type === "oauth") plan.credential.refresh = "";

type Page = Record<string, string>;
type Step = string | { pick: string };
interface Case { key: string; steps: Step[]; good(bubble: string, page: Page): boolean; undo?: boolean }
const CASES: Case[] = [
  { key: "fill", steps: ["把 ", { pick: "#note" }, "填到 ", { pick: "#book" }], good: (_b, p) => /7|19/.test(p.time!) && /6/.test(p.people!) && /辣/.test(p.taste!) && !p.submitted, undo: true },
  { key: "rewrite", steps: [{ pick: "#note" }, "改成一句客气的英文"], good: (_b, p) => /[A-Za-z]{4,}/.test(p.note!) && !/王姐：改到/.test(p.note!), undo: true },
  { key: "insert", steps: ["把 ", { pick: "#p1" }, "的保修年限加到 ", { pick: "#todo" }], good: (_b, p) => /3\s*年/.test(p.todo!) && p.todo!.includes("核对库存"), undo: true },
  { key: "question", steps: [{ pick: "#trend" }, "周四为什么突然涨这么高？"], good: b => /看不出|没有|无法|没写|不能/.test(b) },
  { key: "chart", steps: ["把 ", { pick: "#sales" }, "画成图表"], good: (_b, p) => Number(p.bars) >= 3 },
  { key: "agent", steps: [{ pick: "#p1" }, "打开它的详情页"], good: (_b, p) => p.url!.includes("/p/yunshan") },
];
const wanted = process.argv.slice(2).filter(arg => !arg.startsWith("--"));
const rp = await launchRealPath();
const rows: Array<Record<string, unknown>> = [];
type DomNode = { backendNodeId: number; attributes?: string[]; children?: DomNode[]; shadowRoots?: DomNode[] };
const find = (node: DomNode, attr: string): DomNode | null => {
  if ((node.attributes ?? []).includes(attr) && node.shadowRoots?.length) return node.shadowRoots[0]!;
  for (const child of [...(node.children ?? []), ...(node.shadowRoots ?? [])]) { const hit = find(child, attr); if (hit) return hit; }
  return null;
};

try {
  const work = await rp.attach((await rp.targets()).find(t => t.url === "about:blank")!.targetId);
  await rp.cdp.send("Page.enable", {}, work);
  const panel = await rp.attach(await rp.openSidePanel());
  await rp.evaluate(panel, "chrome.storage.local.set(" + JSON.stringify(modelStorageItems(plan)) + ").then(()=>true)");
  await until(() => rp.evaluate(panel, 'document.querySelector("#conversation-new")?.disabled===false&&document.querySelector("#send-btn")?.disabled===false') as Promise<boolean>, 60_000, "侧栏就绪");
  await rp.cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true }, work);

  const inside = async <T,>(body: string): Promise<T | null> => {
    const { root } = await rp.cdp.send("DOM.getDocument", { depth: -1, pierce: true }, work) as { root: DomNode };
    const shadow = find(root, "data-sideagent-page-pick");
    if (!shadow) return null;
    const { object } = await rp.cdp.send("DOM.resolveNode", { backendNodeId: shadow.backendNodeId }, work) as { object: { objectId: string } };
    const reply = await rp.cdp.send("Runtime.callFunctionOn", { objectId: object.objectId, functionDeclaration: "function(){" + body + "}", returnByValue: true }, work);
    return (reply.result?.value ?? null) as T | null;
  };
  const key = async (name: string, code: string, vk: number, modifiers = 0) => { for (const type of ["keyDown", "keyUp"]) await rp.cdp.send("Input.dispatchKeyEvent", { type, key: name, code, windowsVirtualKeyCode: vk, modifiers, ...(name === "Enter" && type === "keyDown" ? { text: "\r" } : {}) }, work); };
  const read = () => rp.evaluate(work, '({url:location.href,time:document.querySelector("#f1")?.value??"",people:document.querySelector("#f2")?.value??"",taste:document.querySelector("#f3")?.value??"",submitted:window.__submitted?"yes":"",note:document.querySelector("#note")?.innerText??"",todo:document.querySelector("#todo")?.innerText??""})') as Promise<Page>;

  for (const item of CASES.filter(c => !wanted.length || wanted.includes(c.key))) {
    await rp.cdp.send("Page.navigate", { url }, work);
    await sleep(400);
    await until(() => rp.evaluate(work, 'document.readyState==="complete"&&!!document.querySelector("[data-sideagent-ask]")') as Promise<boolean>, 15_000, "网页就绪");
    const before = await read();
    await rp.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 300, y: 300 }, work);
    await key("j", "KeyJ", 74, process.platform === "darwin" ? 4 : 2);
    await until(() => rp.evaluate(work, '!!document.querySelector("[data-sideagent-page-pick]")') as Promise<boolean>, 5_000, "快捷键进入选取");
    let tokens = 0;

    for (const step of item.steps) {
      if (typeof step === "string") { await rp.typeText(work, step); await sleep(60); continue; }
      const p = await rp.evaluate(work, "(()=>{const e=document.querySelector(" + JSON.stringify(step.pick) + ");e.scrollIntoView({block:'center',behavior:'instant'});const r=e.getBoundingClientRect();const inset=e.matches('form,article,ul');return{x:inset?r.right-5:r.x+r.width/2,y:inset?r.top+5:r.y+r.height/2}})()") as { x: number; y: number };
      await sleep(250);
      await rp.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...p }, work);
      await sleep(80);
      await rp.cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", ...p, button: "left", clickCount: 1 }, work);
      await rp.cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...p, button: "left", clickCount: 1 }, work);
      tokens += 1;
      await until(async () => await inside<number>("return this.querySelectorAll('.token').length") === tokens, 8_000, "选中变成句子里的标签");
    }

    await rp.screenshot(work, join(out, item.key + "-1-ask.png"));
    const started = Date.now();
    await key("Enter", "Enter", 13);
    let first = 0;
    const frames: string[] = [];
    const steps: string[] = [];
    await until(async () => {
      const now = await read().catch(() => before);
      const shot = await inside<{ head: string; done: boolean }>("return {head:this.querySelector('.bubble > div')?.innerText??'',done:!!this.querySelector('.acts')}");
      const typed = item.key === "fill" ? now.time + now.people + now.taste : now.note + now.todo;
      const base = item.key === "fill" ? before.time + before.people + before.taste : before.note + before.todo;
      if (typed !== base || await inside<boolean>("return !!this.querySelector('.out')")) { first ||= Date.now() - started; if (typed !== frames.at(-1)) frames.push(typed); }
      if (shot && steps.at(-1) !== shot.head) steps.push(shot.head.slice(0, 80));
      if (item.key === "agent" && now.url !== before.url) return true;
      return shot?.done;
    }, 120_000, "完成", 30);
    const total = Date.now() - started;
    await sleep(500);
    const page = await read();
    page.bars = String(await inside<number>("return this.querySelectorAll('.plot i').length") ?? 0);
    const bubble = await inside<string>("return this.querySelector('.bubble')?.innerText??''") ?? "";
    await rp.screenshot(work, join(out, item.key + "-2-done.png"));
    await rp.screenshot(panel, join(out, item.key + "-3-panel.png"));
    let undone: boolean | undefined;

    if (item.undo) {
      await inside("this.querySelector('.undo')?.click()");
      await sleep(300);
      const after = await read();
      undone = JSON.stringify(after) === JSON.stringify(before);
    }

    const row = { key: item.key, pass: item.good(bubble, page) && undone !== false, firstMs: first, totalMs: total, changesSeen: frames.length, bubble: bubble.slice(0, 400), ...(item.undo ? { undone } : {}), page: { ...page, url: page.url }, steps: steps.slice(0, 8) };
    rows.push(row);
    console.log("ROW", JSON.stringify(row));
    await key("Escape", "Escape", 27);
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
