import { mountReadingVoice } from './reading-voice.js';
import { mountDictationSettings } from "./dictation.js";
import { createDraftRevisionGuard } from "./draft-revision.js";
import type { AuthEvent, AuthInteraction, AuthPrompt, Credential } from "@earendil-works/pi-ai";
import { Check, ChevronDown, ChevronRight, CircleCheck, createElement as icon, KeyRound, Link, Play, Search, X } from "lucide";
import { createSettingsCatalog, DEFAULT_MODELS, FEATURED_PROVIDERS, PROBE_TIMEOUT_MS, type ProviderChoice } from "../shared/provider-catalog.js";
import type { ModelRuntime } from "../inproc/model-runtime.js";
import { CODEX_CATALOG_TTL_MS, codexIdentity, fetchCodexCatalog, readCodexCatalog } from "../inproc/codex-catalog.js";
import { ANTIGRAVITY_CONNECTOR_COMMAND, ANTIGRAVITY_CONNECTOR_URL, ANTIGRAVITY_MISSING_HOST, ANTIGRAVITY_SETUP_URL, connectAntigravity, readAntigravityCatalog } from "../shared/antigravity-client.js";
import {
  ANTIGRAVITY_CATALOG_KEY, ANTIGRAVITY_ID, CODEX_CATALOG_KEY, CUSTOM_CATALOG_KEY, CUSTOM_PROVIDER_ID, OPENDESIGN_BASE_URL, OPENDESIGN_CATALOG_KEY, OPENDESIGN_PROVIDER_ID, fetchCustomCatalog, readCustomCatalog, type CustomCatalog, INPROC_BACKUP_CONFIG_KEY, INPROC_CONFIG_KEY, INPROC_CREDENTIAL_PREFIX, INPROC_FAST_CONFIG_KEY, INPROC_VOICE_KEY, INPROC_VOICE_MODEL_KEY, LIVE_MODELS_KEY, pickCredentials, REFRESH_LIVE_MODELS, modelCredential, resolveVoiceKey, resolveVoiceModel,
  type InprocModelConfig, type StoredCredential, type StoredCredentials,
} from "../inproc/shared.js";
import { clearDiagnostics, exportDiagnostics } from "../shared/trace-store.js";
import { CLEAR_CHAT_HISTORY } from "../relay.js";
import { BACKUP_ERROR_KEY, BACKUP_FOLDER, BACKUP_LAST_KEY, BACKUP_STORAGE_KEYS, MAX_BACKUP_BYTES, MEMORY_CHANGED, MEMORY_RESTORED, countBackup, parseBackup, readMemoryDocuments, restoreBackup, writeBrowseSetting, type MemoryBackup } from "../shared/memory-backup.js";
import { SELECTION_BAR_KEY, READING_ALOUD_KEY, isSelectionBarOff, isReadingAloudOn } from "../shared/ask-selection.js";
import { NUDGE_KEY, isNudgeOn, isHttpUrl } from "../shared/nudge.js";
import { BROWSE_ON_KEY, isBrowseOn } from "../shared/browse-habits.js";
import { isMiniAppsOn, MINI_APPS_KEY } from "../shared/mini-apps.js";
import { CONNECTOR_ENABLE_MESSAGE, CONNECTOR_ENABLED_KEY, type ConnectorEnableReply } from "../../../shared/connector.js";
import { isVoiceDiagnosticsOn, VOICE_DIAGNOSTICS_KEY } from "../shared/voice-diagnostics.js";
import { PTT_LAB_KEY, VOICE_CHAT_LAB_KEY, isLabOn } from "../shared/voice-labs.js";
import { isProviderBusyError, isQuotaError, plainError } from "../../../shared/user-facing.js";
import { CONTINUATION_KEY } from '../../../shared/task-continuation.js';
import { EDGE_ENTRY_KEY, isEdgeEntryOff } from "../shared/edge-entry.js";
import { IDLE_CURSOR_KEY, isIdleCursorOff } from "../shared/idle-cursor.js";
import { isPluginOn, OFFICIAL_PLUGINS, PLUGINS_KEY, type PluginId } from "../../../shared/plugins.js";
import { setPlugin } from "../shared/own-plugins.js";
import { mountOwnPlugins } from "./own-plugins.js";
import { CUSTOM_TRANSLATION_STYLE_MAX_CHARS, parseTranslationStyle, TRANSLATION_STYLE_KEY, TRANSLATION_STYLES, type TranslationStyle } from "../../../shared/translation-style.js";
import { isSubscriptionKey, PTT_SPEAK_RESULT, PTT_SPEECH_KEY } from "../shared/ptt.js";
import { OPEN_THREADS_KEY } from "../shared/core-settings.js";
import { ATTENTION_CUES_KEY, isCuesOn } from "../shared/cues.js";
import { DEFAULT_SEND_SHORTCUT, parseSendShortcut, SEND_SHORTCUT_KEY, sendShortcutOptions, type SendShortcut } from "../../../shared/send-shortcut.js";
import { DEFAULT_POINT_SHORTCUT, formatPointShortcut, isDefaultPointShortcut, parsePointShortcut, POINT_SHORTCUT_KEY, recordPointShortcut, type PointShortcut } from "../../../shared/point-mode.js";
import { CUSTOM_PERSONA_MAX_CHARS, DEFAULT_STEP_VOICE, GPT_LIVE_MODEL, isStepVoice, ORB_STYLE_STORAGE_KEY, ORB_STYLES, parseOrbStyle, parseVoicePersona, STEP_REALTIME_MODEL, STEP_VOICE_STORAGE_KEY, STEP_VOICES, VOICE_PERSONA_STORAGE_KEY, VOICE_PERSONAS, type OrbStyle, type VoicePersona } from "../../../shared/voice.js";
import { syncColorScheme, syncColorTone } from "../shared/color-tone.js";
import { renderSettings } from "./view.js";
import { mountSettingsNavigation } from "./navigation.js";
import { mountModelPicker } from "./model-picker.js";
import { backupOptionMeta, describeBackupRole, describeFastRole, describeMainRole, fastOptionMeta, type RoleHint } from "./model-roles.js";
import { notifySettings } from "./feedback.js";
import { confirmAction as confirmSettingsAction } from "../shared/confirm-action.js";
import { mountReadingSettings } from "../shared/reading-settings.js";
import { CONNECTION_PREFIX, modelConfig, optionConfig, readConnectionChecks, readConnections, rememberConnections, reusableCustomApiKey, saveConnection, saveModelRole, updateConnectionCheck, withModelSettings, type ConnectionCheck } from "../shared/connections.js";
import { isObjectValue as isRecord } from "../../../shared/record.js";
import { groupEntries, matchEntry, type Entry } from "./providers.js";
import { providerIcon, providerModelIcon } from "../shared/provider-icon.js";

syncColorTone();
syncColorScheme();

async function writeCredential(providerId: string, credential: Credential | StoredCredential | undefined): Promise<void> {
  const key = `${INPROC_CREDENTIAL_PREFIX}${providerId}`;

  if (credential) await chrome.storage.local.set({ [key]: credential });
  else await chrome.storage.local.remove(key);
}

const catalog = createSettingsCatalog();

let authRuntimePromise: Promise<ModelRuntime> | null = null;

// WHY: deferring model-runtime.js until OAuth login or connection probe keeps pi-ai out of settings.html startup memory (+63.7 MiB -> <10 MiB).
async function getAuthRuntime(providerId?: string): Promise<ModelRuntime> {
  if (!authRuntimePromise) {
    authRuntimePromise = import("../inproc/model-runtime.js").then(({ createModelRuntime }) => createModelRuntime(writeCredential));
  }
  const rt = await authRuntimePromise;
  if (providerId) {
    const cred = credentials[providerId];
    await rt.credentials.load(cred ? { [providerId]: cred } : {});
  } else {
    await rt.credentials.load(credentials);
  }
  return rt;
}

const CUSTOM_CHOICE: ProviderChoice = { id: CUSTOM_PROVIDER_ID, name: "自定义地址", apiKey: true, models: [] };

const choices = [...catalog.providerChoices(), CUSTOM_CHOICE];

const entries = groupEntries(choices);

const svg = (node: Parameters<typeof icon>[0], size = 14) => icon(node, { width: size, height: size, "stroke-width": 1.75, "aria-hidden": "true" });

renderSettings();
mountReadingSettings({ app: document.getElementById("settings-reading-inline")!, inline: true });
void mountDictationSettings();
void mountReadingVoice();

const isText = (value: unknown): value is string => typeof value === "string";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const form = $("provider-form");
const connectionDialog = $<HTMLDialogElement>("connection-dialog");
const connectionClose = $<HTMLButtonElement>("connection-close");
const connectionHeading = $("connection-heading");
let savedConnections = new Map<string, InprocModelConfig>();
let customCatalog: CustomCatalog | null = null;
let opendesignCatalog: CustomCatalog | null = null;
let antigravityCatalog: unknown;
let customCatalogAsked = "";
let opendesignCatalogAsked = false;
type CatalogRefresh = { message: string; pending?: Promise<void> };
const customRefresh: CatalogRefresh = { message: "" };
const opendesignRefresh: CatalogRefresh = { message: "" };
let connectionChecks = new Map<string, ConnectionCheck>();
let liveModels: unknown;
type LiveListState = { phase: "asking" | "read" | "failed"; at: number };
const liveLists = new Map<string, LiveListState>();
// WHY: an account or key can change while its list is being read; that answer belongs to the old one, so ask once more.
const liveListsAgain = new Set<string>();
const LIVE_LIST_REOPEN_MS = 60_000;
let addingConnection = false;

const regionRow = $("region-row");

const oauthRow = $("oauth-row");

const oauthOk = $("oauth-ok");

const oauthLogin = $<HTMLButtonElement>("oauth-login");

const oauthCancel = $<HTMLButtonElement>("oauth-cancel");

const oauthLogout = $<HTMLButtonElement>("oauth-logout");

const oauthState = $("oauth-state");

const oauthFlow = $("oauth-flow");

const baseUrlRow = $("base-url-row");

const baseUrlInput = $<HTMLInputElement>("base-url");

const keySaved = $("key-saved");

const keyRow = $("key-row");

const keyLabel = $("key-label");

const keyInput = $<HTMLInputElement>("api-key");
const keyReason = $("key-reason");
const keyReasonText = $("key-reason-text");
const keyRetry = $<HTMLButtonElement>("key-retry");
const testButton = $<HTMLButtonElement>("model-test");
const fastButton = $<HTMLButtonElement>("model-fast");
const saveButton = $<HTMLButtonElement>("model-save");

const keyTail = $("key-tail");

const modelMeta = $("model-meta");
const codexRefreshButton = $<HTMLButtonElement>("codex-refresh");
let codexCatalog: unknown;
let codexRefreshMessage = "";
let codexRefreshPending: Promise<void> | undefined;
let codexShownIdentity: string | undefined;
let codexDiscoveryModels: string[] = [];

const modelInput = $<HTMLInputElement>("model-id");

const modelOptions = $("model-options");

const modelStatus = $("model-status");

const search = $<HTMLInputElement>("provider-search");

const more = $<HTMLDetailsElement>("provider-more");

const mainSelect = $<HTMLSelectElement>("main-model");

const voiceInput = $<HTMLInputElement>("voice-key");

const voiceClear = $<HTMLButtonElement>("voice-clear");

const speechStatus = $("speech-status");

const speechInput = $<HTMLInputElement>("speech-key");

const speechClear = $<HTMLButtonElement>("speech-clear");

const speakToggle = $<HTMLInputElement>("ptt-speak");

let config: InprocModelConfig | null = null;

let fastConfig: InprocModelConfig | null = null;

const fastSelect = $<HTMLSelectElement>("fast-model");

let backupConfig: InprocModelConfig | null = null;

const backupSelect = $<HTMLSelectElement>("backup-model");

const backupStatus = $("backup-status");

let credentials: StoredCredentials = {};

let selected: ProviderChoice | null = null;

let openKey: string | null = null;

let changingKey = false;
let openedBaseUrl = "";
let openedConnection: InprocModelConfig | null = null;
let openedCredential: unknown;
type ConnectionDraft = { baseUrl: string; key: string; modelId: string; changingKey: boolean; openedBaseUrl: string; openedConnection: InprocModelConfig | null; openedCredential: unknown };
const connectionDrafts = new Map<string, ConnectionDraft>();
type ConnectionEditState = "clean" | "dirty" | "justSaved";
let connectionEdit: ConnectionEditState = "clean";
type ConnectionFormPhase = "idle" | "testing" | "saving";
let formPhase: ConnectionFormPhase = "idle";

function rememberConnectionDraft(): void {
  if (!selected || connectionEdit !== "dirty") return;
  connectionDrafts.set(selected.id, { baseUrl: baseUrlInput.value, key: keyInput.value, modelId: modelInput.value, changingKey, openedBaseUrl, openedConnection, openedCredential });
}

function markConnectionDraft(): void {
  connectionEdit = "dirty";
  renderSaveLabel();
  rememberConnectionDraft();
}

function renderConnectionDraftNotice(): void {
  $("connection-draft-note").hidden = connectionDrafts.size === 0;
}

let login: AbortController | null = null;

let voiceKeySource: "own" | "model" | "" = "";
let speechKeyConfigured = false;

function renderBrowseState(on: boolean): void {
  $("browse-state").textContent = on ? "正在观察：本机记录操作，满足条件时交给模型归纳。" : "已暂停：不再新增记录，已有记录保留。";
}

function renderSpeechState(on: boolean): void {
  $("ptt-speak-state").textContent = on ? speechKeyConfigured ? " 已开启，密钥已保存，尚未验证。" : " 已开启，但缺少订阅密钥。" : " 已关闭。";
}

$("connection-close").append(svg(X, 16));

$("model-toggle").append(svg(ChevronDown));

$("provider-search").before(svg(Search));

oauthOk.append(svg(CircleCheck, 15));

keySaved.querySelector(".key-ic")!.append(svg(KeyRound));

function setStatus(el: HTMLElement, text: string, tone: "ok" | "err" | "busy" | "" = "", detail?: string): void {
  el.textContent = text;
  el.dataset.tone = tone;

  if (!detail) return;
  const details = document.createElement("details");
  details.className = "settings-tech";
  const summary = document.createElement("summary");
  summary.textContent = "技术详情";
  const pre = document.createElement("pre");
  pre.textContent = detail;
  details.append(summary, pre);
  el.append(details);
}

const choiceOf = (providerId: string) => choices.find((c) => c.id === providerId);

const entryOf = (providerId: string) => entries.find((e) => e.members.some((m) => m.id === providerId));

