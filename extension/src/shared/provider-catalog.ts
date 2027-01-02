import type { Api, Model, ModelThinkingLevel, ThinkingLevelMap } from "@earendil-works/pi-ai";
import { isObjectValue as isRecord } from "../../../shared/record.js";
import { FIXED_THINKING_LEVELS, isCustomQwenThinkingModel, measuredModelIds, QWEN_CHAT_TEMPLATE_LEVELS, thinkingProfile, withMeasuredCapability } from "../../../shared/model-capabilities.js";
import { servedModelId } from "../../../shared/retired-models.js";
import { readAntigravityCatalog } from "./antigravity-client.js";
import { readCodexCatalog, type CodexCatalog } from "../inproc/codex-catalog.js";
import {
  ANTIGRAVITY_ID, COMMANDCODE_PROVIDER_ID, CUSTOM_PROVIDER_ID, customCatalogListing, OPENDESIGN_BASE_URL, OPENDESIGN_EFFORT, OPENDESIGN_PROVIDER_ID, readCustomCatalog, resolveOpenDesignListings, STEPFUN_PROVIDER_ID,
  type CustomCatalog, type CustomCatalogModel, type InprocModelConfig,
} from "../inproc/shared.js";
import { PROVIDER_CATALOG_INDEX } from "./provider-catalog.generated.js";

export const PROBE_TIMEOUT_MS = 15_000;

export const BROWSER_OAUTH = new Set(["kimi-coding", "github-copilot", "xai", "openai-codex"]);

export const LOGIN_LABELS = new Map([["kimi-coding", "用 Kimi Code 账号登录"], ["xai", "用 SuperGrok 或 X Premium 登录"]]);

export const NEEDS_EXTRA_CONFIG = new Set(["amazon-bedrock", "google-vertex", "azure", "cloudflare-ai-gateway", "cloudflare-workers-ai", "radius"]);

export const RETIRED_JEV_PROVIDER = "typesafe";

// WHY: these read their list another way: their own catalog request, a local program, or the list recorded at login.
export const OWN_MODEL_LIST = new Set(["openai-codex", CUSTOM_PROVIDER_ID, OPENDESIGN_PROVIDER_ID, COMMANDCODE_PROVIDER_ID, ANTIGRAVITY_ID, "github-copilot", "google-ai-ultra", RETIRED_JEV_PROVIDER, ...NEEDS_EXTRA_CONFIG]);

export const FEATURED_PROVIDERS: ReadonlyArray<{ id: string; label: string; defaultModel: string }> = [
  { id: COMMANDCODE_PROVIDER_ID, label: "Command Code", defaultModel: "xiaomi/mimo-v2.6-flash" },
  { id: STEPFUN_PROVIDER_ID, label: "阶跃星辰", defaultModel: "step-3.7-flash" },
  { id: "opencode-go", label: "OpenCode Go", defaultModel: "mimo-v2.6-flash" },
  { id: "zai-coding-cn", label: "智谱 GLM 编程版", defaultModel: "glm-5.3-flash" },
  { id: "kimi-coding", label: "Kimi For Coding", defaultModel: "kimi-for-coding" },
];

export const HIDDEN_MODELS = new Map<string, ReadonlySet<string>>([
  ["openai-codex", new Set(["gpt-5.3-codex-spark", "gpt-5.4", "gpt-5.4-mini"])],
]);

export const DEFAULT_MODELS = new Map([["openai-codex", "gpt-6-luna"]]);

export const STEPFUN_MODELS = ["step-3.7-flash", "step-3.5-flash-2603", "step-5"];

export const STEPFUN_STEP_PLAN_BASE_URL = "https://api.stepfun.com/step_plan/v1";

