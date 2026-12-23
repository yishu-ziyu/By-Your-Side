import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { launchRealPath, REPO, requireHeadless, siteAddress, sleep, until } from "./harness.mts";
import { startScriptedModel } from "./scripted-model.mts";

requireHeadless();
const out = join(REPO, "out/acceptance/real-path", `${new Date().toISOString().replace(/[:.]/g, "-")}-quote-resume`);
await mkdir(out, { recursive: true });

const FIRST = "总结评论区在争什么";
const ASK = "这个质疑站得住吗";
const PASSAGE = "既然作者承认还不知道怎么定义心智，凭什么又百分百断定人工智能没有心智，这是读者甲在评论区最先提出、也被引用最多次的一条质疑。";
const site = createServer((_req, res) => res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end("<!doctype html><meta charset=utf-8><title>讨论帖</title><h1>讨论帖</h1><p>读者甲在评论区提出了质疑。</p>"));
await new Promise<void>(done => site.listen(0, "127.0.0.1", done));
const url = `http://127.0.0.1:${siteAddress(site).port}/`;

let asked = false, resumed = "";
const answer = { text: "站得住，作者还没有正面回应。", delayMs: 60_000 };
const model = await startScriptedModel([{ match: ASK, steps: [answer] }, { match: FIRST, steps: [{ text: PASSAGE }] }], undefined, payload => {
  for (const message of payload.messages ?? []) {
    const text = Array.isArray(message.content) ? message.content.map(part => part.text ?? "").join("\n") : message.content ?? "";

    if (message.role !== "user") continue;

    if (text.includes("[RESTART CONTINUATION]")) resumed = text;
    else if (text.includes(`<asks about="1">${ASK}`)) asked = true;
  }
});
const rp = await launchRealPath();

try {
  const openPage = async () => {
    const { targetId } = await rp.cdp.send("Target.createTarget", { url });
    await rp.cdp.send("Target.activateTarget", { targetId });
    await sleep(500);
  };
  let panel = await rp.attach(await rp.openSidePanel());
  const js = <T,>(code: string) => rp.evaluate(panel, code) as Promise<T>;
  await js(`chrome.storage.local.set(${JSON.stringify({ inproc_model_config: { provider: "custom", modelId: "demo-model", baseUrl: model.baseUrl }, "inproc_cred:custom": { type: "api_key", key: "local-demo-no-secret" } })}).then(() => true)`);
  await until(() => js<boolean>('document.querySelector("#send-btn")?.disabled===false'), 60_000, "侧栏就绪");
  await openPage();
  await rp.click(panel, "#input");
  await rp.typeText(panel, FIRST);
  await rp.pressEnter(panel);
  await until(() => js<boolean>('!!document.querySelector(".msg.assistant .answer-actions") && !document.querySelector("#send-btn.stopping")'), 60_000, "第一个回答");
  await sleep(800);
  await js('(() => { const p = document.querySelector(".msg.assistant p"); getSelection().selectAllChildren(p); p.dispatchEvent(new PointerEvent("pointerup", { bubbles: true })); return true; })()');
  await until(() => js<boolean>('!document.querySelector(".quote-pop").hidden'), 5_000, "出现引用按钮");
  await rp.click(panel, ".quote-pop");
  await sleep(400);
  await rp.typeText(panel, ASK);
  await rp.pressEnter(panel);
  await until(async () => asked, 60_000, "引用送到助手");
  await sleep(1000);

  await rp.restart({ abrupt: true });
  answer.delayMs = 0;
  panel = await rp.attach(await rp.openSidePanel());
  await until(() => js<boolean>('!!document.querySelector("#resume-entry-root:not([hidden]) .resume-action")'), 30_000, "重开后能继续原任务");
  assert.equal(resumed, "", "点继续前不会自己接着做");
  await openPage();
  await rp.click(panel, "#resume-entry-root .resume-action");
  await until(async () => resumed, 60_000, "继续的消息送到助手");
  await writeFile(join(out, "resumed.txt"), resumed);
  assert.ok(resumed.includes(PASSAGE), "点继续后，之前引用的原话仍完整带上");
  assert.ok(resumed.includes(`<asks>${ASK}</asks>`), "原话仍和当时的问题成对");
  await until(() => js<boolean>(`document.querySelector("#messages").innerText.includes(${JSON.stringify(answer.text)})`), 60_000, "接着答完");
  await rp.screenshot(panel, join(out, "resumed.png"));
  console.log("PASS", out);
} finally {
  await rp.close();
  await rp.remove();
  await model.close();
  site.closeAllConnections();
  site.close();
}
