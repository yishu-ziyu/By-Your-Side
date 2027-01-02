import { isObjectValue as isRecord } from "../../../shared/record.js";
import type { Api, AssistantMessage, AuthOperationOptions, Credential, CredentialInfo, CredentialStore, Model, MutableModels, Provider } from "@earendil-works/pi-ai";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai/auth/credential-store";
import { createModels, createProvider } from "@earendil-works/pi-ai/models";
import { anthropicMessagesApi } from "@earendil-works/pi-ai/api/anthropic-messages.lazy";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { registerBundledOAuthFlowLoaders } from "@earendil-works/pi-ai/auth/oauth/load";
import type { ModelPort, ModelPortObserver } from "@sideagent/agent/browser-core";
import { classifyAbortReason, type ModelAbortReason } from "../../../shared/run-trace-core.js";
import { isPermanentModelError, isTransientModelError, permanentModelErrorKind, retryWhenBusy, type PermanentModelErrorKind } from "../../../shared/provider-busy.js";
import { cleanReply, cleanReplyStream } from "./clean-reply.js";
import { NO_MODEL_TEXT, isProviderBusyError, isQuotaError } from "../../../shared/user-facing.js";
import { FAST_MODEL_ALERT_EVENT, FAST_MODEL_ALERT_QUERY, type FastModelAlert } from "../shared/auxiliary-alert.js";
import {
  BROWSER_OAUTH, COMMANDCODE_BASE_URL, COMMANDCODE_FALLBACK, COMMANDCODE_PRICES, DEFAULT_MODELS, FEATURED_PROVIDERS, fetchCommandCodeModels, HIDDEN_MODELS, LOGIN_LABELS, NEEDS_EXTRA_CONFIG, OPENDESIGN_MODELS, OWN_MODEL_LIST, PROBE_TIMEOUT_MS, RETIRED_JEV_PROVIDER, STEPFUN_MODELS, STEPFUN_STEP_PLAN_BASE_URL, unpackProviderCatalog,
  type CommandCodeListing, type ProviderChoice,
} from "../shared/provider-catalog.js";
import { FIXED_THINKING_LEVELS, hasQwenChatTemplate, isCustomQwenThinkingModel, measuredModelIds, providerConcurrency, QWEN_CHAT_TEMPLATE_LEVELS, thinkingProfile, unlistedModel, withChatTemplateFallback, withMeasuredCapability } from "../../../shared/model-capabilities.js";
import { servedModelId } from "../../../shared/retired-models.js";
import { gatedCall, gatedStream, ProviderGate, type QueuePurpose } from "./provider-gate.js";
import { ANTIGRAVITY_ID, COMMANDCODE_PROVIDER_ID, CUSTOM_PROVIDER_ID, CUSTOM_ENDPOINT_ENV, OPENDESIGN_BASE_URL, OPENDESIGN_PROVIDER_ID, readCustomCatalog, resolveOpenDesignListings, STEPFUN_PROVIDER_ID, type CustomCatalog, type CustomCatalogModel, type InprocModelConfig, type StoredCredentials } from "./shared.js";
import { codexIdentity, readCodexCatalog } from "./codex-catalog.js";
import { compactModelImages } from "./model-image-payload.js";
import { listEndpoint, LISTED_THINKING_LEVELS, listedThinkingMap, readLiveModels, requestLiveModels, withLiveModels, type LiveModel } from "./live-models.js";
import { antigravityProvider } from "./antigravity.js";

export { DEFAULT_MODELS, FEATURED_PROVIDERS, PROBE_TIMEOUT_MS, type ProviderChoice };

const unsupported = (name: string) => () => { throw new Error(`${name} 登录暂不支持在浏览器里完成`); };

registerBundledOAuthFlowLoaders({
  kimiCoding: () => import("@earendil-works/pi-ai/auth/oauth/kimi-coding").then((m) => m.kimiCodingOAuth),
  githubCopilot: () => import("@earendil-works/pi-ai/auth/oauth/github-copilot").then((m) => m.githubCopilotOAuth),
  xai: () => import("@earendil-works/pi-ai/auth/oauth/xai").then((m) => m.xaiOAuth),
  openaiCodex: () => import("@earendil-works/pi-ai/auth/oauth/openai-codex").then((m) => m.openaiCodexOAuth),
  anthropic: unsupported("Claude 订阅"), openrouter: unsupported("OpenRouter"), radius: unsupported("Radius"),
  openaiChatGPT: unsupported("ChatGPT（OpenAI 平台）"), meta: unsupported("Meta"), googleAiUltra: unsupported("Google AI Ultra"),
});

