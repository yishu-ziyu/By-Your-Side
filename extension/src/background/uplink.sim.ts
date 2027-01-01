import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ANTIGRAVITY_CATALOG_KEY,
  CODEX_CATALOG_KEY,
  CUSTOM_CATALOG_KEY,
  CUSTOM_PROVIDER_ID,
  INPROC_BACKUP_CONFIG_KEY,
  INPROC_CONFIG_KEY,
  INPROC_CREDENTIAL_PREFIX,
  INPROC_FAST_CONFIG_KEY,
  INPROC_VOICE_KEY,
  INPROC_VOICE_MODEL_KEY,
  LIVE_MODELS_KEY,
  OPENDESIGN_CATALOG_KEY,
  STEPFUN_PROVIDER_ID,
} from "../inproc/shared.js";
import { CONNECTION_PREFIX, credentialFingerprint } from "../shared/connections.js";
import { CORE_SETTING_KEYS } from "../shared/core-settings.js";

interface MockPort {
  disconnected: boolean;
  sent: Array<Record<string, unknown>>;
  emit: (msg: Record<string, unknown>) => void;
  disconnectFromRemote: (reason?: string) => void;
}

interface HarnessOptions {
  initialStore?: Record<string, unknown>;
  supportsGetKeys?: boolean;
  getKeysThrows?: boolean;
  beforeGet?: (keys: string[] | null) => Promise<void>;
  afterGet?: () => Promise<void>;
  beforeDnr?: () => Promise<void>;
  autoAnswerModelList?: boolean;
  fetchImpl?: typeof fetch;
}

function createUplinkHarness(options: HarnessOptions = {}) {
  const store: Record<string, unknown> = structuredClone(options.initialStore ?? {});
  const onChangedListeners: Array<(changes: Record<string, chrome.storage.StorageChange>, area: string) => void> = [];
  const ports: MockPort[] = [];
  const readLog: Array<{ keys: string[] | null }> = [];
  let getNullCalls = 0;
  let getKeysCalls = 0;
  let getTargetedCalls = 0;
  let dnrUpdates = 0;
  let lastDnrAuth = "";
  let fetchCalls = 0;

  const localArea: Record<string, unknown> = {
    async get(keys?: string | string[] | Record<string, unknown> | null) {
      const normalized = keys == null ? null : Array.isArray(keys) ? [...keys] : typeof keys === "string" ? [keys] : Object.keys(keys);
      readLog.push({ keys: normalized });
      if (normalized === null) getNullCalls++;
      else getTargetedCalls++;
      if (options.beforeGet) await options.beforeGet(normalized);
      if (normalized === null) return structuredClone(store);
      const out: Record<string, unknown> = {};
      for (const k of normalized) {
        if (Object.hasOwn(store, k)) out[k] = structuredClone(store[k]);
      }
      if (options.afterGet) await options.afterGet();
      return out;
    },
    async set(obj: Record<string, unknown>) {
      const changes: Record<string, chrome.storage.StorageChange> = {};
      for (const [k, v] of Object.entries(obj)) {
        changes[k] = { oldValue: structuredClone(store[k]), newValue: structuredClone(v) };
        store[k] = structuredClone(v);
      }
      for (const fn of onChangedListeners) fn(changes, "local");
    },
    async remove(key: string | string[]) {
      const arr = Array.isArray(key) ? key : [key];
      const changes: Record<string, chrome.storage.StorageChange> = {};
      for (const k of arr) {
        changes[k] = { oldValue: structuredClone(store[k]), newValue: undefined };
        delete store[k];
      }
      for (const fn of onChangedListeners) fn(changes, "local");
    },
  };

  if (options.supportsGetKeys !== false) {
    localArea.getKeys = async () => {
      getKeysCalls++;
      if (options.getKeysThrows) throw new Error("getKeys unsupported");
      return Object.keys(store);
    };
  }

  (globalThis as Record<string, unknown>).chrome = {
    runtime: {
      id: "sim-ext-id",
      lastError: undefined as { message: string } | undefined,
      ContextType: { OFFSCREEN_DOCUMENT: "OFFSCREEN_DOCUMENT" },
      async getContexts() { return [{ contextType: "OFFSCREEN_DOCUMENT" }]; },
      connect() {
        const msgListeners: Array<(msg: unknown) => void> = [];
        const discListeners: Array<() => void> = [];
        const sent: Array<Record<string, unknown>> = [];
        const portObj: MockPort = {
          disconnected: false,
          sent,
          emit: (msg) => { for (const fn of msgListeners) fn(msg); },
          disconnectFromRemote: (reason?: string) => {
            if (portObj.disconnected) return;
            portObj.disconnected = true;
            ((globalThis as Record<string, unknown>).chrome as { runtime: { lastError?: { message: string } } }).runtime.lastError = reason ? { message: reason } : undefined;
            for (const fn of discListeners) fn();
            ((globalThis as Record<string, unknown>).chrome as { runtime: { lastError?: { message: string } } }).runtime.lastError = undefined;
          },
        };
        ports.push(portObj);
        return {
          onMessage: { addListener: (fn: (msg: unknown) => void) => { msgListeners.push(fn); } },
          onDisconnect: { addListener: (fn: () => void) => { discListeners.push(fn); } },
          postMessage(msg: Record<string, unknown>) {
            if (portObj.disconnected) throw new Error("Attempting to use a disconnected port object");
            sent.push(msg);
            if (options.autoAnswerModelList !== false && msg.type === "inproc_list_models") {
              queueMicrotask(() => {
                if (portObj.disconnected) return;
                const providers = Array.isArray(msg.providers) ? msg.providers as string[] : [];
                portObj.emit({
                  type: "inproc_model_list",
                  requestId: msg.requestId,
                  results: Object.fromEntries(providers.map((id) => [id, ["m-1"]])),
                });
              });
            }
          },
          disconnect() { portObj.disconnected = true; },
        };
      },
    },
    offscreen: {
      Reason: { WORKERS: "WORKERS", USER_MEDIA: "USER_MEDIA" },
      async createDocument() {},
    },
    tabs: { TAB_ID_NONE: -1 },
    storage: {
      local: localArea,
      onChanged: {
        addListener(fn: (changes: Record<string, chrome.storage.StorageChange>, area: string) => void) {
          onChangedListeners.push(fn);
        },
      },
    },
    declarativeNetRequest: {
      RuleActionType: { MODIFY_HEADERS: "modifyHeaders" },
      HeaderOperation: { SET: "set" },
      ResourceType: { WEBSOCKET: "websocket" },
      async updateSessionRules(update: { addRules?: Array<{ action?: { requestHeaders?: Array<{ value?: string }> } }> }) {
        if (options.beforeDnr) await options.beforeDnr();
        dnrUpdates++;
        lastDnrAuth = update.addRules?.[0]?.action?.requestHeaders?.[0]?.value ?? "";
      },
    },
  };

  if (!("locks" in globalThis.navigator)) {
    Object.defineProperty(globalThis.navigator, "locks", {
      configurable: true,
      value: {
        async request<T>(_name: string, fn: () => Promise<T>): Promise<T> {
          return await fn();
        },
      },
    });
  }

  if (options.fetchImpl) {
    (globalThis as Record<string, unknown>).fetch = (input: RequestInfo | URL, init?: RequestInit) => {
      fetchCalls++;
      return options.fetchImpl!(input, init);
    };
  }

  return {
    store,
    ports,
    readLog,
    get stats() {
      return { getNullCalls, getKeysCalls, getTargetedCalls, dnrUpdates, lastDnrAuth, fetchCalls };
    },
    resetStats() {
      readLog.length = 0;
      getNullCalls = 0;
      getKeysCalls = 0;
      getTargetedCalls = 0;
      dnrUpdates = 0;
      fetchCalls = 0;
    },
    emitChange(changes: Record<string, chrome.storage.StorageChange>) {
      for (const [k, ch] of Object.entries(changes)) {
        if (ch.newValue === undefined) delete store[k];
        else store[k] = structuredClone(ch.newValue);
      }
      for (const fn of onChangedListeners) fn(changes, "local");
    },
  };
}

