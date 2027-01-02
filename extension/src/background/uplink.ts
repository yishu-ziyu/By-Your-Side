import {
  PROTOCOL_VERSION,
  parseServerMessage,
  parseClientMessage,
  type ClientMessage,
  type ServerMessage,
} from "../../../shared/protocol.js";
import type { ConnState } from "../relay.js";
import {
  ANTIGRAVITY_CATALOG_KEY, CODEX_CATALOG_KEY, CUSTOM_CATALOG_KEY, CUSTOM_PROVIDER_ID, fetchCustomCatalog, INPROC_BACKUP_CONFIG_KEY, INPROC_CONFIG_KEY, INPROC_CREDENTIAL_PREFIX, INPROC_FAST_CONFIG_KEY, INPROC_PORT_NAME, INPROC_VOICE_KEY, INPROC_VOICE_MODEL_KEY, installVoiceHeaderRule, LIVE_MODELS_KEY, modelCredential, OPENDESIGN_BASE_URL, OPENDESIGN_CATALOG_KEY, OPENDESIGN_PROVIDER_ID, pickCredentials, resolveVoiceKey, STEPFUN_PROVIDER_ID, type StoredCredential,
} from "../inproc/shared.js";
import { isObjectValue as isRecord } from "../../../shared/record.js";
import { CORE_SETTING_KEYS } from "../shared/core-settings.js";
import { CONNECTION_PREFIX, credentialContents, credentialFingerprint, modelConfig, readConnections, saveModelRole, withModelSettings } from "../shared/connections.js";
import { ensureInprocDocument } from "./inproc-document.js";

// WHY: unless the previous host explicitly quiesced, reconnect on worker restart to recover work.
export const HOST_RECOVERY_KEY = "inproc_recovery_pending";
const IDLE_MS = 15_000;

const LIVE_LIST_FRESH_MS = 10 * 60_000;

const LIVE_LIST_ANSWER_MS = 25_000;

const CATALOG_KEYS = [
  CODEX_CATALOG_KEY,
  CUSTOM_CATALOG_KEY,
  OPENDESIGN_CATALOG_KEY,
  ANTIGRAVITY_CATALOG_KEY,
  LIVE_MODELS_KEY,
] as const;

const MODEL_FIXED_KEYS = [
  INPROC_CONFIG_KEY,
  INPROC_FAST_CONFIG_KEY,
  INPROC_BACKUP_CONFIG_KEY,
  ...CATALOG_KEYS,
] as const;

const CATALOG_REFRESH_FIXED_KEYS = [
  INPROC_CONFIG_KEY,
  CUSTOM_CATALOG_KEY,
  OPENDESIGN_CATALOG_KEY,
] as const;

const STEPFUN_CREDENTIAL_KEY = `${INPROC_CREDENTIAL_PREFIX}${STEPFUN_PROVIDER_ID}`;

const VOICE_FIXED_KEYS = [
  INPROC_VOICE_KEY,
  INPROC_VOICE_MODEL_KEY,
  STEPFUN_CREDENTIAL_KEY,
] as const;

const STARTUP_FIXED_KEYS = [
  ...CORE_SETTING_KEYS,
  ...MODEL_FIXED_KEYS,
  INPROC_VOICE_KEY,
  INPROC_VOICE_MODEL_KEY,
] as const;

interface CoalescedRunner {
  readonly pending: boolean;
  run(): Promise<void>;
}

interface StartupSnapshot {
  stored: Record<string, unknown>;
  version: number;
  port: chrome.runtime.Port;
}

function createCoalescedRunner(fn: () => Promise<void>): CoalescedRunner {
  let queued: Promise<void> | null = null;
  let running: Promise<void> | null = null;
  return {
    get pending() { return queued !== null || running !== null; },
    run(): Promise<void> {
      if (queued) return queued;
      const prev = running;
      // WHY: defer one microtask so bursts in the same turn collapse into a single read while changes during an in-flight read trigger one follow-up pass.
      const task: Promise<void> = Promise.resolve().then(async () => {
        if (prev) await prev;
        if (queued === task) queued = null;
        await fn();
      });
      queued = task;
      const tracked = task.catch(() => {}).finally(() => {
        if (running === tracked) running = null;
      });
      running = tracked;
      return task;
    },
  };
}

function isDynamicUplinkKey(key: string): boolean {
  return key.startsWith(INPROC_CREDENTIAL_PREFIX) || key.startsWith(CONNECTION_PREFIX);
}

