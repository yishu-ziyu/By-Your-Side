import {
  PROTOCOL_VERSION,
  STORAGE_SCHEMA_VERSION,
  parseServerMessage,
  parseClientMessage,
  type ClientMessage,
  type ServerMessage,
} from "../../../shared/protocol.js";
import type { ConnState, TransportKind } from "../relay.js";
import {
  ANTIGRAVITY_CATALOG_KEY, CODEX_CATALOG_KEY, CUSTOM_CATALOG_KEY, CUSTOM_PROVIDER_ID, fetchCustomCatalog, INPROC_BACKUP_CONFIG_KEY, INPROC_CONFIG_KEY, INPROC_CREDENTIAL_PREFIX, INPROC_FAST_CONFIG_KEY, INPROC_DOCUMENT, INPROC_PORT_NAME, INPROC_VOICE_KEY, INPROC_VOICE_MODEL_KEY, installVoiceHeaderRule, LIVE_MODELS_KEY, modelCredential, OPENDESIGN_BASE_URL, OPENDESIGN_CATALOG_KEY, OPENDESIGN_PROVIDER_ID, pickCredentials, resolveVoiceKey, type StoredCredential,
} from "../inproc/shared.js";
import { isObjectValue as isRecord } from "../../../shared/record.js";
import { CORE_SETTING_KEYS } from "../shared/core-settings.js";
import { CONNECTION_PREFIX, credentialContents, credentialFingerprint, modelConfig, readConnections, withModelSettings } from "../shared/connections.js";

const LIVE_LIST_FRESH_MS = 10 * 60_000;

const LIVE_LIST_ANSWER_MS = 25_000;

export interface UplinkHandlers {
  onServerMessage(msg: ServerMessage): void;
  onConnState(state: ConnState, transport: TransportKind | undefined, detail?: string): void;
}