async function flushAsync(turns = 12): Promise<void> {
  for (let i = 0; i < turns; i++) await new Promise((r) => setTimeout(r, 2));
}

function createGate() {
  let waiter: (() => void) | null = null;
  return {
    get waiting() { return waiter !== null; },
    wait(): Promise<void> {
      return new Promise<void>((resolve) => { waiter = resolve; });
    },
    release(): void {
      const done = waiter;
      waiter = null;
      done?.();
    },
  };
}

test("connectInproc 通过 getKeys 单次精准读取并复用快照到首轮 refreshCatalogs，不读取 history:*", async () => {
  const harness = createUplinkHarness({
    initialStore: {
      [CORE_SETTING_KEYS[0]!]: true,
      [INPROC_CONFIG_KEY]: { provider: "kimi-coding", modelId: "k3.2-flash" },
      [INPROC_FAST_CONFIG_KEY]: { provider: "kimi-coding", modelId: "k3.2-flash" },
      [INPROC_BACKUP_CONFIG_KEY]: { provider: "kimi-coding", modelId: "k3.2-flash" },
      [`${INPROC_CREDENTIAL_PREFIX}kimi-coding`]: { type: "oauth", access: "a1", refresh: "r1", expires: 9999999999999 },
      [`${CONNECTION_PREFIX}kimi-coding`]: { provider: "kimi-coding", modelId: "k3.2-flash" },
      [INPROC_VOICE_KEY]: "vk-secret",
      [INPROC_VOICE_MODEL_KEY]: "step-1o-audio",
      "history:conv-1": { entries: ["huge-history-payload"] },
      "draft:conv-1": { text: "huge-draft-payload" },
    },
  });
  const { Uplink } = await import("./uplink.js");
  const uplink = new Uplink({ onServerMessage() {}, onConnState() {} });

  uplink.start();
  await flushAsync();

  assert.equal(harness.stats.getNullCalls, 0, "支持 getKeys 时严禁调用 get(null)");
  assert.equal(harness.stats.getKeysCalls, 1, "冷启动握手与首轮 refreshCatalogs 应复用单次键扫描");
  const uplinkConfigReads = harness.readLog.filter((r) => r.keys === null || r.keys.includes(INPROC_CONFIG_KEY));
  assert.equal(uplinkConfigReads.length, 1, "启动握手应合并为单次精准 storage.local.get");
  for (const entry of harness.readLog) {
    assert.ok(entry.keys !== null, "每次读取都必须显式传键数组");
    assert.ok(!entry.keys.includes("history:conv-1"), "不得读取 history:* 聊天记录");
    assert.ok(!entry.keys.includes("draft:conv-1"), "不得读取 draft:* 草稿");
  }

  const port = harness.ports[0]!;
  const types = port.sent.map((m) => m.type);
  assert.deepEqual(types.slice(0, 4), ["inproc_settings", "inproc_config", "inproc_voice", "hello"]);
  assert.equal(port.sent.filter((m) => m.type === "inproc_config").length, 1, "首轮 refreshLiveModels 应复用已推送配置，不重复发送 inproc_config");
  const settingsMsg = port.sent.find((m) => m.type === "inproc_settings")!;
  assert.deepEqual(settingsMsg.values, { [CORE_SETTING_KEYS[0]!]: true }, "inproc_settings 不应泄漏凭据或语音密钥");
  const voiceMsg = port.sent.find((m) => m.type === "inproc_voice")!;
  assert.equal(voiceMsg.configured, true);
  assert.equal(voiceMsg.model, "step-1o-audio");
  assert.equal(harness.stats.lastDnrAuth, "Bearer vk-secret");
});