function isModelConfigKey(key: string): boolean {
  return key === INPROC_CONFIG_KEY || key === INPROC_FAST_CONFIG_KEY || key === INPROC_BACKUP_CONFIG_KEY || isDynamicUplinkKey(key);
}

function isCatalogKey(key: string): boolean {
  return (CATALOG_KEYS as readonly string[]).includes(key);
}

function isVoiceKey(key: string): boolean {
  return key === INPROC_VOICE_KEY || key === INPROC_VOICE_MODEL_KEY || key === STEPFUN_CREDENTIAL_KEY;
}

function pickSelectedStorage(all: Record<string, unknown>, fixedKeys: readonly string[]): Record<string, unknown> {
  const fixed = new Set(fixedKeys);
  const selected: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(all)) {
    if (fixed.has(key) || isDynamicUplinkKey(key)) selected[key] = value;
  }
  return selected;
}

function pickFixedStorage(stored: Record<string, unknown>, fixedKeys: readonly string[]): Record<string, unknown> {
  const selected: Record<string, unknown> = {};
  for (const key of fixedKeys) {
    if (Object.hasOwn(stored, key) && stored[key] !== undefined) selected[key] = stored[key];
  }
  return selected;
}

function buildModelConfigMessage(stored: Record<string, unknown>): Record<string, unknown> {
  return {
    type: "inproc_config",
    config: stored[INPROC_CONFIG_KEY] ?? null,
    fast: stored[INPROC_FAST_CONFIG_KEY] ?? null,
    backup: stored[INPROC_BACKUP_CONFIG_KEY] ?? null,
    connections: Object.fromEntries(readConnections(stored)),
    credentials: pickCredentials(Object.entries(stored)),
    codexCatalog: stored[CODEX_CATALOG_KEY],
    customCatalog: stored[CUSTOM_CATALOG_KEY],
    opendesignCatalog: stored[OPENDESIGN_CATALOG_KEY],
    antigravityCatalog: stored[ANTIGRAVITY_CATALOG_KEY],
    liveModels: stored[LIVE_MODELS_KEY],
  };
}

async function readVoiceStorage(): Promise<Record<string, unknown>> {
  return await chrome.storage.local.get([...VOICE_FIXED_KEYS]);
}

export interface UplinkHandlers {
  occupied?(): boolean;
  onSleep?(): void;
  onServerMessage(msg: ServerMessage): void;
  onConnState(state: ConnState, detail?: string): void;
}

export class Uplink {
  private readonly handlers: UplinkHandlers;
  private link: { phase: "idle" | "opening" } | {
    phase: "handshaking" | "connected"; port: chrome.runtime.Port;
  } = { phase: "idle" };
  private get inprocPort(): chrome.runtime.Port | null { return "port" in this.link ? this.link.port : null; }
  private retryAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private connectStarted = 0;
  private catalogRefreshPending: Promise<void> | null = null;
  private lastCatalogRefreshAt = 0;
  private readonly liveListAsked = new Map<string, number>();
  private readonly liveListWaiting = new Map<string, (results: unknown) => void>();
  private readonly credentialEpoch = new Map<string, number>();
  private liveListSaved = Promise.resolve();
  private watchingStorage = false;
  private dynamicKeysSeeded = false;
  private dynamicKeysSeed: Promise<Record<string, unknown>> | null = null;
  private removedDuringSeed: Set<string> | null = null;
  private readonly knownDynamicKeys = new Set<string>();
  private modelStorageVersion = 0;
  private catalogVersion = 0;
  private coreVersion = 0;
  private voiceVersion = 0;
  private voiceSnapshot?: Record<string, unknown>;
  private lastPushedConfigPort: chrome.runtime.Port | null = null;
  private lastPushedConfigVersion = -1;
  private readonly modelConfigPush: CoalescedRunner;
  private readonly modelCatalogPush: CoalescedRunner;
  private readonly coreSettingsPush: CoalescedRunner;
  private readonly voiceKeyPush: CoalescedRunner;

  constructor(handlers: UplinkHandlers) {
    this.handlers = handlers;
    this.modelConfigPush = createCoalescedRunner(() => this.flushModelConfig());
    this.modelCatalogPush = createCoalescedRunner(() => this.flushModelCatalog());
    this.coreSettingsPush = createCoalescedRunner(() => this.flushCoreSettings());
    this.voiceKeyPush = createCoalescedRunner(() => this.flushVoiceKey());
  }

  private lastUse = Date.now();
  private closing: Promise<void> | null = null;
  private idleCheckTimer: ReturnType<typeof setTimeout> | null = null;

  touch(): void {
    this.lastUse = Date.now();
    this.clearIdleCheckTimer();
  }