// WHY: loading each pi-ai provider on demand lets esbuild split all 43 JSON catalogs (~1.1 MB) into lazy chunks so startup only parses configured providers.
const BUILTIN_PROVIDER_LOADERS: Readonly<Record<string, () => Promise<Provider>>> = {
  "amazon-bedrock": () => import("@earendil-works/pi-ai/providers/amazon-bedrock").then((m) => m.amazonBedrockProvider()),
  "ant-ling": () => import("@earendil-works/pi-ai/providers/ant-ling").then((m) => m.antLingProvider()),
  anthropic: () => import("@earendil-works/pi-ai/providers/anthropic").then((m) => m.anthropicProvider()),
  azure: () => import("@earendil-works/pi-ai/providers/azure").then((m) => m.azureProvider()),
  baseten: () => import("@earendil-works/pi-ai/providers/baseten").then((m) => m.basetenProvider()),
  cerebras: () => import("@earendil-works/pi-ai/providers/cerebras").then((m) => m.cerebrasProvider()),
  "cloudflare-ai-gateway": () => import("@earendil-works/pi-ai/providers/cloudflare-ai-gateway").then((m) => m.cloudflareAIGatewayProvider()),
  "cloudflare-workers-ai": () => import("@earendil-works/pi-ai/providers/cloudflare-workers-ai").then((m) => m.cloudflareWorkersAIProvider()),
  deepseek: () => import("@earendil-works/pi-ai/providers/deepseek").then((m) => m.deepseekProvider()),
  fireworks: () => import("@earendil-works/pi-ai/providers/fireworks").then((m) => m.fireworksProvider()),
  "github-copilot": () => import("@earendil-works/pi-ai/providers/github-copilot").then((m) => m.githubCopilotProvider()),
  google: () => import("@earendil-works/pi-ai/providers/google").then((m) => m.googleProvider()),
  "google-vertex": () => import("@earendil-works/pi-ai/providers/google-vertex").then((m) => m.googleVertexProvider()),
  groq: () => import("@earendil-works/pi-ai/providers/groq").then((m) => m.groqProvider()),
  huggingface: () => import("@earendil-works/pi-ai/providers/huggingface").then((m) => m.huggingfaceProvider()),
  "kimi-coding": () => import("@earendil-works/pi-ai/providers/kimi-coding").then((m) => m.kimiCodingProvider()),
  meta: () => import("@earendil-works/pi-ai/providers/meta").then((m) => m.metaProvider()),
  minimax: () => import("@earendil-works/pi-ai/providers/minimax").then((m) => m.minimaxProvider()),
  "minimax-cn": () => import("@earendil-works/pi-ai/providers/minimax-cn").then((m) => m.minimaxCnProvider()),
  mistral: () => import("@earendil-works/pi-ai/providers/mistral").then((m) => m.mistralProvider()),
  moonshotai: () => import("@earendil-works/pi-ai/providers/moonshotai").then((m) => m.moonshotaiProvider()),
  "moonshotai-cn": () => import("@earendil-works/pi-ai/providers/moonshotai-cn").then((m) => m.moonshotaiCnProvider()),
  nvidia: () => import("@earendil-works/pi-ai/providers/nvidia").then((m) => m.nvidiaProvider()),
  openai: () => import("@earendil-works/pi-ai/providers/openai").then((m) => m.openaiProvider()),
  "openai-codex": () => import("@earendil-works/pi-ai/providers/openai-codex").then((m) => m.openaiCodexProvider()),
  opencode: () => import("@earendil-works/pi-ai/providers/opencode").then((m) => m.opencodeProvider()),
  "opencode-go": () => import("@earendil-works/pi-ai/providers/opencode-go").then((m) => m.opencodeGoProvider()),
  openrouter: () => import("@earendil-works/pi-ai/providers/openrouter").then((m) => m.openrouterProvider()),
  "qwen-token-plan": () => import("@earendil-works/pi-ai/providers/qwen-token-plan").then((m) => m.qwenTokenPlanProvider()),
  "qwen-token-plan-cn": () => import("@earendil-works/pi-ai/providers/qwen-token-plan-cn").then((m) => m.qwenTokenPlanCnProvider()),
  "qwen-token-plan-individual": () => import("@earendil-works/pi-ai/providers/qwen-token-plan-individual").then((m) => m.qwenTokenPlanIndividualProvider()),
  "qwen-token-plan-individual-cn": () => import("@earendil-works/pi-ai/providers/qwen-token-plan-individual-cn").then((m) => m.qwenTokenPlanIndividualCnProvider()),
  radius: () => import("@earendil-works/pi-ai/providers/radius").then((m) => m.radiusProvider()),
  together: () => import("@earendil-works/pi-ai/providers/together").then((m) => m.togetherProvider()),
  typesafe: () => import("@earendil-works/pi-ai/providers/typesafe").then((m) => m.typesafeProvider()),
  "vercel-ai-gateway": () => import("@earendil-works/pi-ai/providers/vercel-ai-gateway").then((m) => m.vercelAIGatewayProvider()),
  xai: () => import("@earendil-works/pi-ai/providers/xai").then((m) => m.xaiProvider()),
  xiaomi: () => import("@earendil-works/pi-ai/providers/xiaomi").then((m) => m.xiaomiProvider()),
  "xiaomi-token-plan-ams": () => import("@earendil-works/pi-ai/providers/xiaomi-token-plan-ams").then((m) => m.xiaomiTokenPlanAmsProvider()),
  "xiaomi-token-plan-cn": () => import("@earendil-works/pi-ai/providers/xiaomi-token-plan-cn").then((m) => m.xiaomiTokenPlanCnProvider()),
  "xiaomi-token-plan-sgp": () => import("@earendil-works/pi-ai/providers/xiaomi-token-plan-sgp").then((m) => m.xiaomiTokenPlanSgpProvider()),
  zai: () => import("@earendil-works/pi-ai/providers/zai").then((m) => m.zaiProvider()),
  "zai-coding-cn": () => import("@earendil-works/pi-ai/providers/zai-coding-cn").then((m) => m.zaiCodingCnProvider()),
};

