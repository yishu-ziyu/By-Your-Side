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
  { match: "新会话测试消息", steps: [{ text: "新会话回复内容" }] },
  { match: "默认会话重测消息", steps: [{ text: "默认会话重测回复" }] },
]);

const rp = await launchRealPath();
let panel = "";
let secondPanel = "";
let secondPanelTargetId = "";
let settings = "";
let failure: string | null = null;
const evidence: JsonRecord = {};

const listIds = (session: string) => rp.evaluate(session, `[...document.querySelectorAll('#conversation-menu [data-conversation-id]')].map(el => el.dataset.conversationId)`) as Promise<string[]>;
const openMenu = async (session: string) => {
  const hidden = await rp.evaluate(session, `document.querySelector('#conversation-menu')?.hidden !== false`);
  if (hidden) await rp.click(session, "#conversation-switcher");
  await until(async () => await rp.evaluate(session, `!document.querySelector('#conversation-menu')?.hidden`) || undefined, 5000, "会话菜单展开");
};
const selectedId = (session: string) => rp.evaluate(session, 'chrome.storage.local.get("selectedConversationId").then(v => v.selectedConversationId ?? "default")') as Promise<string>;
const panelSnapshot = (session: string) => rp.evaluate(session, `({
  ready: document.querySelector('#conversation-new')?.disabled === false && document.querySelector('#send-btn')?.disabled === false,
  empty: document.querySelector('#app')?.classList.contains('conversation-empty') ?? false,
  text: document.querySelector('#messages')?.innerText ?? '',
  userCount: document.querySelectorAll('#messages .msg.user').length,
  assistantCount: document.querySelectorAll('#messages .msg.assistant').length,
  draft: document.querySelector('#input')?.value ?? '',
  switcherTitle: document.querySelector('#conversation-switcher')?.innerText?.trim() ?? '',
})`) as Promise<{
  ready: boolean;
  empty: boolean;
  text: string;
  userCount: number;
  assistantCount: number;
  draft: string;
  switcherTitle: string;
}>;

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

async function clearViaSettings(): Promise<void> {
  await rp.click(settings, "#chat-history-clear");
  await until(async () => await rp.evaluate(settings, `document.querySelector('.confirm-dialog')?.open === true`) || undefined, 5000, "清空前弹窗确认");
  await rp.click(settings, ".confirm-dialog .btn-danger");
  await until(async () => await rp.evaluate(settings, `(document.querySelector('#chat-history-status')?.textContent ?? '').includes('已清空')`) || undefined, 15000, "设置页提示已清空");
}

