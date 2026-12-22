import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { REPO, launchRealPath, requireHeadless, siteAddress, sleep, until } from "./harness.mts";
import { configureViaSettings } from "./inproc-config.mts";
import { startScriptedModel, type Rule } from "./scripted-model.mts";

requireHeadless();

const artifacts = join(REPO, "out/acceptance/real-path", `${new Date().toISOString().replace(/[:.]/g, "-")}-user-send-divert-fence`);

await mkdir(artifacts, { recursive: true });

let serverSends = 0;
let chatPageLoads = 0;
const sentMessages: string[] = [];

const pageHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Messages / X Fixture</title>
  <style>
    body { font-family: system-ui, sans-serif; margin: 24px; }
    nav { display: flex; gap: 16px; margin-bottom: 20px; }
    #composer { border: 1px solid #888; min-height: 44px; padding: 8px; width: 360px; }
    .row { display: flex; gap: 8px; align-items: center; margin-top: 12px; }
    button { padding: 8px 14px; cursor: pointer; }
  </style>
</head>
<body>
  <nav>
    <a id="home-link" href="/home">Home</a>
    <a id="chat-link" href="/i/chat/nalin">Messages</a>
  </nav>
  <main id="root"></main>
  <script>
    const root = document.getElementById("root");
    let sent = [];
    let sendVersion = 0;

    function mountChat(delayMs) {
      root.innerHTML = "<p>Loading chat...</p>";
      const render = () => {
        root.innerHTML = "";
        const h1 = document.createElement("h1");
        h1.textContent = "Chat with nalin";
        const list = document.createElement("ul");
        list.id = "sent-list";
        for (const item of sent) {
          const li = document.createElement("li");
          li.textContent = item;
          list.appendChild(li);
        }
        const row = document.createElement("div");
        row.className = "row";
        const composer = document.createElement("div");
        composer.id = "composer";
        composer.setAttribute("contenteditable", "true");
        composer.setAttribute("role", "textbox");
        composer.setAttribute("aria-label", "Message");
        const slot = document.createElement("span");
        slot.id = "send-slot";

        function makeSendButton(disabled) {
          const btn = document.createElement("button");
          btn.id = "send-btn";
          btn.type = "button";
          btn.dataset.ver = String(++sendVersion);
          btn.setAttribute("aria-label", "Send");
          btn.textContent = "Send";
          if (disabled) btn.setAttribute("disabled", "");
          btn.addEventListener("click", async () => {
            const text = (composer.innerText || "").trim();
            if (!text) return;
            sent.push(text);
            composer.innerText = "";
            const li = document.createElement("li");
            li.textContent = text;
            list.appendChild(li);
            await fetch("/api/send", { method: "POST", body: text });
          });
          return btn;
        }

        let swapped = false;
        composer.addEventListener("input", () => {
          const hasText = (composer.innerText || "").trim().length > 0;
          if (hasText && !swapped) {
            swapped = true;
            slot.replaceChildren(makeSendButton(false));
          }
        });

        slot.replaceChildren(makeSendButton(false));
        row.append(composer, slot);
        root.append(h1, list, row);
      };
      if (delayMs > 0) setTimeout(render, delayMs);
      else render();
    }

    function mountHome() {
      root.innerHTML = "<h1>Home</h1><p>Welcome Home Feed</p><button id='back-chat' type='button'>Back to Chat</button>";
      document.getElementById("back-chat").addEventListener("click", () => {
        history.pushState({ page: "chat" }, "", "/i/chat/nalin");
        mountChat(0);
      });
    }

    document.getElementById("home-link").addEventListener("click", (e) => {
      e.preventDefault();
      history.pushState({ page: "home" }, "", "/home");
      mountHome();
    });

    document.getElementById("chat-link").addEventListener("click", (e) => {
      e.preventDefault();
      history.pushState({ page: "chat" }, "", "/i/chat/nalin");
      mountChat(0);
    });

    window.__remountComposer = () => {
      const old = document.getElementById("composer");
      if (!old) return false;
      const next = document.createElement("div");
      next.id = "composer";
      next.setAttribute("contenteditable", "true");
      next.setAttribute("role", "textbox");
      next.setAttribute("aria-label", "Message");
      next.innerText = old.innerText;
      old.replaceWith(next);
      return true;
    };

    if (location.pathname === "/home") mountHome();
    else mountChat(location.search.includes("hydrated=0") ? 1200 : 0);
  </script>