// WHY: Command Code routes Anthropic-format models using a single Messages template; keeping it inline avoids loading anthropic.json during cold start.
const COMMANDCODE_ANTHROPIC_TEMPLATE: Model<"anthropic-messages"> = {
  id: "claude-sonnet-5-5",
  name: "Claude Sonnet 5.5",
  api: "anthropic-messages",
  provider: COMMANDCODE_PROVIDER_ID,
  baseUrl: COMMANDCODE_BASE_URL,
  reasoning: true,
  input: ["text", "image"],
  cost: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  contextWindow: 1_000_000,
  maxTokens: 128_000,
  thinkingLevelMap: { minimal: null, low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max", off: null },
  compat: { forceAdaptiveThinking: true, supportsTemperature: false, supportsStrictTools: true },
};

const omitCookies: typeof fetch = (input, init) => fetch(input, { ...init, credentials: "omit" });

const rejectedChatTemplate = new Set<string>();

// WHY: pi-ai 的 google-generative-ai 与 google-vertex 适配器直接拒绝自定义 fetch，传入 omitCookies 会在发请求前报错。
const NO_CUSTOM_FETCH_APIS = new Set<Api>(["google-generative-ai", "google-vertex"]);

export function fetchForModel(model: Pick<Model<Api>, "api"> & { baseUrl?: string; compat?: unknown }): typeof fetch | undefined {
  if (NO_CUSTOM_FETCH_APIS.has(model.api)) return undefined;
  if (hasQwenChatTemplate(model)) return withChatTemplateFallback(omitCookies, model.baseUrl ?? "", rejectedChatTemplate);

  return omitCookies;
}

function syncHash(text: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (code + i), 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`;
}

// WHY: composition over InMemoryCredentialStore avoids esbuild single-bundle __esm TDZ when dynamic provider imports also reference credential-store.
export class MirroredCredentialStore implements CredentialStore {
  private readonly inner = new InMemoryCredentialStore();

  constructor(
    private readonly persist: (providerId: string, credential: Credential | undefined) => Promise<void> | void,
    private readonly onProvidersLoaded?: (providerIds: string[]) => Promise<void>,
  ) {}

  private readonly loaded = new Map<string, string>();
  private readonly fingerprints = new Map<string, string>();
  private readonly watchers = new Set<(providerId: string) => void>();

  read(providerId: string, options?: AuthOperationOptions): Promise<Credential | undefined> {
    return this.inner.read(providerId, options);
  }

  list(options?: AuthOperationOptions): Promise<readonly CredentialInfo[]> {
    return this.inner.list(options);
  }

  fingerprint(providerId: string): string {
    return this.fingerprints.get(providerId) ?? "none";
  }

  onChange(listener: (providerId: string) => void): () => void {
    this.watchers.add(listener);
    return () => { this.watchers.delete(listener); };
  }

  private noteCredential(providerId: string, serialized: string | undefined): void {
    const next = serialized ? syncHash(serialized) : "none";
    if ((this.fingerprints.get(providerId) ?? "none") === next) return;
    if (next === "none") this.fingerprints.delete(providerId);
    else this.fingerprints.set(providerId, next);
    for (const listener of this.watchers) listener(providerId);
  }

  async load(all: StoredCredentials): Promise<void> {
    for (const { providerId } of await this.inner.list()) {
      if (providerId in all) continue;
      this.loaded.delete(providerId);
      await this.inner.delete(providerId);
      this.noteCredential(providerId, undefined);
    }

    for (const [providerId, credential] of Object.entries(all)) {
      const stored = JSON.stringify(credential);

      // WHY: storage lags behind a login being renewed here; loading the same old copy again would bring back a spent refresh token.
      if (this.loaded.get(providerId) === stored) continue;
      this.loaded.set(providerId, stored);
      await this.inner.modify(providerId, async () => credential as Credential);
      this.noteCredential(providerId, stored);
    }

    const activeIds = Object.keys(all);
    if (activeIds.length && this.onProvidersLoaded) await this.onProvidersLoaded(activeIds);
  }

  async modify(providerId: string, fn: (current: Credential | undefined) => Promise<Credential | undefined>, options?: AuthOperationOptions): Promise<Credential | undefined> {
    const before = await this.inner.read(providerId);
    const after = await this.inner.modify(providerId, fn, options);

    if (after !== before) {
      this.noteCredential(providerId, after ? JSON.stringify(after) : undefined);
      await this.persist(providerId, after);
    }

    return after;
  }

  async delete(providerId: string, options?: AuthOperationOptions): Promise<void> {
    this.loaded.delete(providerId);
    await this.inner.delete(providerId, options);
    this.noteCredential(providerId, undefined);
    await this.persist(providerId, undefined);
  }
}

export interface ModelRuntime {
  sessionId: string;
  credentials: MirroredCredentialStore;
  models: MutableModels;
  ensureProvider(providerId: string): Promise<void>;
  ensureProviders(providerIds: Iterable<string>): Promise<void>;
  resolveModel(config: InprocModelConfig | null): Model<Api>;
  headersFor(model: Model<Api>): Record<string, string> | undefined;
  createCoreModels(selectedConfig: () => InprocModelConfig | null, fastConfig: () => InprocModelConfig | null, backupConfig: () => InprocModelConfig | null): ModelPort;
  providerChoices(): ProviderChoice[];
  loadProviderModels(signal?: AbortSignal): Promise<void>;
  applyCodexCatalog(value: unknown): Promise<void>;
  applyCustomCatalog(value: unknown): void;
  applyOpenDesignCatalog(value: unknown): void;
  isCatalogListed?(providerId: string, modelId: string): boolean;
  applyAntigravityCatalog(value: unknown): void;
  // WHY: undefined means this provider's list is read another way, which is not a failure.
  fetchLiveModels(providerId: string, signal: AbortSignal): Promise<LiveModel[] | undefined>;
  applyLiveModels(value: unknown): void;
}

interface CompatibleProvider { provider: Provider; models: Model<"openai-completions">[] }

function credentialBaseUrl(credential: unknown): string | undefined {
  if (!isRecord(credential) || typeof credential.baseUrl !== "string") return undefined;
  const trimmed = credential.baseUrl.trim();

  return trimmed || undefined;
}

const OPENDESIGN_DEFAULT_MAX_TOKENS = 65_536;
const REASONING_DEFAULT_MAX_TOKENS = 32_768;
const COMPAT_DEFAULT_MAX_TOKENS = 16_384;

function resolvedCompatMaxTokens(providerId: string, contextWindow: number, catalogMaxTokens: number | undefined, reasoning: boolean): number {
  const target = catalogMaxTokens
    ?? (providerId === OPENDESIGN_PROVIDER_ID ? OPENDESIGN_DEFAULT_MAX_TOKENS
      : reasoning ? REASONING_DEFAULT_MAX_TOKENS
      : COMPAT_DEFAULT_MAX_TOKENS);

  return Math.min(target, contextWindow);
}

function openAICompatible(id: string, name: string, baseUrl: string, listings: readonly (string | CustomCatalogModel)[]): CompatibleProvider {
  const models = listings.map((listing): Model<"openai-completions"> => {
    const { id: modelId, name: catalogName, contextWindow, maxTokens: catalogMaxTokens, images, reasoning: catalogReasoning, thinking } = (typeof listing === "string" ? { id: listing } : listing) as CustomCatalogModel;
    const hasListedLevels = Boolean(thinking?.some((level) => LISTED_THINKING_LEVELS.includes(level)));
    const fixedThinking = !hasListedLevels && Array.isArray(thinking) && catalogReasoning === true;
    const qwenTemplate = id === CUSTOM_PROVIDER_ID && !Array.isArray(thinking) && isCustomQwenThinkingModel(modelId);
    const reasoning = qwenTemplate || catalogReasoning === true || hasListedLevels;
    const thinkingLevelMap = hasListedLevels ? listedThinkingMap(thinking!) : fixedThinking ? FIXED_THINKING_LEVELS : qwenTemplate ? QWEN_CHAT_TEMPLATE_LEVELS : undefined;
    // WHY: OpenDesign official Chat Completions contract uses max_tokens and does not accept OpenAI's proprietary store flag.
    const baseCompat = id === OPENDESIGN_PROVIDER_ID ? { supportsStore: false, maxTokensField: "max_tokens" as const } : undefined;
    const compat = qwenTemplate ? { ...baseCompat, thinkingFormat: "qwen-chat-template" as const } : fixedThinking ? { ...baseCompat, supportsReasoningEffort: false } : baseCompat;
    const base = withMeasuredCapability({
      id: modelId, name: catalogName || modelId, api: "openai-completions", provider: id, baseUrl,
      reasoning, ...(thinkingLevelMap ? { thinkingLevelMap } : {}), ...(compat ? { compat } : {}),
      input: images ? ["text", "image"] : ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: contextWindow ?? 128_000, maxTokens: COMPAT_DEFAULT_MAX_TOKENS,
    });

    return { ...base, maxTokens: resolvedCompatMaxTokens(id, base.contextWindow, catalogMaxTokens, base.reasoning) };
  });

  const provider = createProvider({
    id, name, baseUrl,
    auth: { apiKey: { name: "API key", resolve: async ({ credential }) => {
      if (id !== CUSTOM_PROVIDER_ID && !credential?.key) return undefined;
      const rawEnvEndpoint = credential?.env?.[CUSTOM_ENDPOINT_ENV];
      const envEndpoint = typeof rawEnvEndpoint === "string" && rawEnvEndpoint.trim() ? rawEnvEndpoint.trim() : undefined;
      const configuredBaseUrl = baseUrl.trim() || undefined;
      const endpoint = id === CUSTOM_PROVIDER_ID
        ? (credentialBaseUrl(credential) ?? envEndpoint ?? configuredBaseUrl)
        : undefined;

      if (endpoint) {
        let parsed: URL;

        try { parsed = new URL(endpoint); } catch { throw new Error("自定义服务地址无效，请在设置里重新连接。"); }
        if (!["http:", "https:"].includes(parsed.protocol)) throw new Error("自定义服务地址无效，请在设置里重新连接。");
      }

      return { auth: { apiKey: credential?.key ?? "", ...(endpoint ? { baseUrl: endpoint } : {}) }, source: "设置" };
    } } },
    models, api: openAICompletionsApi(),
  });

  return { provider, models };
}

function commandCodeModel(listing: CommandCodeListing, anthropicCatalog: readonly Model<Api>[]): Model<"openai-completions" | "anthropic-messages"> | undefined {
  const cost = COMMANDCODE_PRICES.get(listing.id) ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

  if (listing.messages) {
    const known = anthropicCatalog.find((m) => m.id === listing.id) ?? anthropicCatalog.find((m) => m.id === "claude-sonnet-5-5");
    const template = known?.api === "anthropic-messages" ? (known as Model<"anthropic-messages">) : COMMANDCODE_ANTHROPIC_TEMPLATE;

    return {
      ...template, id: listing.id, name: listing.name ?? listing.id, provider: COMMANDCODE_PROVIDER_ID, baseUrl: COMMANDCODE_BASE_URL,
      cost, contextWindow: listing.contextWindow ?? template.contextWindow,
      compat: { forceAdaptiveThinking: true, supportsTemperature: false, supportsStrictTools: true },
    };
  }

  return withMeasuredCapability<"openai-completions">({
    id: listing.id, name: listing.name ?? listing.id, api: "openai-completions", provider: COMMANDCODE_PROVIDER_ID, baseUrl: `${COMMANDCODE_BASE_URL}/v1`,
    reasoning: false, input: ["text"], cost, contextWindow: listing.contextWindow ?? 128_000, maxTokens: 32_768,
  });
}

function commandCodeProvider(listings: readonly CommandCodeListing[], anthropicCatalog: readonly Model<Api>[]): Provider {
  return createProvider<"openai-completions" | "anthropic-messages">({
    id: COMMANDCODE_PROVIDER_ID, name: "Command Code",
    auth: { apiKey: { name: "Command Code API key", resolve: async ({ credential }) => credential?.key ? { auth: { apiKey: credential.key, headers: { "anthropic-beta": null, "anthropic-dangerous-direct-browser-access": null } }, source: "设置" } : undefined } },
    models: listings.flatMap((l) => commandCodeModel(l, anthropicCatalog) ?? []),
    api: { "openai-completions": openAICompletionsApi(), "anthropic-messages": anthropicMessagesApi() },
  });
}

export function withoutPastThinkingBlocks(payload: unknown): unknown {
  if (!isRecord(payload) || !Array.isArray(payload.messages)) return undefined;

  // WHY: 当前工具轮次的签名思考块必须原样回传，只有已结束的历史轮次可以去除。
  let preserveFrom = payload.messages.length;
  while (preserveFrom >= 2) {
    const result = payload.messages[preserveFrom - 1];
    const assistant = payload.messages[preserveFrom - 2];
    if (result?.role !== "user" || !Array.isArray(result.content) || !result.content.some((b: unknown) => isRecord(b) && b.type === "tool_result")
      || assistant?.role !== "assistant" || !Array.isArray(assistant.content) || !assistant.content.some((b: unknown) => isRecord(b) && b.type === "tool_use")) break;
    preserveFrom -= 2;
  }
  const messages = payload.messages.map((message: unknown, index: number) => {
    if (index >= preserveFrom) return message;
    if (!isRecord(message) || message.role !== "assistant" || !Array.isArray(message.content)) return message;

    return { ...message, content: message.content.filter((block: unknown) => !isRecord(block) || (block.type !== "thinking" && block.type !== "redacted_thinking")) };
  });

  return { ...payload, messages: messages.filter((message: unknown) => !isRecord(message) || message.role !== "assistant" || !Array.isArray(message.content) || message.content.length > 0) };
}

export function createModelRuntime(persist: (providerId: string, credential: Credential | undefined) => Promise<void> | void): ModelRuntime {
  const loadedBuiltins = new Set<string>();
  const loadingBuiltins = new Map<string, Promise<void>>();
  let codexProvider: Provider | undefined;
  let codexBuiltins: readonly Model<Api>[] = [];
  let codexOnline = false;
  let customCatalog: CustomCatalog | null = null;
  let listedOpenDesignIds = new Set(OPENDESIGN_MODELS.map((m) => m.id));
  let codexCandidates = new Map<string, Model<Api>>();
  let codexCatalogGeneration = 0;
  let latestCodexRaw: unknown;
  let latestLiveRaw: unknown;
  const appliedLive = new Map<string, string>();
  const bundled = new Map<string, Provider>();

  const credentials = new MirroredCredentialStore(persist, (providerIds) => ensureProviders(providerIds));
  const models = createModels({ credentials, authContext: { env: async () => undefined, fileExists: async () => false } });
  const findModel = models.getModel.bind(models);
  // WHY: saved conversations and unfinished runs look models up by the id they were recorded with.
  models.getModel = (provider: string, id: string) => findModel(provider, servedModelId(provider, id));
  const rawLogin = models.login.bind(models);
  models.login = async (providerId, method, interaction, options) => {
    await ensureProvider(providerId);
    return rawLogin(providerId, method, interaction, options);
  };
  const rawGetAuth = models.getAuth.bind(models);
  models.getAuth = (async (target: Parameters<MutableModels["getAuth"]>[0], options?: Parameters<MutableModels["getAuth"]>[1]) => {
    const providerId = typeof target === "string" ? target : target.provider;
    await ensureProvider(providerId);
    return typeof target === "string" ? rawGetAuth(target, options) : rawGetAuth(target, options);
  }) as MutableModels["getAuth"];

  models.setProvider(openAICompatible(STEPFUN_PROVIDER_ID, "阶跃星辰", STEPFUN_STEP_PLAN_BASE_URL, STEPFUN_MODELS).provider);
  models.setProvider(openAICompatible("inception", "Inception", "https://api.inceptionlabs.ai/v1", ["mercury-3"]).provider);
  models.setProvider(openAICompatible(OPENDESIGN_PROVIDER_ID, "OpenDesign", OPENDESIGN_BASE_URL, OPENDESIGN_MODELS).provider);
  models.setProvider(commandCodeProvider(COMMANDCODE_FALLBACK, []));
  models.setProvider(antigravityProvider(null));
  for (const p of models.getProviders()) if (!OWN_MODEL_LIST.has(p.id)) bundled.set(p.id, p);
  const sessionId = crypto.randomUUID();

  function applyLiveToProvider(id: string, provider: Provider, stored: Record<string, unknown>): void {
    const live = readLiveModels(stored[id]);
    const mark = live.length ? JSON.stringify(live) : "";

    if (mark === (appliedLive.get(id) ?? "")) return;
    appliedLive.set(id, mark);
    const merged = withLiveModels(provider.getModels(), live);
    const others = (provider.getAllModels?.() ?? []).filter((model) => !provider.getModels().some((chat) => chat === model));
    models.setProvider(live.length ? { ...provider, getModels: () => merged, getAllModels: () => [...merged, ...others] } : provider);
  }

  async function ensureProvider(providerId: string): Promise<void> {
    if (!providerId || loadedBuiltins.has(providerId)) return;
    const loader = BUILTIN_PROVIDER_LOADERS[providerId];
    if (!loader) return;
    const inflight = loadingBuiltins.get(providerId);
    if (inflight) return inflight;

    const pending = loader().then(async (provider) => {
      loadedBuiltins.add(providerId);
      models.setProvider(provider);
      if (!OWN_MODEL_LIST.has(providerId)) {
        bundled.set(providerId, provider);
        if (isRecord(latestLiveRaw)) applyLiveToProvider(providerId, provider, latestLiveRaw);
      }
      if (providerId === "openai-codex") {
        codexProvider = provider;
        codexBuiltins = provider.getModels();
        if (latestCodexRaw !== undefined) await applyCodexCatalog(latestCodexRaw);
      }
    }).finally(() => {
      loadingBuiltins.delete(providerId);
    });
    loadingBuiltins.set(providerId, pending);
    return pending;
  }

  async function ensureProviders(providerIds: Iterable<string>): Promise<void> {
    const unique = [...new Set(providerIds)].filter((id) => id && !loadedBuiltins.has(id) && id in BUILTIN_PROVIDER_LOADERS);
    if (unique.length) await Promise.all(unique.map(ensureProvider));
  }

  function resolveModel(config: InprocModelConfig | null): Model<Api> {
    if (!config?.provider || !config.modelId) throw new Error(NO_MODEL_TEXT);

    if (config.provider === CUSTOM_PROVIDER_ID) {
      if (!config.baseUrl) throw new Error("自定义服务缺少地址：在「模型与语音」里填写。");
      const listed = customCatalog?.baseUrl === config.baseUrl ? customCatalog.models : [];
      const { provider, models: customModels } = openAICompatible(CUSTOM_PROVIDER_ID, "自定义 OpenAI 兼容", config.baseUrl, listed.some((m) => m.id === config.modelId) ? listed : [...listed, config.modelId]);
      models.setProvider(provider);

      return customModels.find((m) => m.id === config.modelId)!;
    }

    const known = models.getModel(config.provider, config.modelId) ?? (config.provider === "openai-codex" ? codexCandidates.get(config.modelId) : undefined);

    if (known) return withMeasuredCapability(known);
    if (config.provider === ANTIGRAVITY_ID) throw new Error("当前 Antigravity 连接没有这个模型。请在「模型与语音」刷新模型列表。");
    if (config.provider === COMMANDCODE_PROVIDER_ID) {
      const model = commandCodeModel({ id: config.modelId, messages: config.modelId.startsWith("claude-") }, models.getModels("anthropic"));

      if (!model) throw new Error(`找不到模型 ${config.provider}/${config.modelId}`);

      return model;
    }
    const unlisted = unlistedModel(config.provider, config.modelId, models.getModels(config.provider));

    if (!unlisted) throw new Error(`找不到模型 ${config.provider}/${config.modelId}`);

    return unlisted;
  }

  function headersFor(model: Model<Api>): Record<string, string> | undefined {
    if (model.provider !== "opencode" && model.provider !== "opencode-go" && !model.baseUrl.includes("opencode.ai")) return undefined;

    return { "x-opencode-session": sessionId, "x-opencode-client": "by-your-side" };
  }

  function listedModels(providerId: string): string[] {
    const catalog = models.getModels(providerId).map((m) => m.id);
    if (providerId === "openai-codex" && codexOnline) return catalog;
    const hidden = HIDDEN_MODELS.get(providerId);
    const all = catalog.length ? [...new Set([...catalog, ...measuredModelIds(providerId)])] : catalog;

    return hidden ? all.filter((id) => !hidden.has(id)) : all;
  }

  function providerChoices(): ProviderChoice[] {
    const featured = new Map(FEATURED_PROVIDERS.map((p, i) => [p.id, i]));
    const byId = new Map<string, ProviderChoice>();

    for (const entry of unpackProviderCatalog().values()) {
      const hidden = HIDDEN_MODELS.get(entry.id);
      const base = entry.models.length ? [...new Set([...entry.models, ...measuredModelIds(entry.id)])] : [];
      byId.set(entry.id, {
        id: entry.id,
        name: FEATURED_PROVIDERS.find((f) => f.id === entry.id)?.label ?? entry.name,
        apiKey: entry.apiKey,
        ...(entry.oauthLabel ? { oauthLabel: entry.oauthLabel } : {}),
        models: hidden ? base.filter((id) => !hidden.has(id)) : base,
        liveList: entry.liveList,
      });
    }

    for (const p of models.getProviders()) {
      if (NEEDS_EXTRA_CONFIG.has(p.id) || p.id === RETIRED_JEV_PROVIDER || p.id === CUSTOM_PROVIDER_ID) continue;
      byId.set(p.id, {
        id: p.id,
        name: FEATURED_PROVIDERS.find((f) => f.id === p.id)?.label ?? p.name,
        apiKey: p.id !== ANTIGRAVITY_ID && !!p.auth.apiKey,
        oauthLabel: p.id === ANTIGRAVITY_ID ? "用 Google 账号登录" : p.auth.oauth && BROWSER_OAUTH.has(p.id) ? LOGIN_LABELS.get(p.id) ?? p.auth.oauth.loginLabel ?? `用 ${p.name} 账号登录` : undefined,
        models: listedModels(p.id),
        liveList: !!listEndpoint(bundled.get(p.id)?.getModels() ?? []),
      });
    }

    return [...byId.values()].sort((a, b) => (featured.get(a.id) ?? 99) - (featured.get(b.id) ?? 99) || a.name.localeCompare(b.name));
  }

  async function loadProviderModels(signal?: AbortSignal): Promise<void> {
    const listings = await fetchCommandCodeModels(signal);

    if (listings.length) models.setProvider(commandCodeProvider(listings, models.getModels("anthropic")));
  }

  async function fetchLiveModels(providerId: string, signal: AbortSignal): Promise<LiveModel[] | undefined> {
    await ensureProvider(providerId);
    const provider = bundled.get(providerId);

    return provider && listEndpoint(provider.getModels())
      ? requestLiveModels(provider.getModels(), (await models.getAuth(providerId, { signal }))?.auth, signal)
      : undefined;
  }

  function applyLiveModels(value: unknown): void {
    latestLiveRaw = value;
    const stored = isRecord(value) ? value : {};

    for (const [id, provider] of bundled) applyLiveToProvider(id, provider, stored);
  }

  function applyCustomCatalog(value: unknown): void {
    const next = readCustomCatalog(value);

    if (!next && !customCatalog) return;
    customCatalog = next;
    models.setProvider(openAICompatible(CUSTOM_PROVIDER_ID, "自定义 OpenAI 兼容", next?.baseUrl ?? "", next?.models ?? []).provider);
  }

  function applyOpenDesignCatalog(value: unknown): void {
    const next = readCustomCatalog(value);
    const listings = resolveOpenDesignListings(next, OPENDESIGN_MODELS);
    listedOpenDesignIds = new Set(listings.map((m) => m.id));
    models.setProvider(openAICompatible(OPENDESIGN_PROVIDER_ID, "OpenDesign", OPENDESIGN_BASE_URL, listings).provider);
  }

  function isCatalogListed(providerId: string, modelId: string): boolean {
    return providerId === OPENDESIGN_PROVIDER_ID && listedOpenDesignIds.has(modelId);
  }

  async function applyCodexCatalog(value: unknown): Promise<void> {
    latestCodexRaw = value;
    const generation = ++codexCatalogGeneration;
    const credential = await credentials.read("openai-codex");
    if (!codexProvider && (value || credential)) await ensureProvider("openai-codex");
    if (!codexProvider || generation !== codexCatalogGeneration) return;
    const identity = await codexIdentity(credential as StoredCredentials[string] | undefined);
    if (generation !== codexCatalogGeneration) return;
    const catalog = readCodexCatalog(value, identity);
    codexOnline = !!catalog;
    codexCandidates = new Map();
    if (!catalog) { models.setProvider(codexProvider); return; }
    const template = codexBuiltins[0];
    if (!template) { models.setProvider(codexProvider); codexOnline = false; return; }
    const levels = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
    const entries = catalog.models.map(entry => {
      const known = codexBuiltins.find(model => model.id === entry.id);
      const base = known ? withMeasuredCapability(known) : template;
      const measuredLevels = known ? new Set(thinkingProfile(base).levels) : undefined;
      const thinkingLevelMap = Object.fromEntries(levels.map(level => {
        const remote = level === "off" ? "none" : level;
        return [level, entry.efforts.includes(remote) && (!measuredLevels || measuredLevels.has(level)) ? remote : null];
      }));
      return {
        ...base, id: entry.id, name: entry.name, reasoning: true,
        input: entry.input.filter(input => !known || base.input.includes(input)),
        contextWindow: entry.contextWindow, maxTokens: Math.min(base.maxTokens, entry.contextWindow, known ? base.maxTokens : 32_768),
        thinkingLevelMap, codexCatalogCapability: true,
      } satisfies Model<Api> & { codexCatalogCapability: true };
    });
    codexCandidates = new Map(entries.filter((_, i) => catalog.models[i]?.discoveryOnly).map(model => [model.id, model]));
    const available = entries.filter((_, i) => !catalog.models[i]?.discoveryOnly);
    models.setProvider({ ...codexProvider, getModels: () => available, getAllModels: () => available });
  }

  const runtime: ModelRuntime = {
    sessionId, credentials, models, ensureProvider, ensureProviders, resolveModel, headersFor, providerChoices, loadProviderModels, applyCodexCatalog, applyCustomCatalog, applyOpenDesignCatalog, isCatalogListed, fetchLiveModels, applyLiveModels,
    applyAntigravityCatalog: value => models.setProvider(antigravityProvider(value)),
    createCoreModels: (selectedConfig, fastConfig, backupConfig) => createCoreModelPort(runtime, selectedConfig, fastConfig, backupConfig),
  };

  return runtime;
}

export async function probeModel(probe: ModelRuntime, config: InprocModelConfig, signal: AbortSignal): Promise<void> {
  await probe.ensureProvider(config.provider);
  const model = probe.resolveModel(config);
  const [lowest] = thinkingProfile(model).levels;

  const reply = await probe.models.completeSimple(model, {
    messages: [{ role: "user", content: "Reply with the single word OK.", timestamp: Date.now() }],
  }, { maxTokens: 256, signal, fetch: fetchForModel(model), headers: probe.headersFor(model), sessionId: probe.sessionId, reasoning: lowest === "off" ? undefined : lowest });

  if (reply.stopReason === "error" || reply.stopReason === "aborted") throw new Error(reply.errorMessage ?? "服务商返回错误");
}

const BUSY_RETRY_DELAYS_MS = [1_500, 3_000];

function contextChars(context: Parameters<ModelPort["streamSimple"]>[1]): number {
  return JSON.stringify(context, (_key, value: unknown) => value && typeof value === "object" && "type" in value && value.type === "image" ? undefined : value).length;
}

type ModelCallRecord = Parameters<ModelPortObserver["onCall"]>[0];

function optionSignal(options: object | undefined): AbortSignal | undefined {
  if (!options || !("signal" in options)) return undefined;
  const signal = (options as { signal?: unknown }).signal;
  return signal instanceof AbortSignal ? signal : undefined;
}

function reportCall(onCall: ModelPortObserver["onCall"], model: Model<Api>, context: Parameters<ModelPort["streamSimple"]>[1], options: object | undefined, startedAt: number, reply: AssistantMessage | null, thrown?: unknown): void {
  try {
    const used = reply?.usage;
    // WHY: many providers report usage only in the last event, so a cut request shows zeros; writing them down as usage would hide real spend.
    const known = !!used && used.input + used.cacheRead + used.cacheWrite > 0;
    const signal = optionSignal(options);
    const outcome: ModelCallRecord["outcome"] = reply
      ? (reply.stopReason === "aborted" ? "aborted" : reply.stopReason === "error" ? "error" : "ok")
      : (signal?.aborted ? "aborted" : "error");
    const errorText = reply?.errorMessage ?? (thrown instanceof Error ? thrown.message : undefined);
    const record: ModelCallRecord & { abortReason?: ModelAbortReason } = {
      job: options && "job" in options && typeof options.job === "string" ? options.job : "unlabelled",
      model: `${model.provider}/${model.id}`,
      outcome,
      ...(outcome === "aborted" ? { abortReason: classifyAbortReason(signal, errorText) } : {}),
      ms: Date.now() - startedAt,
      usage: known ? { input: used.input, output: used.output, cacheRead: used.cacheRead, cacheWrite: used.cacheWrite } : null,
      ...(known ? {} : { inputChars: contextChars(context) }),
    };
    onCall(record);
  } catch {  }
}

function queueOptions(options: object | undefined): { purpose: QueuePurpose; onQueued?: (sent: Promise<void>) => void } {
  const onQueued = options && "onQueued" in options && typeof options.onQueued === "function" ? options.onQueued : undefined;

  return {
    purpose: options && "userWaiting" in options && options.userWaiting === true ? "main" : "side",
    ...(onQueued ? { onQueued: (sent: Promise<void>) => { onQueued(sent); } } : {}),
  };
}

const pause = (ms: number, signal: AbortSignal | undefined) => new Promise<void>(done => {
  const timer = setTimeout(done, ms);
  signal?.addEventListener("abort", () => { clearTimeout(timer); done(); }, { once: true });
});

// WHY: non-thinking auxiliary calls (e.g. reading_kind maxTokens=60) share max_tokens with thinking when falling back to a thinking model; match side-judgment.ts thinking headroom.
const THINKING_ROOM_TOKENS = 2048;

let latestFastModelAlert: FastModelAlert | null = null;
let alertQueryListenerInstalled = false;

function ensureFastAlertQueryListener(): void {
  if (alertQueryListenerInstalled || typeof chrome === "undefined" || !chrome.runtime?.onMessage?.addListener) return;
  alertQueryListenerInstalled = true;
  chrome.runtime.onMessage.addListener((raw: unknown, sender, sendResponse) => {
    if (sender.id !== chrome.runtime.id || sender.tab || !raw || typeof raw !== "object") return;
    if ((raw as { type?: unknown }).type !== FAST_MODEL_ALERT_QUERY) return;
    sendResponse({ alert: latestFastModelAlert });
    return true;
  });
}

function sameModelIdentity(a: Model<Api> | undefined, b: Model<Api> | undefined): boolean {
  return !!a && !!b && a.provider === b.provider && a.id === b.id && (a.baseUrl ?? "") === (b.baseUrl ?? "");
}

function configIdentity(config: InprocModelConfig | null): string {
  return config ? `${config.provider}\0${config.modelId}\0${config.baseUrl ?? ""}` : "";
}

function createCoreModelPort(
  runtime: ModelRuntime,
  selectedConfig: () => InprocModelConfig | null,
  fastConfig: () => InprocModelConfig | null,
  backupConfig: () => InprocModelConfig | null,
): ModelPort {
  ensureFastAlertQueryListener();
  latestFastModelAlert = null;
  const tripped = new Map<string, PermanentModelErrorKind>();
  let activeFastAlert: FastModelAlert | null = null;
  const resolveOptional = (config: InprocModelConfig | null): Model<Api> | undefined => {
    if (!config) return undefined;

    try { return runtime.resolveModel(config); } catch { return undefined; }
  };

  const resolvedConfigIdentity = (config: InprocModelConfig | null): string => {
    if (!config) return "";
    const resolved = resolveOptional(config);
    return resolved ? `${resolved.provider}\0${resolved.id}\0${resolved.baseUrl ?? ""}` : configIdentity(config);
  };

  let lastFastKey = resolvedConfigIdentity(fastConfig());
  let lastBackupKey = resolvedConfigIdentity(backupConfig());

  const publishFastAlert = (alert: FastModelAlert | null): void => {
    if ((activeFastAlert?.signature ?? null) === (alert?.signature ?? null)) return;
    activeFastAlert = alert;
    latestFastModelAlert = alert;
    if (typeof chrome !== "undefined" && chrome.runtime?.sendMessage) {
      void chrome.runtime.sendMessage({ type: FAST_MODEL_ALERT_EVENT, alert }).catch(() => {});
    }
  };

  const clearTrippedPrefix = (prefix: string): void => {
    for (const key of [...tripped.keys()]) {
      if (key.startsWith(prefix)) tripped.delete(key);
    }
  };

  runtime.credentials.onChange((providerId) => {
    clearTrippedPrefix(`${providerId}\0`);
    if (activeFastAlert?.provider === providerId) publishFastAlert(null);
  });

  const syncAuxiliaryConfigs = (): void => {
    const nextFast = resolvedConfigIdentity(fastConfig());
    if (nextFast !== lastFastKey) {
      if (lastFastKey) clearTrippedPrefix(`${lastFastKey}\0`);
      if (nextFast) clearTrippedPrefix(`${nextFast}\0`);
      lastFastKey = nextFast;
      publishFastAlert(null);
    }
    const nextBackup = resolvedConfigIdentity(backupConfig());
    if (nextBackup !== lastBackupKey) {
      if (lastBackupKey) clearTrippedPrefix(`${lastBackupKey}\0`);
      if (nextBackup) clearTrippedPrefix(`${nextBackup}\0`);
      lastBackupKey = nextBackup;
    }
  };

  const selectedModel = (provider: string, id: string): Model<Api> | undefined => {
    const config = selectedConfig();

    return config?.provider === provider && config.modelId === id ? runtime.resolveModel(config) : undefined;
  };

  const breakerKey = (model: Model<Api>): string =>
    `${model.provider}\0${model.id}\0${model.baseUrl ?? ""}\0${runtime.credentials.fingerprint(model.provider)}`;

  const isTripped = (model: Model<Api>): boolean => tripped.has(breakerKey(model));

  const isAuxiliaryFast = (model: Model<Api>): boolean => {
    const fast = resolveOptional(fastConfig());
    const main = resolveOptional(selectedConfig());
    return sameModelIdentity(model, fast) && !sameModelIdentity(model, main);
  };

  const isTransientOpenDesignMissing = (model: Model<Api>, kind: PermanentModelErrorKind | null): boolean =>
    kind === "missing" && runtime.isCatalogListed?.(model.provider, model.id) === true;

  const recordPermanentError = (model: Model<Api>, error: unknown): PermanentModelErrorKind | null => {
    syncAuxiliaryConfigs();
    const message = error instanceof Error ? error.message : String(error);
    const permanent = permanentModelErrorKind(message);
    if (!permanent || isTransientOpenDesignMissing(model, permanent)) return null;
    const key = breakerKey(model);
    tripped.set(key, permanent);
    if (isAuxiliaryFast(model)) {
      publishFastAlert({ signature: syncHash(key), provider: model.provider, modelId: model.id, kind: permanent });
    }
    return permanent;
  };

  const recordOutcome = (model: Model<Api>, reply: AssistantMessage): void => {
    syncAuxiliaryConfigs();
    const key = breakerKey(model);
    if (reply.stopReason === "error") {
      const permanent = permanentModelErrorKind(reply.errorMessage);
      if (!permanent || isTransientOpenDesignMissing(model, permanent)) return;
      tripped.set(key, permanent);
      if (isAuxiliaryFast(model)) {
        publishFastAlert({ signature: syncHash(key), provider: model.provider, modelId: model.id, kind: permanent });
      }
      return;
    }
    if (reply.stopReason !== "aborted") {
      tripped.delete(key);
      if (isAuxiliaryFast(model) && activeFastAlert) publishFastAlert(null);
    }
  };

  const isOpenDesignModel = (model: Model<Api>): boolean =>
    model.provider === OPENDESIGN_PROVIDER_ID || (model.provider === CUSTOM_PROVIDER_ID && /^opendesign\//i.test(model.id));

  // WHY: Kimi K3 and DeepSeek reasoning backends require reasoning_content on every replayed assistant message, including turns originally produced by another model before a switch or fallback.
  const withOpenDesignReasoningReplay = (payload: unknown, model: Model<Api>): unknown => {
    if (!model.reasoning || !isOpenDesignModel(model) || !/(?:^|\/)(?:kimi-k3|deepseek-)/i.test(model.id)) return payload;
    if (!isRecord(payload) || !Array.isArray(payload.messages)) return payload;
    let changed = false;
    const messages = payload.messages.map((item: unknown) => {
      if (!isRecord(item) || item.role !== "assistant" || item.reasoning_content !== undefined || item.reasoning_details !== undefined) return item;
      changed = true;
      return { ...item, reasoning_content: typeof item.reasoning === "string" ? item.reasoning : "" };
    });
    return changed ? { ...payload, messages } : payload;
  };

  const withHeaders = (model: Model<Api>, options: Parameters<ModelPort["streamSimple"]>[2]) => {
    const headers = runtime.headersFor(model);
    const merged = {
      ...options, fetch: fetchForModel(model), ...(headers ? { headers: { ...options?.headers, ...headers } } : {}),
      ...(model.provider === COMMANDCODE_PROVIDER_ID && model.api === "anthropic-messages" ? { onPayload: withoutPastThinkingBlocks } : {}),
    };

    return { ...merged, ...(model.api === "openai-codex-responses" ? { transport: "sse" as const } : {}),
      onPayload: async (payload: unknown, selected: Model<Api>) => {
        const prepared = withOpenDesignReasoningReplay(await merged.onPayload?.(payload, selected) ?? payload, model);
        return model.api === "openai-codex-responses" || model.provider === "minimax-cn" || model.provider === "minimax" || isOpenDesignModel(model)
          ? compactModelImages(prepared) : prepared;
      },
    };
  };

  const gate = new ProviderGate(providerConcurrency);

  const complete = (model: Model<Api>, context: Parameters<ModelPort["completeSimple"]>[1], options: Parameters<ModelPort["completeSimple"]>[2], observer: ModelPortObserver) =>
    gatedCall(gate, model, queueOptions(options).purpose, options?.signal, async () => {
      const startedAt = Date.now();
      let reply: AssistantMessage | null = null;
      let thrown: unknown;

      try { return reply = cleanReply(await runtime.models.completeSimple(model, context, withHeaders(model, options))); }
      catch (error) { thrown = error; throw error; }
      finally { reportCall(observer.onCall, model, context, options, startedAt, reply, thrown); }
    }, observer.onWait);

  const stream = (model: Model<Api>, context: Parameters<ModelPort["streamSimple"]>[1], options: Parameters<ModelPort["streamSimple"]>[2], observer: ModelPortObserver) => {
    const startedAt = Date.now();
    const source = runtime.models.streamSimple(model, context, withHeaders(model, options));
    // WHY: record permanent auth/404 failures before downstream stream.result() waiters resume, and handle rejected streams so they trip the breaker without unhandled rejections.
    void source.result().then(
      reply => {
        recordOutcome(model, reply);
        reportCall(observer.onCall, model, context, options, startedAt, reply);
      },
      (error: unknown) => {
        recordPermanentError(model, error);
        reportCall(observer.onCall, model, context, options, startedAt, null, error);
      },
    );

    return cleanReplyStream(source);
  };

  const completeWhenFree = async (model: Model<Api>, context: Parameters<ModelPort["completeSimple"]>[1], options: Parameters<ModelPort["completeSimple"]>[2], observer: ModelPortObserver) => {
    if (!gate.limited(model.provider)) return retryWhenBusy(() => complete(model, context, options, observer), options?.signal);
    let reply = await complete(model, context, options, observer);

    for (const delayMs of BUSY_RETRY_DELAYS_MS) {
      if (reply.stopReason !== "error" || !isProviderBusyError(reply.errorMessage) || options?.signal?.aborted) break;

      if (gate.busy(model.provider)) await gate.idle(model.provider, options?.signal);
      else await pause(delayMs, options?.signal);

      if (options?.signal?.aborted) break;
      reply = await complete(model, context, options, observer);
    }

    return reply;
  };

  const callFallback = async (
    target: Model<Api>,
    from: Model<Api>,
    context: Parameters<ModelPort["completeSimple"]>[1],
    options: Parameters<ModelPort["completeSimple"]>[2],
    observer: ModelPortObserver,
  ): Promise<AssistantMessage> => {
    const [lowest] = thinkingProfile(target).levels;
    console.debug("[sideagent]", `side call switched to fallback: ${from.provider}/${from.id} -> ${target.provider}/${target.id}`);
    const { maxTokens, signal, sessionId, temperature } = options ?? {};
    const job = options && "job" in options && typeof options.job === "string" ? options.job : undefined;
    const reasoning = lowest === "off" ? undefined : lowest;
    // WHY: when a non-thinking auxiliary call falls back to an adaptive-thinking model, thinking shares max_tokens so we must add headroom unless the caller already budgeted for reasoning.
    const fallbackMaxTokens = maxTokens !== undefined && !options?.reasoning && reasoning !== undefined
      ? maxTokens + THINKING_ROOM_TOKENS : maxTokens;
    const reply = await completeWhenFree(target, context, {
      maxTokens: fallbackMaxTokens, signal, sessionId, reasoning,
      ...(target.api !== "openai-codex-responses" && temperature !== undefined ? { temperature } : {}),
      ...(queueOptions(options).purpose === "main" ? { userWaiting: true } : {}),
      ...(job ? { job } : {}),
    } as Parameters<ModelPort["completeSimple"]>[2], observer);
    recordOutcome(target, reply);
    return reply;
  };

  const shouldFallbackAuxiliary = (reply: AssistantMessage): boolean =>
    isPermanentModelError(reply.errorMessage) || isTransientModelError(reply) || isQuotaError(reply.errorMessage);

  const auxiliaryFallbackChain = (exclude: Model<Api>): Model<Api>[] => {
    const list: Model<Api>[] = [];
    for (const candidate of [resolveOptional(selectedConfig()), resolveOptional(backupConfig())]) {
      if (!candidate || sameModelIdentity(candidate, exclude) || list.some(item => sameModelIdentity(item, candidate))) continue;
      if (!isTripped(candidate)) list.push(candidate);
    }
    return list;
  };

  const runFallbackChain = async (
    from: Model<Api>,
    candidates: readonly Model<Api>[],
    context: Parameters<ModelPort["completeSimple"]>[1],
    options: Parameters<ModelPort["completeSimple"]>[2],
    observer: ModelPortObserver,
    initial?: AssistantMessage,
  ): Promise<AssistantMessage | undefined> => {
    let last = initial;
    for (const candidate of candidates) {
      if (options?.signal?.aborted || isTripped(candidate)) continue;
      last = await callFallback(candidate, from, context, options, observer);
      if (last.stopReason !== "error" || options?.signal?.aborted || !shouldFallbackAuxiliary(last)) return last;
    }
    return last;
  };

  const port = (observer: ModelPortObserver): ModelPort => ({
    getModel: (provider, id) => {
      const selected = selectedModel(provider, id);
      if (selected) return selected;
      const known = runtime.models.getModel(provider, id);
      if (known) return withMeasuredCapability(known);
      const served = servedModelId(provider, id);
      return measuredModelIds(provider).includes(served)
        ? unlistedModel(provider, served, runtime.models.getModels(provider))
        : undefined;
    },
    fastModel: () => {
      syncAuxiliaryConfigs();
      const fast = resolveOptional(fastConfig());
      if (!fast) return undefined;
      const main = resolveOptional(selectedConfig());
      return !sameModelIdentity(fast, main) && isTripped(fast) ? undefined : fast;
    },
    backupModel: () => {
      syncAuxiliaryConfigs();
      const backup = resolveOptional(backupConfig());
      if (!backup) return undefined;
      const main = resolveOptional(selectedConfig());
      return !sameModelIdentity(backup, main) && isTripped(backup) ? undefined : backup;
    },
    isCatalogListed: (provider, id) => runtime.isCatalogListed?.(provider, id) === true,
    providerName: provider => FEATURED_PROVIDERS.find(p => p.id === provider)?.label ?? runtime.models.getProviders().find(p => p.id === provider)?.name ?? unpackProviderCatalog().get(provider)?.name,
    async getAvailable(provider, options) {
      if (provider) await runtime.ensureProvider(provider);
      else if (selectedConfig()?.provider) await runtime.ensureProvider(selectedConfig()!.provider);
      const available = await runtime.models.getAvailable(provider, options);
      const config = selectedConfig();

      if (!config || (provider && provider !== config.provider)) return available;
      const selected = runtime.resolveModel(config);

      if (available.some(model => model.provider === selected.provider && model.id === selected.id)) return available;

      if (config.provider !== CUSTOM_PROVIDER_ID && !available.some(model => model.provider === config.provider)) return available;

      return [...available, selected];
    },
    streamSimple: (model, context, options) => {
      syncAuxiliaryConfigs();
      return gatedStream(gate, model, "main", options?.signal, () => stream(model, context, options, observer), observer.onWait, queueOptions(options).onQueued);
    },
    async completeSimple(model, context, options) {
      syncAuxiliaryConfigs();
      await runtime.ensureProvider(model.provider);
      const auxiliaryFast = isAuxiliaryFast(model);
      if (auxiliaryFast && isTripped(model) && !options?.signal?.aborted) {
        const fastSkip = await runFallbackChain(model, auxiliaryFallbackChain(model), context, options, observer);
        if (fastSkip) return fastSkip;
      }

      let reply: AssistantMessage;
      try {
        reply = await completeWhenFree(model, context, options, observer);
      } catch (error) {
        if (recordPermanentError(model, error) && auxiliaryFast && !options?.signal?.aborted) {
          const recovered = await runFallbackChain(model, auxiliaryFallbackChain(model), context, options, observer);
          if (recovered) return recovered;
        }
        throw error;
      }
      recordOutcome(model, reply);

      if (reply.stopReason !== "error" || options?.signal?.aborted) return reply;

      if (auxiliaryFast) {
        if (!shouldFallbackAuxiliary(reply)) return reply;
        return await runFallbackChain(model, auxiliaryFallbackChain(model), context, options, observer, reply) ?? reply;
      }

      const backup = resolveOptional(backupConfig());
      const switchable = isTransientModelError(reply) || isTransientOpenDesignMissing(model, permanentModelErrorKind(reply.errorMessage));
      if (!backup || sameModelIdentity(backup, model) || isTripped(backup) || !switchable) return reply;

      return callFallback(backup, model, context, options, observer);
    },
    observe: port,
    pi: runtime.models,
  });

  return port({ onWait: () => {}, onCall: () => {} });
}