test("空配置账号（仅有 history:*）通过 getKeys 跳过 storage.local.get，实现零读取", async () => {
  const harness = createUplinkHarness({
    initialStore: {
      "history:conv-empty-1": { entries: ["only-history"] },
      "draft:conv-empty-1": { text: "only-draft" },
    },
  });
  const { Uplink } = await import("./uplink.js");
  const uplink = new Uplink({ onServerMessage() {}, onConnState() {} });

  uplink.start();
  await flushAsync();

  assert.equal(harness.stats.getNullCalls, 0);
  assert.equal(harness.stats.getKeysCalls, 1);
  assert.equal(harness.stats.getTargetedCalls, 0, "matchedKeys 为空时应直接返回 {}，零 storage.local.get 调用");
  const port = harness.ports[0]!;
  assert.ok(port.sent.some((m) => m.type === "hello"));
  const configMsg = port.sent.find((m) => m.type === "inproc_config")!;
  assert.equal(configMsg.config, null);
  assert.deepEqual(configMsg.credentials, {});
});

test("无 getKeys 的旧测试桩环境仅首次种子读取一次 get(null)，后续增删改动态键零 get(null)", async () => {
  const harness = createUplinkHarness({
    supportsGetKeys: false,
    initialStore: {
      [INPROC_CONFIG_KEY]: { provider: "kimi-coding", modelId: "k3.2-flash" },
      [`${INPROC_CREDENTIAL_PREFIX}kimi-coding`]: { type: "oauth", access: "a1", refresh: "r1", expires: 9999999999999 },
      "history:legacy-1": { entries: ["big-history"] },
    },
  });
  const { Uplink } = await import("./uplink.js");
  const uplink = new Uplink({ onServerMessage() {}, onConnState() {} });

  uplink.start();
  await flushAsync();

  assert.equal(harness.stats.getNullCalls, 1, "无 getKeys 环境下冷启动最多执行 1 次种子 get(null)");

  harness.resetStats();
  harness.emitChange({
    [`${INPROC_CREDENTIAL_PREFIX}openai-codex`]: {
      oldValue: undefined,
      newValue: { type: "oauth", access: "oa-1", refresh: "or-1", expires: 9999999999999 },
    },
  });
  await flushAsync();

  assert.equal(harness.stats.getNullCalls, 0, "后续新增凭据应命中内存动态键集合，零 get(null)");
  const port = harness.ports[0]!;
  const afterAdd = [...port.sent].reverse().find((m) => m.type === "inproc_config") as { credentials: Record<string, unknown> };
  assert.ok("openai-codex" in afterAdd.credentials, "新增凭据必须完整推送");
  assert.ok("kimi-coding" in afterAdd.credentials, "原有凭据必须保留");
  assert.equal(harness.stats.dnrUpdates, 0, "非 stepfun 凭据刷新不应触发 pushVoiceKey 和 DNR 规则更新");

  harness.resetStats();
  harness.emitChange({
    [`${INPROC_CREDENTIAL_PREFIX}openai-codex`]: {
      oldValue: { type: "oauth", access: "oa-1", refresh: "or-1", expires: 9999999999999 },
      newValue: undefined,
    },
  });
  await flushAsync();

  assert.equal(harness.stats.getNullCalls, 0, "删除凭据后仍应零 get(null)");
  const afterRemove = [...port.sent].reverse().find((m) => m.type === "inproc_config") as { credentials: Record<string, unknown> };
  assert.ok(!("openai-codex" in afterRemove.credentials), "已删除凭据必须从推送中消失");
});