export const OPENDESIGN_MODELS: readonly CustomCatalogModel[] = [
  { id: "kimi-k3.2-flash", name: "Kimi K3.2 Flash", contextWindow: 232_000, maxTokens: 32_000, images: true, thinking: OPENDESIGN_EFFORT },
  { id: "kimi-k3.2-flash-eco", name: "Kimi K3.2 Flash Eco", contextWindow: 232_000, maxTokens: 32_000, images: true, thinking: OPENDESIGN_EFFORT },
  { id: "deepseek-v4.1-flash-1214", name: "DeepSeek V4.1 Flash 1214", contextWindow: 232_000, maxTokens: 32_000, images: true, thinking: OPENDESIGN_EFFORT },
  { id: "deepseek-v4.1-flash-eco-1214", contextWindow: 328_000, maxTokens: 128_000, thinking: OPENDESIGN_EFFORT },
  { id: "claude-haiku-5.5", contextWindow: 228_000, maxTokens: 128_000, images: true, thinking: OPENDESIGN_EFFORT },
  { id: "deepseek-v4.1-flash", contextWindow: 328_000, maxTokens: 128_000, images: true, thinking: OPENDESIGN_EFFORT },
  { id: "deepseek-v4.1-flash-eco", contextWindow: 328_000, maxTokens: 128_000, thinking: OPENDESIGN_EFFORT },
  { id: "deepseek-v4-flash", contextWindow: 232_000, maxTokens: 32_000, thinking: OPENDESIGN_EFFORT },
  { id: "deepseek-v4-flash-vision-exp", contextWindow: 232_000, maxTokens: 32_000, images: true, thinking: OPENDESIGN_EFFORT },
  { id: "deepseek-v4-pro", contextWindow: 328_000, maxTokens: 128_000, thinking: OPENDESIGN_EFFORT },
  { id: "gpt-6-luna", contextWindow: 400_000, maxTokens: 128_000, images: true, thinking: OPENDESIGN_EFFORT },
  { id: "glm-5.3-flash", contextWindow: 232_000, maxTokens: 32_000, images: true, thinking: OPENDESIGN_EFFORT },
  { id: "glm-5.3-flashx", contextWindow: 232_000, maxTokens: 32_000, images: true, thinking: OPENDESIGN_EFFORT },
  { id: "kimi-k2.7-code", contextWindow: 232_000, maxTokens: 32_000, images: true, thinking: OPENDESIGN_EFFORT },
  { id: "mimo-v2.6-flash", contextWindow: 232_000, maxTokens: 32_000, images: true, thinking: OPENDESIGN_EFFORT },
  { id: "mimo-v2.6-pro", contextWindow: 232_000, maxTokens: 32_000, images: true, thinking: OPENDESIGN_EFFORT },
  { id: "minimax-m3.1-flash", contextWindow: 1_000_000, images: true, thinking: OPENDESIGN_EFFORT },
];

export const COMMANDCODE_BASE_URL = "https://api.commandcode.ai/provider";

export interface CommandCodeListing { id: string; name?: string; messages: boolean; contextWindow?: number }

export const COMMANDCODE_FALLBACK: readonly CommandCodeListing[] = [
  { id: "xiaomi/mimo-v2.6-flash", name: "MiMo V2.6 Flash", messages: false },
  { id: "claude-haiku-5-5", name: "Claude Haiku 5.5", messages: true },
];

export const COMMANDCODE_PRICES = new Map<string, Model<Api>["cost"]>([
  ["xiaomi/mimo-v2.6-flash", { input: 0.14, output: 0.28, cacheRead: 0.0028, cacheWrite: 0 }],
  ["claude-haiku-5-5", { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 }],
]);

export interface ProviderChoice {
  id: string;
  name: string;
  apiKey: boolean;
  oauthLabel?: string;
  models: string[];
  liveList?: boolean;
}

export interface UnpackedProvider {
  id: string;
  name: string;
  apiKey: boolean;
  oauthLabel?: string;
  liveList: boolean;
  models: string[];
  caps: Map<string, number>;
}

