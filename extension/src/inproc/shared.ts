import { GPT_LIVE_MODEL, STEP_REALTIME_MODEL } from "../../../shared/voice.js";
import { isObjectValue as isRecord } from "../../../shared/record.js";

export const INPROC_PORT_NAME = "inproc-host";

export const INPROC_CONFIG_KEY = "inproc_model_config";

export const CODEX_CATALOG_KEY = "inproc_codex_catalog";

export const CUSTOM_CATALOG_KEY = "inproc_custom_catalog";
export const OPENDESIGN_PROVIDER_ID = "opendesign";
export const OPENDESIGN_BASE_URL = "https://amr-link.open-design.ai/v1";
export const OPENDESIGN_CATALOG_KEY = "inproc_opendesign_catalog";
export const OPENDESIGN_EFFORT: readonly string[] = ["low", "high", "max"];
export const ANTIGRAVITY_ID = "antigravity";
export const ANTIGRAVITY_CATALOG_KEY = "inproc_antigravity_catalog";
export const ANTIGRAVITY_PORT = "antigravity-native";

// WHY: only the background writes this key, so two settings windows cannot overwrite each other.
export const LIVE_MODELS_KEY = "inproc_live_models";
export const REFRESH_LIVE_MODELS = "refresh_live_models";

export const INPROC_FAST_CONFIG_KEY = "inproc_fast_model_config";

export const INPROC_BACKUP_CONFIG_KEY = "inproc_backup_model_config";

export const INPROC_DOCUMENT = "inproc.html";

export const MEMORY_BACKUP_DOWNLOAD_TARGET = "memory-backup-download";

export const INPROC_KEEPALIVE_MS = 20_000;

export const INPROC_VOICE_KEY = "inproc_voice_key";

export const INPROC_VOICE_MODEL_KEY = "inproc_voice_model";

// WHY: StepFun retires this id, but choices people saved earlier still hold it.
const RETIRED_STEP_REALTIME_MODEL = "stepaudio-3-realtime-preview";

export type InprocVoiceModel = typeof STEP_REALTIME_MODEL | "stepaudio-2.5-realtime" | typeof GPT_LIVE_MODEL;

export function resolveVoiceModel(value: unknown): InprocVoiceModel {
  if (value === undefined || value === RETIRED_STEP_REALTIME_MODEL) return STEP_REALTIME_MODEL;

  if (value === STEP_REALTIME_MODEL || value === "stepaudio-2.5-realtime" || value === GPT_LIVE_MODEL) return value;
  throw new Error("语音模型设置无效，请在「模型与语音」重新选择后再开启。");
}


const VOICE_HEADER_RULE_ID = 7101;

const PLAN_VOICE_HEADER_RULE_ID = 7102;

export async function installVoiceHeaderRule(key: string): Promise<boolean> {
  const configured = key.trim().length > 0;

  const rule = (id: number, urlFilter: string): chrome.declarativeNetRequest.Rule => ({
    id, priority: 1,
    action: { type: chrome.declarativeNetRequest.RuleActionType.MODIFY_HEADERS, requestHeaders: [{ header: "Authorization", operation: chrome.declarativeNetRequest.HeaderOperation.SET, value: `Bearer ${key.trim()}` }] },
    condition: {
      urlFilter,
      resourceTypes: [chrome.declarativeNetRequest.ResourceType.WEBSOCKET],
      initiatorDomains: [chrome.runtime.id],
      tabIds: [chrome.tabs.TAB_ID_NONE],
    },
  });

  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [VOICE_HEADER_RULE_ID, PLAN_VOICE_HEADER_RULE_ID],
    addRules: configured ? [rule(VOICE_HEADER_RULE_ID, "||api.stepfun.com/v1/realtime"), rule(PLAN_VOICE_HEADER_RULE_ID, "||api.stepfun.com/step_plan/v1/realtime")] : [],
  });

  return configured;
}

export interface InprocModelConfig {
  provider: string;
  modelId: string;
  baseUrl?: string;
}

export const CUSTOM_PROVIDER_ID = "custom";
export const CUSTOM_ENDPOINT_ENV = "SIDEAGENT_CUSTOM_ENDPOINT";

export interface CustomCatalogModel { id: string; name?: string; contextWindow?: number; maxTokens?: number; images?: boolean; reasoning?: boolean; thinking?: readonly string[] }
export interface CustomCatalog { baseUrl: string; models: CustomCatalogModel[] }

function positiveInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : undefined;
}