test("pushVoiceKey 仅响应语音或 stepfun 凭据变更并走精准键读取", async () => {
  const harness = createUplinkHarness({
    initialStore: {
      [INPROC_CONFIG_KEY]: { provider: "kimi-coding", modelId: "k3.2-flash" },
      "history:v-1": { entries: ["big"] },
    },
  });
  const { Uplink } = await import("./uplink.js");
  const uplink = new Uplink({ onServerMessage() {}, onConnState() {} });
  uplink.start();
  await flushAsync();
  harness.resetStats();

  harness.emitChange({
    [`${INPROC_CREDENTIAL_PREFIX}${STEPFUN_PROVIDER_ID}`]: {
      oldValue: undefined,
      newValue: { type: "api_key", key: "sf-voice-key" },
    },
  });
  await flushAsync();

  assert.equal(harness.stats.getNullCalls, 0);
  assert.equal(harness.stats.dnrUpdates, 1);
  assert.equal(harness.stats.lastDnrAuth, "Bearer sf-voice-key");
  const voiceMsgs = harness.ports[0]!.sent.filter((m) => m.type === "inproc_voice");
  assert.equal(voiceMsgs.at(-1)?.configured, true);
});

test("同事件循环连续变更微任务合并为单次读取；合并期间发生新变更必推最新值且等待者不早退", async () => {
  const firstReadGate = createGate();
  let holdNextConfigRead = false;
  const harness = createUplinkHarness({
    initialStore: {
      [INPROC_CONFIG_KEY]: { provider: "kimi-coding", modelId: "m-0" },
      [`${INPROC_CREDENTIAL_PREFIX}kimi-coding`]: { type: "oauth", access: "tok-0", refresh: "r", expires: 9999999999999 },
      "history:burst-1": { entries: ["big"] },
    },
    beforeGet: async (keys) => {
      if (holdNextConfigRead && keys?.includes(INPROC_CONFIG_KEY)) {
        holdNextConfigRead = false;
        await firstReadGate.wait();
      }
    },
  });
  const { Uplink } = await import("./uplink.js");
  const uplink = new Uplink({ onServerMessage() {}, onConnState() {} });
  uplink.start();
  await flushAsync();

  const port = harness.ports[0]!;
  port.sent.length = 0;
  harness.resetStats();

  for (let i = 1; i <= 10; i++) {
    harness.emitChange({
      [INPROC_CONFIG_KEY]: {
        oldValue: { provider: "kimi-coding", modelId: `m-${i - 1}` },
        newValue: { provider: "kimi-coding", modelId: `m-${i}` },
      },
    });
  }
  await flushAsync();

  assert.equal(harness.stats.getNullCalls, 0);
  assert.equal(harness.stats.getTargetedCalls, 1, "同事件循环 10 次连续配置变更应微任务合并为 1 次读取");
  assert.equal(port.sent.filter((m) => m.type === "inproc_config").length, 1);
  assert.deepEqual(port.sent[0]?.config, { provider: "kimi-coding", modelId: "m-10" });

  port.sent.length = 0;
  harness.resetStats();
  holdNextConfigRead = true;

  harness.emitChange({
    [INPROC_CONFIG_KEY]: {
      oldValue: { provider: "kimi-coding", modelId: "m-10" },
      newValue: { provider: "kimi-coding", modelId: "m-11" },
    },
  });
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(firstReadGate.waiting, "首轮推送应正悬挂在读取阶段");

  for (let i = 12; i <= 15; i++) {
    harness.emitChange({
      [INPROC_CONFIG_KEY]: {
        oldValue: { provider: "kimi-coding", modelId: `m-${i - 1}` },
        newValue: { provider: "kimi-coding", modelId: `m-${i}` },
      },
    });
  }
  const livePromise = uplink.refreshLiveModels(["kimi-coding"], true);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(port.sent.filter((m) => m.type === "inproc_list_models").length, 0, "refreshLiveModels 必须等待最新配置推送完成后再发 inproc_list_models");

  firstReadGate.release();
  const liveResult = await livePromise;
  await flushAsync();

  assert.deepEqual(liveResult, { "kimi-coding": true });
  const configReads = harness.readLog.filter((r) => r.keys === null || r.keys.includes(INPROC_CONFIG_KEY));
  assert.equal(configReads.length, 2, "进行中的读取 + 后续 4 次变更合并为 1 轮补读，共 2 次配置读取");
  assert.equal(port.sent.filter((m) => m.type === "inproc_config").length, 2, "应只推送 2 次 inproc_config");
  const configIdx = port.sent.map((m, idx) => (m.type === "inproc_config" && (m.config as { modelId?: string })?.modelId === "m-15" ? idx : -1)).filter((i) => i >= 0);
  const listIdx = port.sent.findIndex((m) => m.type === "inproc_list_models");
  assert.ok(configIdx.length >= 1 && listIdx > configIdx[0]!, "最终必须推送最新 m-15 且早于 inproc_list_models");
});