</body>
</html>`;

const site = createServer(async (req, res) => {
  if (req.method === "POST" && req.url === "/api/send") {
    let body = "";
    req.setEncoding("utf8");
    for await (const chunk of req) body += chunk;
    serverSends += 1;
    sentMessages.push(body);
    res.writeHead(200, { "content-type": "text/plain" }).end("ok");
    return;
  }

  if ((req.url ?? "").startsWith("/i/chat/nalin")) chatPageLoads += 1;
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(pageHtml);
});

await new Promise<void>(resolve => site.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${siteAddress(site).port}`;
const chatUrl = `${origin}/i/chat/nalin`;
const homeUrl = `${origin}/home`;

const TURN1_ASK = "回复一下说我会尝试英文";
const TURN1_DONE = "看到你已经亲手把消息发出去了，我就不重复填写或覆盖页面了。";
const TURN2_ASK = "再帮我起草一句新的英文回复：Sounds awesome!";
const TURN2_DONE = "新的英文草稿已经改好并写进去了。";

function parseRefFromSnapshot(text: string, role: string, name: string): string | null {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const after = text.match(new RegExp(`${role}\\s+"${escaped}"[^\\n]*\\[ref=(\\d+)\\]`));
  if (after?.[1]) return `@${after[1]}`;
  const before = text.match(new RegExp(`\\[ref=(\\d+)\\][^\\n]*${role}\\s+"${escaped}"`));
  return before?.[1] ? `@${before[1]}` : null;
}

const turn1Rule: Rule = {
  match: TURN1_ASK,
  steps: [
    { tool: { name: "snapshot", args: {} } },
    { tool: { name: "browser_run", args: { code: "return true;" } } },
    { tool: { name: "click", args: { target: "@1" } } },
    { tool: { name: "navigate", args: { url: chatUrl } } },
    { tool: { name: "navigate", args: { url: chatUrl, inPlace: true } } },
    { tool: { name: "snapshot", args: {} } },
    { tool: { name: "fill", args: { target: "#composer", value: "Thanks! I'll give it a try." } } },
    { text: TURN1_DONE },
  ],
};

const turn2Rule: Rule = {
  match: TURN2_ASK,
  steps: [
    { tool: { name: "snapshot", args: {} } },
    { tool: { name: "fill", args: { target: "#composer", value: "Sounds awesome!" } } },
    { tool: { name: "snapshot", args: {} } },
    { tool: { name: "fill", args: { target: "#composer", value: "Sounds awesome! Let's try it." } } },
    { text: TURN2_DONE },
  ],
};

let workSession: string | null = null;
let userSentAndDiverted = false;
let userReturnedToChat = false;
let remountedForTurn2 = false;
let oldSendRef = "@999";
let firstMsgRef = "@998";
const turn1ToolTexts: string[] = [];
const turn2ToolTexts: string[] = [];