function labelOf(providerId: string): string {
  const entry = entryOf(providerId);
  const region = entry?.members.find((m) => m.id === providerId)?.region;

  return entry ? region ? `${entry.name}（${region}）` : entry.name : providerId;
}

function credentialKind(providerId: string) {
  if (providerId === ANTIGRAVITY_ID) return readAntigravityCatalog(antigravityCatalog) ? "oauth" : "";
  const credential = credentials[providerId];
  if (credential?.type === "oauth") return "oauth";

  return credential?.type === "api_key" && credential.key ? "key" : "";
}

function credentialNote(providerId: string): "已登录" | "已存密钥" | "" {
  const kind = credentialKind(providerId);

  return kind === "oauth" ? "已登录" : kind ? "已存密钥" : "";
}

const connectionCredential = (provider: string) => structuredClone(provider === ANTIGRAVITY_ID ? antigravityCatalog : credentials[provider]);

const connected = (entry: Entry) => entry.members.some((m) => credentialNote(m.id) || m.id === CUSTOM_PROVIDER_ID && savedConnections.has(m.id) || m.id === config?.provider);

interface EntryStatus {
  kind: "use" | "oauth" | "key" | "saved" | "";
  text: string;
  region?: string;
  failed?: boolean;
}

function entryStatus(entry: Entry): EntryStatus {
  const use = entry.members.find(m => m.id === config?.provider);
  const member = use ?? entry.members.find(m => credentialKind(m.id) === "oauth")
    ?? entry.members.find(m => credentialNote(m.id)) ?? entry.members.find(m => savedConnections.has(m.id));
  if (!member) return { kind: "", text: "" };

  const credential = credentialNote(member.id);
  const kind = use ? "use" : credentialKind(member.id) || "saved";
  const check = connectionChecks.get(member.id);
  const state = use && check?.modelId !== config?.modelId ? undefined : check?.state;
  const result = state === "failed" ? "上次连接失败" : state === "passed" ? "上次测试通过" : "尚未验证";
  const text = use ? result : `${credential || "已保存"} · ${result}`;

  return { kind, text, region: member.region, failed: state === "failed" };
}

function statusEl(entry: Entry): HTMLElement {
  const { kind, text, region, failed } = entryStatus(entry);
  const el = document.createElement("span");
  el.className = `st st-${kind || "none"}`;
  if (failed) el.classList.add("st-failed");

  if (!kind) return el;
  if (kind === "key") el.append(svg(KeyRound, 12));
  el.append(entry.members.length > 1 && region ? `${text} · ${region}` : text);

  return el;
}

const representative = (entry: Entry) => (entry.members.find((m) => m.id === config?.provider) ?? entry.members.find((m) => credentialNote(m.id)))?.id ?? entry.key;

function providerRow(entry: Entry, hits: string[]): HTMLElement {
  const isOpen = openKey === entry.key;
  const id = representative(entry);
  const button = document.createElement("button");
  button.type = "button";
  button.className = "provider-option prow";
  button.dataset.provider = id;
  button.dataset.entryKey = entry.key;
  button.setAttribute("aria-expanded", String(isOpen));
  const name = document.createElement("span");
  name.className = "p-name";
  name.append(Object.assign(document.createElement("span"), { textContent: entry.name }));

  if (entry.members.length > 1) name.append(Object.assign(document.createElement("span"), { className: "p-meta", textContent: entry.members.map((m) => m.region).join(" / ") }));

  if (hits.length) name.append(Object.assign(document.createElement("span"), { className: "p-meta p-hit", textContent: hits.length > 1 ? `${hits[0]} 等 ${hits.length} 个` : hits[0] }));
  if (entry.members.some(member => connectionDrafts.has(member.id))) name.append(Object.assign(document.createElement("span"), { className: "p-meta", textContent: " · 有未保存的修改" }));
  const lead = entry.key === CUSTOM_PROVIDER_ID ? Object.assign(document.createElement("span"), { className: "pv pv-glyph" }) : providerIcon(id, entry.name);

  if (entry.key === CUSTOM_PROVIDER_ID) lead.append(svg(Link, 15));
  const chevron = svg(ChevronRight);
  chevron.classList.add("p-chev");
  button.append(lead, name, statusEl(entry), chevron);
  button.addEventListener("click", () => toggle(entry));
  const item = document.createElement("div");
  item.className = `pitem${isOpen ? " is-open" : ""}${entryStatus(entry).kind === "use" ? " is-use" : ""}`;
  item.append(button);

  return item;
}

function groupLabel(text: string): HTMLElement {
  return Object.assign(document.createElement("div"), { className: "grp", textContent: text });
}

function renderProviders(): void {
  const query = search.value.trim();
  const matches = entries.filter((e) => e.key !== CUSTOM_PROVIDER_ID).map((e) => [e, matchEntry(e, choices, query)] as const).filter(([, m]) => m.hit);
  const mine = matches.filter(([e]) => connected(e)).sort(([a], [b]) => Number(entryStatus(b).kind === "use") - Number(entryStatus(a).kind === "use"));
  const rest = matches.filter(([e]) => !connected(e));
  const custom = entries.find((e) => e.key === CUSTOM_PROVIDER_ID)!;
  const customHit = !query || matchEntry(custom, choices, query).hit || !matches.length;

  $("provider-connected").replaceChildren(...mine.length ? mine.map(([e, m]) => providerRow(e, m.models)) : []);
  const offered = addingConnection && query ? matches : rest;
  const subscriptions = offered.filter(([entry]) => entry.members.some(member => choiceOf(member.id)?.oauthLabel));
  const keys = offered.filter(item => !subscriptions.includes(item));
  $("provider-others").replaceChildren(
    ...subscriptions.length ? [groupLabel("用已有订阅登录"), ...subscriptions.map(([entry, match]) => providerRow(entry, match.models))] : [],
    ...keys.length ? [groupLabel("用密钥连接"), ...keys.map(([entry, match]) => providerRow(entry, match.models))] : [],
  );
  const adding = addingConnection || !mine.length;
  $("provider-connected").hidden = addingConnection;
  more.hidden = !offered.length || !adding;
  $("connection-add").textContent = addingConnection ? "返回已添加" : "添加连接";
  $("provider-more-names").replaceChildren(groupLabel(`选择服务商 · ${offered.length}`), Object.assign(document.createElement("span"), {
    className: "more-names", textContent: `${rest.slice(0, 4).map(([e]) => e.name).join("、")}${rest.length > 4 ? ` 等 ${rest.length} 家` : ""}`,
  }));

  if (adding) more.open = true;
  const empty = $("provider-empty");
  empty.hidden = (adding ? offered : mine).length > 0;
  empty.textContent = `没有找到「${query}」。OpenAI 兼容的服务可以用下面的「自定义地址」接入。`;
  $("provider-custom").replaceChildren(...customHit && (adding || connected(custom)) ? [providerRow(custom, [])] : []);

}

function closeForm(restoreFocus = true): void {
  const returnTo = openKey;
  rememberConnectionDraft();
  cancelProbe();
  if (connectionEdit === "justSaved") connectionEdit = "clean";
  login?.abort();
  login = null;
  keyInput.value = "";
  if (connectionDialog.open) connectionDialog.close();
  openKey = null;
  selected = null;
  form.hidden = true;
  closeModelList();
  form.remove();
  renderProviders();
  renderConnectionDraftNotice();
  if (restoreFocus && returnTo && !document.querySelector<HTMLElement>('[data-settings-panel="models"]')?.hidden) {
    [...document.querySelectorAll<HTMLButtonElement>('.provider-option')].find(button => button.dataset.entryKey === returnTo)?.focus();
  }
}

function toggle(entry: Entry): void {
  if (login) return;

  if (openKey === entry.key) {
    closeForm();
    renderProviders();

    return;
  }

  select(choiceOf(representative(entry))!);
}

function defaultModel(choice: ProviderChoice): string {
  const saved = savedConnections.get(choice.id);
  if (saved) return saved.modelId;
  if (config?.provider === choice.id) return config.modelId;

  return FEATURED_PROVIDERS.find((p) => p.id === choice.id)?.defaultModel ?? DEFAULT_MODELS.get(choice.id) ?? choice.models[0] ?? "";
}

function renderRegions(): void {
  const entry = selected && entryOf(selected.id);
  regionRow.hidden = !entry || entry.members.length < 2;

  if (!entry || regionRow.hidden) return;
  regionRow.replaceChildren(...entry.members.map((m) => {
    const button = document.createElement("button");
    button.type = "button";
    button.disabled = formPhase !== "idle";
    button.setAttribute("role", "radio");
    button.setAttribute("aria-checked", String(m.id === selected!.id));
    button.dataset.region = m.id;
    button.append(m.region ?? m.id);

    if (credentialNote(m.id)) button.append(Object.assign(document.createElement("i"), { className: "seg-dot", title: credentialNote(m.id) }));
    button.addEventListener("click", () => { if (!login && formPhase === "idle" && m.id !== selected?.id) select(choiceOf(m.id)!); });

    return button;
  }));
}

function renderCredentialState(): void {
  if (!selected) return;
  const credential = credentials[selected.id];
  const antigravity = selected.id === ANTIGRAVITY_ID;
  const loggedIn = antigravity ? !!readAntigravityCatalog(antigravityCatalog) : credential?.type === "oauth";
  const saved = credential?.type === "api_key" && credential.key ? credential.key : "";

  oauthRow.hidden = !selected.oauthLabel;
  oauthLogin.textContent = loggedIn ? antigravity ? "刷新模型" : "重新登录" : selected.oauthLabel ?? "";
  oauthLogout.textContent = antigravity ? "断开连接" : "退出登录";
  oauthLogin.classList.toggle("btn-primary", !loggedIn);
  oauthLogin.classList.toggle("btn-quiet", loggedIn);
  oauthLogin.hidden = login !== null;
  oauthCancel.hidden = login === null;
  oauthLogout.hidden = !loggedIn || login !== null;
  oauthOk.hidden = !loggedIn || login !== null;

  if (login === null) oauthState.textContent = antigravity
    ? loggedIn ? "已连接本机 Antigravity。" : "需要安装 Antigravity CLI 和 By Your Side 本机连接程序。"
    : loggedIn ? "已登录。" : "点登录后，会打开服务商的页面。在那个页面确认登录。";

  keySaved.hidden = !selected.apiKey || !saved || changingKey;
  keyTail.textContent = saved ? ` · 末四位 ${saved.slice(-4)}` : "";
  keyRow.hidden = !selected.apiKey || loggedIn && !keyInput.value || !!saved && !changingKey;
  $("connection-remove").hidden = selected.id !== CUSTOM_PROVIDER_ID || !savedConnections.has(CUSTOM_PROVIDER_ID);
  keyLabel.textContent = selected.id === CUSTOM_PROVIDER_ID ? "密钥（本机服务可以不填）" : selected.oauthLabel ? "或者填密钥" : "密钥";
  keyInput.placeholder = saved ? "粘贴新密钥。留空就继续用旧的。" : "粘贴密钥";
}

function select(choice: ProviderChoice): void {
  if (login) return;
  rememberConnectionDraft();
  const pending = connectionDrafts.get(choice.id);
  selected = choice;
  openKey = entryOf(choice.id)?.key ?? null;
  changingKey = pending?.changingKey ?? false;
  connectionEdit = pending ? "dirty" : "clean";
  form.hidden = false;
  renderSaveLabel();
  connectionHeading.textContent = labelOf(choice.id);
  connectionDialog.append(form);
  if (!connectionDialog.open) connectionDialog.showModal();
  baseUrlRow.hidden = choice.id !== CUSTOM_PROVIDER_ID;
  baseUrlInput.value = pending?.baseUrl ?? (choice.id === CUSTOM_PROVIDER_ID ? savedConnections.get(CUSTOM_PROVIDER_ID)?.baseUrl ?? (config?.provider === CUSTOM_PROVIDER_ID ? config.baseUrl : "") ?? "" : "");
  openedBaseUrl = pending?.openedBaseUrl ?? baseUrlInput.value;
  openedConnection = pending ? pending.openedConnection : savedConnections.get(choice.id) ?? null;
  openedCredential = pending ? pending.openedCredential : connectionCredential(choice.id);
  keyInput.value = pending?.key ?? "";
  modelInput.value = pending?.modelId ?? defaultModel(choice);
  $("model-toggle").hidden = connectionModels().length === 0;
  syncRefreshControl(choice);
  if (Date.now() - (liveLists.get(choice.id)?.at ?? 0) > LIVE_LIST_REOPEN_MS) void refreshLiveLists([choice.id], true);
  closeModelList();
  oauthFlow.hidden = true;
  oauthFlow.replaceChildren();
  cancelProbe();
  const check = connectionChecks.get(choice.id);
  const savedState = check?.modelId !== modelInput.value ? "尚未验证" : check.state === "passed" ? "上次测试通过" : "上次连接失败，请重试";
  setStatus(modelStatus, pending ? "有未保存的修改，可以继续填写或验证。"
    : savedConnections.has(choice.id) || credentialNote(choice.id) ? `已保存 · ${savedState}。` : "");
  hideKeyReason();
  renderRegions();
  renderCredentialState();
  renderProviders();
}

function activeCustomBaseUrl(): string {
  return (selected?.id === CUSTOM_PROVIDER_ID ? baseUrlInput.value.trim() : "")
    || savedConnections.get(CUSTOM_PROVIDER_ID)?.baseUrl
    || "";
}

function customCatalogModels(baseUrl: string | undefined): CustomCatalog["models"] {
  return baseUrl && customCatalog?.baseUrl === baseUrl ? customCatalog.models : [];
}

function customModelLabel(baseUrl: string | undefined, modelId: string): string {
  return customCatalogModels(baseUrl).find((m) => m.id === modelId)?.name ?? modelId;
}

const modelCount = (choice: ProviderChoice) => {
  const count = choice.id === CUSTOM_PROVIDER_ID
    ? customModelIds(activeCustomBaseUrl()).length
    : choice.models.length + (choice.id === "openai-codex" ? codexDiscoveryModels.length : 0);
  if (choice.id === ANTIGRAVITY_ID) return count ? `账号可用模型 · ${count} 个` : "登录后加载账号可用模型";
  return count ? `列表里有 ${count} 个模型，也可以直接填模型名` : "填模型名";
};

function refreshButtonVisible(choice: ProviderChoice): boolean {
  if (choice.id === "openai-codex") return credentials[choice.id]?.type === "oauth";
  if (choice.id === CUSTOM_PROVIDER_ID) return isHttpUrl(activeCustomBaseUrl());
  if (choice.id === OPENDESIGN_PROVIDER_ID) return Boolean(keyInput.value.trim() || credentialNote(OPENDESIGN_PROVIDER_ID));
  return readsLiveList(choice.id);
}