  noteIdleHint(): void {
    this.scheduleIdleProbe();
  }

  private clearIdleCheckTimer(): void {
    if (this.idleCheckTimer === null) return;
    clearTimeout(this.idleCheckTimer);
    this.idleCheckTimer = null;
  }

  private canSleep(port: chrome.runtime.Port): boolean {
    return this.link.phase === "connected" && this.inprocPort === port && !!this.handlers.occupied
      && !this.handlers.occupied() && !this.catalogRefreshPending && !this.liveListWaiting.size && !this.readyWaiters.size;
  }

  private scheduleIdleProbe(): void {
    this.clearIdleCheckTimer();
    const port = this.inprocPort;
    if (!port || !this.canSleep(port)) return;
    const remaining = Math.max(0, IDLE_MS - (Date.now() - this.lastUse));
    this.idleCheckTimer = setTimeout(() => {
      this.idleCheckTimer = null;
      this.probeIdleSleep();
    }, remaining);
  }

  private probeIdleSleep(): void {
    const port = this.inprocPort;
    if (!port || !this.canSleep(port)) return;
    if (Date.now() - this.lastUse < IDLE_MS) {
      this.scheduleIdleProbe();
      return;
    }
    // WHY: trigger inproc prepareSleep() right at the 15s idle threshold instead of waiting up to INPROC_KEEPALIVE_MS for the next heartbeat.
    try {
      port.postMessage({ type: "inproc_sleep_check" });
    } catch {
    }
  }

  private sleepIfIdle(port: chrome.runtime.Port): void {
    if (!this.canSleep(port) || Date.now() - this.lastUse < IDLE_MS) return;

    // WHY: detach before closing so the disconnect callback cannot resurrect a sleeping host.
    this.clearIdleCheckTimer();
    this.clearReconnectTimer();
    this.teardown();
    this.closing = this.closeIdleHost();
    this.handlers.onSleep?.();
  }

  private async closeIdleHost(): Promise<void> {
    try {
      await chrome.offscreen.closeDocument();
      await chrome.storage.local.set({ [HOST_RECOVERY_KEY]: false });
    } catch {
      // WHY: A failed close may have left a live host. Reattach instead of abandoning its state.
      this.wake();
    } finally { this.closing = null; }
  }