test("inproc_key_save 在保存凭据后等待最新 pushModelConfig 完成再回复 inproc_key_save_result", async () => {
  const target = { provider: "kimi-coding", modelId: "k3.2-flash" };
  const initialCred = { type: "api_key", key: "old-key" };
  const harness = createUplinkHarness({
    initialStore: {
      [INPROC_CONFIG_KEY]: target,
      [`${INPROC_CREDENTIAL_PREFIX}kimi-coding`]: initialCred,
      "history:ks-1": { entries: ["big"] },
    },
  });
  const { Uplink } = await import("./uplink.js");
  const uplink = new Uplink({ onServerMessage() {}, onConnState() {} });
  uplink.start();
  await flushAsync();

  const port = harness.ports[0]!;
  port.sent.length = 0;
  harness.resetStats();

  port.emit({
    type: "inproc_key_save",
    requestId: "req-save-1",
    expectedRunId: "run-save-1",
    target,
    key: "new-secret-key",
    roles: JSON.stringify([target, null, null]),
    connection: JSON.stringify(null),
    credentialHash: await credentialFingerprint(initialCred),
  });
  await flushAsync(20);

  assert.equal(harness.stats.getNullCalls, 0);
  const cfgIdx = port.sent.findIndex((m) => m.type === "inproc_config" && (m.credentials as Record<string, { key?: string }>)?.["kimi-coding"]?.key === "new-secret-key");
  const resIdx = port.sent.findIndex((m) => m.type === "inproc_key_save_result" && m.requestId === "req-save-1");
  assert.ok(cfgIdx >= 0, "应推送更新后的新密钥");
  assert.ok(resIdx > cfgIdx, "inproc_key_save_result 必须在最新 inproc_config 之后发送");
  assert.ok(port.sent.findIndex(m => m.type === "inproc_list_models") > cfgIdx, "更新密钥后重新获取该提供商的模型目录");
  assert.equal(port.sent[resIdx]?.ok, true);
});

test("握手期间语音规则异步等待时发生存储变更，首轮 refreshCatalogs 丢弃旧快照并推送最新配置", async () => {
  const dnrGate = createGate();
  let held = false;
  const harness = createUplinkHarness({
    initialStore: {
      [INPROC_CONFIG_KEY]: { provider: "kimi-coding", modelId: "m-old" },
      [`${INPROC_CREDENTIAL_PREFIX}kimi-coding`]: { type: "oauth", access: "old-tok", refresh: "r", expires: 9999999999999 },
      [INPROC_VOICE_KEY]: "vk-1",
      "history:race-1": { entries: ["big"] },
    },
    beforeDnr: async () => {
      if (!held) {
        held = true;
        await dnrGate.wait();
      }
    },
  });
  const { Uplink } = await import("./uplink.js");
  const uplink = new Uplink({ onServerMessage() {}, onConnState() {} });

  uplink.start();
  await flushAsync(4);
  assert.ok(dnrGate.waiting, "应在 installVoiceHeaderRule 处暂停");

  harness.emitChange({
    [INPROC_CONFIG_KEY]: {
      oldValue: { provider: "kimi-coding", modelId: "m-old" },
      newValue: { provider: "kimi-coding", modelId: "m-new" },
    },
    [`${INPROC_CREDENTIAL_PREFIX}openai-codex`]: {
      oldValue: undefined,
      newValue: { type: "oauth", access: "new-oa", refresh: "r", expires: 9999999999999 },
    },
  });
  dnrGate.release();
  await flushAsync(15);

  assert.equal(harness.stats.getNullCalls, 0);
  const port = harness.ports[0]!;
  const listMsg = port.sent.find((m) => m.type === "inproc_list_models") as { providers?: string[] } | undefined;
  assert.ok(listMsg?.providers?.includes("openai-codex"), "首轮 refreshCatalogs 必须读到变更后新增的 openai-codex");
  const lastCfg = [...port.sent].reverse().find((m) => m.type === "inproc_config") as { config?: { modelId?: string } };
  assert.equal(lastCfg.config?.modelId, "m-new", "最终配置必须是最新 m-new");
});