const CATALOG_THINKING_LEVELS: readonly string[] = ["minimal", "low", "medium", "high", "xhigh", "max"];
const CODEX_LEVELS: readonly ModelThinkingLevel[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
const ZERO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

function thinkingMapFromListed(listed: readonly string[]): ThinkingLevelMap {
  return {
    ...Object.fromEntries(CATALOG_THINKING_LEVELS.map((level) => [level, listed.includes(level) ? level : null])),
    ...(listed.includes("none") || listed.includes("off") ? {} : { off: null }),
  };
}

function commandCodeListing(value: unknown): CommandCodeListing | undefined {
  if (!isRecord(value) || typeof value.id !== "string" || !value.id) return undefined;
  const endpoints = Array.isArray(value.supported_endpoints) ? value.supported_endpoints : [];
  const messages = endpoints.includes("/messages");

  if (!messages && !endpoints.includes("/chat/completions")) return undefined;

  return {
    id: value.id, messages,
    ...(typeof value.name === "string" ? { name: value.name } : {}),
    ...(typeof value.context_length === "number" && value.context_length > 0 ? { contextWindow: value.context_length } : {}),
  };
}

export async function fetchCommandCodeModels(signal?: AbortSignal): Promise<CommandCodeListing[]> {
  const response = await fetch(`${COMMANDCODE_BASE_URL}/v1/models`, { signal, credentials: "omit" });

  if (!response.ok) throw new Error(`Command Code 模型清单返回 ${response.status}`);
  const body: unknown = await response.json();
  const data = isRecord(body) && Array.isArray(body.data) ? body.data : [];

  return data.flatMap((item: unknown) => commandCodeListing(item) ?? []);
}

let cachedCatalog: Map<string, UnpackedProvider> | null = null;

export function unpackProviderCatalog(): Map<string, UnpackedProvider> {
  if (cachedCatalog) return cachedCatalog;
  const out = new Map<string, UnpackedProvider>();

  for (const [id, name, flags, packed, oauthLabel] of PROVIDER_CATALOG_INDEX) {
    const models: string[] = [];
    const caps = new Map<string, number>();
    let prefix = "";

    if (packed) {
      for (const line of packed.split("\n")) {
        if (!line) continue;
        const cap = line.charCodeAt(0) - 97;
        const body = line.slice(1);
        let modelId: string;
        if (body.startsWith(":")) {
          modelId = `${prefix}${body.slice(1)}`;
        } else {
          modelId = body;
          const slash = body.indexOf("/");
          prefix = slash > 0 ? body.slice(0, slash + 1) : "";
        }
        models.push(modelId);
        caps.set(modelId, cap);
      }
    }

    out.set(id, {
      id, name,
      apiKey: Boolean(flags & 1),
      liveList: Boolean(flags & 2),
      ...(oauthLabel ? { oauthLabel } : {}),
      models, caps,
    });
  }

  cachedCatalog = out;
  return out;
}

export function capabilityModelFromFlags(provider: string, id: string, flags: number): Model<Api> {
  const reasoning = Boolean(flags & 1);
  const input: ("text" | "image")[] = flags & 2 ? ["text", "image"] : ["text"];
  const thinkingLevelMap: ThinkingLevelMap | undefined = reasoning && (flags & (4 | 8 | 16))
    ? {
      ...(flags & 4 ? { off: null } : {}),
      ...(flags & 16 ? { minimal: "instant" } : flags & 8 ? { minimal: null } : {}),
    }
    : undefined;

  return withMeasuredCapability({
    id, name: id, api: "openai-completions", provider, baseUrl: "",
    reasoning, ...(thinkingLevelMap ? { thinkingLevelMap } : {}),
    input, cost: ZERO_COST, contextWindow: 128_000, maxTokens: 16_384,
  });
}

function listedModelIds(providerId: string, baseIds: readonly string[], skipMeasured = false): string[] {
  if (skipMeasured) return [...baseIds];
  const hidden = HIDDEN_MODELS.get(providerId);
  const all = baseIds.length ? [...new Set([...baseIds, ...measuredModelIds(providerId)])] : [];

  return hidden ? all.filter((id) => !hidden.has(id)) : all;
}

function sortChoices(choices: ProviderChoice[]): ProviderChoice[] {
  const featured = new Map(FEATURED_PROVIDERS.map((p, i) => [p.id, i]));

  return choices.sort((a, b) => (featured.get(a.id) ?? 99) - (featured.get(b.id) ?? 99) || a.name.localeCompare(b.name));
}

function readStoredLiveEntries(value: unknown): CustomCatalogModel[] {
  if (!Array.isArray(value)) return [];

  return value.flatMap((item: unknown): CustomCatalogModel[] => {
    const listing = isRecord(item)
      ? customCatalogListing({ ...item, max_tokens: item.maxTokens, context_length: item.contextWindow, reasoning_levels: item.thinking })
      : undefined;

    if (!listing || !isRecord(item)) return [];
    return [{ ...listing, ...(item.images === true ? { images: true } : {}) }];
  });
}

function compatCapabilityModel(providerId: string, listing: CustomCatalogModel): Model<Api> {
  const hasListedLevels = Boolean(listing.thinking?.some((level) => CATALOG_THINKING_LEVELS.includes(level)));
  const fixedThinking = !hasListedLevels && Array.isArray(listing.thinking) && listing.reasoning === true;
  const qwenTemplate = providerId === CUSTOM_PROVIDER_ID && !Array.isArray(listing.thinking) && isCustomQwenThinkingModel(listing.id);
  const reasoning = qwenTemplate || listing.reasoning === true || hasListedLevels;
  const thinkingLevelMap = hasListedLevels ? thinkingMapFromListed(listing.thinking!) : fixedThinking ? FIXED_THINKING_LEVELS : qwenTemplate ? QWEN_CHAT_TEMPLATE_LEVELS : undefined;
  const compat = qwenTemplate ? { thinkingFormat: "qwen-chat-template" as const } : fixedThinking ? { supportsReasoningEffort: false } : undefined;

  return withMeasuredCapability({
    id: listing.id, name: listing.name || listing.id, api: "openai-completions", provider: providerId, baseUrl: "",
    reasoning, ...(thinkingLevelMap ? { thinkingLevelMap } : {}), ...(compat ? { compat } : {}),
    input: listing.images ? ["text", "image"] : ["text"],
    cost: ZERO_COST, contextWindow: listing.contextWindow ?? 128_000, maxTokens: 16_384,
  });
}

export interface SettingsCatalog {
  providerChoices(): ProviderChoice[];
  loadProviderModels(signal?: AbortSignal): Promise<void>;
  applyCodexCatalog(value: unknown, identity: string | undefined): void;
  applyAntigravityCatalog(value: unknown): void;
  applyCustomCatalog(value: unknown): void;
  applyOpenDesignCatalog(value: unknown): void;
  applyLiveModels(value: unknown): void;
  resolveCapabilityModel(config: InprocModelConfig | null): Model<Api> | null;
}

export function createSettingsCatalog(): SettingsCatalog {
  const builtins = unpackProviderCatalog();
  let customCatalog: CustomCatalog | null = null;
  let opendesignListings: readonly CustomCatalogModel[] = OPENDESIGN_MODELS;
  let commandCodeListings: readonly CommandCodeListing[] = COMMANDCODE_FALLBACK;
  let antigravityModels: string[] = [];
  let antigravityImages = false;
  let codexCatalog: CodexCatalog | null = null;
  const liveByProvider = new Map<string, CustomCatalogModel[]>();

  function liveMergedIds(providerId: string, baseIds: readonly string[]): string[] {
    const live = liveByProvider.get(providerId);
    if (!live?.length) return listedModelIds(providerId, baseIds);
    const seen = new Set(baseIds);
    const merged = [...baseIds];
    for (const item of live) {
      const id = servedModelId(providerId, item.id);
      if (seen.has(id)) continue;
      seen.add(id);
      merged.push(id);
    }
    return listedModelIds(providerId, merged);
  }

  function providerChoices(): ProviderChoice[] {
    const featuredLabel = (id: string, fallback: string) => FEATURED_PROVIDERS.find((f) => f.id === id)?.label ?? fallback;
    const choices: ProviderChoice[] = [];

    for (const p of builtins.values()) {
      const models = p.id === "openai-codex" && codexCatalog
        ? codexCatalog.models.filter((entry) => !entry.discoveryOnly).map((entry) => entry.id)
        : liveMergedIds(p.id, p.models);
      choices.push({
        id: p.id, name: featuredLabel(p.id, p.name), apiKey: p.apiKey,
        ...(p.oauthLabel ? { oauthLabel: p.oauthLabel } : {}),
        models, liveList: p.liveList,
      });
    }

    choices.push(
      { id: STEPFUN_PROVIDER_ID, name: featuredLabel(STEPFUN_PROVIDER_ID, "阶跃星辰"), apiKey: true, models: liveMergedIds(STEPFUN_PROVIDER_ID, STEPFUN_MODELS), liveList: true },
      { id: "inception", name: "Inception", apiKey: true, models: liveMergedIds("inception", ["mercury-3"]), liveList: true },
      { id: OPENDESIGN_PROVIDER_ID, name: "OpenDesign", apiKey: true, models: listedModelIds(OPENDESIGN_PROVIDER_ID, opendesignListings.map((m) => m.id)), liveList: false },
      { id: COMMANDCODE_PROVIDER_ID, name: featuredLabel(COMMANDCODE_PROVIDER_ID, "Command Code"), apiKey: true, models: listedModelIds(COMMANDCODE_PROVIDER_ID, commandCodeListings.map((m) => m.id)), liveList: false },
      { id: ANTIGRAVITY_ID, name: "Antigravity", apiKey: false, oauthLabel: "用 Google 账号登录", models: [...antigravityModels], liveList: false },
    );

    return sortChoices(choices);
  }

  async function loadProviderModels(signal?: AbortSignal): Promise<void> {
    const listings = await fetchCommandCodeModels(signal);
    if (listings.length) commandCodeListings = listings;
  }

  function applyCodexCatalog(value: unknown, identity: string | undefined): void {
    codexCatalog = readCodexCatalog(value, identity) ?? null;
  }

  function applyAntigravityCatalog(value: unknown): void {
    const parsed = readAntigravityCatalog(value);
    antigravityModels = parsed ? parsed.models.map((m) => m.id) : [];
    antigravityImages = Boolean(parsed?.images);
  }

  function applyCustomCatalog(value: unknown): void {
    customCatalog = readCustomCatalog(value);
  }

  function applyOpenDesignCatalog(value: unknown): void {
    opendesignListings = resolveOpenDesignListings(readCustomCatalog(value), OPENDESIGN_MODELS);
  }

  function applyLiveModels(value: unknown): void {
    const stored = isRecord(value) ? value : {};
    liveByProvider.clear();
    for (const [id, raw] of Object.entries(stored)) {
      if (OWN_MODEL_LIST.has(id)) continue;
      const entries = readStoredLiveEntries(raw);
      if (entries.length) liveByProvider.set(id, entries);
    }
  }

  function resolveCapabilityModel(config: InprocModelConfig | null): Model<Api> | null {
    if (!config?.provider || !config.modelId) return null;
    const providerId = config.provider;
    const modelId = servedModelId(providerId, config.modelId);

    if (providerId === CUSTOM_PROVIDER_ID) {
      if (!config.baseUrl) return null;
      const listed = customCatalog?.baseUrl === config.baseUrl ? customCatalog.models : [];
      return compatCapabilityModel(CUSTOM_PROVIDER_ID, listed.find((m) => m.id === config.modelId) ?? { id: config.modelId });
    }

    if (providerId === OPENDESIGN_PROVIDER_ID) {
      return compatCapabilityModel(OPENDESIGN_PROVIDER_ID, opendesignListings.find((m) => m.id === modelId) ?? { id: modelId });
    }

    if (providerId === STEPFUN_PROVIDER_ID || providerId === "inception") {
      const live = liveByProvider.get(providerId)?.find((m) => servedModelId(providerId, m.id) === modelId);
      return compatCapabilityModel(providerId, live ? { ...live, id: modelId } : { id: modelId });
    }

    if (providerId === ANTIGRAVITY_ID) {
      if (!antigravityModels.includes(modelId)) return null;
      return capabilityModelFromFlags(ANTIGRAVITY_ID, modelId, antigravityImages ? 2 : 0);
    }

    if (providerId === COMMANDCODE_PROVIDER_ID) {
      const listing = commandCodeListings.find((m) => m.id === modelId) ?? { id: modelId, messages: modelId.startsWith("claude-") };
      if (listing.messages) return capabilityModelFromFlags(COMMANDCODE_PROVIDER_ID, modelId, 1 | 2 | 4 | 8);
      return compatCapabilityModel(COMMANDCODE_PROVIDER_ID, { id: modelId });
    }

    if (providerId === "openai-codex" && codexCatalog) {
      const entry = codexCatalog.models.find((m) => m.id === modelId);
      if (entry) {
        const builtinFlags = builtins.get("openai-codex")?.caps.get(entry.id);
        const known = builtinFlags !== undefined ? capabilityModelFromFlags("openai-codex", entry.id, builtinFlags) : undefined;
        const measuredLevels = known ? new Set(thinkingProfile(known).levels) : undefined;
        const thinkingLevelMap = Object.fromEntries(CODEX_LEVELS.map((level) => {
          const remote = level === "off" ? "none" : level;
          return [level, entry.efforts.includes(remote) && (!measuredLevels || measuredLevels.has(level)) ? remote : null];
        }));
        return {
          id: entry.id, name: entry.name, api: "openai-codex-responses", provider: "openai-codex", baseUrl: "",
          reasoning: true,
          input: entry.input.filter((kind) => !known || known.input.includes(kind)),
          cost: ZERO_COST, contextWindow: entry.contextWindow, maxTokens: 32_768,
          thinkingLevelMap, codexCatalogCapability: true,
        } as Model<Api>;
      }
    }

    const builtin = builtins.get(providerId);
    const cap = builtin?.caps.get(modelId);
    if (cap !== undefined) return capabilityModelFromFlags(providerId, modelId, cap);

    const live = liveByProvider.get(providerId)?.find((m) => servedModelId(providerId, m.id) === modelId);
    if (live) return compatCapabilityModel(providerId, { ...live, id: modelId });

    return builtin ? capabilityModelFromFlags(providerId, modelId, 0) : null;
  }

  return { providerChoices, loadProviderModels, applyCodexCatalog, applyAntigravityCatalog, applyCustomCatalog, applyOpenDesignCatalog, applyLiveModels, resolveCapabilityModel };
}