function refreshStatusMessage(choice: ProviderChoice): string {
  if (choice.id === "openai-codex") return codexRefreshMessage;
  if (choice.id === CUSTOM_PROVIDER_ID) return customRefresh.message;
  if (choice.id === OPENDESIGN_PROVIDER_ID) return opendesignRefresh.message;
  const phase = liveLists.get(choice.id)?.phase;
  if (phase === "failed") return isRecord(liveModels) && Array.isArray(liveModels[choice.id]) && (liveModels[choice.id] as unknown[]).length ? "更新失败，显示上次结果" : "更新失败，显示内置列表";
  return phase === "asking" ? "正在更新" : phase === "read" ? "已更新" : "";
}

function refreshButtonBusy(choice: ProviderChoice): boolean {
  if (choice.id === "openai-codex") return Boolean(codexRefreshPending);
  if (choice.id === CUSTOM_PROVIDER_ID) return Boolean(customRefresh.pending);
  if (choice.id === OPENDESIGN_PROVIDER_ID) return Boolean(opendesignRefresh.pending);
  return liveLists.get(choice.id)?.phase === "asking";
}

function syncRefreshControl(choice: ProviderChoice): void {
  const note = refreshStatusMessage(choice);
  modelMeta.textContent = note ? `${modelCount(choice)} · ${note}` : modelCount(choice);
  codexRefreshButton.hidden = !refreshButtonVisible(choice);
  codexRefreshButton.disabled = refreshButtonBusy(choice);
}

function syncModelChoices(): void {
  for (const fresh of catalog.providerChoices()) {
    const choice = choiceOf(fresh.id);
    if (choice) choice.models = fresh.models;
  }
  if (selected) {
    $("model-toggle").hidden = connectionModels().length === 0;
    syncRefreshControl(selected);
    if (modelOptions.matches(":popover-open")) renderModelList();
  }
  renderProviders();
}

function readsLiveList(providerId: string): boolean {
  return providerId in credentials && choiceOf(providerId)?.liveList === true;
}

async function refreshLiveLists(wanted: readonly string[], force: boolean): Promise<void> {
  if (force) for (const id of wanted) if (liveLists.get(id)?.phase === "asking") liveListsAgain.add(id);
  const ids = wanted.filter((id) => readsLiveList(id) && liveLists.get(id)?.phase !== "asking");
  if (!ids.length) return;
  for (const id of ids) liveLists.set(id, { phase: "asking", at: Date.now() });
  syncModelChoices();
  const answer: unknown = await chrome.runtime.sendMessage({ type: REFRESH_LIVE_MODELS, providers: ids, force }).catch(() => undefined);
  liveModels = (await chrome.storage.local.get(LIVE_MODELS_KEY))[LIVE_MODELS_KEY];
  catalog.applyLiveModels(liveModels);
  for (const id of ids) liveLists.set(id, { phase: isRecord(answer) && answer[id] === true ? "read" : "failed", at: Date.now() });
  syncModelChoices();
  const again = ids.filter((id) => liveListsAgain.delete(id));
  if (again.length) await refreshLiveLists(again, true);
}

async function ensureFreshCodexCredential(credential: StoredCredential, identity: string): Promise<StoredCredential | undefined> {
  if (credential.type !== "oauth" || !credential.refresh || credential.expires > Date.now() + 60_000) return credential;
  const rt = await getAuthRuntime("openai-codex");
  await rt.models.getAuth("openai-codex");
  const key = `${INPROC_CREDENTIAL_PREFIX}openai-codex`;
  const latest = pickCredentials(Object.entries(await chrome.storage.local.get(key)))["openai-codex"];
  if (!latest || await codexIdentity(latest) !== identity) return undefined;
  return latest;
}

async function refreshCodexCatalog(force = false): Promise<void> {
  if (codexRefreshPending) return force ? codexRefreshPending.then(() => refreshCodexCatalog(true)) : codexRefreshPending;
  codexRefreshPending = (async () => {
    const key = `${INPROC_CREDENTIAL_PREFIX}openai-codex`;
    const initial = await chrome.storage.local.get([key, CODEX_CATALOG_KEY]);
    const credential = pickCredentials(Object.entries(initial))["openai-codex"];
    const identity = await codexIdentity(credential);
    if (!credential || !identity) return;
    const cached = readCodexCatalog(initial[CODEX_CATALOG_KEY], identity);
    if (!force && cached && Date.now() - cached.checkedAt < CODEX_CATALOG_TTL_MS) return;
    codexRefreshMessage = "正在更新";
    syncModelChoices();
    try {
      const activeCredential = await ensureFreshCodexCredential(credential, identity);
      if (!activeCredential) return;
      const result = await fetchCodexCatalog(activeCredential, AbortSignal.timeout(15_000));
      const saved = await navigator.locks.request("codex-model-catalog", async () => {
        const current = pickCredentials(Object.entries(await chrome.storage.local.get(key)))["openai-codex"];
        if (await codexIdentity(current) !== identity || current?.type !== "oauth" || activeCredential.type !== "oauth" || current.access !== activeCredential.access) return false;
        await chrome.storage.local.set({ [CODEX_CATALOG_KEY]: result });
        return true;
      });
      if (!saved) return;
      codexRefreshMessage = result.discoveryComplete ? "已更新" : "已更新，未能检查全部新模型";
    } catch (error) {
      const current = pickCredentials(Object.entries(await chrome.storage.local.get(key)))["openai-codex"];
      if (await codexIdentity(current) !== identity) return;
      codexRefreshMessage = cached ? "更新失败，显示上次结果" : "更新失败，显示内置列表";
      console.debug("[sideagent]", "Codex model list unavailable", error instanceof Error ? error.message : String(error));
    } finally {
      codexRefreshPending = undefined;
      syncModelChoices();
    }
  })();
  return codexRefreshPending;
}

codexRefreshButton.addEventListener("click", () => {
  if (!selected) return;
  if (selected.id === "openai-codex") { void refreshCodexCatalog(true); return; }
  if (selected.id === CUSTOM_PROVIDER_ID) {
    const url = activeCustomBaseUrl();
    if (isHttpUrl(url)) void refreshCustomCatalog(url, true, keyInput.value.trim() || undefined);
    return;
  }
  if (selected.id === OPENDESIGN_PROVIDER_ID) {
    void refreshOpenDesignCatalog(true, keyInput.value.trim() || undefined);
    return;
  }
  void refreshLiveLists([selected.id], true);
});

void catalog.loadProviderModels().then(() => {
  syncModelChoices();
}, (error: unknown) => console.debug("[sideagent]", "provider model list unavailable", error));

let modelActive = -1;

let modelFilter = "";

function customModelIds(baseUrl: string | undefined): string[] {
  return customCatalogModels(baseUrl).map((m) => m.id);
}

function refreshCustomCatalog(baseUrl: string, force = false, overrideKey?: string): Promise<void> {
  return refreshCatalog("custom", baseUrl, force, overrideKey);
}

function refreshOpenDesignCatalog(force = false, overrideKey?: string): Promise<void> {
  return refreshCatalog("opendesign", OPENDESIGN_BASE_URL, force, overrideKey);
}

async function refreshCatalog(kind: "custom" | "opendesign", baseUrl: string, force: boolean, overrideKey?: string): Promise<void> {
  const custom = kind === "custom";
  const state = custom ? customRefresh : opendesignRefresh;
  if (state.pending) return force ? state.pending.then(() => refreshCatalog(kind, baseUrl, true, overrideKey)) : state.pending;
  const provider = custom ? CUSTOM_PROVIDER_ID : OPENDESIGN_PROVIDER_ID;
  const credential = credentials[provider];
  const apiKey = overrideKey ?? (custom
    ? reusableCustomApiKey({ provider, modelId: "_", baseUrl }, credential, savedConnections.get(provider)?.baseUrl)
    : credential?.type === "api_key" ? credential.key ?? "" : "");
  if (custom) customCatalogAsked = baseUrl;
  else if (!apiKey) return;
  else opendesignCatalogAsked = true;
  const failed = (empty: boolean) => {
    if (!force) return;
    if ((custom ? customCatalog : opendesignCatalog)?.models.length) state.message = "更新失败，显示上次结果";
    else state.message = custom ? (empty ? "未返回模型" : "更新失败") : "更新失败，显示内置列表";
  };
  state.pending = Promise.resolve().then(async () => {
    const fetched = await fetchCustomCatalog(baseUrl, apiKey, AbortSignal.timeout(PROBE_TIMEOUT_MS));
    if (!fetched.models.length) return failed(true);
    if (custom) {
      customCatalog = fetched;
      catalog.applyCustomCatalog(fetched);
      if (savedConnections.get(provider)?.baseUrl === baseUrl) await chrome.storage.local.set({ [CUSTOM_CATALOG_KEY]: fetched });
    } else {
      opendesignCatalog = fetched;
      catalog.applyOpenDesignCatalog(fetched);
      if (credentials[provider]?.type === "api_key") await chrome.storage.local.set({ [OPENDESIGN_CATALOG_KEY]: fetched });
    }
    if (force) state.message = "已更新";
  }).catch((error: unknown) => {
    failed(false);
    console.debug("[sideagent]", `${kind} model list failed: ${error instanceof Error ? error.message : String(error)}`);
  }).finally(() => {
    state.pending = undefined;
    syncModelChoices();
  });
  if (force) { state.message = "正在更新"; syncModelChoices(); }
  return state.pending;
}

function connectionModels(): string[] {
  const saved = selected && savedConnections.get(selected.id);
  const customBaseUrl = selected?.id === CUSTOM_PROVIDER_ID ? activeCustomBaseUrl() : undefined;
  return [...new Set([...(selected?.models ?? []), ...(selected?.id === "openai-codex" ? codexDiscoveryModels : []), ...(selected?.id === CUSTOM_PROVIDER_ID ? customModelIds(customBaseUrl) : []), ...(saved ? [saved.modelId] : [])])];
}

function renderModelList(): void {
  const models = connectionModels();
  const query = modelFilter.toLowerCase();
  const customBaseUrl = selected?.id === CUSTOM_PROVIDER_ID ? activeCustomBaseUrl() : undefined;
  const shown = query
    ? models.filter((m) => m.toLowerCase().includes(query) || (customBaseUrl ? customModelLabel(customBaseUrl, m).toLowerCase().includes(query) : false))
    : models;

  if (!shown.length) { closeModelList(); modelOptions.replaceChildren(); return; }
  const rows = shown.map((m, i) => {
    const option = document.createElement("div");
    option.className = `combo-opt${m === modelInput.value ? " is-cur" : ""}${i === modelActive ? " is-hi" : ""}`;
    option.setAttribute("role", "option");
    option.setAttribute("aria-selected", String(m === modelInput.value));
    option.dataset.id = m;
    option.append(Object.assign(document.createElement("span"), { textContent: m }));
    const customLabel = customBaseUrl ? customModelLabel(customBaseUrl, m) : "";
    if (customLabel && customLabel !== m) {
      option.append(Object.assign(document.createElement("span"), { className: "d-label-meta", textContent: ` · ${customLabel}` }));
    } else if (selected?.id === "openai-codex" && codexDiscoveryModels.includes(m)) {
      option.append(Object.assign(document.createElement("span"), { className: "d-label-meta", textContent: " · 新模型，先验证连接" }));
    } else if (selected?.id === "openai-codex" && !selected.models.includes(m)) {
      option.append(Object.assign(document.createElement("span"), { className: "d-label-meta", textContent: " · 已保存，未确认当前账号可用" }));
    }

    if (m === modelInput.value) option.append(svg(Check, 13));
    option.addEventListener("mousedown", (event) => { event.preventDefault(); pickModel(m); });

    return option;
  });

  const note = Object.assign(document.createElement("div"), { className: "combo-note" });
  note.textContent = `${shown.length} 个模型`;
  modelOptions.replaceChildren(note, ...rows);
}

function openModelList(): void {
  if (modelOptions.matches(":popover-open") || !selected) return;
  modelFilter = "";
  modelActive = -1;
  renderModelList();
  if (!modelOptions.children.length) return;
  const box = modelInput.getBoundingClientRect();
  const below = innerHeight - box.bottom - 12;
  Object.assign(modelOptions.style, { left: `${box.left}px`, width: `${box.width}px`, maxHeight: `${Math.min(280, Math.max(below, 160))}px`, top: below >= 160 ? `${box.bottom + 4}px` : "auto", bottom: below >= 160 ? "auto" : `${innerHeight - box.top + 4}px` });
  modelOptions.style.transformOrigin = below >= 160 ? "top left" : "bottom left";
  modelOptions.showPopover();
  modelInput.setAttribute("aria-expanded", "true");
  modelOptions.querySelector(".is-cur")?.scrollIntoView({ block: "nearest" });
}

function closeModelList(): void {
  if (modelOptions.matches(":popover-open")) modelOptions.hidePopover();
  modelInput.setAttribute("aria-expanded", "false");
}

function pickModel(id: string): void {
  modelInput.value = id;
  markConnectionDraft();
  closeModelList();
}

modelInput.addEventListener("click", openModelList);

modelInput.addEventListener("blur", closeModelList);

modelInput.addEventListener("input", () => {
  markConnectionDraft();
  openModelList();
  modelFilter = modelInput.value.trim();
  modelActive = -1;
  renderModelList();
});

modelInput.addEventListener("keydown", (event) => {
  if (event.key === "ArrowDown" || event.key === "ArrowUp") openModelList();
  const options = [...modelOptions.querySelectorAll<HTMLElement>(".combo-opt")];

  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    modelActive = Math.max(0, Math.min(options.length - 1, modelActive + (event.key === "ArrowDown" ? 1 : -1)));
    options.forEach((o, i) => o.classList.toggle("is-hi", i === modelActive));
    options[modelActive]?.scrollIntoView({ block: "nearest" });
  } else if (event.key === "Enter" && modelOptions.matches(":popover-open")) {
    event.preventDefault();
    pickModel(options[modelActive]?.dataset.id ?? modelInput.value.trim());
  } else if (event.key === "Escape" && modelOptions.matches(":popover-open")) {
    event.preventDefault();
    event.stopPropagation();
    closeModelList();
  }
});

$("model-toggle").addEventListener("mousedown", (event) => {
  event.preventDefault();

  if (modelOptions.matches(":popover-open")) return closeModelList();
  modelInput.focus();
  openModelList();
});

addEventListener("scroll", closeModelList, { passive: true });

addEventListener("resize", closeModelList);