const model = await startScriptedModel([turn1Rule, turn2Rule], undefined, async payload => {
  if (!payload.tools?.length) return;
  const messages = payload.messages ?? [];
  let userIdx = -1;
  let userText = "";
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i]!;
    if (m.role !== "user") continue;
    const text = Array.isArray(m.content) ? m.content.map(p => p.text ?? "").join("") : m.content ?? "";
    if (text.includes(TURN1_ASK) || text.includes(TURN2_ASK)) {
      userIdx = i;
      userText = text;
      break;
    }
  }
  if (userIdx < 0) return;

  const toolsAfter = messages.slice(userIdx + 1)
    .filter(m => m.role === "tool")
    .map(m => Array.isArray(m.content) ? m.content.map(p => p.text ?? "").join("") : m.content ?? "");

  if (userText.includes(TURN1_ASK)) {
    turn1ToolTexts.length = 0;
    turn1ToolTexts.push(...toolsAfter);

    if (toolsAfter.length === 1) {
      const snap = toolsAfter[0] ?? "";
      firstMsgRef = parseRefFromSnapshot(snap, "textbox", "Message") ?? "#composer";
      oldSendRef = parseRefFromSnapshot(snap, "button", "Send") ?? "#send-btn";
      assert.ok(firstMsgRef.startsWith("@") && oldSendRef.startsWith("@"), `expected @refs from snapshot, got msg=${firstMsgRef} send=${oldSendRef} snap=${snap.slice(0, 400)}`);
      turn1Rule.steps[1] = {
        tool: {
          name: "browser_run",
          args: {
            code: `await browser.fill({ target: ${JSON.stringify(firstMsgRef)}, value: "Thanks! I'll give it a try." }); await browser.click({ target: ${JSON.stringify(oldSendRef)} });`,
          },
        },
      };
      turn1Rule.steps[2] = { tool: { name: "click", args: { target: oldSendRef } } };
    }

    if (toolsAfter.length === 2 && !userSentAndDiverted && workSession) {
      userSentAndDiverted = true;
      await sleep(300);
      await rp.click(workSession, "#send-btn");
      await until(async () => serverSends >= 1 || undefined, 10_000, "user manual send reached server", 50);
      await sleep(300);
      await rp.click(workSession, "#home-link");
      await until(async () => (await rp.evaluate(workSession!, "location.pathname")) === "/home" || undefined, 10_000, "user navigated to /home", 50);
      await sleep(250);
    }

    if (toolsAfter.length === 5 && !userReturnedToChat && workSession) {
      userReturnedToChat = true;
      await rp.click(workSession, "#back-chat");
      await until(async () => (await rp.evaluate(workSession!, "location.pathname")) === "/i/chat/nalin" || undefined, 10_000, "user returned to /i/chat/nalin", 50);
      await sleep(200);
    }

    if (toolsAfter.length === 6) {
      const snap = toolsAfter[5] ?? "";
      const freshMsgRef = parseRefFromSnapshot(snap, "textbox", "Message") ?? "#composer";
      turn1Rule.steps[6] = { tool: { name: "fill", args: { target: freshMsgRef, value: "Thanks! I'll give it a try." } } };
    }
  } else if (userText.includes(TURN2_ASK)) {
    turn2ToolTexts.length = 0;
    turn2ToolTexts.push(...toolsAfter);

    if (toolsAfter.length === 1) {
      const snap = toolsAfter[0] ?? "";
      const msgRef1 = parseRefFromSnapshot(snap, "textbox", "Message") ?? "#composer";
      turn2Rule.steps[1] = { tool: { name: "fill", args: { target: msgRef1, value: "Sounds awesome!" } } };
    }

    if (toolsAfter.length === 2 && !remountedForTurn2 && workSession) {
      remountedForTurn2 = await rp.evaluate(workSession, "window.__remountComposer()") as boolean;
      await sleep(150);
    }

    if (toolsAfter.length === 3) {
      const snap = toolsAfter[2] ?? "";
      const msgRef2 = parseRefFromSnapshot(snap, "textbox", "Message") ?? "#composer";
      turn2Rule.steps[3] = { tool: { name: "fill", args: { target: msgRef2, value: "Sounds awesome! Let's try it." } } };
    }
  }
});

const rp = await launchRealPath();
const evidence: Record<string, unknown> = {};
let error: string | null = null;