  start(options: { defer?: boolean } = {}): void {
    if (!this.watchingStorage) {
      this.watchingStorage = true;
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== "local") return;
        const keys = Object.keys(changes);
        for (const key of keys) {
          if (isDynamicUplinkKey(key)) {
            if (changes[key]?.newValue === undefined) {
              this.knownDynamicKeys.delete(key);
              this.removedDuringSeed?.add(key);
            } else {
              this.knownDynamicKeys.add(key);
              this.removedDuringSeed?.delete(key);
            }
          }
          if (key.startsWith(INPROC_CREDENTIAL_PREFIX)) this.credentialChanged(key.slice(INPROC_CREDENTIAL_PREFIX.length), changes[key]!);
        }

        const modelChanged = keys.some(isModelConfigKey);
        const catalogChanged = keys.some(isCatalogKey);
        if (modelChanged || catalogChanged) this.modelStorageVersion += 1;

        if (modelChanged) void this.pushModelConfig().catch(() => {});
        if (catalogChanged) {
          this.catalogVersion++;
          void this.pushModelCatalog().catch(() => {});
        }
        if (keys.some((key) => CORE_SETTING_KEYS.includes(key))) {
          this.coreVersion++;
          void this.pushCoreSettings().catch(() => {});
        }
        if (keys.some(isVoiceKey)) {
          this.voiceVersion++;
          this.voiceSnapshot = undefined;
          void this.pushVoiceKey().catch(() => {});
        }
      });
    }
    if (!options.defer) this.wake();
  }

  wake(): void {
    this.touch();
    if (this.link.phase === "idle") void this.connectInproc();
  }

  async recover(): Promise<void> {
    if (this.link.phase !== "idle" || this.closing) return;
    const stored = await chrome.storage.local.get(HOST_RECOVERY_KEY);
    if (stored[HOST_RECOVERY_KEY] === true && !this.closing) this.wake();
  }

  private catalogApplied = false;
  private readonly readyWaiters = new Set<() => void>();

  ready(timeoutMs = 5_000): Promise<boolean> {
    this.wake();
    if (this.link.phase === "connected" && this.catalogApplied) return Promise.resolve(true);
    return new Promise(resolve => {
      const done = () => {
        clearTimeout(timer);
        this.readyWaiters.delete(done);
        resolve(this.link.phase === "connected" && this.catalogApplied);
      };
      const timer = setTimeout(done, timeoutMs);
      this.readyWaiters.add(done);
    });
  }

  async ensureInprocPort(timeoutMs: number): Promise<boolean> {
    this.touch();
    if (this.inprocPort) return true;
    this.wake();
    const deadline = Date.now() + timeoutMs;

    while (!this.inprocPort && Date.now() < deadline) {
      if (this.link.phase === "idle") this.wake();
      await new Promise((done) => setTimeout(done, 50));
    }

    return Boolean(this.inprocPort);
  }

  retry(): void {
    this.retryAttempt = 0;
    this.clearReconnectTimer();
    if (this.link.phase === "opening") return;
    this.teardown();
    void this.connectInproc();
  }

  sendClientMessage(msg: ClientMessage): boolean {
    try {
      if (this.inprocPort) {
        this.touch();
        this.inprocPort.postMessage(msg);

        return true;
      }
    } catch {
      return false;
    }

    return false;
  }

  private teardown(): void {
    this.clearIdleCheckTimer();
    const port = this.inprocPort;
    this.link = { phase: "idle" };
    this.catalogApplied = false;
    if (this.lastPushedConfigPort === port) this.lastPushedConfigPort = null;
    try {
      port?.disconnect();
    } catch {
    }

    for (const settle of this.liveListWaiting.values()) settle(null);
    this.liveListWaiting.clear();
    this.lastCatalogRefreshAt = 0;
  }

  private postToPort(port: chrome.runtime.Port, msg: unknown): boolean {
    if (this.inprocPort !== port) return false;
    try {
      this.touch();
      port.postMessage(msg);
      return true;
    } catch {
      return false;
    }
  }

  private postModelConfig(port: chrome.runtime.Port, stored: Record<string, unknown>, readVersion: number): boolean {
    if (this.inprocPort !== port) return false;
    if (this.lastPushedConfigPort === port && readVersion < this.lastPushedConfigVersion) return true;
    if (!this.postToPort(port, buildModelConfigMessage(stored))) return false;
    this.lastPushedConfigPort = port;
    this.lastPushedConfigVersion = readVersion;
    return true;
  }

  private async readUplinkStorage(fixedKeys: readonly string[]): Promise<Record<string, unknown>> {
    const storage = chrome.storage.local;
    if (typeof storage.getKeys === "function") {
      let allKeys: string[] | null = null;
      try {
        allKeys = await storage.getKeys();
      } catch {
        allKeys = null;
      }
      if (Array.isArray(allKeys)) {
        const fixed = new Set(fixedKeys);
        const matched = allKeys.filter((key) => fixed.has(key) || isDynamicUplinkKey(key));
        if (!matched.length) return {};
        return await storage.get(matched);
      }
    }
    if (!this.dynamicKeysSeeded) {
      const all = await this.seedDynamicKeys();
      return pickSelectedStorage(all, fixedKeys);
    }
    const keys = [...new Set([...fixedKeys, ...this.knownDynamicKeys])];
    if (!keys.length) return {};
    return await storage.get(keys);
  }

  private seedDynamicKeys(): Promise<Record<string, unknown>> {
    if (this.dynamicKeysSeed) return this.dynamicKeysSeed;
    const removedDuringSeed = new Set<string>();
    this.removedDuringSeed = removedDuringSeed;
    // WHY: environments without storage.local.getKeys perform one full read to discover existing dynamic keys, then track updates via storage.onChanged.
    const seed = chrome.storage.local.get(null).then((all) => {
      for (const key of Object.keys(all)) {
        if (isDynamicUplinkKey(key) && !removedDuringSeed.has(key)) this.knownDynamicKeys.add(key);
      }
      if (this.watchingStorage) this.dynamicKeysSeeded = true;
      return all;
    }).finally(() => {
      if (this.dynamicKeysSeed === seed) this.dynamicKeysSeed = null;
      if (this.removedDuringSeed === removedDuringSeed) this.removedDuringSeed = null;
    });
    this.dynamicKeysSeed = seed;
    return seed;
  }

  private handleRaw(raw: unknown): void {
    const msg = parseServerMessage(raw);

    if (!msg) return;

    const port = this.inprocPort;
    if (!port) return;
    if (msg.type === "hello_ok") {
      performance.measure("sideagent.startup.ready", { start: this.connectStarted });
      this.retryAttempt = 0;
      this.link = { phase: "connected", port };
      this.handlers.onConnState("connected", msg.model);
      this.catalogApplied = false;
    }

    this.handlers.onServerMessage(msg);
    // WHY: the greeting precedes the catalog. Resolving earlier creates a new conversation instead of resuming the selected one.
    if (msg.type === "conversation_list" && this.inprocPort === port && this.link.phase === "connected") {
      this.catalogApplied = true;
      for (const done of this.readyWaiters) done();
      this.scheduleIdleProbe();
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer === null) return;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
  }

  private handleDisconnect(detail: string | undefined): void {
    this.teardown();
    this.handlers.onConnState("connecting", detail);
    const delay = Math.min(15_000, 1000 * 2 ** this.retryAttempt);
    this.retryAttempt += 1;
    this.clearReconnectTimer();
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;

      void this.connectInproc();
    }, delay);
  }

  private async connectInproc(): Promise<void> {
    if (this.link.phase !== "idle") return;
    const opening = { phase: "opening" } as const;
    this.link = opening;
    this.handlers.onConnState("connecting");
    this.connectStarted = performance.now();

    try {
      if (this.closing) await this.closing;
      if (this.handlers.occupied) await chrome.storage.local.set({ [HOST_RECOVERY_KEY]: true });
      await ensureInprocDocument();
    } catch (err) {
      if (this.link !== opening) return;
      const detail = `助手没有启动：${err instanceof Error ? err.message : String(err)}`;

      this.handleDisconnect(detail);

      return;
    }

    if (this.link !== opening) return;
    const port = chrome.runtime.connect({ name: INPROC_PORT_NAME });
    this.link = { phase: "handshaking", port };
    const keySaves = new Map<string, { cancelled: boolean }>();
    port.onMessage.addListener((raw) => {
      if (this.inprocPort !== port) return;
      if (raw && typeof raw === "object" && raw.type === "inproc_key_cancel" && typeof raw.requestId === "string") {
        const pending = keySaves.get(raw.requestId);
        if (pending) pending.cancelled = true;
        return;
      }
      if (raw && typeof raw === "object" && !Array.isArray(raw) && raw.type === "inproc_key_save") {
        const message = parseClientMessage({ ...raw, type: "model_key_save" });
        if (!message || message.type !== "model_key_save" || keySaves.has(message.requestId)) return;
        const pending = { cancelled: false };
        keySaves.set(message.requestId, pending);
        void withModelSettings(async () => {
          const roles = [INPROC_CONFIG_KEY, INPROC_FAST_CONFIG_KEY, INPROC_BACKUP_CONFIG_KEY];
          const credentialKey = INPROC_CREDENTIAL_PREFIX + message.target.provider;
          const connectionKey = CONNECTION_PREFIX + message.target.provider;
          const stored = await chrome.storage.local.get([...roles, credentialKey, connectionKey]);
          const configs = roles.map(role => modelConfig(stored[role]));
          const connection = modelConfig(stored[connectionKey]);
          const allowed = configs.some(config => JSON.stringify(config) === JSON.stringify(message.target)) || message.target.provider !== "custom" && !!stored[credentialKey] || !!connection && connection.provider === message.target.provider && connection.baseUrl === message.target.baseUrl;
          if (pending.cancelled || this.inprocPort !== port || JSON.stringify(configs) !== message.roles || JSON.stringify(connection) !== message.connection || !allowed || await credentialFingerprint(stored[credentialKey]) !== message.credentialHash) return false;
          if (pending.cancelled || this.inprocPort !== port) return false;
          await chrome.storage.local.set({ [credentialKey]: modelCredential(message.target, message.key) });
          this.knownDynamicKeys.add(credentialKey);
          this.modelStorageVersion += 1;
          return true;
        }).then(async ok => {
          try {
            if (ok) {
              await this.pushModelConfig();
              void this.refreshLiveModels([message.target.provider], true).catch(() => {});
            }
            port.postMessage({ type: "inproc_key_save_result", requestId: message.requestId, ok });
          }
          catch { try { port.postMessage({ type: "inproc_key_save_result", requestId: message.requestId, ok: false }); } catch {  } }
        }, () => { try { port.postMessage({ type: "inproc_key_save_result", requestId: message.requestId, ok: false }); } catch {  } }).finally(() => keySaves.delete(message.requestId));
        return;
      }
      if (isKeepalive(raw)) {
        if (raw.idle === true) this.sleepIfIdle(port);
        return;
      }
      if (isRecord(raw) && raw.type === "inproc_main_model") {
        const next = modelConfig(raw.config);
        if (next) void saveModelRole(INPROC_CONFIG_KEY, next).catch(() => {});
        return;
      }
      this.touch();
      if (isModelList(raw)) { this.liveListWaiting.get(raw.requestId)?.(raw.results); return; }

      if (isCredentialWrite(raw)) void this.persistCredential(raw.providerId, raw.credential);
      else this.handleRaw(raw);
    });
    port.onDisconnect.addListener(() => {
      for (const pending of keySaves.values()) pending.cancelled = true;
      if (this.inprocPort !== port) return;
      this.handleDisconnect(chrome.runtime.lastError?.message ?? "助手断开了");
    });
    performance.measure("sideagent.startup.offscreen", { start: this.connectStarted });
    const settingsStarted = performance.now();
    const snapshotVersion = this.modelStorageVersion;
    const coreVersion = this.coreVersion;
    const voiceVersion = this.voiceVersion;
    const stored = await this.readUplinkStorage(STARTUP_FIXED_KEYS);
    if (this.inprocPort !== port) return;
    if (coreVersion !== this.coreVersion) await this.pushCoreSettings();
    else if (!this.postToPort(port, { type: "inproc_settings", values: pickFixedStorage(stored, CORE_SETTING_KEYS) })) return;
    if (snapshotVersion !== this.modelStorageVersion) {
      if (!await this.sendCurrentModelConfig(port)) return;
    } else if (!this.postModelConfig(port, stored, snapshotVersion)) return;
    // WHY: startup and changes must serialize rule installation as well as messages, even across reconnects.
    if (voiceVersion === this.voiceVersion) this.voiceSnapshot = stored;
    let installing: number;
    do {
      installing = this.voiceVersion;
      await this.pushVoiceKey();
      if (this.inprocPort !== port) return;
    } while (installing !== this.voiceVersion);
    performance.measure("sideagent.startup.settings", { start: settingsStarted });
    if (!this.postToPort(port, { type: "hello", token: "", client: "sidepanel", protocol: PROTOCOL_VERSION })) return;
    void this.startCatalogRefresh(false, { stored, version: snapshotVersion, port });
  }

  refreshCatalogs(force = false): Promise<void> {
    return this.startCatalogRefresh(force);
  }

  private startCatalogRefresh(force: boolean, snapshot?: StartupSnapshot): Promise<void> {
    if (this.catalogRefreshPending) return this.catalogRefreshPending;
    if (!force && Date.now() - this.lastCatalogRefreshAt < 30_000) return Promise.resolve();
    this.lastCatalogRefreshAt = Date.now();
    this.catalogRefreshPending = this.runCatalogRefresh(snapshot).finally(() => {
      this.catalogRefreshPending = null;
      this.scheduleIdleProbe();
    });
    return this.catalogRefreshPending;
  }

  private async runCatalogRefresh(snapshot?: StartupSnapshot): Promise<void> {
    const reused = Boolean(snapshot && snapshot.version === this.modelStorageVersion);
    const stored = reused ? snapshot!.stored : await this.readUplinkStorage(CATALOG_REFRESH_FIXED_KEYS);
    const connections = readConnections(stored);
    const credentials = pickCredentials(Object.entries(stored));
    const customBaseUrl = connections.get(CUSTOM_PROVIDER_ID)?.baseUrl
      ?? (modelConfig(stored[INPROC_CONFIG_KEY])?.provider === CUSTOM_PROVIDER_ID ? modelConfig(stored[INPROC_CONFIG_KEY])?.baseUrl : undefined);
    const tasks: Promise<void>[] = [];
    if (customBaseUrl) {
      const cred = credentials[CUSTOM_PROVIDER_ID];
      const key = cred?.type === "api_key" ? cred.key ?? "" : "";
      tasks.push(refreshStoredCatalog(CUSTOM_CATALOG_KEY, customBaseUrl, key, stored[CUSTOM_CATALOG_KEY], async () => {
        const latest = await chrome.storage.local.get([CONNECTION_PREFIX + CUSTOM_PROVIDER_ID, INPROC_CONFIG_KEY]);
        const activeUrl = readConnections(latest).get(CUSTOM_PROVIDER_ID)?.baseUrl
          ?? (modelConfig(latest[INPROC_CONFIG_KEY])?.provider === CUSTOM_PROVIDER_ID ? modelConfig(latest[INPROC_CONFIG_KEY])?.baseUrl : undefined);
        return activeUrl === customBaseUrl;
      }));
    }
    const opendesignCred = credentials[OPENDESIGN_PROVIDER_ID];
    if (opendesignCred?.type === "api_key" && opendesignCred.key) {
      tasks.push(refreshStoredCatalog(OPENDESIGN_CATALOG_KEY, OPENDESIGN_BASE_URL, opendesignCred.key, stored[OPENDESIGN_CATALOG_KEY], async () => {
        const latest = await chrome.storage.local.get(INPROC_CREDENTIAL_PREFIX + OPENDESIGN_PROVIDER_ID);
        const current = pickCredentials(Object.entries(latest))[OPENDESIGN_PROVIDER_ID];
        return current?.type === "api_key" && Boolean(current.key);
      }));
    }
    tasks.push(this.runRefreshLiveModels(
      Object.keys(credentials),
      false,
      reused ? { port: snapshot!.port, version: snapshot!.version } : undefined,
    ).then(() => {}));
    await Promise.all(tasks);
  }

  private credentialChanged(providerId: string, change: chrome.storage.StorageChange): void {
    if (credentialContents(change.oldValue, true) === credentialContents(change.newValue, true)) return;
    this.liveListAsked.delete(providerId);
    this.credentialEpoch.set(providerId, (this.credentialEpoch.get(providerId) ?? 0) + 1);
    if (change.oldValue) void this.saveLiveModels({ [providerId]: [] });
  }

  async refreshLiveModels(providers: readonly string[], force = false): Promise<Record<string, boolean>> {
    return this.runRefreshLiveModels(providers, force);
  }

  private async runRefreshLiveModels(
    providers: readonly string[],
    force: boolean,
    synced?: { port: chrome.runtime.Port; version: number },
  ): Promise<Record<string, boolean>> {
    const now = Date.now();
    const due = providers.filter((id) => force || now - (this.liveListAsked.get(id) ?? 0) >= LIVE_LIST_FRESH_MS);
    const fresh = Object.fromEntries(providers.filter((id) => !due.includes(id)).map((id) => [id, true]));

    if (!due.length) return fresh;
    if (!await this.ensureInprocPort(10_000)) return { ...fresh, ...Object.fromEntries(due.map((id) => [id, false])) };
    const configFresh = Boolean(
      synced
      && this.inprocPort === synced.port
      && this.lastPushedConfigPort === synced.port
      && this.lastPushedConfigVersion === synced.version
      && this.modelStorageVersion === synced.version
      && !this.modelConfigPush.pending,
    );
    if (!configFresh) await this.pushModelConfig();
    const requestId = crypto.randomUUID();
    const epochs = new Map(due.map((id) => [id, this.credentialEpoch.get(id)]));
    const answer = await new Promise<unknown>((resolve) => {
      const timer = setTimeout(() => { resolve(null); }, LIVE_LIST_ANSWER_MS);
      this.liveListWaiting.set(requestId, (results) => { clearTimeout(timer); resolve(results); });
      if (this.inprocPort) this.inprocPort.postMessage({ type: "inproc_list_models", requestId, providers: due });
      else this.liveListWaiting.get(requestId)?.(null);
    });
    this.liveListWaiting.delete(requestId);
    const answered: Record<string, unknown> = isRecord(answer) ? answer : Object.fromEntries(due.map((id) => [id, null]));
    // WHY: a list read with the previous account or key must not be shown as the new one's.
    const lists = Object.fromEntries(Object.entries(answered).map(([id, list]) => [id, epochs.get(id) === this.credentialEpoch.get(id) ? list : null]));
    const read = Object.entries(lists).filter(([, list]) => Array.isArray(list));
    for (const id of due) {
      if (Array.isArray(lists[id])) this.liveListAsked.set(id, now);
      else this.liveListAsked.delete(id);
    }
    await this.saveLiveModels(Object.fromEntries(read));

    return { ...fresh, ...Object.fromEntries(Object.entries(lists).map(([id, list]) => [id, Array.isArray(list)])) };
  }

  private saveLiveModels(lists: Record<string, unknown>): Promise<void> {
    this.liveListSaved = this.liveListSaved.then(async () => {
      const stored = await chrome.storage.local.get(LIVE_MODELS_KEY);
      const before: Record<string, unknown> = isRecord(stored[LIVE_MODELS_KEY]) ? stored[LIVE_MODELS_KEY] : {};
      const changed = Object.entries(lists).filter(([id, list]) => JSON.stringify(before[id] ?? []) !== JSON.stringify(list));

      if (changed.length) await chrome.storage.local.set({ [LIVE_MODELS_KEY]: { ...before, ...Object.fromEntries(changed) } });
    }).catch((error: unknown) => { console.debug("[sideagent]", "model lists were not saved", error instanceof Error ? error.message : String(error)); });

    return this.liveListSaved;
  }

  private pushModelConfig(): Promise<void> {
    if (!this.inprocPort) return Promise.resolve();
    return this.modelConfigPush.run();
  }

  private async flushModelConfig(): Promise<void> {
    const port = this.inprocPort;
    if (!port) return;
    await this.sendCurrentModelConfig(port);
  }

  private async sendCurrentModelConfig(port: chrome.runtime.Port): Promise<boolean> {
    // WHY: a catalog-only message can supersede a full configuration read without pushing another full configuration.
    while (port === this.inprocPort) {
      const version = this.modelStorageVersion;
      const catalogVersion = this.catalogVersion;
      const stored = await this.readUplinkStorage(MODEL_FIXED_KEYS);
      if (catalogVersion === this.catalogVersion) return this.postModelConfig(port, stored, version);
    }
    return false;
  }

  private pushModelCatalog(): Promise<void> {
    if (!this.inprocPort) return Promise.resolve();
    return this.modelCatalogPush.run();
  }

  private async flushModelCatalog(): Promise<void> {
    const port = this.inprocPort;
    if (!port) return;
    const version = this.catalogVersion;
    const stored = await chrome.storage.local.get([...CATALOG_KEYS]);
    if (version !== this.catalogVersion) return;
    this.postToPort(port, {
      type: "inproc_catalog",
      codexCatalog: stored[CODEX_CATALOG_KEY],
      customCatalog: stored[CUSTOM_CATALOG_KEY],
      opendesignCatalog: stored[OPENDESIGN_CATALOG_KEY],
      antigravityCatalog: stored[ANTIGRAVITY_CATALOG_KEY],
      liveModels: stored[LIVE_MODELS_KEY],
    });
  }

  private pushCoreSettings(): Promise<void> {
    if (!this.inprocPort) return Promise.resolve();
    return this.coreSettingsPush.run();
  }

  private async flushCoreSettings(): Promise<void> {
    const port = this.inprocPort;
    if (!port) return;
    const values = await chrome.storage.local.get(CORE_SETTING_KEYS);
    this.postToPort(port, { type: "inproc_settings", values });
  }

  private pushVoiceKey(): Promise<void> {
    return this.voiceKeyPush.run();
  }

  private async flushVoiceKey(): Promise<void> {
    const version = this.voiceVersion;
    const snapshot = this.voiceSnapshot;
    this.voiceSnapshot = undefined;
    const stored = snapshot ?? await readVoiceStorage();
    if (version !== this.voiceVersion) return;
    const configured = await installVoiceHeaderRule(resolveVoiceKey(Object.entries(stored))).catch(() => false);
    const port = this.inprocPort;
    if (port && version === this.voiceVersion) this.postToPort(port, { type: "inproc_voice", configured, model: stored[INPROC_VOICE_MODEL_KEY] });
  }

  private async persistCredential(providerId: string, credential: StoredCredential | null): Promise<void> {
    const key = `${INPROC_CREDENTIAL_PREFIX}${providerId}`;

    if (credential) {
      await chrome.storage.local.set({ [key]: credential });
      this.knownDynamicKeys.add(key);
    } else {
      await chrome.storage.local.remove(key);
      this.knownDynamicKeys.delete(key);
    }
    this.modelStorageVersion += 1;
  }

}

function isModelList(raw: unknown): raw is { type: "inproc_model_list"; requestId: string; results: unknown } {
  return isRecord(raw) && raw.type === "inproc_model_list" && typeof raw.requestId === "string";
}

function isKeepalive(raw: unknown): raw is { type: "inproc_keepalive"; idle?: boolean } {
  return typeof raw === "object" && raw !== null && "type" in raw && raw.type === "inproc_keepalive";
}

function isCredentialWrite(raw: unknown): raw is { type: "inproc_credential"; providerId: string; credential: StoredCredential | null } {
  return typeof raw === "object" && raw !== null && "type" in raw && raw.type === "inproc_credential" && "providerId" in raw && typeof raw.providerId === "string";
}

async function refreshStoredCatalog(
  storageKey: string,
  baseUrl: string,
  apiKey: string,
  previous: unknown,
  stillValid: () => Promise<boolean>,
): Promise<void> {
  try {
    const catalog = await fetchCustomCatalog(baseUrl, apiKey, AbortSignal.timeout(15_000));
    if (!catalog.models.length || JSON.stringify(previous) === JSON.stringify(catalog)) return;
    if (!(await stillValid())) return;
    await chrome.storage.local.set({ [storageKey]: catalog });
  } catch {
  }
}