test("getKeys 抛错时优雅回退至单次种子 get(null) + 动态键缓存", async () => {
  const harness = createUplinkHarness({
    supportsGetKeys: true,
    getKeysThrows: true,
    initialStore: {
      [INPROC_CONFIG_KEY]: { provider: "kimi-coding", modelId: "k3.2-flash" },
      [`${INPROC_CREDENTIAL_PREFIX}kimi-coding`]: { type: "oauth", access: "a1", refresh: "r1", expires: 9999999999999 },
      "history:throw-1": { entries: ["big"] },
    },
  });
  const { Uplink } = await import("./uplink.js");
  const uplink = new Uplink({ onServerMessage() {}, onConnState() {} });
  uplink.start();
  await flushAsync();

  assert.equal(harness.stats.getNullCalls, 1);
  harness.resetStats();
  harness.emitChange({
    [`${INPROC_CREDENTIAL_PREFIX}kimi-coding`]: {
      oldValue: { type: "oauth", access: "a1", refresh: "r1", expires: 9999999999999 },
      newValue: { type: "oauth", access: "a2", refresh: "r1", expires: 9999999999999 },
    },
  });
  await flushAsync();
  assert.equal(harness.stats.getNullCalls, 0);
  const lastCfg = [...harness.ports[0]!.sent].reverse().find((m) => m.type === "inproc_config") as { credentials: Record<string, { access?: string }> };
  assert.equal(lastCfg.credentials["kimi-coding"]?.access, "a2");
});

test("慢网络 catalog 悬挂期间：hello 不阻塞、重复 refreshCatalogs 去重且不影响凭据刷新", async () => {
  let rejectFetch: ((err: Error) => void) | null = null;
  const harness = createUplinkHarness({
    initialStore: {
      [INPROC_CONFIG_KEY]: { provider: CUSTOM_PROVIDER_ID, modelId: "c1", baseUrl: "https://slow.example.test/v1" },
      [`${CONNECTION_PREFIX}${CUSTOM_PROVIDER_ID}`]: { provider: CUSTOM_PROVIDER_ID, modelId: "c1", baseUrl: "https://slow.example.test/v1" },
      [`${INPROC_CREDENTIAL_PREFIX}${CUSTOM_PROVIDER_ID}`]: { type: "api_key", key: "k1" },
      [CUSTOM_CATALOG_KEY]: { baseUrl: "https://slow.example.test/v1", models: [{ id: "c1" }] },
      [CODEX_CATALOG_KEY]: { models: [] },
      [OPENDESIGN_CATALOG_KEY]: { models: [] },
      [ANTIGRAVITY_CATALOG_KEY]: { models: [] },
      [LIVE_MODELS_KEY]: {},
      "history:slow-1": { entries: ["big-history"] },
    },
    fetchImpl: () => new Promise((_resolve, reject) => { rejectFetch = reject; }),
  });
  const { Uplink } = await import("./uplink.js");
  const uplink = new Uplink({ onServerMessage() {}, onConnState() {} });

  uplink.start();
  await flushAsync();

  const port = harness.ports[0]!;
  assert.ok(port.sent.some((m) => m.type === "hello"), "catalog 悬挂不得阻塞 hello");
  assert.equal(harness.stats.fetchCalls, 1);
  assert.equal(harness.stats.getNullCalls, 0);

  const readsBeforeDup = harness.readLog.length;
  const p1 = uplink.refreshCatalogs(false);
  const p2 = uplink.refreshCatalogs(true);
  await flushAsync(4);
  assert.equal(harness.stats.fetchCalls, 1, "悬挂中的 catalog 刷新必须去重");
  assert.equal(harness.readLog.length, readsBeforeDup, "去重期间不得触发额外 storage 读取");

  harness.emitChange({
    [`${INPROC_CREDENTIAL_PREFIX}${CUSTOM_PROVIDER_ID}`]: {
      oldValue: { type: "api_key", key: "k1" },
      newValue: { type: "api_key", key: "k2" },
    },
  });
  await flushAsync();
  const latestCfg = [...port.sent].reverse().find((m) => m.type === "inproc_config") as { credentials: Record<string, { key?: string }> };
  assert.equal(latestCfg.credentials[CUSTOM_PROVIDER_ID]?.key, "k2", "catalog 悬挂期间凭据刷新必须即时生效");
  assert.equal(harness.stats.getNullCalls, 0);

  rejectFetch!(new Error("timeout"));
  await Promise.all([p1, p2]);
});