export function readCustomCatalog(value: unknown): CustomCatalog | null {
  if (!value || typeof value !== "object" || !("baseUrl" in value) || typeof value.baseUrl !== "string" || !("models" in value) || !Array.isArray(value.models)) return null;
  const models = value.models.flatMap((item: unknown): CustomCatalogModel[] => {
    if (!item || typeof item !== "object" || !("id" in item) || typeof item.id !== "string" || !item.id) return [];
    const name = "name" in item && typeof item.name === "string" && item.name.trim() ? item.name.trim() : undefined;
    const contextWindow = "contextWindow" in item ? positiveInt(item.contextWindow) : undefined;
    const maxTokens = "maxTokens" in item ? positiveInt(item.maxTokens) : undefined;
    return [{
      id: item.id,
      ...(name && name !== item.id ? { name } : {}),
      ...(contextWindow ? { contextWindow } : {}),
      ...(maxTokens ? { maxTokens } : {}),
      ...("images" in item && item.images === true ? { images: true } : {}),
      ...("reasoning" in item && item.reasoning === true ? { reasoning: true } : {}),
      ...("thinking" in item && Array.isArray(item.thinking) ? { thinking: item.thinking.filter((level: unknown): level is string => typeof level === "string") } : {}),
    }];
  });
  return { baseUrl: value.baseUrl, models };
}

export function extractEffortLevels(value: Record<string, unknown>): string[] {
  const fromArray = (raw: unknown): string[] | undefined => {
    if (!Array.isArray(raw)) return undefined;
    const items = raw.flatMap((entry: unknown): string[] => {
      if (typeof entry === "string" && entry) return [entry];
      if (isRecord(entry) && typeof entry.effort === "string" && entry.effort) return [entry.effort];
      return [];
    });
    return items.length ? items : undefined;
  };
  const reasoningObj = isRecord(value.reasoning) ? value.reasoning : undefined;
  const effortObj = isRecord(reasoningObj?.effort) ? reasoningObj.effort : undefined;
  const thinkEfforts = isRecord(value.think_efforts) ? value.think_efforts : undefined;
  const capabilities = isRecord(value.capabilities) ? value.capabilities : undefined;
  const capReasoning = isRecord(capabilities?.reasoning) ? capabilities.reasoning : undefined;
  const capEffort = isRecord(capabilities?.effort) ? capabilities.effort : undefined;
  const listed = fromArray(value.reasoning_levels)
    ?? fromArray(value.supported_reasoning_levels)
    ?? fromArray(thinkEfforts?.valid_efforts)
    ?? fromArray(effortObj?.valid)
    ?? fromArray(reasoningObj?.supported_efforts)
    ?? fromArray(capReasoning?.effort)
    ?? ["minimal", "low", "medium", "high", "xhigh", "max"].filter((level) => isRecord(capEffort?.[level]) && capEffort[level].supported === true);
  return listed.length && reasoningObj?.mandatory === false && !listed.includes("none") ? [...listed, "none"] : listed;
}

function hasExplicitEffortList(value: Record<string, unknown>): boolean {
  const reasoningObj = isRecord(value.reasoning) ? value.reasoning : undefined;
  const effortObj = isRecord(reasoningObj?.effort) ? reasoningObj.effort : undefined;
  const thinkEfforts = isRecord(value.think_efforts) ? value.think_efforts : undefined;
  const capabilities = isRecord(value.capabilities) ? value.capabilities : undefined;
  const capReasoning = isRecord(capabilities?.reasoning) ? capabilities.reasoning : undefined;
  return [
    value.reasoning_levels,
    value.supported_reasoning_levels,
    thinkEfforts?.valid_efforts,
    effortObj?.valid,
    reasoningObj?.supported_efforts,
    capReasoning?.effort,
  ].some(Array.isArray);
}

export function customCatalogListing(value: unknown): CustomCatalogModel | undefined {
  if (!isRecord(value) || typeof value.id !== "string" || !value.id) return undefined;
  const label = [value.magpie_label, value.display_name, value.name].find((text): text is string => typeof text === "string" && text.trim().length > 0)?.trim();
  const limit = isRecord(value.limit) ? value.limit : undefined;
  const topProvider = isRecord(value.top_provider) ? value.top_provider : undefined;
  const metadata = isRecord(value.metadata) ? value.metadata : undefined;
  const rawContext = [value.context_length, value.context_window, limit?.context].map(positiveInt).find((size): size is number => size !== undefined);
  const contextBudget = positiveInt(metadata?.context_budget);
  // WHY: OpenDesign /v1/models pairs a 1M raw ceiling with a smaller official Agent context_budget (e.g. 232K); capping to context_budget lets ContextFit trim before upstream prefill timeouts or 400 errors.
  const contextWindow = rawContext && contextBudget ? Math.min(rawContext, contextBudget) : (contextBudget ?? rawContext);
  const maxTokens = [value.max_completion_tokens, value.max_output_tokens, value.max_tokens, value.outputTokenLimit, topProvider?.max_completion_tokens, limit?.output, metadata?.output_budget].map(positiveInt).find((size): size is number => size !== undefined);
  const inputs = isRecord(value.modalities) && Array.isArray(value.modalities.input) ? value.modalities.input : [];
  const archInputs = isRecord(value.architecture) && Array.isArray(value.architecture.input_modalities) ? value.architecture.input_modalities : [];
  const images = inputs.includes("image") || archInputs.includes("image");
  const params = Array.isArray(value.supported_parameters) ? value.supported_parameters : [];
  const reasoning = value.reasoning === true || value.supports_reasoning === true || params.includes("reasoning");
  const thinking = extractEffortLevels(value);
  const keepEmptyThinking = !thinking.length && reasoning && hasExplicitEffortList(value);
  return {
    id: value.id,
    ...(label && label !== value.id ? { name: label } : {}),
    ...(contextWindow ? { contextWindow } : {}),
    ...(maxTokens ? { maxTokens } : {}),
    ...(images ? { images: true } : {}),
    ...(reasoning ? { reasoning: true } : {}),
    ...(thinking.length || keepEmptyThinking ? { thinking } : {}),
  };
}

