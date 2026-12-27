import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { REPO, openBlankConversation, launchRealPath, requireHeadless, siteAddress, sleep, until, watchInproc, type JsonRecord } from "./harness.mts";
import { DEFAULT_TEST_MODEL, configureViaSettings, loadModelPlan, modelStorageItems } from "./inproc-config.mts";

requireHeadless();

const started = Date.now();

const modelArg = process.argv.find((arg) => arg.startsWith("--model="))?.slice("--model=".length) ?? DEFAULT_TEST_MODEL;

const plan = await loadModelPlan(modelArg);

const nonce = randomBytes(4).toString("hex");

const email = `smoke-${nonce}@example.com`;

const fillValue = `smoke-${nonce}`;

const artifacts = join(REPO, "out/acceptance/real-path", `${new Date().toISOString().replace(/[:.]/g, "-")}-smoke`);

await mkdir(artifacts, { recursive: true });

const received: string[] = [];

const site = createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://x");

  if (url.pathname === "/submit") {
    received.push(url.searchParams.get("v") ?? "");

    return void res.writeHead(200, { "content-type": "text/plain" }).end("ok");
  }

  res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end('<!doctype html><meta charset="utf-8"><title>冒烟表单</title><h1>冒烟表单</h1><label>代号 <input id="code" name="code" aria-label="代号"></label> <button id="go" onclick="fetch(\'/submit?v=\'+encodeURIComponent(document.getElementById(\'code\').value)).then(()=>{document.title=\'已提交\'})">提交</button>');
});

await new Promise<void>((done) => site.listen(0, "127.0.0.1", done));

const rp = await launchRealPath();

let error: string | null = null;

let panel = "";

let inproc: Awaited<ReturnType<typeof watchInproc>> | undefined;

const evidence: JsonRecord = { model: modelArg, email, fillValue };

type PanelState = { ready: boolean; busy: boolean; users: string[]; answers: string[] };

const state = () => rp.evaluate(panel, `({
  ready: document.querySelector("#send-btn")?.disabled === false,
  busy: !!(document.querySelector("#send-btn")?.classList.contains("stopping") || document.querySelector("#status-pill")?.classList.contains("running") || document.querySelector(".msg.assistant.streaming,.msg.assistant[data-revealing]")),
  users: [...document.querySelectorAll("#messages .msg.user")].map((e) => e.innerText),
  answers: [...document.querySelectorAll("#messages .msg.assistant")].map((e) => e.innerText),
})`) as Promise<PanelState>;

const openPanel = async () => {
  panel = await rp.attach(await rp.openSidePanel());
  await rp.cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true }, panel);
  await until(async () => (await state()).ready || undefined, 60_000, "侧栏就绪");
};

const ask = async (text: string) => {
  const before = (await state()).answers.length;
  await rp.click(panel, "#input");
  await rp.typeText(panel, text);
  await rp.pressEnter(panel);
  await until(async () => (await state()).users.some((u) => u.includes(text.slice(0, 8))) || undefined, 30_000, `「${text.slice(0, 10)}」进入对话`);

  const s = await until(async () => {
    const now = await state();

    return !now.busy && now.answers.length > before ? now : undefined;
  }, 120_000, `真实模型回答「${text.slice(0, 10)}」`, 500);

  await sleep(500);

  return s.answers.slice(before).join("\n");
};

const storedMemories = async (): Promise<string[]> => {
  const target = (await rp.cdp.send("Target.createTarget", { url: `chrome-extension://${rp.extensionId}/voice-permission.html` })).targetId as string;

  try {
    const ext = await rp.attach(target);
    await until(async () => (await rp.evaluate(ext, `location.protocol === "chrome-extension:" && document.readyState === "complete"`)) || undefined, 10_000, "扩展页");

    const raw = await rp.evaluate(ext, `(async () => {
      if (!(await indexedDB.databases()).some((d) => d.name === "sideagent-memory")) return "";
      const db = await new Promise((res, rej) => { const r = indexedDB.open("sideagent-memory"); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
      if (!db.objectStoreNames.contains("kv")) { db.close(); return ""; }
      const v = await new Promise((res, rej) => { const r = db.transaction("kv").objectStore("kv").get("memories"); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
      db.close();
      return typeof v === "string" ? v : "";
    })()`) as string;

    return raw ? (JSON.parse(raw) as { entries?: Array<{ text: string; status?: string }> }).entries?.filter((e) => e.status === "active").map((e) => e.text) ?? [] : [];
  } finally {
    await rp.cdp.send("Target.closeTarget", { targetId: target }).catch(() => undefined);
  }
};

const selectedConversation = () => rp.evaluate(panel, `chrome.storage.local.get("selectedConversationId").then((v) => v.selectedConversationId ?? "default")`) as Promise<string>;