function draft(): { ok: true; config: InprocModelConfig; key: string } | { ok: false; error: string } {
  if (!selected) return { ok: false, error: "先选一个服务商。" };
  const modelId = modelInput.value.trim();
  if (selected.id === ANTIGRAVITY_ID) {
    if (!credentialNote(selected.id)) return { ok: false, error: "请先用 Google 账号登录。" };
    if (!selected.models.includes(modelId)) return { ok: false, error: "请从账号可用模型中选择。" };
    return { ok: true, config: { provider: selected.id, modelId }, key: "" };
  }

  if (!modelId) return { ok: false, error: "填写模型名称。" };
  const next: InprocModelConfig = { provider: selected.id, modelId };

  if (selected.id === CUSTOM_PROVIDER_ID) {
    const baseUrl = baseUrlInput.value.trim().replace(/\/+$/, "");

    if (!/^https?:\/\/[^/\s]+/i.test(baseUrl)) return { ok: false, error: "服务地址要以 http:// 或 https:// 开头。" };
    next.baseUrl = baseUrl;
  }

  const key = keyInput.value.trim();

  if (!key && !credentials[selected.id] && selected.id !== CUSTOM_PROVIDER_ID) {
    return { ok: false, error: selected.oauthLabel ? "先登录，或填密钥。" : "填密钥。" };
  }

  return { ok: true, config: next, key };
}

const KEY_REJECTED = /\b(401|403)\b|unauthori[sz]ed|invalid.*(api.?key|token)|api.?key.*(not valid|invalid)|API_KEY_INVALID|forbidden/i;

function explainFailure(raw: string): string {
  if (isQuotaError(raw)) return "服务商额度不足。请检查余额或套餐用量。";
  if (isProviderBusyError(raw)) return "服务商正忙或请求太频繁，请稍后再试。";

  return KEY_REJECTED.test(raw) ? "服务商不接受这个密钥。如果密钥没错，就检查它能不能用这个模型。"
    : /\b429\b|rate.?limit|quota|insufficient|余额|额度/i.test(raw) ? "服务商拒绝了请求：额度用完或请求太频繁。稍后再试，或换一个模型。"
      : /\b404\b|model.*(not.*found|does not exist)|不存在/i.test(raw) ? "找不到这个模型，检查模型名称"
        : /connection error|failed to fetch|fetch failed|network|ECONN|ENOTFOUND/i.test(raw) ? "连不上服务商。检查网络后再试一次。"
          : "服务商返回了错误";
}

const probeTimeoutLead = (): string => `${PROBE_TIMEOUT_MS / 1000} 秒内没有收到服务商的回复`;
const TEST_TIMEOUT_REASON = (): string => `${probeTimeoutLead()}。服务商可能正忙。再试一次，或换一个模型。`;
const SAVE_TIMEOUT_REASON = (): string => `${probeTimeoutLead()}，密钥没有保存。原连接和输入都保留，可能是网络或服务繁忙，稍后重试。`;

function renderSaveLabel(): void {
  saveButton.textContent = formPhase === "testing" ? "正在验证…" : formPhase === "saving" ? "正在保存…" : connectionEdit === "justSaved" ? "已保存" : selected && savedConnections.has(selected.id) ? "验证并更新" : "验证并保存";
}

function setFormPhase(phase: ConnectionFormPhase): void {
  formPhase = phase;
  const busy = phase !== "idle";
  const testing = phase === "testing";
  const saving = phase === "saving";
  connectionClose.disabled = saving;
  renderSaveLabel();
  testButton.textContent = testing ? "正在测试…" : "测试连接";
  saveButton.dataset.busy = String(busy);
  testButton.dataset.busy = String(testing);
  if (busy) saveButton.setAttribute("aria-busy", "true");
  else saveButton.removeAttribute("aria-busy");
  if (testing) testButton.setAttribute("aria-busy", "true");
  else testButton.removeAttribute("aria-busy");
  if (busy) closeModelList();
  for (const input of [baseUrlInput, keyInput, modelInput]) input.disabled = busy;
  for (const button of [saveButton, fastButton, testButton, keyRetry, $<HTMLButtonElement>("model-toggle"), $<HTMLButtonElement>("key-change"), $<HTMLButtonElement>("key-delete"), $<HTMLButtonElement>("connection-remove"), oauthLogin, oauthLogout]) button.disabled = busy;
  for (const button of regionRow.querySelectorAll<HTMLButtonElement>("button")) button.disabled = busy;
}

let retryAction: (() => Promise<void>) | undefined;
let cancelProbe = (): void => {};

function hideKeyReason(): void {
  keyReason.hidden = true;
  keyRetry.hidden = true;
  retryAction = undefined;
  keyInput.classList.remove("warn");
}

function showKeyReason(reason: string, raw?: string, retry?: () => Promise<void>): void {
  if (!keyInput.offsetParent) return setStatus(modelStatus, reason, "err", raw);
  keyReason.hidden = false;
  retryAction = retry;
  keyRetry.hidden = !retry;
  requestAnimationFrame(() => { keyReasonText.textContent = reason; });
  keyInput.classList.add("warn");
  setStatus(modelStatus, "", "", raw);
  keyInput.focus();
}

type ProbeOk = { ok: true; config: InprocModelConfig; key: string; elapsed: number; credential?: unknown };
type ProbeFail = { ok: false; cancelled?: boolean; local?: string; reason?: string; raw?: string; definite?: boolean; timedOut?: boolean; config?: InprocModelConfig; key?: string; credential?: unknown };

function rejectsConfig(raw: string): boolean {
  if (isProviderBusyError(raw) || isQuotaError(raw)) return false;

  return KEY_REJECTED.test(raw) || /\b404\b|model.*(not.*found|does not exist)|不存在/i.test(raw); // WHY: hardcode-ok 服务商的报错原文，不是用户原句
}

async function runProbe(): Promise<ProbeOk | ProbeFail> {
  if (connectionEdit === "justSaved") connectionEdit = "clean";
  const value = draft();

  if (!value.ok) return { ok: false, local: value.error };
  const credential = connectionCredential(value.config.provider);
  if (value.config.provider === CUSTOM_PROVIDER_ID && !value.key && (savedConnections.get(CUSTOM_PROVIDER_ID)?.baseUrl ?? "") !== openedBaseUrl) {
    return { ok: false, local: "这条连接刚在别的窗口改过。关掉再打开，确认地址后再试。" };
  }
  const started = performance.now();
  hideKeyReason();
  setStatus(modelStatus, "正在测试…", "busy");
  const ticker = setInterval(() => setStatus(modelStatus, `正在测试…已等 ${Math.round((performance.now() - started) / 1000)} 秒`, "busy"), 1000);
  const antigravity = value.config.provider === ANTIGRAVITY_ID;
  const timeout = AbortSignal.timeout(antigravity ? 45_000 : PROBE_TIMEOUT_MS);
  const cancel = new AbortController();
  let live = true;
  const release = () => {
    if (!live) return;
    live = false;
    clearInterval(ticker);
    setFormPhase("idle");
  };
  cancelProbe = () => { cancel.abort(); release(); };
  setFormPhase("testing");

  try {
    const { createModelRuntime, probeModel } = await import("../inproc/model-runtime.js");
    const probe = createModelRuntime((id, credential) => (credential?.type === "oauth" ? writeCredential(id, credential) : undefined));
    const savedKey = credentials[value.config.provider];
    const customFallbackUrl = savedConnections.get(CUSTOM_PROVIDER_ID)?.baseUrl;
    const probeKey = value.config.provider === CUSTOM_PROVIDER_ID
      ? value.key || reusableCustomApiKey(value.config, savedKey, customFallbackUrl)
      : value.key || (savedKey?.type === "api_key" ? savedKey.key ?? "" : "");
    const targetCredential = value.config.provider === CUSTOM_PROVIDER_ID || value.key
      ? modelCredential(value.config, probeKey)
      : credentials[value.config.provider];
    await probe.credentials.load(targetCredential ? { [value.config.provider]: targetCredential } : {});
    if (value.config.provider === "openai-codex") await probe.applyCodexCatalog(codexCatalog);
    if (value.config.provider === ANTIGRAVITY_ID) probe.applyAntigravityCatalog(antigravityCatalog);
    if (value.config.provider === CUSTOM_PROVIDER_ID) probe.applyCustomCatalog(customCatalog);
    if (value.config.provider === OPENDESIGN_PROVIDER_ID) probe.applyOpenDesignCatalog(opendesignCatalog);
    probe.applyLiveModels(liveModels);
    await probeModel(probe, value.config, AbortSignal.any([timeout, cancel.signal]));

    return { ok: true, config: value.config, key: value.key, elapsed: performance.now() - started, credential };
  } catch (error) {
    if (cancel.signal.aborted) return { ok: false, cancelled: true };
    const raw = error instanceof Error ? error.message : String(error);
    const timedOut = timeout.aborted;
    const reason = antigravity
      ? timedOut ? "等待 Antigravity 响应超时，请重试。" : plainError(raw, "无法连接 Antigravity。")
      : timedOut ? TEST_TIMEOUT_REASON() : explainFailure(raw);

    return {
      ok: false,
      reason, timedOut,
      raw: timedOut ? undefined : raw,
      definite: !timedOut && rejectsConfig(raw),
      config: value.config,
      key: value.key,
      credential,
    };
  } finally {
    release();
  }
}

async function testConnection(): Promise<void> {
  const result = await runProbe();

  if (!result.ok && result.cancelled) return;
  setFormPhase("saving");
  try {
    if (result.config && !result.key && result.credential) {
      try { await updateConnectionCheck(result.config, result.ok ? "passed" : "failed", result.credential); }
      catch { return setStatus(modelStatus, "测试结束，但状态没有保存。请重试。", "err"); }
    }

    if (!result.ok) {
      if (result.local) return setStatus(modelStatus, result.local, "err");
      if (result.definite) return showKeyReason(`连接失败：${result.reason ?? "服务商返回了错误"}`, result.raw);
      return setStatus(modelStatus, `连接失败：${result.reason ?? "服务商返回了错误"}`, "err", result.raw);
    }

    hideKeyReason();
    setStatus(modelStatus, `本次连接测试通过（${(result.elapsed / 1000).toFixed(1)} 秒），不代表之后每次都可用。`, "ok");
  } finally {
    setFormPhase("idle");
    if (!keyReason.hidden) keyInput.focus();
  }
}

async function save(): Promise<void> {
  const result = await runProbe();

  if (!result.ok && result.cancelled) return;
  setFormPhase("saving");
  try { await finishSave(result); }
  finally {
    setFormPhase("idle");
    if (!keyReason.hidden) keyInput.focus();
  }
}

async function finishSave(result: ProbeOk | ProbeFail): Promise<void> {
  if (!result.ok && result.definite && result.config && !result.key && result.credential) {
    try { await updateConnectionCheck(result.config, "failed", result.credential); }
    catch { return setStatus(modelStatus, "没有保存，输入已保留。测试状态保存失败，请重试。", "err"); }
  }
  if (!result.ok && result.config?.provider === ANTIGRAVITY_ID) {
    return setStatus(modelStatus, result.reason ?? "Antigravity 连接测试失败。", "err", result.raw);
  }
  if (!result.ok && result.config?.provider === "openai-codex" && codexDiscoveryModels.includes(result.config.modelId)) {
    return setStatus(modelStatus, `新模型需要先通过连接测试：${result.reason ?? "服务商没有返回结果"}`, "err");
  }

  if (!result.ok && (result.local || result.definite)) {
    if (result.local) return setStatus(modelStatus, result.local, "err");
    return showKeyReason(`没有保存。${result.reason ?? "服务商返回了错误"} 输入已保留，可检查后重试。`, result.raw);
  }

  if (!result.ok && result.timedOut && result.key) {
    return showKeyReason(SAVE_TIMEOUT_REASON(), undefined, save);
  }

  const value = result.ok ? result : { config: result.config!, key: result.key ?? "" };

  if (!result.ok && (savedConnections.has(value.config.provider) || credentials[value.config.provider]
    || [config, fastConfig, backupConfig].some(role => role?.provider === value.config.provider))) {
    if (!value.key && result.credential) {
      try { await updateConnectionCheck(value.config, "failed", result.credential); }
      catch { return setStatus(modelStatus, "没有更新，原连接和输入都保留。测试状态保存失败，请重试。", "err"); }
    }
    return setStatus(modelStatus, `没有更新，原连接保留。${result.reason ?? "服务商暂时不可用"} 修改已保留，请稍后重试。`, "err", result.raw);
  }
  let saved = false;
  try { saved = await saveConnection(value.config, value.key, result.ok ? "passed" : "failed", openedConnection, openedCredential); }
  catch { return setStatus(modelStatus, "没有保存，输入已保留。请检查存储后重试。", "err"); }
  if (!saved) {
    return setStatus(modelStatus, "没有保存：连接可能已在别处变动。修改已保留，请重新打开并核对。", "err");
  }
  savedConnections.set(value.config.provider, value.config);
  connectionEdit = "justSaved";
  connectionDrafts.delete(value.config.provider);
  openedConnection = value.config;
  if (value.config.provider === CUSTOM_PROVIDER_ID) openedBaseUrl = value.config.baseUrl ?? "";
  await reload();
  if (value.key) void refreshLiveLists([value.config.provider], true);
  openedCredential = connectionCredential(value.config.provider);
  keyInput.value = "";
  changingKey = false;
  renderCredentialState();
  hideKeyReason();
  renderConnectionDraftNotice();

  if (result.ok) setStatus(modelStatus, `已保存连接，本次测试通过。到模型页选择 ${value.config.modelId} 后使用。`, "ok");
  else setStatus(modelStatus, `已保存，但尚未验证：${result.reason ?? "服务商暂时不可用"}。请稍后重新测试。`, "err", result.raw);
}

async function confirmDisconnect(action: "退出登录" | "删除密钥" | "移除连接" | "断开连接"): Promise<boolean> {
  if (!selected) return false;
  const id = selected.id;
  const consequences: string[] = [];
  if (config?.provider === id) consequences.push("主模型将清空，需要重新选择");
  if (fastConfig?.provider === id) consequences.push("快速模型将改回主模型");
  if (backupConfig?.provider === id) consequences.push("备用模型将关闭");
  return confirmSettingsAction({
    title: `${action}？`,
    description: (id === ANTIGRAVITY_ID ? "Chrome 将断开与本机 Antigravity 的连接。" : labelOf(id) + " 的登录信息或密钥会从这个浏览器删除。")
      + (consequences.length ? consequences.join("，") + "。" : "之后需要重新连接才能使用。"),
    confirmLabel: action,
  });
}

