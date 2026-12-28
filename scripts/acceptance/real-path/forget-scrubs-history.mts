import { idbOpen, newConversation, openLatestReferences, putDoc } from "../fixtures/memory-profile.mts";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { REPO, launchRealPath, requireHeadless, siteAddress, sleep, until, type Json, type JsonRecord } from "./harness.mts";
import { configureViaSettings } from "./inproc-config.mts";
import { startScriptedModel } from "./scripted-model.mts";

requireHeadless();

const SITE = "shop-a.test";

const ADDRESS = "test-forget@example.invalid";

const EMAIL = `邮箱：${ADDRESS}`;

const LANG = "回复用中文";

const ASK = "帮我看看这页，注册要填哪个邮箱";

const artifacts = join(REPO, "out/acceptance/forget-scrubs-history");

await rm(artifacts, { recursive: true, force: true });

await mkdir(artifacts, { recursive: true });

const siteServer = createServer((req: IncomingMessage, res: ServerResponse) => {
  const host = String(req.headers.host ?? "").split(":")[0]!;
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${host}</title></head><body><h1>${host}</h1><p>这里是 ${host} 的一个普通商品页。</p></body></html>`);
});

await new Promise<void>((done) => siteServer.listen(0, "127.0.0.1", done));

type ChatMessage = { role: string; content?: string | Array<{ text?: string }> | null };

function isMessage(m: unknown): m is ChatMessage {
  if (!m || typeof m !== "object" || !("role" in m) || typeof m.role !== "string") return false;
  return !("content" in m) || m.content == null || typeof m.content === "string" || (Array.isArray(m.content)
    && m.content.every(item => item && typeof item === "object" && (item.text === undefined || typeof item.text === "string")));
}

const textOf = (c: ChatMessage["content"]) => Array.isArray(c) ? c.map((p) => p.text ?? "").join("") : c ?? "";

const DECISION_MARKER = "You interpret the CURRENT direct user message";

const NONE = { action: "none", text: "", evidence: "", scope: { kind: "all" }, targets: [], taskRequested: false, about: { longTerm: false, date: null, onlyThisTask: false, explicitRequest: false } };

const REPLY = "好的，这页是一个普通商品页。";
const upstream = await startScriptedModel([{ match: ASK, steps: [{ text: REPLY }] }, { match: "DECISION::none", steps: [{ text: JSON.stringify(NONE) }] }]);

const mainRequests: string[] = [];

const proxy = createServer(async (req, res) => {
  let body = "";

  req.setEncoding("utf8"); for await (const c of req) body += c;

  if (req.method === "POST" && (req.url ?? "").endsWith("/chat/completions")) {
    const payload: unknown = JSON.parse(body);
    if (!payload || typeof payload !== "object" || !("messages" in payload) || !Array.isArray(payload.messages) ||
      !payload.messages.every(isMessage) || ("tools" in payload && !Array.isArray(payload.tools))) {
      res.writeHead(400).end("聊天请求格式不符");
      return;
    }
    const sent = (payload.messages ?? []).filter((m) => m.role !== "assistant").map((m) => textOf(m.content)).join("\n");

    if ("tools" in payload && Array.isArray(payload.tools) && payload.tools.length) mainRequests.push(sent);

    if (sent.includes(DECISION_MARKER)) body = JSON.stringify({ ...payload, messages: [{ role: "user", content: "DECISION::none" }] });
  }

  const reply = await fetch(new URL(upstream.baseUrl).origin + (req.url ?? "/"), { method: req.method, headers: { "content-type": "application/json" }, body: req.method === "GET" || req.method === "HEAD" ? undefined : body });
  res.writeHead(reply.status, { "content-type": reply.headers.get("content-type") ?? "application/json" });

  for await (const chunk of reply.body ?? []) res.write(chunk);
  res.end();
});

await new Promise<void>((done) => proxy.listen(0, "127.0.0.1", done));

const rp = await launchRealPath({ chromeArgs: [`--host-resolver-rules=MAP ${SITE} 127.0.0.1:${siteAddress(siteServer).port}`, "--no-proxy-server"] });

const checks: Array<{ rule: string; item: string; pass: boolean; detail: Json }> = [];

const check = (rule: string, item: string, pass: boolean, detail: Json = null) => {
  checks.push({ rule, item, pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"} [${rule}] ${item} ${JSON.stringify(detail).slice(0, 300)}`);
};

let panel = "";

let work = "";

let ext = "";

let fatal: string | null = null;