try {
  await openPanel();

  if (plan.credential.type === "api_key") evidence.step1 = (await configureViaSettings(rp, panel, plan)).saveStatus;
  else {
    await rp.evaluate(panel, `chrome.storage.local.set(${JSON.stringify(modelStorageItems(plan))}).then(() => true)`);
    evidence.step1 = "storage (oauth plan)";
  }

  inproc = await watchInproc(rp, rp.extensionId);
  await until(async () => (await state()).ready || undefined, 60_000, "配好模型后侧栏可发送");
  const settled = `document.querySelector("#conversation-new")?.getAttribute("aria-busy") === "false" && document.querySelector("#send-btn")?.disabled === false`;
  await sleep(3000);
  await until(async () => (await rp.evaluate(panel, settled)) || undefined, 60_000, "默认会话建好");

  const intro = await ask("用一句话介绍你自己");
  evidence.step2 = intro;
  assert.ok(intro.trim().length > 0, "step 2: 助手给出了非空回答");

  const work = await rp.cdp.send("Target.createTarget", { url: `http://127.0.0.1:${siteAddress(site).port}/` });
  await rp.cdp.send("Target.activateTarget", { targetId: work.targetId });
  await sleep(800);
  const agreed = until(async () => {
    const card = await rp.evaluate(panel, `(() => { const c = document.querySelector('.send-confirm[data-state="open"]'); return c?.querySelector(".send-confirm-yes[data-armed]") ? c.innerText : ""; })()`) as string;
    if (!card) return undefined;
    await rp.click(panel, '.send-confirm[data-state="open"] .send-confirm-yes');

    return card;
  }, 90_000, "提交前出确认卡");
  evidence.step3Answer = await ask(`请在当前网页的「代号」输入框里填入 ${fillValue}，然后点「提交」按钮。`);
  evidence.step3Card = await agreed;
  assert.ok(evidence.step3Card.includes(fillValue), `step 3: 确认卡写明要提交的内容，实际 ${evidence.step3Card}`);
  await until(async () => received.length > 0 || undefined, 30_000, "页面服务器收到提交");
  evidence.step3Received = received;
  assert.ok(received.includes(fillValue), `step 3: 服务器收到提交的值 ${fillValue}，实际 ${JSON.stringify(received)}`);
  await rp.cdp.send("Target.closeTarget", { targetId: work.targetId }).catch(() => undefined);

  const firstConversation = await selectedConversation();
  evidence.firstConversation = firstConversation;
  evidence.step4Answer = await ask(`记住我的邮箱是 ${email}`);
  await until(async () => (await storedMemories()).some((t) => t.includes(email)) || undefined, 60_000, "记忆库里出现邮箱");
  await rp.click(panel, "#memory-open");
  await until(async () => (await rp.evaluate(panel, `document.querySelector("#memory-body")?.innerText.includes(${JSON.stringify(email)})`)) || undefined, 20_000, "记忆抽屉列出邮箱");
  await rp.screenshot(panel, join(artifacts, "step4-memory.png"));
  await rp.click(panel, "#memory-close");
  evidence.step4Memories = await storedMemories();

  await openBlankConversation(rp, panel);
  const recalled = await ask("我的邮箱是什么？");
  await until(async () => ((await selectedConversation()) !== firstConversation && (await rp.evaluate(panel, `document.querySelector("#conversation-new")?.getAttribute("aria-busy") === "false"`))) || undefined, 30_000, "新会话建好");
  evidence.step5Answer = recalled;
  assert.ok(recalled.includes(email), `step 5: 新会话的回答含 ${email}`);

  await rp.restart();
  await openPanel();
  await rp.click(panel, "#conversation-switcher");
  await until(async () => (await rp.evaluate(panel, `!!document.querySelector('#conversation-menu [data-conversation-id=${JSON.stringify(firstConversation)}]')`)) || undefined, 15_000, "会话列表里有旧会话");
  await rp.click(panel, `[data-conversation-id="${firstConversation}"]`);

  const reopened = await until(async () => {
    const s = await state();

    return s.users.some((u) => u.includes(email)) && s.answers.length > 0 ? s : undefined;
  }, 20_000, "旧会话的消息恢复");

  evidence.step6 = { users: reopened.users, answers: reopened.answers.length };
  await rp.screenshot(panel, join(artifacts, "step6-reopened.png"));
} catch (caught) {
  error = caught instanceof Error ? caught.stack ?? caught.message : String(caught);

  if (panel) {
    await rp.screenshot(panel, join(artifacts, "failure.png")).catch(() => undefined);
    evidence.inprocLog = inproc?.logs().slice(-4000);
    evidence.inprocRequests = inproc?.requestsBetween(0).map((r) => `${r.method} ${r.url.split("?")[0]} ${r.status} ${r.failed ?? ""}`);
    evidence.failureText = await rp.evaluate(panel, `document.body.innerText.slice(0, 3000)`).catch(() => null);
    evidence.failureMessages = await rp.evaluate(panel, `[...document.querySelectorAll("#messages > *")].map((e) => e.className + ": " + e.innerText.slice(0, 300))`).catch(() => null);
  }
} finally {
  const wallSeconds = Math.round((Date.now() - started) / 1000);
  await writeFile(join(artifacts, "result.json"), JSON.stringify({ status: error ? "FAIL" : "PASS", wallSeconds, evidence, error }, null, 2));
  await rp.close().catch(() => undefined);
  await rp.remove().catch(() => undefined);
  await new Promise<void>((done) => { site.closeAllConnections(); site.close(() => done()); });
  console.log(JSON.stringify({ status: error ? "FAIL" : "PASS", wallSeconds, artifacts, error: error?.split("\n")[0] ?? null }));
}

if (error) process.exitCode = 1;