export class Uplink {
  private readonly handlers: UplinkHandlers;
  private link: { phase: "idle" | "opening" | "blocked" } | {
    phase: "handshaking" | "connected" | "rejected"; port: chrome.runtime.Port;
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

  constructor(handlers: UplinkHandlers) {
    this.handlers = handlers;
  }

  start(): void {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "local") return;
      const keys = Object.keys(changes);
      for (const key of keys) if (key.startsWith(INPROC_CREDENTIAL_PREFIX)) this.credentialChanged(key.slice(INPROC_CREDENTIAL_PREFIX.length), changes[key]!);

      if (keys.some((key) => key === INPROC_CONFIG_KEY || key === INPROC_FAST_CONFIG_KEY || key === INPROC_BACKUP_CONFIG_KEY || key.startsWith(INPROC_CREDENTIAL_PREFIX) || key.startsWith(CONNECTION_PREFIX))) void this.pushModelConfig();
      if (keys.includes(CODEX_CATALOG_KEY) || keys.includes(CUSTOM_CATALOG_KEY) || keys.includes(OPENDESIGN_CATALOG_KEY) || keys.includes(ANTIGRAVITY_CATALOG_KEY) || keys.includes(LIVE_MODELS_KEY)) void this.pushModelCatalog();

      if (keys.some((key) => CORE_SETTING_KEYS.includes(key))) void this.pushCoreSettings();

      if (keys.some((key) => key === INPROC_VOICE_KEY || key === INPROC_VOICE_MODEL_KEY || key.startsWith(INPROC_CREDENTIAL_PREFIX))) void this.pushVoiceKey();
    });
    void this.connectInproc();
  }
  wake(): void { if (this.link.phase === "idle") void this.connectInproc(); }

  async ensureInprocPort(timeoutMs: number): Promise<boolean> {
    if (this.inprocPort) return true;
    this.wake();
    const deadline = Date.now() + timeoutMs;

    while (!this.inprocPort && this.link.phase !== "blocked" && Date.now() < deadline) {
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
        this.inprocPort.postMessage(msg);

        return true;
      }
    } catch {
      return false;
    }

    return false;
  }

  private teardown(): void {
    const port = this.inprocPort;
    this.link = { phase: "idle" };
    try {
      port?.disconnect();
    } catch {
    }

    if (!this.liveListWaiting.size) return;
    for (const settle of this.liveListWaiting.values()) settle(null);
    this.liveListWaiting.clear();
    this.lastCatalogRefreshAt = 0;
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
      this.handlers.onConnState("connected", "inproc", msg.model);
    } else if (msg.type === "hello_error") {
      this.link = { phase: "rejected", port };
    }

    this.handlers.onServerMessage(msg);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer === null) return;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
  }

  private handleDisconnect(detail: string | undefined): void {
    const wasTransport = this.inprocPort ? "inproc" : undefined;
    const rejected = this.link.phase === "rejected";
    this.teardown();

    if (rejected) {
      this.link = { phase: "blocked" };
      this.clearReconnectTimer();
      this.handlers.onConnState("disconnected", wasTransport ?? undefined, detail ?? "助手没有接受连接");

      return;
    }

    this.handlers.onConnState("connecting", undefined, detail);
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
    this.handlers.onConnState("connecting", undefined);
    this.connectStarted = performance.now();

    try {
      const existing = await chrome.runtime.getContexts({ contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT] });

      if (existing.length === 0) {
        await chrome.offscreen.createDocument({ url: INPROC_DOCUMENT, reasons: [chrome.offscreen.Reason.WORKERS, chrome.offscreen.Reason.USER_MEDIA], justification: "Run the agent loop inside the extension and record push-to-talk speech" });
      }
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
          return true;
        }).then(async ok => {
          try { if (ok) await this.pushModelConfig(); port.postMessage({ type: "inproc_key_save_result", requestId: message.requestId, ok }); }
          catch { try { port.postMessage({ type: "inproc_key_save_result", requestId: message.requestId, ok: false }); } catch {  } }
        }, () => { try { port.postMessage({ type: "inproc_key_save_result", requestId: message.requestId, ok: false }); } catch {  } }).finally(() => keySaves.delete(message.requestId));
        return;
      }
      if (isKeepalive(raw)) return;
      if (isModelList(raw)) { this.liveListWaiting.get(raw.requestId)?.(raw.results); return; }

      if (isCredentialWrite(raw)) void persistCredential(raw.providerId, raw.credential);
      else this.handleRaw(raw);
    });
    port.onDisconnect.addListener(() => {
      for (const pending of keySaves.values()) pending.cancelled = true;
      if (this.inprocPort !== port) return;
      this.handleDisconnect(chrome.runtime.lastError?.message ?? "助手断开了");
    });
    performance.measure("sideagent.startup.offscreen", { start: this.connectStarted });
    const settingsStarted = performance.now();
    await this.pushCoreSettings();
    await this.pushModelConfig();
    await this.pushVoiceKey();
    performance.measure("sideagent.startup.settings", { start: settingsStarted });
    if (this.inprocPort !== port) return;
    port.postMessage({ type: "hello", token: "", client: "sidepanel", protocol: PROTOCOL_VERSION, extensionVersion: "0.2.0", storageSchema: STORAGE_SCHEMA_VERSION });
    void this.refreshCatalogs();
  }

  refreshCatalogs(force = false): Promise<void> {
    if (this.catalogRefreshPending) return this.catalogRefreshPending;
    if (!force && Date.now() - this.lastCatalogRefreshAt < 30_000) return Promise.resolve();
    this.lastCatalogRefreshAt = Date.now();
    this.catalogRefreshPending = this.runCatalogRefresh().finally(() => { this.catalogRefreshPending = null; });
    return this.catalogRefreshPending;
  }

  private async runCatalogRefresh(): Promise<void> {
    const stored = await chrome.storage.local.get(null);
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
    tasks.push(this.refreshLiveModels(Object.keys(credentials)).then(() => {}));
    await Promise.all(tasks);
  }

  private credentialChanged(providerId: string, change: chrome.storage.StorageChange): void {
    const renewed = isRecord(change.oldValue) && isRecord(change.newValue) && change.oldValue.type === "oauth" && change.newValue.type === "oauth";

    if (renewed || credentialContents(change.oldValue) === credentialContents(change.newValue)) return;
    this.liveListAsked.delete(providerId);
    this.credentialEpoch.set(providerId, (this.credentialEpoch.get(providerId) ?? 0) + 1);
    if (change.oldValue) void this.saveLiveModels({ [providerId]: [] });
  }

  async refreshLiveModels(providers: readonly string[], force = false): Promise<Record<string, boolean>> {
    const now = Date.now();
    const due = providers.filter((id) => force || now - (this.liveListAsked.get(id) ?? 0) >= LIVE_LIST_FRESH_MS);
    const fresh = Object.fromEntries(providers.filter((id) => !due.includes(id)).map((id) => [id, true]));

    if (!due.length) return fresh;
    if (!await this.ensureInprocPort(10_000)) return { ...fresh, ...Object.fromEntries(due.map((id) => [id, false])) };
    await this.pushModelConfig();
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

  private async pushModelConfig(): Promise<void> {
    if (!this.inprocPort) return;
    const stored = await chrome.storage.local.get(null);
    this.inprocPort?.postMessage({ type: "inproc_config", config: stored[INPROC_CONFIG_KEY] ?? null, fast: stored[INPROC_FAST_CONFIG_KEY] ?? null, backup: stored[INPROC_BACKUP_CONFIG_KEY] ?? null, connections: Object.fromEntries(readConnections(stored)), credentials: pickCredentials(Object.entries(stored)), codexCatalog: stored[CODEX_CATALOG_KEY], customCatalog: stored[CUSTOM_CATALOG_KEY], opendesignCatalog: stored[OPENDESIGN_CATALOG_KEY], antigravityCatalog: stored[ANTIGRAVITY_CATALOG_KEY], liveModels: stored[LIVE_MODELS_KEY] });
  }

  private async pushModelCatalog(): Promise<void> {
    const stored = await chrome.storage.local.get([CODEX_CATALOG_KEY, CUSTOM_CATALOG_KEY, OPENDESIGN_CATALOG_KEY, ANTIGRAVITY_CATALOG_KEY, LIVE_MODELS_KEY]);
    this.inprocPort?.postMessage({ type: "inproc_catalog", codexCatalog: stored[CODEX_CATALOG_KEY], customCatalog: stored[CUSTOM_CATALOG_KEY], opendesignCatalog: stored[OPENDESIGN_CATALOG_KEY], antigravityCatalog: stored[ANTIGRAVITY_CATALOG_KEY], liveModels: stored[LIVE_MODELS_KEY] });
  }

  private async pushCoreSettings(): Promise<void> {
    if (!this.inprocPort) return;
    const values = await chrome.storage.local.get(CORE_SETTING_KEYS);
    this.inprocPort?.postMessage({ type: "inproc_settings", values });
  }

  private async pushVoiceKey(): Promise<void> {
    const stored = await chrome.storage.local.get(null);
    const configured = await installVoiceHeaderRule(resolveVoiceKey(Object.entries(stored))).catch(() => false);
    this.inprocPort?.postMessage({ type: "inproc_voice", configured, model: stored[INPROC_VOICE_MODEL_KEY] });
  }

}

function isModelList(raw: unknown): raw is { type: "inproc_model_list"; requestId: string; results: unknown } {
  return isRecord(raw) && raw.type === "inproc_model_list" && typeof raw.requestId === "string";
}

function isKeepalive(raw: unknown): raw is { type: "inproc_keepalive" } {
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

async function persistCredential(providerId: string, credential: StoredCredential | null): Promise<void> {
  const key = `${INPROC_CREDENTIAL_PREFIX}${providerId}`;

  if (credential) await chrome.storage.local.set({ [key]: credential });
  else await chrome.storage.local.remove(key);
}