const PANEL = `(() => {
  const q = (s) => document.querySelector(s);
  return {
    connected: q("#status-dot")?.classList.contains("on") ?? false,
    ready: q("#send-btn")?.disabled === false,
    busy: !!(q("#status-pill")?.classList.contains("running") || q("#send-btn")?.classList.contains("stopping") || q(".msg.assistant.streaming, .msg.assistant[data-revealing]")),
    userMessages: document.querySelectorAll("#messages .msg.user").length,
    replies: [...document.querySelectorAll("#messages .msg.assistant")].filter(m => m.querySelector(".answer-actions") && m.textContent.includes(${JSON.stringify(REPLY)})).length,
  };
})()`;

type PanelState = { connected: boolean; ready: boolean; busy: boolean; userMessages: number; replies: number };

const read = async () => (await rp.evaluate(panel, PANEL)) as PanelState;

const shot = async (name: string) => {
  await rp.cdp.send("Emulation.setDeviceMetricsOverride", { width: 0, height: 0, deviceScaleFactor: 2, mobile: false }, panel);
  await sleep(300);
  await rp.screenshot(panel, join(artifacts, `${name}.png`));
};

async function storedIds(): Promise<string[]> {
  const text = await rp.evaluate(ext, `(async () => { const db = await (${idbOpen})(); const v = await new Promise((res, rej) => { const r = db.transaction("kv").objectStore("kv").get("memories"); r.onsuccess = () => res(r.result ?? null); r.onerror = () => rej(r.error); }); db.close(); return v; })()`);

  if (text === null) return [];
  const doc: unknown = JSON.parse(String(text));
  if (!doc || typeof doc !== "object" || !("entries" in doc) || !Array.isArray(doc.entries)) throw new Error("记忆存储格式不符");
  return doc.entries.map(item => {
    if (!item || typeof item.id !== "string") throw new Error("记忆条目缺少编号");
    return item.id;
  });
}

const NOW = Date.now();

const memory = (id: string, text: string): JsonRecord => ({ id, factId: id, version: 1, text, scope: { kind: "all" }, sourceConversationId: "seed", createdAt: NOW - 60_000, updatedAt: NOW - 60_000, kind: "profile", status: "active", sourceQuote: text, useCount: 0, formatVersion: 3 });

async function currentConversation(): Promise<string> {
  await rp.click(panel, "#conversation-switcher");
  await sleep(300);
  const id = String(await rp.evaluate(panel, `[...document.querySelectorAll("#conversation-menu button")].find((b) => b.getAttribute("aria-checked") === "true")?.dataset.conversationId ?? ""`));
  await rp.click(panel, "#conversation-switcher");
  await sleep(300);

  if (!id) throw new Error("会话菜单里找不到当前会话");

  return id;
}

async function switchTo(id: string) {
  await rp.click(panel, "#conversation-switcher");
  await sleep(300);
  await rp.click(panel, `[data-conversation-id="${id}"]`);
  await until(async () => {
    const s = await read();
    return s.userMessages === 1 && s.replies === 1 && s.ready && !s.busy;
  }, 15_000, "切回只有第一轮记录的旧会话");
}

async function turn(): Promise<string> {
  const mark = mainRequests.length;
  const before = await read();
  await rp.focusForTyping(panel, "#input");
  await rp.typeText(panel, ASK);
  await rp.pressEnter(panel);
  await until(async () => (await read()).userMessages > before.userMessages || undefined, 10_000, "消息发出");
  await until(async () => {
    const s = await read();
    return mainRequests.length > mark && s.ready && !s.busy && s.replies > before.replies;
  }, 120_000, "本轮主模型已收到请求，回答已完整显示");

  return mainRequests[mark] ?? "";
}

async function clickLine(label: string) {
  await openLatestReferences(rp, panel);

  const found = await rp.evaluate(panel, `(() => { const lines = [...document.querySelectorAll(".memory-used-line")];
    const li = lines.map((l) => [...l.querySelectorAll(".memory-used-item")].find((x) => x.dataset.usedId === "seed-email" && [...x.querySelectorAll("button")].some((b) => b.textContent === ${JSON.stringify(label)}))).filter(Boolean).at(-1);
    const b = li && [...li.querySelectorAll("button")].find((x) => x.textContent === ${JSON.stringify(label)});
    if (!b) return false; b.setAttribute("data-acceptance-click", "1"); b.scrollIntoView({ block: "center" }); return true; })()`);

  if (!found) throw new Error(`找不到邮箱那条的「${label}」`);
  await rp.click(panel, "[data-acceptance-click]");
  await rp.evaluate(panel, `document.querySelector("[data-acceptance-click]")?.removeAttribute("data-acceptance-click"); true`);
  await until(async () => (await storedIds()).includes("seed-email") === (label === "撤销"), 10_000, `${label}后记忆已写入`);
}