export function resolveOpenDesignListings(catalog: CustomCatalog | null, fallback: readonly CustomCatalogModel[]): CustomCatalogModel[] {
  if (!catalog?.models.length) return [...fallback];
  const stale = catalog.models.every((item) => !item.reasoning && !item.images && !item.thinking?.length);
  const knownById = stale ? new Map(fallback.map((item) => [item.id, item])) : undefined;
  return catalog.models.map((item): CustomCatalogModel => {
    const known = knownById?.get(item.id);
    const images = item.images ?? known?.images;
    const maxTokens = item.maxTokens ?? known?.maxTokens;
    const thinking = item.thinking?.length ? item.thinking : item.reasoning ? [...OPENDESIGN_EFFORT] : known?.thinking;
    return {
      ...item,
      ...(maxTokens ? { maxTokens } : {}),
      ...(images ? { images: true } : {}),
      ...(thinking?.length ? { thinking } : {}),
    };
  });
}

export async function fetchCustomCatalog(baseUrl: string, key: string, signal?: AbortSignal): Promise<CustomCatalog> {
  const endpoint = baseUrl.replace(/\/+$/, "");
  const response = await fetch(`${endpoint}/models`, {
    credentials: "omit",
    signal,
    ...(key ? { headers: { authorization: `Bearer ${key}` } } : {}),
  });

  if (!response.ok) throw new Error(`模型清单返回 ${response.status}`);
  const body: unknown = await response.json();
  const data = isRecord(body) && Array.isArray(body.data) ? body.data : [];

  return { baseUrl, models: data.flatMap((item: unknown) => customCatalogListing(item) ?? []) };
}

export function modelCredential(config: InprocModelConfig, key: string): StoredCredential {
  return config.provider === CUSTOM_PROVIDER_ID && config.baseUrl
    ? { type: "api_key", key, env: { [CUSTOM_ENDPOINT_ENV]: config.baseUrl } }
    : { type: "api_key", key };
}

export const STEPFUN_PROVIDER_ID = "stepfun";
export const COMMANDCODE_PROVIDER_ID = "commandcode";

export const INPROC_CREDENTIAL_PREFIX = "inproc_cred:";

export type StoredCredential =
  | { type: "api_key"; key?: string; env?: Record<string, string> }
  | { type: "oauth"; access: string; refresh: string; expires: number; [key: string]: string | number | boolean | null | undefined };

export interface StoredCredentials { [providerId: string]: StoredCredential }

type StorageEntries = ReadonlyArray<readonly [string, unknown]>;

function isStoredCredential(value: unknown): value is StoredCredential {
  if (typeof value !== "object" || value === null || !("type" in value)) return false;

  if (value.type === "api_key") {
    const keyOk = !("key" in value) || value.key === undefined || typeof value.key === "string";
    const envOk = !("env" in value) || value.env === undefined || !!value.env && typeof value.env === "object" && !Array.isArray(value.env) && Object.values(value.env).every(item => typeof item === "string");
    return keyOk && envOk;
  }

  return value.type === "oauth" && "access" in value && typeof value.access === "string" && "refresh" in value && typeof value.refresh === "string" && "expires" in value && typeof value.expires === "number";
}

const isText = (value: unknown): value is string => typeof value === "string";

export function pickCredentials(entries: StorageEntries): StoredCredentials {
  const credentials: StoredCredentials = {};

  for (const [key, value] of entries) {
    if (key.startsWith(INPROC_CREDENTIAL_PREFIX) && isStoredCredential(value)) credentials[key.slice(INPROC_CREDENTIAL_PREFIX.length)] = value;
  }

  return credentials;
}

export function resolveVoiceKey(entries: StorageEntries): string {
  const own = entries.find(([key]) => key === INPROC_VOICE_KEY)?.[1];

  if (isText(own) && own.trim()) return own.trim();
  const shared = pickCredentials(entries)[STEPFUN_PROVIDER_ID];

  return shared?.type === "api_key" && shared.key ? shared.key : "";
}