async function disconnectProvider(): Promise<boolean> {
  if (!selected) return false;
  const id = selected.id;
  const result = await withModelSettings(async () => {
    const stored = await chrome.storage.local.get([INPROC_CONFIG_KEY, INPROC_FAST_CONFIG_KEY, INPROC_BACKUP_CONFIG_KEY]);
    const keys = [
      CONNECTION_PREFIX + id,
      ...(id === CUSTOM_PROVIDER_ID ? [CUSTOM_CATALOG_KEY] : []),
      ...(id === OPENDESIGN_PROVIDER_ID ? [OPENDESIGN_CATALOG_KEY] : []),
    ];
    if (id === ANTIGRAVITY_ID) keys.push(ANTIGRAVITY_CATALOG_KEY);
    const notes: string[] = [];
    if (modelConfig(stored[INPROC_CONFIG_KEY])?.provider === id) { keys.push(INPROC_CONFIG_KEY); notes.push("主模型已清空，到模型页重新选一个。"); }
    if (modelConfig(stored[INPROC_FAST_CONFIG_KEY])?.provider === id) { keys.push(INPROC_FAST_CONFIG_KEY); notes.push("快速模型已改回主模型。"); }
    if (modelConfig(stored[INPROC_BACKUP_CONFIG_KEY])?.provider === id) { keys.push(INPROC_BACKUP_CONFIG_KEY); notes.push("备用模型已关闭。"); }
    await chrome.storage.local.remove(keys);
    await writeCredential(id, undefined);
    if (authRuntimePromise) await (await authRuntimePromise).credentials.delete(id);
    return notes.join("");
  });
  connectionDrafts.delete(id);
  if (selected?.id === id) {
    connectionEdit = "clean";
    changingKey = false;
    openedConnection = null;
    openedCredential = undefined;
    openedBaseUrl = "";
    keyInput.value = "";
  }
  renderConnectionDraftNotice();
  await reload();
  setStatus(modelStatus, `连接已移除。${result}`, "ok");
  return true;
}

function flowLine(text: string, className = "oauth-line"): HTMLElement {
  const p = document.createElement("p");
  p.className = className;
  p.textContent = text;
  oauthFlow.append(p);

  return p;
}

function openPage(url: string): void {
  void chrome.tabs.create({ url, active: true });
}

function copyButton(label: string, text: string): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "btn";
  button.textContent = label;
  button.addEventListener("click", () => { void navigator.clipboard.writeText(text).then(() => { button.textContent = "已复制"; }); });

  return button;
}

function linkButton(label: string, url: string): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "btn";
  button.textContent = label;
  button.addEventListener("click", () => openPage(url));

  return button;
}

function onAuthEvent(event: AuthEvent): void {
  oauthFlow.hidden = false;

  if (event.type === "device_code") {
    oauthFlow.replaceChildren();
    flowLine("在打开的网页里确认登录。网页要求输入代码时，填写：");
    const code = flowLine(event.userCode, "oauth-code");
    code.id = "oauth-user-code";
    const actions = document.createElement("div");
    actions.className = "d-actions";
    actions.append(copyButton("复制代码", event.userCode), linkButton("重新打开登录网页", event.verificationUri));
    oauthFlow.append(actions);
    oauthState.textContent = "等待你在网页上确认…";
    openPage(event.verificationUri);
  } else if (event.type === "auth_url") {
    flowLine(event.instructions ?? "在打开的网页里完成登录。");
    oauthFlow.append(linkButton("打开登录网页", event.url));
    openPage(event.url);
  } else if (event.type === "progress") {
    oauthState.textContent = event.message;
  } else {
    flowLine(event.message);

    for (const link of event.links ?? []) oauthFlow.append(linkButton(link.label ?? link.url, link.url));
  }
}

function onAuthPrompt(prompt: AuthPrompt): Promise<string> {
  oauthFlow.hidden = false;
  const box = document.createElement("div");
  box.className = "oauth-prompt";
  const message = document.createElement("p");
  message.textContent = prompt.message;
  box.append(message);
  oauthFlow.append(box);

  return new Promise<string>((resolve, reject) => {
    const done = (value: string) => { box.remove(); resolve(value); };

    prompt.signal?.addEventListener("abort", () => { box.remove(); reject(new Error("已取消")); }, { once: true });

    if (prompt.type === "select") {
      for (const option of prompt.options) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "btn";
        button.textContent = option.label;
        button.title = option.description ?? "";
        button.addEventListener("click", () => done(option.id));
        box.append(button);
      }

      return;
    }

    const input = document.createElement("input");
    input.className = "d-input";
    input.type = prompt.type === "secret" ? "password" : "text";
    input.placeholder = prompt.placeholder ?? "";
    const ok = document.createElement("button");
    ok.type = "button";
    ok.className = "btn";
    ok.textContent = "继续登录";
    ok.addEventListener("click", () => done(input.value));
    input.addEventListener("keydown", (event) => { if (event.key === "Enter") done(input.value); });
    box.append(input, ok);
    input.focus();
  });
}

async function startLogin(hasNativePermission = false): Promise<void> {
  if (!selected?.oauthLabel || login) return;
  const providerId = selected.id;
  const attempt = new AbortController();
  login = attempt;
  oauthFlow.hidden = true;
  oauthFlow.replaceChildren();
  oauthState.textContent = providerId === ANTIGRAVITY_ID ? "正在连接本机 Antigravity…" : "正在向服务商申请登录代码…";
  renderCredentialState();
  const interaction: AuthInteraction = { signal: attempt.signal, notify: onAuthEvent, prompt: onAuthPrompt };

  try {
    if (providerId === ANTIGRAVITY_ID) {
      const allowed = hasNativePermission || await chrome.permissions.request({ permissions: ["nativeMessaging"] });
      if (!allowed) throw new Error("请允许扩展与本机连接程序通信。");
      attempt.signal.throwIfAborted();
      const activation = await chrome.runtime.sendMessage({ type: CONNECTOR_ENABLE_MESSAGE, target: ANTIGRAVITY_ID }) as ConnectorEnableReply | undefined;
      attempt.signal.throwIfAborted();
      if (activation?.state === "restarting" || activation?.state === "busy") {
        if (login !== attempt) return;
        login = null;
        renderCredentialState();
        oauthState.textContent = activation.state === "restarting"
          ? "正在重启 By Your Side 以启用本机通信，侧栏会关一下，对话都在。"
          : "已允许本机通信。当前任务做完后，再点一次「用 Google 账号登录」即可重启并连接。";
        return;
      }
      const catalog = await navigator.locks.request("antigravity-connect", { ifAvailable: true }, async lock => {
        if (!lock) throw new Error("另一个设置窗口正在连接 Antigravity。");
        const before = connectionCredential(providerId);
        const next = await connectAntigravity(attempt.signal, url => onAuthEvent({ type: "auth_url", url }));
        await withModelSettings(async () => {
          attempt.signal.throwIfAborted();
          const current = (await chrome.storage.local.get(ANTIGRAVITY_CATALOG_KEY))[ANTIGRAVITY_CATALOG_KEY];
          attempt.signal.throwIfAborted();
          if (JSON.stringify(before) !== JSON.stringify(current)) throw new Error("这个连接刚在别的窗口改过，请重试。");
          await chrome.storage.local.set({ [ANTIGRAVITY_CATALOG_KEY]: next });
        });
        return next;
      });
      if (!attempt.signal.aborted && login === attempt && !catalog.models.some(model => model.id === modelInput.value.trim())) {
        modelInput.value = catalog.current;
      }
    } else {
      const rt = await getAuthRuntime(providerId);
      await rt.models.login(providerId, "oauth", interaction);
    }
    if (attempt.signal.aborted || login !== attempt) return;
    oauthFlow.replaceChildren();
    oauthFlow.hidden = true;
    login = null;
    await reload();
    if (selected?.id === providerId) openedCredential = connectionCredential(providerId);
    if (providerId === "openai-codex") void refreshCodexCatalog(true);
    else void refreshLiveLists([providerId], true);
    oauthState.textContent = providerId === ANTIGRAVITY_ID ? "已连接，选择要使用的模型。" : "登录成功。";
  } catch (error) {
    if (login !== attempt) return;
    const cancelled = attempt.signal.aborted;
    login = null;
    renderCredentialState();
    oauthState.textContent = cancelled ? "已取消登录。" : `登录失败：${plainError(error, "请再试一次")}`;
    if (!cancelled && providerId === ANTIGRAVITY_ID) {
      oauthFlow.hidden = false;
      oauthFlow.replaceChildren();
      const reason = plainError(error, "");
      const actions = document.createElement("div");
      actions.className = "d-actions";
      if (reason === ANTIGRAVITY_MISSING_HOST) {
        flowLine("请在终端进入 By Your Side 项目根目录（含 connector 文件夹），运行安装命令后重试。");
        actions.append(copyButton("复制安装命令", ANTIGRAVITY_CONNECTOR_COMMAND), linkButton("查看安装说明", ANTIGRAVITY_CONNECTOR_URL));
      } else {
        actions.append(linkButton("安装 Antigravity CLI", ANTIGRAVITY_SETUP_URL), linkButton("查看连接说明", ANTIGRAVITY_CONNECTOR_URL));
      }
      oauthFlow.append(actions);
    }
  }
}

async function logout(): Promise<void> {
  const antigravity = selected?.id === ANTIGRAVITY_ID;
  if (await disconnectProvider()) oauthState.textContent = antigravity ? "已断开 Antigravity。" : "已退出登录。";
}

async function saveVoiceKey(): Promise<void> {
  const key = voiceInput.value.trim();

  if (!key) return notifySettings("填阶跃星辰密钥。", "err");
  try { await chrome.storage.local.set({ [INPROC_VOICE_KEY]: key }); }
  catch { return notifySettings("语音密钥没有保存，输入已保留。请重试。", "err"); }
  voiceInput.value = "";
  await reload();
  notifySettings("语音密钥已保存，尚未验证。下次开启语音对话时生效。");
}

async function clearVoiceKey(): Promise<void> {
  await chrome.storage.local.remove(INPROC_VOICE_KEY);
  await reload();
  notifySettings("语音密钥已清除。");
}

function safeResolveModel(target: InprocModelConfig | null) {
  return catalog.resolveCapabilityModel(target);
}

function applyRoleHint(id: string, hint: RoleHint): void {
  const el = $(id);
  el.textContent = hint.text;
  if (hint.tone) el.dataset.tone = hint.tone;
  else delete el.dataset.tone;
}

function decorateRoleOption(option: HTMLOptionElement, item: InprocModelConfig, role: "main" | "fast" | "backup" | undefined): void {
  if (role === "fast") {
    const meta = fastOptionMeta(safeResolveModel(item), item, config);
    option.dataset.priority = String(meta.priority);
    if (meta.badge) {
      option.dataset.hint = meta.badge.text;
      option.dataset.hintTone = meta.badge.tone;
    }
  } else if (role === "backup") {
    const meta = backupOptionMeta(item, safeResolveModel(item), config, safeResolveModel(config));
    option.dataset.priority = String(meta.priority);
    if (meta.badge) {
      option.dataset.hint = meta.badge.text;
      option.dataset.hintTone = meta.badge.tone;
    }
  }
}

function modelOptionGroups(current: InprocModelConfig | null, role?: "main" | "fast" | "backup"): Array<HTMLOptGroupElement | HTMLOptionElement> {
  const groups: Array<HTMLOptGroupElement | HTMLOptionElement> = [];
  const seen = new Set<string>();
  const roleValues = new Map<string, string>();
  if (config) roleValues.set(JSON.stringify(config), "主模型");
  if (fastConfig && !roleValues.has(JSON.stringify(fastConfig))) roleValues.set(JSON.stringify(fastConfig), "快速");
  if (backupConfig && !roleValues.has(JSON.stringify(backupConfig))) roleValues.set(JSON.stringify(backupConfig), "备用");
  const tagged = (option: HTMLOptionElement, value: string, item: InprocModelConfig, friendly: string): HTMLOptionElement => {
    if (item.baseUrl) option.dataset.shortLabel = friendly;
    const usedAs = roleValues.get(value);
    if (usedAs) option.dataset.role = usedAs;
    decorateRoleOption(option, item, role);
    return option;
  };
  for (const choice of choices) {
    const saved = savedConnections.get(choice.id);
    if (!credentialNote(choice.id) && !(choice.id === CUSTOM_PROVIDER_ID && saved)) continue;
    const configs: InprocModelConfig[] = choice.models.map(modelId => ({ provider: choice.id, modelId }));
    if (saved && (choice.id !== ANTIGRAVITY_ID || choice.models.includes(saved.modelId))) configs.push(saved);
    if (choice.id === CUSTOM_PROVIDER_ID && saved?.baseUrl) configs.push(...customModelIds(saved.baseUrl).map(modelId => ({ provider: choice.id, modelId, baseUrl: saved.baseUrl })));
    for (const selected of [config, fastConfig, backupConfig]) if (selected?.provider === choice.id) configs.push(selected);
    const group = document.createElement('optgroup');
    group.label = labelOf(choice.id);
    group.dataset.modelProvider = choice.id;
    const ordered = role === "fast"
      ? [...configs].sort((a, b) => fastOptionMeta(safeResolveModel(a), a, config).priority - fastOptionMeta(safeResolveModel(b), b, config).priority)
      : configs;
    for (const item of ordered) {
      const value = JSON.stringify(item);
      if (seen.has(value)) continue;
      seen.add(value);
      const friendly = item.baseUrl ? customModelLabel(item.baseUrl, item.modelId) : item.modelId;
      const label = item.baseUrl ? `${friendly} · ${new URL(item.baseUrl).host}` : item.modelId;
      group.append(tagged(new Option(label, value), value, item, friendly));
    }
    if (group.children.length) groups.push(group);
  }
  if (current && !seen.has(JSON.stringify(current))) {
    const value = JSON.stringify(current);
    groups.push(tagged(new Option(`${labelOf(current.provider)} · ${current.modelId}`, value), value, current, current.modelId));
  }
  return groups;
}

async function saveSpeechKey(): Promise<void> {
  const key = speechInput.value.trim();

  if (!key) return notifySettings("填 MiniMax 订阅密钥。", "err", speechStatus);

  if (!isSubscriptionKey(key)) return notifySettings("只能用 Token Plan 订阅密钥（sk-cp- 开头）。按量计费的密钥不能用。", "err", speechStatus);
  try { await chrome.storage.local.set({ [PTT_SPEECH_KEY]: key }); }
  catch { return notifySettings("朗读密钥没有保存，输入已保留。请重试。", "err", speechStatus); }
  speechInput.value = "";
  await reload();
  notifySettings(speakToggle.checked ? "朗读密钥已保存，尚未验证。" : "朗读密钥已保存；朗读已关闭。", "ok", speechStatus);
}

async function clearSpeechKey(): Promise<void> {
  await chrome.storage.local.remove(PTT_SPEECH_KEY);
  await reload();
  notifySettings("朗读密钥已清除，做完不再念。", "ok", speechStatus);
}