try {
  const panelTargetId = await rp.openSidePanel();
  panel = await rp.attach(panelTargetId);
  await until(async () => (await panelSnapshot(panel)).ready || undefined, 60000, "主侧栏就绪");

  await configureViaSettings(
    rp,
    panel,
    { providerId: "custom", modelId: "demo-model", credential: { type: "api_key", key: "test-key" } },
    { asCustom: true, baseUrl: model.baseUrl },
  );

  const secondTarget = await rp.cdp.send("Target.createTarget", { url: `chrome-extension://${rp.extensionId}/sidepanel.html` });
  secondPanelTargetId = secondTarget.targetId;
  secondPanel = await rp.attach(secondPanelTargetId);
  await until(async () => (await panelSnapshot(secondPanel)).ready || undefined, 20000, "第二侧栏就绪");

  await sendTurn(panel, "第一条测试消息", "第一条回复内容");
  const beforeCreate = await selectedId(panel);
  await rp.click(panel, "#conversation-new");
  const activeNonDefault = await until(async () => {
    const id = await selectedId(panel);
    return id !== beforeCreate && id !== "default" ? id : undefined;
  }, 10000, "新建并切到非 default 会话");
  await sendTurn(panel, "新会话测试消息", "新会话回复内容");

  await rp.focusForTyping(panel, "#input");
  await rp.typeText(panel, "未发出的旧草稿");
  await sleep(300);

  await openMenu(panel);
  const beforeIds = await listIds(panel);
  assert.ok(beforeIds.includes("default") && beforeIds.includes(activeNonDefault), "清空前应同时存在 default 与新建会话");
  evidence.beforeIds = beforeIds;
  await rp.screenshot(panel, join(out, "01-before-clear.png"));

  // WHY: 拦截 connect 以便确定性模拟侧栏在后台休眠期间断线，并监控冷启动重连是否误把会话菜单清空为 0 项。
  await rp.evaluate(panel, `(() => {
    const realConnect = chrome.runtime.connect.bind(chrome.runtime);
    window.__holdOffline = false;
    window.__offlineAttempts = 0;
    window.__reconnectCount = 0;
    chrome.runtime.connect = (...args) => {
      if (window.__holdOffline) { window.__offlineAttempts += 1; throw new Error('acceptance: held offline'); }
      window.__reconnectCount += 1;
      return realConnect(...args);
    };
    const menu = document.querySelector('#conversation-menu');
    window.__minMenuCount = menu ? menu.querySelectorAll('[data-conversation-id]').length : 0;
    if (menu) {
      new MutationObserver(() => {
        const count = menu.querySelectorAll('[data-conversation-id]').length;
        if (count < window.__minMenuCount) window.__minMenuCount = count;
      }).observe(menu, { childList: true, subtree: true });
    }
    return true;
  })()`);

  const swCold = await rp.serviceWorker();
  assert.ok(swCold, "冷启动重连前应能找到 service worker");
  await rp.cdp.send("Target.closeTarget", { targetId: swCold!.targetId });
  await until(async () => await rp.evaluate(panel, `window.__reconnectCount > 0`) || undefined, 15000, "后台休眠唤醒后侧栏自动重连");
  await sleep(600);
  const minMenuDuringWake = await rp.evaluate(panel, `window.__minMenuCount`) as number;
  evidence.minMenuDuringWake = minMenuDuringWake;
  assert.ok(minMenuDuringWake >= 2, `后台冷启动重连期间不应把已有会话菜单闪空（实测最小项数 ${minMenuDuringWake}）`);

  const settingsTarget = await rp.cdp.send("Target.createTarget", { url: `chrome-extension://${rp.extensionId}/settings.html#data` });
  settings = await rp.attach(settingsTarget.targetId);
  await until(async () => await rp.evaluate(settings, `document.querySelector('#chat-history-clear')?.checkVisibility()`) || undefined, 15000, "设置页清空按钮可见");

  await rp.evaluate(panel, `window.__offlineAttempts = 0; window.__holdOffline = true; true`);
  const sw = await rp.serviceWorker();
  assert.ok(sw, "断线清空前应能找到 service worker");
  await rp.cdp.send("Target.closeTarget", { targetId: sw!.targetId });
  await until(async () => await rp.evaluate(panel, `window.__offlineAttempts > 0`) || undefined, 15000, "主侧栏已断线并保持离线");

  await clearViaSettings();
  await until(async () => (await panelSnapshot(secondPanel)).empty || undefined, 15000, "在线的第二侧栏立即清空");

  await rp.evaluate(panel, `window.__holdOffline = false; true`);
  await openMenu(panel);
  const afterIds = await until(async () => {
    const ids = await listIds(panel);
    return ids.length === 1 && ids[0] === "default" ? ids : undefined;
  }, 25000, "清空后重连，会话列表只剩 default");
  evidence.afterIds = afterIds;

  const afterReconnect = await until(async () => {
    const snap = await panelSnapshot(panel);
    const id = await selectedId(panel);
    return snap.empty && snap.userCount === 0 && snap.assistantCount === 0 && snap.draft === "" && id === "default"
      ? { ...snap, selectedId: id }
      : undefined;
  }, 10000, "离线侧栏重连后切回 default，且旧消息气泡与草稿一并清空");
  evidence.afterReconnect = afterReconnect;
  assert.ok(!afterReconnect.text.includes("新会话回复内容") && !afterReconnect.text.includes("新会话测试消息"), "重连后不得残留已清空会话的消息正文");
  await rp.screenshot(panel, join(out, "02-after-reconnect.png"));

  const storage = await rp.evaluate(panel, `chrome.storage.local.get(null).then(all => ({
    historyKeys: Object.keys(all).filter(k => k.startsWith('history:')),
    draftKeys: Object.keys(all).filter(k => k.startsWith('sideagent_conversation_draft')),
    selectedConversationId: all.selectedConversationId ?? 'default',
    hasModelConfig: !!all.inproc_model_config,
  }))`) as { historyKeys: string[]; draftKeys: string[]; selectedConversationId: string; hasModelConfig: boolean };
  evidence.storage = storage;
  assert.equal(storage.hasModelConfig, true, "清空不能影响模型配置");
  assert.equal(storage.selectedConversationId, "default", "重连后不得把已删除的旧会话 ID 写回存储");
  assert.equal(storage.draftKeys.length, 0, "重连后不得把离线前草稿写回存储");

  await sendTurn(panel, "默认会话重测消息", "默认会话重测回复");
  await rp.evaluate(panel, `window.__offlineAttempts = 0; window.__holdOffline = true; true`);
  const swDefault = await rp.serviceWorker();
  assert.ok(swDefault, "default 会话离线清空前应能找到 service worker");
  await rp.cdp.send("Target.closeTarget", { targetId: swDefault!.targetId });
  await until(async () => await rp.evaluate(panel, `window.__offlineAttempts > 0`) || undefined, 15000, "停在 default 时主侧栏离线");

  await clearViaSettings();
  await rp.evaluate(panel, `window.__holdOffline = false; true`);
  const afterDefaultClear = await until(async () => {
    const snap = await panelSnapshot(panel);
    return snap.ready && snap.empty && snap.userCount === 0 && snap.assistantCount === 0 && !snap.text.includes("默认会话重测回复") ? snap : undefined;
  }, 15000, "停在 default 会话离线清空并重连就绪后，default 旧消息也须清空");
  evidence.afterDefaultClear = afterDefaultClear;

  const beforeNew = await selectedId(panel);
  await rp.click(panel, "#conversation-new");
  await until(async () => (await selectedId(panel)) !== beforeNew || undefined, 10000, "清空后仍可新建会话");
  await openMenu(panel);
  const finalIds = await listIds(panel);
  assert.equal(finalIds.length, 2, "新建后列表应为 default 加新会话共 2 项");
  evidence.finalIds = finalIds;
} catch (error) {
  failure = error instanceof Error ? `${error.message}\n${error.stack}` : String(error);
} finally {
  if (secondPanelTargetId) await rp.cdp.send("Target.closeTarget", { targetId: secondPanelTargetId }).catch(() => {});
  await writeFile(join(out, "summary.json"), JSON.stringify({ ok: !failure, failure, evidence }, null, 2));
  await rp.close();
  await model.close();
}

if (failure) {
  console.error(failure);
  process.exit(1);
}
console.log(`chat-history-clear-reconnect passed. Evidence: ${out}`);