const has = (sent: string) => ({ chars: sent.length, email: sent.split(ADDRESS).length - 1, lang: sent.includes(LANG) });

try {
  const blank = await until(async () => (await rp.targets()).find((t) => t.type === "page" && t.url === "about:blank"), 10_000, "初始标签页");
  work = await rp.attach(blank.targetId);
  ext = await rp.attach((await rp.cdp.send("Target.createTarget", { url: `chrome-extension://${rp.extensionId}/voice-permission.html` })).targetId);
  await until(async () => (await rp.evaluate(ext, `document.readyState === "complete"`)) || undefined, 10_000, "扩展页");
  await rp.cdp.send("Page.navigate", { url: `http://${SITE}/` }, work);
  await until(async () => (await rp.evaluate(work, `location.hostname === ${JSON.stringify(SITE)} && document.readyState === "complete"`).catch(() => false)) || undefined, 15_000, `打开 ${SITE}`);
  await rp.cdp.send("Target.activateTarget", { targetId: blank.targetId });
  panel = await rp.attach(await rp.openSidePanel());
  await rp.cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true }, panel);
  const run = await configureViaSettings(rp, panel, { providerId: "custom", modelId: "demo-model", credential: { type: "api_key", key: "local-demo-no-secret" } }, { baseUrl: `http://127.0.0.1:${siteAddress(proxy).port}/v1` });
  await rp.cdp.send("Target.closeTarget", { targetId: run.settingsTargetId });
  await until(async () => { const s = await read(); return s.connected && s.ready ? s : undefined; }, 90_000, "侧栏就绪", 500);

  await putDoc(rp, ext, "memories", JSON.stringify({ format: 3, rev: 1, entries: [memory("seed-email", EMAIL), memory("seed-lang", LANG)] }) + "\n");
  await putDoc(rp, ext, "tasks", JSON.stringify({ format: 1, tasks: [] }) + "\n");

  await newConversation(rp, panel);
  const a1 = has(await turn());
  const convA = await currentConversation();
  await newConversation(rp, panel);
  const b1 = has(await turn());
  check("F1", "忘掉前：两个会话的请求里都带着这条邮箱", a1.email >= 1 && b1.email >= 1, { a1, b1 });

  await clickLine("忘记");
  await shot("1-forgotten");
  const inStore = (await storedIds()).includes("seed-email");
  const b2 = has(await turn());
  check("F2", "同一会话忘掉后：整份请求里没有这条邮箱，另一条记忆照常带", !inStore && b2.chars > 0 && b2.email === 0 && b2.lang, { inStore, b2 });

  await clickLine("撤销");
  const b3 = has(await turn());
  check("F4", "撤销忘掉后：下一轮请求里又有这条邮箱", b3.email >= 2, { b3 });

  await clickLine("忘记");
  await switchTo(convA);
  const a2 = has(await turn());
  check("F3", "另一个旧会话：整份请求里没有这条邮箱，另一条记忆照常带", a2.chars > 0 && a2.email === 0 && a2.lang, { convA, a2 });
  await shot("2-other-conversation");
} catch (error) {
  fatal = error instanceof Error ? error.stack ?? error.message : String(error);
  console.error(fatal);
  await shot("fatal").catch(() => undefined);
} finally {
  await rp.close().catch(() => undefined);
  await rp.remove().catch(() => undefined);
  proxy.closeAllConnections();
  proxy.close();
  await upstream.close().catch(() => undefined);
  siteServer.closeAllConnections();
  siteServer.close();
}

const ok = !fatal && checks.length > 0 && checks.every((c) => c.pass);

await writeFile(join(artifacts, "result.json"), JSON.stringify({ case: "forget-scrubs-history", finishedAt: new Date().toISOString(), ok, passed: checks.filter((c) => c.pass).length, total: checks.length, checks, fatal, mainRequests: mainRequests.length }, null, 2));

console.log(`${ok ? "PASS" : "FAIL"} forget-scrubs-history ${checks.filter((c) => c.pass).length}/${checks.length} → ${join(artifacts, "result.json")}`);

process.exit(ok ? 0 : 1);
