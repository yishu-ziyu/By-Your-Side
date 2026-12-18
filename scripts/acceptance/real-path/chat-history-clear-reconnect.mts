import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { REPO, launchRealPath, requireHeadless, sleep, until, type JsonRecord } from "./harness.mts";
import { configureViaSettings } from "./inproc-config.mts";
import { startScriptedModel } from "./scripted-model.mts";

requireHeadless();

const out = join(REPO, "out/acceptance/real-path", `${new Date().toISOString().replace(/[:.]/g, "-")}-chat-history-clear-reconnect`);
await mkdir(out, { recursive: true });

const model = await startScriptedModel([
  { match: "第一条测试消息", steps: [{ text: "第一条回复内容" }] },
]);

const rp = await launchRealPath();
let panel = "";
let settings = "";
let failure: string | null = null;
const evidence: JsonRecord = {};

// 会话列表以菜单里的按钮为准；读之前先点开切换器。
const listIds = (session: string) => rp.evaluate(session, `[...document.querySelectorAll('#conversation-menu [data-conversation-id]')].map(el => el.dataset.conversationId)`) as Promise<string[]>;
const openMenu = async (session: string) => {
  const hidden = await rp.evaluate(session, `document.querySelector('#conversation-menu')?.hidden !== false`);
  if (hidden) await rp.click(session, "#conversation-switcher");
  await until(async () => await rp.evaluate(session, `!document.querySelector('#conversation-menu')?.hidden`) || undefined, 5000, "会话菜单展开");
};
const selectedId = (session: string) => rp.evaluate(session, 'chrome.storage.local.get("selectedConversationId").then(v => v.selectedConversationId ?? "default")') as Promise<string>;

async function sendTurn(session: string, prompt: string, replyMarker: string): Promise<void> {
  await rp.focusForTyping(session, "#input");
  await rp.typeText(session, prompt);
  await rp.pressEnter(session);
  await until(async () => {
    const busy = await rp.evaluate(session, `document.querySelector('#send-btn')?.classList.contains('stopping')`);
    const text = await rp.evaluate(session, `document.querySelector('#messages')?.innerText ?? ''`);
    return !busy && text.includes(replyMarker) ? true : undefined;
  }, 30000, replyMarker);
  await sleep(300);
}

try {
  const panelTargetId = await rp.openSidePanel();
  panel = await rp.attach(panelTargetId);
  await until(async () => await rp.evaluate(panel, `document.readyState === "complete" && document.querySelector('#conversation-new')?.disabled === false && document.querySelector('#send-btn')?.disabled === false`) || undefined, 60000, "侧栏就绪");

  await configureViaSettings(
    rp,
    panel,
    { providerId: "custom", modelId: "demo-model", credential: { type: "api_key", key: "test-key" } },
    { asCustom: true, baseUrl: model.baseUrl },
  );

  await sendTurn(panel, "第一条测试消息", "第一条回复内容");
  for (let i = 0; i < 2; i++) {
    const before = await selectedId(panel);
    await rp.click(panel, "#conversation-new");
    await until(async () => (await selectedId(panel)) !== before || undefined, 10000, "新建会话");
  }

  await openMenu(panel);
  const beforeIds = await listIds(panel);
  assert.ok(beforeIds.some(id => id !== "default"), "清空前应有非 default 会话");
  evidence.beforeIds = beforeIds;
  await rp.screenshot(panel, join(out, "01-before-clear.png"));

  const settingsTarget = await rp.cdp.send("Target.createTarget", { url: `chrome-extension://${rp.extensionId}/settings.html#data` });
  settings = await rp.attach(settingsTarget.targetId);
  await until(async () => await rp.evaluate(settings, `document.querySelector('#chat-history-clear')?.checkVisibility()`) || undefined, 15000, "设置页清空按钮可见");

  // 给侧栏的 connect 包一层：__holdOffline 为 true 时抛错，侧栏走重连但连不上。
  // 然后关掉 service worker 触发断线，侧栏便确定性地保持离线，直到清空完成。
  await rp.evaluate(panel, `(() => {
    const realConnect = chrome.runtime.connect.bind(chrome.runtime);
    window.__holdOffline = false;
    window.__offlineAttempts = 0;
    chrome.runtime.connect = (...args) => {
      if (window.__holdOffline) { window.__offlineAttempts += 1; throw new Error('acceptance: held offline'); }
      return realConnect(...args);
    };
    window.__holdOffline = true;
    return true;
  })()`);
  const sw = await rp.serviceWorker();
  assert.ok(sw, "应能找到 service worker");
  await rp.cdp.send("Target.closeTarget", { targetId: sw!.targetId });
  await until(async () => await rp.evaluate(panel, `window.__offlineAttempts > 0`) || undefined, 15000, "侧栏已断线并被-held-住");

  await rp.click(settings, "#chat-history-clear");
  await until(async () => await rp.evaluate(settings, `document.querySelector('.confirm-dialog')?.open === true`) || undefined, 5000, "清空前弹窗确认");
  await rp.click(settings, ".confirm-dialog .btn-danger");
  await until(async () => await rp.evaluate(settings, `(document.querySelector('#chat-history-status')?.textContent ?? '').includes('已清空')`) || undefined, 15000, "设置页提示已清空");

  // 清空完成后才放行重连。侧栏错过了 chat_history_cleared，重连后只收到带 default 的整份列表。
  await rp.evaluate(panel, `window.__holdOffline = false; true`);
  await openMenu(panel);
  const afterIds = await until(async () => {
    const ids = await listIds(panel);
    return ids.length === 1 && ids[0] === "default" ? ids : undefined;
  }, 25000, "清空后重连，会话列表只剩新会话，旧会话须被删掉");
  evidence.afterIds = afterIds;
  await rp.screenshot(panel, join(out, "02-after-reconnect.png"));

  const storage = await rp.evaluate(panel, `chrome.storage.local.get(null).then(all => ({
    historyKeys: Object.keys(all).filter(k => k.startsWith('history:')),
    hasModelConfig: !!all.inproc_model_config,
  }))`) as { historyKeys: string[]; hasModelConfig: boolean };
  evidence.storage = storage;
  assert.equal(storage.hasModelConfig, true, "清空不能影响模型配置");

  // 重连后的侧栏仍能正常新建会话，确认对齐逻辑没把列表改坏。
  const beforeNew = await selectedId(panel);
  await rp.click(panel, "#conversation-new");
  await until(async () => (await selectedId(panel)) !== beforeNew || undefined, 10000, "清空后仍可新建会话");
  await openMenu(panel);
  const finalIds = await listIds(panel);
  assert.equal(finalIds.length, afterIds.length + 1, "新建后列表应多一个会话");
  evidence.finalIds = finalIds;
} catch (error) {
  failure = error instanceof Error ? `${error.message}\n${error.stack}` : String(error);
} finally {
  await writeFile(join(out, "summary.json"), JSON.stringify({ ok: !failure, failure, evidence }, null, 2));
  await rp.close();
  await model.close();
}

if (failure) {
  console.error(failure);
  process.exit(1);
}
console.log(`chat-history-clear-reconnect passed. Evidence: ${out}`);