function renderMainModel(): void {
  const groups = modelOptionGroups(config, "main");
  const none = !config && !groups.length;
  document.getElementById("settings")!.classList.toggle("is-unconnected", none);
  mainSelect.hidden = none;
  $("main-pick").hidden = !none;
  mainSelect.replaceChildren(...config ? [] : [new Option("还没有选择", "")], ...groups);
  mainSelect.value = config ? JSON.stringify(config) : "";
  applyRoleHint("main-desc", describeMainRole(config, !none, safeResolveModel(config)));
}

async function saveSelection(save: () => Promise<void>): Promise<void> {
  try { await save(); }
  catch (error) {
    await reload();
    notifySettings(`没有保存：${plainError(error, "请再试一次")}`, "err");
  }
}

async function saveMainModel(): Promise<void> {
  if (!mainSelect.value) return;
  const next = optionConfig(mainSelect.value);
  if (!next) return;

  await saveModelRole(INPROC_CONFIG_KEY, next);
  config = next;
  renderMainModel();
  renderFastModels();
  renderBackupModels();
  notifySettings(`已保存。之后的任务用 ${labelOf(next.provider)} · ${next.modelId}。`);
}

mainSelect.addEventListener("change", () => void saveSelection(saveMainModel));

$("main-pick").addEventListener("click", () => {
  showPage("connections");
  addingConnection = true;
  renderProviders();
  more.open = true;
  search.scrollIntoView({ block: "start", behavior: "smooth" });
  search.focus({ preventScroll: true });
});

function renderFastModels(): void {
  fastSelect.replaceChildren(new Option("和主模型相同", ""), ...modelOptionGroups(fastConfig, "fast"));
  fastSelect.value = fastConfig ? JSON.stringify(fastConfig) : "";
  applyRoleHint("fast-desc", describeFastRole(config, fastConfig, safeResolveModel));
}

async function saveFastModel(): Promise<void> {
  const next = optionConfig(fastSelect.value);
  if (fastSelect.value && !next) return;

  await saveModelRole(INPROC_FAST_CONFIG_KEY, next);
  fastConfig = next;
  renderFastModels();

  const hint = describeFastRole(config, fastConfig, safeResolveModel);
  if (hint.tone !== "warn") notifySettings(next ? "已保存，下一次划词、翻译或核对就用它。" : "已改回跟随主模型。");
}

fastSelect.addEventListener("change", () => void saveSelection(saveFastModel));

function renderBackupModels(): void {
  backupSelect.replaceChildren(new Option("不用备用", ""), ...modelOptionGroups(backupConfig, "backup"));
  backupSelect.value = backupConfig ? JSON.stringify(backupConfig) : "";
  applyRoleHint("backup-desc", describeBackupRole(config, backupConfig, safeResolveModel));
}

async function saveBackupModel(): Promise<void> {
  const next = optionConfig(backupSelect.value);
  if (backupSelect.value && !next) return;

  await saveModelRole(INPROC_BACKUP_CONFIG_KEY, next);
  backupConfig = next;
  renderBackupModels();
  notifySettings(next ? `已保存。如果主模型出错，就换成 ${labelOf(next.provider)} · ${next.modelId}。` : "已关闭。主模型出错时不换模型。", "ok", backupStatus);
}

backupSelect.addEventListener("change", () => void saveSelection(saveBackupModel));

let reloadQueue = Promise.resolve();

function reload(): Promise<void> {
  reloadQueue = reloadQueue.then(reloadSettings, reloadSettings);
  return reloadQueue;
}

async function reloadSettings(): Promise<void> {
  const personaCommit = personaDraft.commits();
  const translationCommit = translationDraft.commits();
  const stored = await chrome.storage.local.get(null);
  config = modelConfig(stored[INPROC_CONFIG_KEY]);
  fastConfig = modelConfig(stored[INPROC_FAST_CONFIG_KEY]);
  backupConfig = modelConfig(stored[INPROC_BACKUP_CONFIG_KEY]);
  savedConnections = readConnections(stored);
  connectionChecks = readConnectionChecks(stored);
  await rememberConnections([config, fastConfig, backupConfig], savedConnections);
  for (const current of [config, fastConfig, backupConfig]) if (current && !savedConnections.has(current.provider)) savedConnections.set(current.provider, current);
  credentials = pickCredentials(Object.entries(stored));
  const identity = await codexIdentity(credentials["openai-codex"]);
  if (identity !== codexShownIdentity) {
    codexShownIdentity = identity;
    codexRefreshMessage = "";
    await navigator.locks.request("codex-model-catalog", async () => {
      const key = `${INPROC_CREDENTIAL_PREFIX}openai-codex`;
      const current = await chrome.storage.local.get([key, CODEX_CATALOG_KEY]);
      if (await codexIdentity(pickCredentials(Object.entries(current))["openai-codex"]) !== identity) return;
      if (current[CODEX_CATALOG_KEY] && !readCodexCatalog(current[CODEX_CATALOG_KEY], identity)) await chrome.storage.local.remove(CODEX_CATALOG_KEY);
    });
    if (identity) void refreshCodexCatalog(true);
  }
  codexCatalog = stored[CODEX_CATALOG_KEY];
  catalog.applyCodexCatalog(codexCatalog, identity);
  antigravityCatalog = stored[ANTIGRAVITY_CATALOG_KEY];
  catalog.applyAntigravityCatalog(antigravityCatalog);
  customCatalog = readCustomCatalog(stored[CUSTOM_CATALOG_KEY]);
  catalog.applyCustomCatalog(customCatalog);
  opendesignCatalog = readCustomCatalog(stored[OPENDESIGN_CATALOG_KEY]);
  catalog.applyOpenDesignCatalog(opendesignCatalog);
  liveModels = stored[LIVE_MODELS_KEY];
  catalog.applyLiveModels(liveModels);
  for (const id of liveLists.keys()) if (!(id in credentials)) liveLists.delete(id);
  void refreshLiveLists(Object.keys(credentials).filter((id) => !liveLists.has(id)), false);
  const customBaseUrl = savedConnections.get(CUSTOM_PROVIDER_ID)?.baseUrl ?? "";
  if (customBaseUrl !== customCatalogAsked) { if (customBaseUrl) void refreshCustomCatalog(customBaseUrl); else customCatalogAsked = ""; }
  const hasOpenDesignKey = credentials[OPENDESIGN_PROVIDER_ID]?.type === "api_key" && Boolean(credentials[OPENDESIGN_PROVIDER_ID].key);
  if (hasOpenDesignKey && !opendesignCatalogAsked) void refreshOpenDesignCatalog();
  else if (!hasOpenDesignKey) opendesignCatalogAsked = false;
  codexDiscoveryModels = readCodexCatalog(codexCatalog, identity)?.models.filter(m => m.discoveryOnly).map(m => m.id) ?? [];
  syncModelChoices();
  const storedVoiceKey = stored[INPROC_VOICE_KEY];
  const ownVoiceKey = isText(storedVoiceKey) ? storedVoiceKey : "";
  const voiceKey = resolveVoiceKey(Object.entries(stored));
  voiceKeySource = ownVoiceKey ? "own" : voiceKey ? "model" : "";
  $("voice-key-note").textContent = voiceKeySource === "model" ? "正在用阶跃星辰模型的密钥，下面的密钥可以不填。"
    : voiceKeySource === "own" ? "" : "下面的密钥只给语音用。主模型的密钥在服务商列表里填。";
  $("voice-state").textContent = ownVoiceKey ? `已保存 · 末四位 ${ownVoiceKey.slice(-4)} · 尚未验证` : voiceKey ? "使用阶跃星辰模型的密钥，语音连接尚未验证。" : "还没有密钥。";
  voiceInput.placeholder = ownVoiceKey ? "粘贴新密钥" : "粘贴密钥";
  voiceClear.hidden = !ownVoiceKey;
  const speechKey = stored[PTT_SPEECH_KEY];
  const ownSpeechKey = isText(speechKey) && isSubscriptionKey(speechKey) ? speechKey : "";
  $("speech-state").textContent = ownSpeechKey ? `已保存 · 末四位 ${ownSpeechKey.slice(-4)} · 尚未验证` : "还没有密钥，做完不念。";
  speechInput.placeholder = ownSpeechKey ? "粘贴新密钥" : "粘贴 sk-cp- 开头的密钥";
  speechClear.hidden = !ownSpeechKey;
  speakToggle.checked = stored[PTT_SPEAK_RESULT] !== false;
  speechKeyConfigured = !!ownSpeechKey;
  renderSpeechState(speakToggle.checked);
  renderVoiceModels(stored[INPROC_VOICE_MODEL_KEY]);
  const voice = stored[STEP_VOICE_STORAGE_KEY];
  savedTimbre = isStepVoice(voice) ? voice : DEFAULT_STEP_VOICE;
  savedOrbStyle = parseOrbStyle(stored[ORB_STYLE_STORAGE_KEY]);
  renderTimbres(savedTimbre);
  renderOrbStyles(savedOrbStyle);
  personaDraft.sync(parseVoicePersona(stored[VOICE_PERSONA_STORAGE_KEY]), personaCommit);
  translationDraft.sync(parseTranslationStyle(stored[TRANSLATION_STYLE_KEY]), translationCommit);
  $<HTMLInputElement>("edge-entry").checked = !isEdgeEntryOff(stored[EDGE_ENTRY_KEY]);
  for (const { id } of OFFICIAL_PLUGINS) showPlugin(id, isPluginOn(stored[PLUGINS_KEY], id));
  $<HTMLInputElement>("idle-cursor").checked = !isIdleCursorOff(stored[IDLE_CURSOR_KEY]);
  selectionBar.checked = !isSelectionBarOff(stored[SELECTION_BAR_KEY]);
  $<HTMLInputElement>("reading-aloud").checked = isReadingAloudOn(stored[READING_ALOUD_KEY]);
  nudgeToggle.checked = isNudgeOn(stored[NUDGE_KEY]);
  $<HTMLInputElement>("browse-habits").checked = isBrowseOn(stored[BROWSE_ON_KEY]);
  renderBrowseState(isBrowseOn(stored[BROWSE_ON_KEY]));
  $<HTMLInputElement>("mini-apps").checked = isMiniAppsOn(stored[MINI_APPS_KEY]);
  void chrome.permissions.contains({ permissions: ["nativeMessaging"] }).then(granted => { $<HTMLInputElement>("connector").checked = granted && stored[CONNECTOR_ENABLED_KEY] === true; }, () => {});
  $<HTMLInputElement>("voice-diagnostics").checked = isVoiceDiagnosticsOn(stored[VOICE_DIAGNOSTICS_KEY]);
  for (const [id, key] of voiceLabs) {
    const on = isLabOn(stored[key]);
    $<HTMLInputElement>(`lab-${id}`).checked = on;
    showLabDetail(id, on);
  }
  $<HTMLInputElement>("continuous-delegation").checked = stored[CONTINUATION_KEY] === true;
  openThreads.checked = stored[OPEN_THREADS_KEY] !== false;
  attentionCues.checked = isCuesOn(stored[ATTENTION_CUES_KEY]);
  savedSendShortcut = parseSendShortcut(stored[SEND_SHORTCUT_KEY]);
  renderSendShortcuts(savedSendShortcut);
  renderMainModel();
  renderRegions();
  renderCredentialState();
  renderProviders();
  renderFastModels();
  renderBackupModels();
}

search.addEventListener("input", () => renderProviders());

search.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  search.value = "";
  renderProviders();
});

addEventListener("keydown", (event) => {
  if (event.key !== "/" || event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
  if (!search.getClientRects().length || document.querySelector("dialog[open]")) return;
  if (event.target instanceof HTMLElement && (event.target.isContentEditable || event.target.matches("input,textarea,select"))) return;
  event.preventDefault();
  search.focus();
});

const timbreList = $("timbre-list");

const sample = new Audio();
let savedTimbre = DEFAULT_STEP_VOICE;
let savedOrbStyle: OrbStyle = "dusk";
let savedSendShortcut: SendShortcut = DEFAULT_SEND_SHORTCUT;

function radioRow(className: string, label: string, checked: boolean, meta = ""): HTMLButtonElement {
  const pick = document.createElement("button");
  pick.type = "button";
  pick.className = `radio-hit ${className}`;
  pick.setAttribute("role", "radio");
  pick.setAttribute("aria-checked", String(checked));
  pick.append(Object.assign(document.createElement("i"), { className: "radio" }), Object.assign(document.createElement("span"), { textContent: label }));

  if (meta) pick.append(Object.assign(document.createElement("span"), { className: "radio-meta", textContent: meta }));

  return pick;
}

let voiceModel: string | null = null;

function renderVoiceModels(raw: unknown): void {
  let current: string | null = null;

  try { current = resolveVoiceModel(raw); } catch {  }
  voiceModel = current;
  $("voice-key-row").hidden = current === GPT_LIVE_MODEL;
  $("voice-key-note").hidden = current === GPT_LIVE_MODEL;
  $("voice-model-state").textContent = !current ? "没有读到语音模型。重新选一个，再开启语音。"
    : current === GPT_LIVE_MODEL ? credentials["openai-codex"]?.type === "oauth" ? "已登录 ChatGPT，实时语音尚未验证。下次开启语音时生效。" : "缺少 ChatGPT 登录。先在服务商列表里登录，下次开启语音时生效。"
    : voiceKeySource === "model" ? "用阶跃星辰模型的密钥，实时语音尚未验证。下次开启语音时生效。"
    : voiceKeySource === "own" ? "用语音那一行保存的阶跃星辰密钥，实时语音尚未验证。下次开启语音时生效。"
    : "要先有阶跃星辰密钥。填在「阶跃星辰密钥（语音用）」，或在服务商列表里连接阶跃星辰。下次开启语音时生效。";
  $("voice-model-list").replaceChildren(...[
    { model: STEP_REALTIME_MODEL, label: "按量 Realtime 3", note: "按量使用；闲聊由语音模型回答，页面操作交给助手。" },
    { model: "stepaudio-2.5-realtime", label: "套餐 Realtime 2.5", note: "按套餐规则使用；闲聊由语音模型回答，页面操作交给助手。" },
    { model: GPT_LIVE_MODEL, label: "GPT-Live（ChatGPT 登录）", note: "闲聊由语音模型回答。页面操作交给助手。" },
  ].map(option => {
    const row = document.createElement("div");
    row.className = "radio-row";
    const pick = radioRow("voice-model-option", option.label, option.model === current, option.note);

    pick.dataset.model = option.model;
    pick.addEventListener("click", () => {
      void chrome.storage.local.set({ [INPROC_VOICE_MODEL_KEY]: option.model }).then(() => {
        renderVoiceModels(option.model);
      }, () => notifySettings("语音模型没有保存，当前选择没有改变。请重试。", "err"));
    });
    row.append(pick);

    return row;
  }));
}

function renderTimbres(current: string): void {
  if (voiceModel === GPT_LIVE_MODEL) {
    $("timbre-desc").textContent = "GPT-Live 只有一种声音。换成阶跃星辰的模型才能选音色。";
    const row = document.createElement("div");
    row.className = "radio-row";
    const pick = radioRow("timbre-option", "Cove", true, "GPT-Live 自带");
    pick.disabled = true;
    row.append(pick);
    timbreList.replaceChildren(row);

    return;
  }
  $("timbre-desc").textContent = "阶跃星辰的声音。点一下就换，下次开启语音时生效。";
  timbreList.replaceChildren(...STEP_VOICES.map((voice) => {
    const row = document.createElement("div");
    row.className = "radio-row";
    const pick = radioRow("timbre-option", voice.label, voice.id === current);
    pick.dataset.voice = voice.id;
    pick.addEventListener("click", () => {
      const previous = savedTimbre;
      savedTimbre = voice.id;
      renderTimbres(voice.id);
      void chrome.storage.local.set({ [STEP_VOICE_STORAGE_KEY]: voice.id }).then(
        () => undefined,
        (error) => {
          savedTimbre = previous;
          renderTimbres(previous);
          notifySettings(`音色没有保存：${plainError(error, "请再试一次")}`, "err");
        },
      );
    });
    const listen = document.createElement("button");
    listen.type = "button";
    listen.className = "icon-btn";
    listen.append(svg(Play, 13), "试听");
    listen.setAttribute("aria-label", `试听${voice.label}`);
    listen.addEventListener("click", () => {
      sample.src = `voices/${voice.id}.m4a`;
      void sample.play();
    });
    row.append(pick, listen);

    return row;
  }));
}

const orbList = $("orb-list");
const visibleOrbVideos = new Set<HTMLVideoElement>();

function releaseOrbVideo(video: HTMLVideoElement): void {
  video.pause();
  if (video.hasAttribute("src")) {
    video.removeAttribute("src");
    video.load();
  }
}

function activateOrbVideo(video: HTMLVideoElement): void {
  const nextSrc = video.dataset.orbSrc;
  if (!nextSrc || document.hidden || !video.isConnected) return;
  if (video.getAttribute("src") !== nextSrc) {
    video.src = nextSrc;
    video.load();
  }
  if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    void video.play().catch(() => {});
  }
}