test("inproc 端口断连重连风暴与握手中断连：零 get(null)、零未捕获异常、最终端口完成握手", async () => {
  let holdDnr = false;
  const dnrGate = createGate();
  const harness = createUplinkHarness({
    initialStore: {
      [INPROC_CONFIG_KEY]: { provider: "kimi-coding", modelId: "k3.2-flash" },
      [`${INPROC_CREDENTIAL_PREFIX}kimi-coding`]: { type: "oauth", access: "tok", refresh: "ref", expires: 9999999999999 },
      [INPROC_VOICE_KEY]: "vk-1",
      "history:storm-1": { entries: ["big-history"] },
    },
    beforeDnr: async () => {
      if (holdDnr) {
        holdDnr = false;
        await dnrGate.wait();
      }
    },
  });
  const { Uplink } = await import("./uplink.js");
  const uplink = new Uplink({ onServerMessage() {}, onConnState() {} });
  let unhandled = 0;
  const onUnhandled = () => { unhandled++; };
  process.on("unhandledRejection", onUnhandled);

  holdDnr = true;
  uplink.start();
  await flushAsync(4);
  assert.ok(dnrGate.waiting, "首条连接应停在 installVoiceHeaderRule");

  const stalePort = harness.ports[0]!;
  stalePort.disconnectFromRemote("mid-handshake drop");
  uplink.retry();
  dnrGate.release();
  await flushAsync();

  assert.ok(!stalePort.sent.some((m) => m.type === "hello"), "已断开的旧端口不得补发 hello");

  for (let i = 0; i < 8; i++) {
    const active = harness.ports.at(-1)!;
    active.disconnectFromRemote(`storm-${i}`);
    uplink.retry();
    await flushAsync(6);
  }
  process.off("unhandledRejection", onUnhandled);

  assert.equal(unhandled, 0, "断连重连风暴不得产生未捕获异常");
  assert.equal(harness.stats.getNullCalls, 0, "重连风暴全程不得调用 get(null)");
  const finalPort = harness.ports.at(-1)!;
  assert.ok(finalPort.sent.some((m) => m.type === "hello"), "最终端口必须完成 hello 握手");
  assert.ok(finalPort.sent.some((m) => m.type === "inproc_config"), "最终端口必须收到最新配置");
});

for (const pause of ["snapshot", "install"]) {
  test("启动期间变更语音和通用设置，旧值不能覆盖新值 " + pause, async () => {
    const gate = createGate();
    let held = false;
    const once = async () => {
      if (held) return;
      held = true;
      await gate.wait();
    };
    const setting = CORE_SETTING_KEYS[0]!;
    const harness = createUplinkHarness({
      initialStore: { [INPROC_VOICE_KEY]: "old", [INPROC_VOICE_MODEL_KEY]: "old-model", [setting]: true },
      afterGet: pause === "snapshot" ? once : undefined,
      beforeDnr: pause === "install" ? once : undefined,
    });
    const { Uplink } = await import("./uplink.js");
    new Uplink({ onServerMessage() {}, onConnState() {} }).start();
    await flushAsync();
    assert.ok(gate.waiting);
    harness.emitChange({
      [INPROC_VOICE_KEY]: { oldValue: "old", newValue: "new" },
      [INPROC_VOICE_MODEL_KEY]: { oldValue: "old-model", newValue: "new-model" },
      [setting]: { oldValue: true, newValue: false },
    });
    await flushAsync();
    gate.release();
    await flushAsync();
    const sent = harness.ports[0]!.sent;
    assert.equal(harness.stats.lastDnrAuth, "Bearer new");
    assert.equal(sent.filter(m => m.type === "inproc_voice").at(-1)?.model, "new-model");
    const values = sent.filter(m => m.type === "inproc_settings").at(-1)?.values as Record<string, unknown>;
    assert.equal(values[setting], false);
    assert.ok(sent.slice(0, sent.findIndex(m => m.type === "hello")).some(m => m.type === "inproc_voice" && m.model === "new-model"));
    assert.ok(sent.some(m => m.type === "hello"));
    assert.equal(harness.stats.getNullCalls, 0);
  });
}

test("启动快照读完前仅模型目录变更，握手也不能把旧目录发回去", async () => {
  const gate = createGate();
  let held = false;
  const harness = createUplinkHarness({
    initialStore: { [LIVE_MODELS_KEY]: { custom: ["older"] } },
    afterGet: async () => { if (!held) { held = true; await gate.wait(); } },
  });
  const { Uplink } = await import("./uplink.js");
  new Uplink({ onServerMessage() {}, onConnState() {} }).start();
  await flushAsync();
  assert.ok(gate.waiting);
  const latest = { custom: ["newer"] };
  harness.emitChange({ [LIVE_MODELS_KEY]: { oldValue: { custom: ["older"] }, newValue: latest } });
  await flushAsync();
  const port = harness.ports[0]!;
  assert.deepEqual(port.sent.find(m => m.type === "inproc_catalog")?.liveModels, latest);
  gate.release();
  await flushAsync();
  const configs = port.sent.filter(m => m.type === "inproc_config");
  assert.ok(configs.length > 0);
  for (const config of configs) assert.deepEqual(config.liveModels, latest);
  assert.ok(port.sent.some(m => m.type === "hello"));
});