try {
  const blank = await until(async () => (await rp.targets()).find(t => t.type === "page" && t.url === "about:blank"), 10_000, "fixture tab");
  const work = await rp.attach(blank.targetId);
  workSession = work;
  await rp.cdp.send("Page.enable", {}, work);
  await rp.cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true }, work);
  await rp.cdp.send("Page.navigate", { url: chatUrl }, work);
  await until(async () => await rp.evaluate(work, '!!document.querySelector("#composer")') || undefined, 10_000, "chat fixture ready", 50);

  const panel = await rp.attach(await rp.openSidePanel());
  await rp.cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true }, panel);
  const configured = await configureViaSettings(
    rp,
    panel,
    { providerId: "custom", modelId: "demo-model", credential: { type: "api_key", key: "local-demo-no-secret" } },
    { baseUrl: model.baseUrl },
  );
  await rp.cdp.send("Target.closeTarget", { targetId: configured.settingsTargetId });
  await until(async () => await rp.evaluate(panel, 'document.querySelector("#send-btn")?.disabled===false') || undefined, 60_000, "sidebar ready");

  const settled = () => until(
    async () => await rp.evaluate(panel, 'document.querySelector("#send-btn")?.disabled===false && !document.querySelector("#status-pill")?.classList.contains("running")') || undefined,
    60_000,
    "turn settled",
    100,
  );

  const loadsBeforeTurn1 = chatPageLoads;
  await rp.click(panel, "#input");
  await rp.typeText(panel, TURN1_ASK);
  await rp.pressEnter(panel);
  await until(async () => await rp.evaluate(panel, `document.querySelector("#messages")?.textContent.includes(${JSON.stringify(TURN1_DONE)})`) || undefined, 90_000, "turn 1 finished", 100);
  await settled();
  await sleep(300);

  const composerAfterTurn1 = String(await rp.evaluate(work, 'document.querySelector("#composer")?.innerText ?? ""')).trim();
  const chatLoadsAfterTurn1 = chatPageLoads - loadsBeforeTurn1;
  await rp.screenshot(panel, join(artifacts, "turn1-sidebar.png"));
  await rp.screenshot(work, join(artifacts, "turn1-page.png"));

  assert.equal(serverSends, 1, "only user manual send reached server");
  assert.deepEqual(sentMessages, ["Thanks! I'll give it a try."]);
  assert.equal(chatLoadsAfterTurn1, 0, "diverted active tab must never be reloaded by navigate");
  assert.equal(composerAfterTurn1, "", "same-turn CAS must block refilling old draft after user send");

  const step1BrowserRun = turn1ToolTexts[1] ?? "";
  assert.doesNotMatch(step1BrowserRun, /量不到位置，结果未知|结果未知/, `detached Send click preflight must NOT claim unknown result: ${step1BrowserRun}`);

  const step2StaleClick = turn1ToolTexts[2] ?? "";
  assert.match(step2StaleClick, /Live user activity observed on tab/, `stale tool result must carry live user activity tail: ${step2StaleClick}`);
  assert.match(step2StaleClick, /<page-content untrusted tab=/, `untrusted page labels must be wrapped: ${step2StaleClick}`);
  assert.match(step2StaleClick, /\/home/, `live user activity must mention user navigation to /home: ${step2StaleClick}`);

  const step3Nav = turn1ToolTexts[3] ?? "";
  const step4NavInPlace = turn1ToolTexts[4] ?? "";
  assert.match(step3Nav, /未原地覆盖|tabs\(\{ action: "open", url \}\)/, `normal navigate on diverted active tab must be refused: ${step3Nav}`);
  assert.match(step4NavInPlace, /未原地覆盖|tabs\(\{ action: "open", url \}\)/, `inPlace navigate on diverted active tab must STILL be refused: ${step4NavInPlace}`);

  const step6CasFill = turn1ToolTexts[6] ?? "";
  assert.match(step6CasFill, /禁止重填旧草稿|手动提交并清空|手动清空|手动修改/, `same-turn refill after snapshot must be refused by field CAS: ${step6CasFill}`);

  await rp.click(panel, "#input");
  await rp.typeText(panel, TURN2_ASK);
  await rp.pressEnter(panel);
  await until(async () => await rp.evaluate(panel, `document.querySelector("#messages")?.textContent.includes(${JSON.stringify(TURN2_DONE)})`) || undefined, 90_000, "turn 2 finished", 100);
  await settled();
  await sleep(300);

  const composerAfterTurn2 = String(await rp.evaluate(work, 'document.querySelector("#composer")?.innerText ?? ""')).trim();
  const turn2EvidenceLines = await rp.evaluate(panel, `(() => {
    const blocks = [...document.querySelectorAll("#messages .fill-evidence")];
    const last = blocks.at(-1);
    return last ? [...last.querySelectorAll(".fill-evidence-line")].map(el => el.textContent.trim()) : [];
  })()`) as string[];

  await rp.screenshot(panel, join(artifacts, "turn2-sidebar.png"));
  await rp.screenshot(work, join(artifacts, "turn2-page.png"));

  assert.equal(remountedForTurn2, true, "composer remounted with new AX ref between Turn 2 fills");
  assert.equal(composerAfterTurn2, "Sounds awesome! Let's try it.", "Turn 2 unlocked field CAS and accepted fresh draft");
  assert.equal(turn2EvidenceLines.length, 1, `changing AX refs for same logical slot must deduplicate to 1 sidebar row, got: ${JSON.stringify(turn2EvidenceLines)}`);
  assert.match(turn2EvidenceLines[0] ?? "", /Message现在是：.*Sounds awesome! Let's try it\./);

  evidence.turn1 = {
    firstMsgRef,
    oldSendRef,
    serverSends,
    chatLoadsAfterTurn1,
    composerAfterTurn1,
    browserRun: step1BrowserRun.slice(0, 220),
    staleClick: step2StaleClick.slice(0, 320),
    navRefused: step3Nav.slice(0, 220),
    navInPlaceRefused: step4NavInPlace.slice(0, 220),
    casFillRefused: step6CasFill.slice(0, 220),
  };
  evidence.turn2 = {
    remountedForTurn2,
    composerAfterTurn2,
    turn2EvidenceLines,
  };
  evidence.homeUrl = homeUrl;
} catch (caught) {
  error = caught instanceof Error ? caught.stack ?? caught.message : String(caught);
} finally {
  await writeFile(join(artifacts, "result.json"), JSON.stringify({ status: error ? "FAIL" : "PASS", evidence, turn1ToolTexts, turn2ToolTexts, error }, null, 2));
  await rp.close();
  await rp.remove();
  await model.close();
  site.closeAllConnections();
  site.close();
}

console.log(JSON.stringify({ status: error ? "FAIL" : "PASS", artifacts, evidence, error: error?.split("\n")[0] ?? null }, null, 2));

if (error) process.exitCode = 1;