// WHY: hidden or offscreen <video src="orbs/*.mp4"> spawns two ~40 MiB H.264 decoder pipelines when settings.html opens; attach src only while visible and unload immediately when hidden.
const orbVideoObserver = new IntersectionObserver((entries) => {
  for (const entry of entries) {
    const video = entry.target as HTMLVideoElement;
    if (entry.isIntersecting && !document.hidden) {
      visibleOrbVideos.add(video);
      activateOrbVideo(video);
    } else {
      visibleOrbVideos.delete(video);
      releaseOrbVideo(video);
    }
  }
}, { threshold: 0.01 });

document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    for (const video of orbList.querySelectorAll("video")) releaseOrbVideo(video);
  } else {
    for (const video of visibleOrbVideos) activateOrbVideo(video);
  }
});
window.addEventListener("pagehide", () => {
  visibleOrbVideos.clear();
  for (const video of orbList.querySelectorAll("video")) releaseOrbVideo(video);
});

const sendShortcutList = $("send-shortcut-list");

function renderSendShortcuts(current: SendShortcut): void {
  sendShortcutList.replaceChildren(...sendShortcutOptions(navigator.platform).map((option) => {
    const row = document.createElement("div");
    row.className = "radio-row";
    const pick = radioRow("send-shortcut-option", option.label, option.id === current, option.summary);
    pick.dataset.sendShortcut = option.id;
    pick.addEventListener("click", () => {
      if (option.id === savedSendShortcut) return;
      const previous = savedSendShortcut;
      savedSendShortcut = option.id;
      renderSendShortcuts(option.id);
      void chrome.storage.local.set({ [SEND_SHORTCUT_KEY]: option.id }).then(
        () => notifySettings("发送快捷键已切换。"),
        (error) => {
          savedSendShortcut = previous;
          renderSendShortcuts(previous);
          notifySettings(`发送快捷键没有保存：${plainError(error, "请再试一次")}`, "err");
        },
      );
    });
    row.append(pick);

    return row;
  }));
}

function renderOrbStyles(current: OrbStyle): void {
  for (const old of orbList.querySelectorAll("video")) {
    orbVideoObserver.unobserve(old);
    visibleOrbVideos.delete(old);
    releaseOrbVideo(old);
  }
  orbList.replaceChildren(...ORB_STYLES.map((style) => {
    const row = document.createElement("div");
    row.className = "radio-row";
    const pick = radioRow("orb-option", style.label, style.id === current, style.id === "dusk" ? "默认" : undefined);
    pick.dataset.orbStyle = style.id;
    pick.addEventListener("click", () => {
      const previous = savedOrbStyle;
      savedOrbStyle = style.id;
      renderOrbStyles(style.id);
      void chrome.storage.local.set({ [ORB_STYLE_STORAGE_KEY]: style.id }).then(
        () => notifySettings("光球样式已切换。"),
        (error) => {
          savedOrbStyle = previous;
          renderOrbStyles(previous);
          notifySettings(`光球样式没有保存：${plainError(error, "请再试一次")}`, "err");
        },
      );
    });

    const thumb = style.id === "particles"
      ? Object.assign(document.createElement("span"), { className: "orb-thumb orb-thumb-particles" })
      : (() => {
        const video = Object.assign(document.createElement("video"), { className: "orb-thumb", muted: true, loop: true, playsInline: true, preload: "none" });
        video.dataset.orbSrc = `orbs/${style.id}.mp4`;
        orbVideoObserver.observe(video);
        return video;
      })();

    thumb.setAttribute("aria-hidden", "true");
    row.append(pick, thumb);

    return row;
  }));
}

function stylePicker<T extends { id: string }>(name: "persona" | "translation-style", { key, initial, presets, summary, status, saved: savedNote, empty, max, onShow }: {
  key: string; initial: T; presets: ReadonlyArray<{ id: string; label: string; summary: string }>; summary: string; status: HTMLElement; saved: string; empty: string; max: number; onShow?: (label: string) => void;
}) {
  const field = $<HTMLTextAreaElement>(`${name}-text`);
  const options = [...presets, { id: "custom", label: "自定义", summary }];
  const guard = createDraftRevisionGuard();
  let saved = initial;
  const count = () => { $(`${name}-count`).textContent = `${field.value.length}/${max}`; };

  const render = () => {
    const picked = guard.pickingCustom() ? "custom" : saved.id;
    onShow?.(options.find(option => option.id === picked)?.label ?? "");
    $(`${name}-list`).replaceChildren(...options.map((option) => {
      const row = document.createElement("div");
      row.className = "radio-row";
      const pick = radioRow(`${name}-option`, option.label, option.id === picked, option.summary);
      pick.setAttribute(`data-${name}`, option.id);
      pick.addEventListener("click", () => {
        if (option.id !== "custom") return void save({ id: option.id } as T);
        guard.openCustom();
        render();
        field.focus();
      });
      row.append(pick);

      return row;
    }));
    $(`${name}-custom`).hidden = picked !== "custom";

    if ("text" in saved && !guard.dirty() && document.activeElement !== field) field.value = String(saved.text);
    count();
  };

  async function save(value: T): Promise<void> {
    const submitted = guard.beginSubmit();
    try {
      await navigator.locks.request(`settings-style:${key}`, async () => {
        await chrome.storage.local.set({ [key]: value });
        saved = value;
        if (guard.settleSuccess(submitted, value.id === "custom" ? "custom" : "preset").stale) return;
        render();
        setStatus(status, savedNote, "ok");
      });
    } catch (error) {
      if (guard.settleFailure(submitted).stale) return;
      render();
      setStatus(status, `没有保存：${plainError(error, "请再试一次")}`, "err");
    }
  }

  field.addEventListener("input", () => { guard.edit(); setStatus(status, "有修改还没保存。"); count(); });
  $(`${name}-save`).addEventListener("click", () => {
    const text = field.value.trim();

    if (!text) return setStatus(status, empty, "err");
    void save({ id: "custom", text } as unknown as T);
  });

  return {
    dirty: () => guard.dirty(),
    commits: () => guard.commits(),
    sync(value: T, observedCommit: number) {
      if (!guard.canSync(observedCommit)) return;
      saved = value;
      render();
    },
  };
}

const personaDraft = stylePicker("persona", {
  key: VOICE_PERSONA_STORAGE_KEY, initial: parseVoicePersona(undefined), presets: VOICE_PERSONAS, summary: "用你自己的描述", max: CUSTOM_PERSONA_MAX_CHARS,
  status: $("persona-status"), saved: "已保存，下次语音对话生效。", empty: "先写几句你想要的语气和措辞。",
});

const translationDraft = stylePicker("translation-style", {
  key: TRANSLATION_STYLE_KEY, initial: parseTranslationStyle(undefined), presets: TRANSLATION_STYLES, summary: "用你自己的话说想要的译文", max: CUSTOM_TRANSLATION_STYLE_MAX_CHARS,
  status: $("translation-status"), saved: "已保存，下次翻译起生效。", empty: "先写一两句你想要的译文。", onShow: label => { $("translation-current").textContent = label; },
});

addEventListener("beforeunload", (event) => {
  if (!connectionDrafts.size && connectionEdit !== "dirty" && !voiceInput.value && !speechInput.value && !personaDraft.dirty() && !translationDraft.dirty()
    && $("dictation-status").dataset.unsaved !== "true") return;
  event.preventDefault();
  event.returnValue = "";
});

const voiceLabs = [["voice-chat", VOICE_CHAT_LAB_KEY], ["ptt", PTT_LAB_KEY]] as const;

function showLabDetail(id: string, on: boolean): void {
  if (id === "ptt" && !on) document.getElementById("reading-voice-action")?.dispatchEvent(new Event("cancel"));
  document.querySelector<HTMLElement>(`[data-lab-detail="${id}"]`)!.hidden = !on;
}

function showPlugin(id: PluginId, on: boolean): void {
  $<HTMLInputElement>(`plugin-${id}`).checked = on;
  document.querySelector<HTMLElement>(`[data-plugin-detail="${id}"]`)!.hidden = !on;
}

function bindToggle(input: HTMLInputElement, saveTo: string | ((on: boolean) => Promise<void>), onSaved?: (on: boolean) => void): void {
  const save = typeof saveTo === "function" ? saveTo
    : saveTo === BROWSE_ON_KEY ? writeBrowseSetting : (on: boolean) => chrome.storage.local.set({ [saveTo]: on });

  input.addEventListener("change", () => {
    const enabled = input.checked;
    const title = input.closest(".row")?.querySelector(".row-title")?.textContent ?? "设置";
    input.disabled = true;
    input.setAttribute("aria-busy", "true");
    void save(enabled).then(
      () => onSaved?.(enabled),
      (error) => {
        input.checked = !enabled;
        notifySettings(`「${title}」没有保存：${plainError(error, "请再试一次")}`, "err");
      },
    ).finally(() => {
      input.disabled = false;
      input.removeAttribute("aria-busy");
    });
  });
}

const selectionBar = $<HTMLInputElement>("selection-bar");

const readingAloud = $<HTMLInputElement>("reading-aloud");

const nudgeToggle = $<HTMLInputElement>("nudge");

const openThreads = $<HTMLInputElement>("open-threads");

const attentionCues = $<HTMLInputElement>("attention-cues");

bindToggle(selectionBar, SELECTION_BAR_KEY);
bindToggle(readingAloud, READING_ALOUD_KEY);

(() => {
  const desc = $("point-shortcut-desc");
  const changeBtn = $<HTMLButtonElement>("point-shortcut-change");
  const resetBtn = $<HTMLButtonElement>("point-shortcut-reset");
  let current: PointShortcut = { ...DEFAULT_POINT_SHORTCUT };
  let listening = false;

  const show = (note?: string) => {
    const label = formatPointShortcut(current, navigator.platform);
    desc.textContent = note ?? `当前按 ${label}：没选中文字时进入网页指认，选中文字时直接提问。`;
    changeBtn.textContent = listening ? "取消" : "改快捷键";
    resetBtn.hidden = listening || isDefaultPointShortcut(current);
    $("ask-shortcut-note").textContent = `关掉后按 ${label} 或右键「问 By Your Side」仍然可用。`;
  };

  const onKey = (event: KeyboardEvent) => {
    event.preventDefault();
    event.stopPropagation();

    if (event.key === "Escape" && !event.metaKey && !event.ctrlKey && !event.altKey) {
      stop();

      return;
    }

    const recorded = recordPointShortcut(event, navigator.platform);
    if (!recorded) return;

    if (!recorded.ok) {
      show(recorded.error);

      return;
    }

    keep(recorded.shortcut, "已改成");
  };

  function keep(next: PointShortcut, done: string): void {
    void chrome.storage.local.set({ [POINT_SHORTCUT_KEY]: next }).then(
      () => { current = next; stop(`${done} ${formatPointShortcut(next, navigator.platform)}，打开着的网页马上生效。`); },
      () => stop("快捷键没有存上，还是原来的。请再试一次。"),
    );
  }

  function stop(note?: string): void {
    listening = false;
    removeEventListener("keydown", onKey, true);
    show(note);
  }

  changeBtn.addEventListener("click", () => {
    if (listening) {
      stop();

      return;
    }

    listening = true;
    addEventListener("keydown", onKey, true);
    show("请按下新的组合键（例如 ⌥/ 或 ⌥空格），按 Esc 取消。");
  });

  resetBtn.addEventListener("click", () => keep({ ...DEFAULT_POINT_SHORTCUT }, "已恢复默认"));
  chrome.storage.onChanged.addListener((changes, area) => {
    const change = area === "local" ? changes[POINT_SHORTCUT_KEY] : undefined;
    if (!change || listening) return;
    current = parsePointShortcut(change.newValue);
    show();
  });

  addEventListener("blur", () => {
    if (listening) stop();
  });

  show();
  void chrome.storage.local.get(POINT_SHORTCUT_KEY).then((got) => {
    current = parsePointShortcut(got[POINT_SHORTCUT_KEY]);
    if (!listening) show();
  }, () => {});
})();