test("重新登录后旧账户在途的模型目录不能写回新账户", async () => {
  const key = INPROC_CREDENTIAL_PREFIX + "kimi-coding";
  const oldValue = { type: "oauth", access: "a", refresh: "r", expires: 9999999999999, accountId: "one" };
  const harness = createUplinkHarness({ initialStore: { [key]: oldValue, [LIVE_MODELS_KEY]: { "kimi-coding": ["old"] } }, autoAnswerModelList: false });
  const { Uplink } = await import("./uplink.js");
  new Uplink({ onServerMessage() {}, onConnState() {} }).start();
  await flushAsync();
  const port = harness.ports[0]!;
  const list = port.sent.find(m => m.type === "inproc_list_models");
  assert.ok(list);
  harness.emitChange({ [key]: { oldValue, newValue: { ...oldValue, accountId: "two", access: "b" } } });
  port.emit({ type: "inproc_model_list", requestId: list.requestId, results: { "kimi-coding": ["stale"] } });
  await flushAsync();
  assert.deepEqual(harness.store[LIVE_MODELS_KEY], { "kimi-coding": [] });
});

test("闲置启动不创建助手页面，首次唤醒合并请求，休眠后不重连", async t => {
  const h = createUplinkHarness();
  const { Uplink } = await import("./uplink.js");
  let busy = true;
  let closed = 0;
  const gate = createGate();
  chrome.offscreen.closeDocument = async () => { closed++; await gate.wait(); };
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const uplink = new Uplink({ onServerMessage() {}, onConnState() {}, occupied: () => busy });
  uplink.start({ defer: true });
  await flushAsync();
  assert.equal(h.ports.length, 0);
  uplink.wake();
  uplink.wake();
  await flushAsync();
  const port = h.ports[0]!;
  assert.equal(h.ports.length, 1);
  port.emit({ type: "hello_ok", version: 1, models: [] });
  const idle = () => port.emit({ type: "inproc_keepalive", idle: true });
  now += 120_000;
  idle();
  assert.equal(closed, 0);
  busy = false;
  uplink.touch();
  idle();
  assert.equal(closed, 0);
  now += 120_000;
  port.emit({ type: "inproc_keepalive", idle: false });
  assert.equal(closed, 0);
  now += 120_000;
  idle();
  await flushAsync();
  assert.equal(closed, 1);
  assert.equal(port.disconnected, true);
  assert.equal(h.ports.length, 1);
  uplink.wake();
  await flushAsync();
  assert.equal(h.ports.length, 1, "must await closing before recreating");
  gate.release();
  await flushAsync();
  assert.equal(h.ports.length, 2);
  idle();
  assert.equal(closed, 1);
});

test("冷唤醒的网页请求要等到当前端口的会话目录已应用", async () => {
  const h = createUplinkHarness();
  const { Uplink } = await import("./uplink.js");
  const order: string[] = [];
  const u = new Uplink({ onServerMessage(msg) { order.push(msg.type); }, onConnState() {} });
  u.start({ defer:true });
  const opened = u.ready(1000).then(ok => { if (ok) order.push("opened"); });
  await flushAsync();
  h.ports[0]!.emit({ type: "hello_ok", version: 1, models: [] });
  await Promise.resolve();
  assert.deepEqual(order, ["hello_ok"]);
  h.ports[0]!.emit({ type: "conversation_list", conversations: [] });
  await opened;
  assert.deepEqual(order, ["hello_ok", "conversation_list", "opened"]);
});

test("无侧栏且无任务时 15s 快速休眠：主动探测 prepareSleep 并防重开竞态", async t => {
  const h = createUplinkHarness();
  const { Uplink } = await import("./uplink.js");
  let busy = true;
  let closed = 0;
  let slept = 0;
  chrome.offscreen.closeDocument = async () => { closed++; };
  let now = 1_000_000;
  t.mock.method(Date, "now", () => now);
  const uplink = new Uplink({
    onServerMessage() {},
    onConnState() {},
    occupied: () => busy,
    onSleep() { slept++; },
  });
  uplink.start({ defer: true });
  uplink.wake();
  await flushAsync();
  const port = h.ports[0]!;
  port.emit({ type: "hello_ok", version: 1, models: [] });
  port.emit({ type: "conversation_list", conversations: [] });
  await flushAsync();

  t.mock.timers.enable({ apis: ["setTimeout"] });
  now += 14_000;
  busy = false;
  port.emit({ type: "inproc_keepalive", idle: true });
  assert.equal(closed, 0, "14s must stay warm below 15s threshold");

  uplink.noteIdleHint();
  assert.equal(port.sent.some((m) => m.type === "inproc_sleep_check"), false);
  now += 1_000;
  t.mock.timers.tick(1_000);
  assert.equal(port.sent.filter((m) => m.type === "inproc_sleep_check").length, 1, "noteIdleHint probes inproc right at 15s");

  busy = true;
  port.emit({ type: "inproc_keepalive", idle: true });
  assert.equal(closed, 0, "reopened panel or task arriving mid-probe must abort sleep");

  busy = false;
  port.emit({ type: "inproc_keepalive", idle: false });
  assert.equal(closed, 0, "prepareSleep()=false must keep host alive");

  port.emit({ type: "inproc_keepalive", idle: true });
  t.mock.timers.reset();
  await flushAsync();
  assert.equal(closed, 1);
  assert.equal(slept, 1);
  assert.equal(port.disconnected, true);
});