bindToggle(nudgeToggle, NUDGE_KEY);
bindToggle($<HTMLInputElement>("browse-habits"), BROWSE_ON_KEY, renderBrowseState);
bindToggle($<HTMLInputElement>("edge-entry"), EDGE_ENTRY_KEY);
for (const { id } of OFFICIAL_PLUGINS) bindToggle($<HTMLInputElement>(`plugin-${id}`), on => setPlugin(id, on), on => showPlugin(id, on));
mountOwnPlugins($("own-plugins"), bindToggle);
bindToggle($<HTMLInputElement>("idle-cursor"), IDLE_CURSOR_KEY);

$<HTMLInputElement>("connector").addEventListener("change", event => {
  const input = event.currentTarget as HTMLInputElement;
  const enabled = input.checked;
  const status = $("labs-status");
  input.disabled = true;
  input.setAttribute("aria-busy", "true");
  void (async () => {
    try {
      const granted = enabled ? await chrome.permissions.request({ permissions: ["nativeMessaging"] }) : true;
      if (!granted) {
        input.checked = false;
        notifySettings("没有打开：需要允许 By Your Side 和电脑上的程序通信。", "err", status);
        return;
      }
      await chrome.storage.local.set({ [CONNECTOR_ENABLED_KEY]: enabled });
      if (!enabled) {
        notifySettings("已关闭，它们不能再派任务。", "ok", status);
        return;
      }
      const reply = await chrome.runtime.sendMessage({ type: CONNECTOR_ENABLE_MESSAGE }) as ConnectorEnableReply | undefined;
      if (reply?.state === "restarting") notifySettings("正在重启 By Your Side 以连上，侧栏会关一下，对话都在。", "ok", status);
      else if (reply?.state === "busy") notifySettings("已打开。当前任务做完后，关掉再打开这个开关就能连上。", "ok", status);
      else notifySettings("已打开，Claude Code、Codex 现在可以派任务了。", "ok", status);
    } catch (error) {
      input.checked = !enabled;
      await chrome.storage.local.set({ [CONNECTOR_ENABLED_KEY]: !enabled }).catch(() => undefined);
      notifySettings(`连接程序设置没有保存：${plainError(error, "请再试一次")}`, "err", status);
    } finally {
      input.disabled = false;
      input.removeAttribute("aria-busy");
    }
  })();
});

bindToggle($<HTMLInputElement>("mini-apps"), MINI_APPS_KEY);
bindToggle($<HTMLInputElement>("voice-diagnostics"), VOICE_DIAGNOSTICS_KEY);
for (const [id, key] of voiceLabs) bindToggle($<HTMLInputElement>(`lab-${id}`), key, on => showLabDetail(id, on));
bindToggle($<HTMLInputElement>('continuous-delegation'), CONTINUATION_KEY);
bindToggle(openThreads, OPEN_THREADS_KEY);
bindToggle(attentionCues, ATTENTION_CUES_KEY);

oauthLogin.addEventListener("click", () => void startLogin());

oauthCancel.addEventListener("click", () => login?.abort());

oauthLogout.addEventListener("click", () => void (async () => {
  if (await confirmDisconnect(selected?.id === ANTIGRAVITY_ID ? "断开连接" : "退出登录")) await logout();
})());

$("key-change").addEventListener("click", () => {
  changingKey = true;
  renderCredentialState();
  keyInput.focus();
});

$("key-delete").addEventListener("click", () => void (async () => {
  if (await confirmDisconnect("删除密钥")) await disconnectProvider();
})());
$("connection-remove").addEventListener("click", () => void (async () => {
  if (await confirmDisconnect("移除连接")) await disconnectProvider();
})());

baseUrlInput.addEventListener("input", () => { markConnectionDraft(); if (selected) syncRefreshControl(selected); });
keyInput.addEventListener("input", () => { markConnectionDraft(); hideKeyReason(); if (selected) syncRefreshControl(selected); });

testButton.addEventListener("click", () => void testConnection());

keyRetry.addEventListener("click", () => void retryAction?.());

saveButton.addEventListener("click", () => void save());

fastButton.addEventListener("click", () => { showPage("models"); document.getElementById("main-model-picker")?.focus(); });

$("voice-save").addEventListener("click", () => void saveVoiceKey());

voiceClear.addEventListener("click", () => void clearVoiceKey());

$("speech-save").addEventListener("click", () => void saveSpeechKey());

speechInput.addEventListener("keydown", (event) => { if (event.key === "Enter") void saveSpeechKey(); });

speechClear.addEventListener("click", () => void clearSpeechKey());

bindToggle(speakToggle, PTT_SPEAK_RESULT, renderSpeechState);

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && Object.keys(changes).some((k) => k === ANTIGRAVITY_CATALOG_KEY || k === CODEX_CATALOG_KEY || k === CUSTOM_CATALOG_KEY || k === OPENDESIGN_CATALOG_KEY || k === LIVE_MODELS_KEY || k === INPROC_CONFIG_KEY || k === INPROC_FAST_CONFIG_KEY || k === INPROC_BACKUP_CONFIG_KEY || k === INPROC_VOICE_KEY || k === INPROC_VOICE_MODEL_KEY || k === PTT_SPEECH_KEY || k === PTT_SPEAK_RESULT || k === STEP_VOICE_STORAGE_KEY || k === VOICE_PERSONA_STORAGE_KEY || k === VOICE_CHAT_LAB_KEY || k === PTT_LAB_KEY || k === SELECTION_BAR_KEY || k === READING_ALOUD_KEY || k === NUDGE_KEY || k === OPEN_THREADS_KEY || k === ATTENTION_CUES_KEY || k === SEND_SHORTCUT_KEY || k === ORB_STYLE_STORAGE_KEY || k === BROWSE_ON_KEY || k === MINI_APPS_KEY || k === TRANSLATION_STYLE_KEY || k === EDGE_ENTRY_KEY || k === PLUGINS_KEY || k === IDLE_CURSOR_KEY || k === CONTINUATION_KEY || k === VOICE_DIAGNOSTICS_KEY || k === CONNECTOR_ENABLED_KEY || k.startsWith(CONNECTION_PREFIX) || k.startsWith(INPROC_CREDENTIAL_PREFIX))) void reload();
});

const autoConnect = new URLSearchParams(location.search).get("connect");
const showPage = mountSettingsNavigation(() => closeForm(false));
$("connection-draft-return").addEventListener("click", () => {
  const id = connectionDrafts.keys().next().value;
  const choice = id && choiceOf(id);
  if (!choice) return;
  showPage("connections");
  select(choice);
});
$("connection-close").addEventListener("click", () => closeForm());
connectionDialog.addEventListener("cancel", (event) => {
  if (formPhase === "saving") { event.preventDefault(); return; }
  closeForm();
});
connectionDialog.addEventListener("close", () => { if (selected && !connectionDialog.open) closeForm(); });
$("connection-add").addEventListener("click", () => {
  addingConnection = !addingConnection;
  search.value = "";
  renderProviders();
  if (addingConnection) search.focus();
});
for (const select of [mainSelect, fastSelect, backupSelect]) mountModelPicker(select, value => {
  const config = optionConfig(value);
  return config ? providerModelIcon(config.provider, config.modelId, labelOf(config.provider)) : null;
}, group => providerModelIcon(group.dataset.modelProvider ?? "", "", group.label));
form.remove();
await reload();
void refreshCodexCatalog();
if (autoConnect === ANTIGRAVITY_ID) {
  history.replaceState(null, "", `${location.pathname}${location.hash}`);
  const choice = choiceOf(ANTIGRAVITY_ID);
  if (choice) {
    select(choice);
    if (await chrome.permissions.contains({ permissions: ["nativeMessaging"] }).catch(() => false)) void startLogin(true);
  }
}

const chatHistoryStatus = $("chat-history-status");
const chatHistoryClear = $<HTMLButtonElement>("chat-history-clear");

chatHistoryClear.addEventListener("click", async () => {
  const confirmed = await confirmSettingsAction({
    title: "清空全部聊天记录？",
    description: "此浏览器中的全部会话、草稿和会话内文件将永久删除，无法恢复。记忆、已保存的工具和模型连接会保留。",
    confirmLabel: "永久清空",
  });
  if (!confirmed) return;
  chatHistoryClear.disabled = true;
  try {
    const res = await chrome.runtime.sendMessage({ type: CLEAR_CHAT_HISTORY }) as { ok?: boolean; error?: string } | undefined;
    if (!res?.ok) throw new Error(res?.error || "请再试一次");
    notifySettings("聊天记录已清空。", "ok", chatHistoryStatus);
  } catch (error) {
    notifySettings(`清空失败：${plainError(error, "请再试一次")}`, "err", chatHistoryStatus);
  } finally {
    chatHistoryClear.disabled = false;
  }
});

const traceStatus = $("trace-status");

const download = (text: string, name: string) => {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([text], { type: "application/x-ndjson" }));
  link.download = name;
  link.click();
  URL.revokeObjectURL(link.href);
};

document.getElementById("trace-export")!.addEventListener("click", async () => {
  try {
    const exported = await exportDiagnostics();

    if (!exported.traceLines && !exported.voiceLines) {
      notifySettings("还没有诊断记录。", "ok", traceStatus);
      return;
    }

    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");

    if (exported.traceLines) download(exported.traces, `by-your-side-traces-${stamp}.jsonl`);

    if (exported.voiceLines) download(exported.voice, `by-your-side-voice-${stamp}.jsonl`);
    notifySettings(`已导出 ${exported.sessions} 个会话、${exported.traceLines} 条任务记录，${exported.voiceLines} 条语音记录。`, "ok", traceStatus);
  } catch (error) {
    notifySettings(`导出失败：${plainError(error, "请再试一次")}`, "err", traceStatus);
  }
});

document.getElementById("trace-clear")!.addEventListener("click", async () => {
  const confirmed = await confirmSettingsAction({
    title: "清空诊断记录？",
    description: "任务步骤与语音识别记录将从这个浏览器永久删除，无法恢复。记忆和对话不受影响。",
    confirmLabel: "永久清空",
  });
  if (!confirmed) return;
  try {
    await clearDiagnostics();
    notifySettings("诊断记录已清空。", "ok", traceStatus);
  } catch (error) {
    notifySettings(`清空失败：${plainError(error, "请再试一次")}`, "err", traceStatus);
  }
});

const backupDesc = document.getElementById("memory-backup-desc")!;
const memoryBackupStatus = document.getElementById("memory-backup-status")!;
const backupFile = $<HTMLInputElement>("memory-backup-file");
const backupConfirm = $<HTMLButtonElement>("memory-backup-confirm");
let backupPending: MemoryBackup | null = null;

const setMemoryBackupStatus = (text: string, tone?: "ok" | "err") => {
  setStatus(memoryBackupStatus, text, tone);
};

async function showBackupState(): Promise<void> {
  let documents: Record<string, string>;
  try { documents = await readMemoryDocuments(); }
  catch { backupDesc.textContent = "记忆恢复尚未完成或恢复记录无法读取；请勿卸载扩展，先检查恢复状态。"; return; }
  const state = await chrome.storage.local.get([BACKUP_LAST_KEY, BACKUP_ERROR_KEY]);
  const last = state[BACKUP_LAST_KEY] as { at?: unknown; file?: unknown } | undefined;

  if (!Object.keys(documents).length) {
    backupDesc.textContent = `选下载文件夹 ${BACKUP_FOLDER} 里最近的一份「记忆备份-日期.json」。`;
  } else if (typeof last?.at === "number" && typeof last.file === "string") {
    backupDesc.textContent = `记忆每次变化都会自动另存到下载文件夹，不上传。上次备份：${new Date(last.at).toLocaleString()}，文件「${last.file}」。`;
  } else {
    backupDesc.textContent = `卸载扩展会删除记忆，所以记忆每次变化都会自动另存到下载文件夹的 ${BACKUP_FOLDER} 里，不上传。重装后在这里选那份文件。`;
  }
  if (typeof state[BACKUP_ERROR_KEY] === "string") backupDesc.textContent += ` ${state[BACKUP_ERROR_KEY]}`;
}

async function applyBackup(backup: MemoryBackup): Promise<void> {
  await restoreBackup(backup);
  void chrome.runtime.sendMessage({ type: MEMORY_CHANGED }).catch(() => {});
  void chrome.runtime.sendMessage({ type: MEMORY_RESTORED }).catch(() => {});
  backupPending = null;
  backupConfirm.hidden = true;
  const restored = countBackup(backup.documents);
  setMemoryBackupStatus(`已恢复 ${restored.memories} 条记忆、${restored.tasks} 条过往任务。`, "ok");
  await showBackupState();
}

document.getElementById("memory-backup-pick")!.addEventListener("click", () => backupFile.click());

backupFile.addEventListener("change", async () => {
  const file = backupFile.files?.[0];
  backupFile.value = "";

  if (!file) return;
  backupPending = null;
  backupConfirm.hidden = true;
  if (file.size > MAX_BACKUP_BYTES) { setMemoryBackupStatus("备份文件超过 8 MB，无法恢复。", "err"); return; }

  try {
    const backup = parseBackup(await file.text());

    if (typeof backup === "string") { setMemoryBackupStatus(backup, "err"); return; }

    const documents = await readMemoryDocuments();
    const storage = await chrome.storage.local.get([...BACKUP_STORAGE_KEYS]);
    const names: Record<string, string> = { memories: "记忆", tasks: "过往任务", "site-notes": "站点笔记", "learned-operations": "已保存做法" };
    const existing = Object.keys(documents).map(key => names[key]).filter(Boolean);
    const removed = Object.keys(documents).filter(key => !(key in backup.documents)).map(key => names[key]).filter(Boolean);
    const changesSetting = BACKUP_STORAGE_KEYS.some(key => key in backup.storage && key in storage && backup.storage[key] !== storage[key]);

    if (existing.length || changesSetting) {
      const incoming = countBackup(backup.documents);
      backupPending = backup;
      backupConfirm.hidden = false;
      const removedText = removed.length ? `备份没有${removed.join("、")}，恢复会清除这些内容。` : "";
      setMemoryBackupStatus(`恢复会替换当前的${existing.length ? existing.join("、") : "浏览设置"}${changesSetting && existing.length ? "和浏览设置" : ""}；备份包含 ${incoming.memories} 条记忆、${incoming.tasks} 条过往任务。${removedText}确认就点「覆盖并恢复」。`);

      return;
    }

    await applyBackup(backup);
  } catch (error) {
    setMemoryBackupStatus(`恢复失败：${plainError(error, "这份备份读不了")}`, "err");
  }
});

backupConfirm.addEventListener("click", async () => {
  if (!backupPending) return;

  try {
    await applyBackup(backupPending);
  } catch (error) {
    setMemoryBackupStatus(`恢复失败：${plainError(error, "这份备份读不了")}`, "err");
  }
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && (BACKUP_LAST_KEY in changes || BACKUP_ERROR_KEY in changes)) void showBackupState();
});
void showBackupState();
