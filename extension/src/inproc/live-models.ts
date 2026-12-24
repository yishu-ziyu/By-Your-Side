import type { Api, Model } from "@earendil-works/pi-ai";
import { isObjectValue as isRecord } from "../../../shared/record.js";
import { unlistedModel, withMeasuredCapability } from "../../../shared/model-capabilities.js";
import { servedModelId } from "../../../shared/retired-models.js";
import { customCatalogListing, type CustomCatalogModel } from "./shared.js";

export interface LiveModel extends CustomCatalogModel { api?: Api; maxTokens?: number }

interface ListRoute { path: string; headers: (key: string) => Record<string, string> }

const bearer = (key: string) => ({ authorization: `Bearer ${key}` });

// WHY: in order of preference. A provider that speaks several APIs lists its models once, at the first address found here.
const LIST_ROUTES = new Map<Api, ListRoute>([
  ["openai-completions", { path: "/models", headers: bearer }],
  ["openai-responses", { path: "/models", headers: bearer }],
  ["anthropic-messages", { path: "/v1/models?limit=1000", headers: (key) => ({ "x-api-key": key, "anthropic-version": "2023-06-01", "anthropic-dangerous-direct-browser-access": "true" }) }],
  ["google-generative-ai", { path: "/models?pageSize=1000", headers: (key) => ({ "x-goog-api-key": key }) }],
  ["mistral-conversations", { path: "/v1/models", headers: bearer }],
]);

const LISTED_APIS = new Map<unknown, Api>([
  ["chat-completions", "openai-completions"], ["responses", "openai-responses"], ["messages", "anthropic-messages"],
  ["generate-content", "google-generative-ai"], ["interactions", "google-generative-ai"],
]);

const CHAT_TYPES = new Set<unknown>([undefined, "model", "chat", "language", "text", "base", "fine-tuned"]);

// WHY: some lists carry ids only, so the name is the one hint that a model does not hold a conversation.
const NOT_CHAT = /embed|\bbge-|rerank|retriever|moderation|guard|gliner|whisper|transcri|tts|speech|orpheus|realtime|image|banana|dall-e|flux|sora|veo-|lyria|video|audio|ocr|clip\b|detector|decision|decider|davinci|babbage|turbo-instruct/i;

export const LISTED_THINKING_LEVELS: readonly string[] = ["minimal", "low", "medium", "high", "xhigh", "max"];

export function listedThinkingMap(listed: readonly string[]): Model<Api>["thinkingLevelMap"] {
  return {
    ...Object.fromEntries(LISTED_THINKING_LEVELS.map((level) => [level, listed.includes(level) ? level : null])),
    ...(listed.includes("none") || listed.includes("off") ? {} : { off: null }),
  };
}

export interface ListEndpoint { url: string; api: Api }

export function listEndpoint(models: readonly Model<Api>[]): ListEndpoint | undefined {
  for (const [api, route] of LIST_ROUTES) {
    const baseUrl = models.find((model) => model.api === api && model.baseUrl && !model.baseUrl.includes("{"))?.baseUrl;

    if (baseUrl) return { api, url: baseUrl.replace(/\/+$/, "") + route.path };
  }

  return undefined;
}

export function listHeaders(api: Api, key: string | undefined, extra: Record<string, string | null> | undefined): Record<string, string> {
  const added = Object.entries(extra ?? {}).filter((entry): entry is [string, string] => typeof entry[1] === "string");

  return { ...(key ? LIST_ROUTES.get(api)?.headers(key) : {}), ...Object.fromEntries(added) };
}

const at = (from: unknown, ...path: string[]): unknown => path.reduce<unknown>((part, name) => isRecord(part) ? part[name] : undefined, from);

const firstSize = (...sizes: unknown[]) => sizes.find((size): size is number => typeof size === "number" && size > 0);

// WHY: an aggregator names a limit per host; the smallest one holds wherever the request lands.
function hostLimit(row: Record<string, unknown>, field: string): number | undefined {
  const sizes = Array.isArray(row.providers) ? row.providers.flatMap((host: unknown) => firstSize(at(host, field)) ?? []) : [];

  return sizes.length ? Math.min(...sizes) : undefined;
}

function thinkingLevels(row: Record<string, unknown>): string[] {
  const listed = [row.reasoning_levels, at(row, "think_efforts", "valid_efforts"), at(row, "reasoning", "effort", "valid"), at(row, "reasoning", "supported_efforts"), at(row, "capabilities", "reasoning", "effort")].find(Array.isArray)
    ?? LISTED_THINKING_LEVELS.filter((level) => at(row, "capabilities", "effort", level, "supported") === true);
  const levels = listed.filter((level: unknown): level is string => typeof level === "string");

  return levels.length && at(row, "reasoning", "mandatory") === false && !levels.includes("none") ? [...levels, "none"] : levels;
}

function readsImages(row: Record<string, unknown>): boolean {
  const inputs = [at(row, "modalities", "input"), at(row, "architecture", "input_modalities")].flatMap((kinds) => Array.isArray(kinds) ? kinds : []);

  return row.supports_image_in === true || row.supports_image_input === true || at(row, "capabilities", "vision") === true || at(row, "capabilities", "image_input", "supported") === true
    || inputs.some((kind: unknown) => typeof kind === "string" && kind.split("/", 1)[0] === "image");
}

function talks(row: Record<string, unknown>): boolean {
  if (Array.isArray(row.supportedGenerationMethods)) return row.supportedGenerationMethods.includes("generateContent");
  const outputs = [at(row, "modalities", "output"), at(row, "architecture", "output_modalities")].find(Array.isArray);

  return CHAT_TYPES.has(row.type) && row.supports_chat !== false && at(row, "capabilities", "completion_chat") !== false && (!outputs || outputs.includes("text"));
}

function liveModel(row: unknown): LiveModel | undefined {
  if (!isRecord(row) || !talks(row)) return undefined;
  const listing = customCatalogListing({
    id: row.id ?? (typeof row.name === "string" ? row.name.replace(/^models\//, "") : undefined),
    display_name: row.display_name ?? row.displayName ?? (row.id ? row.name : undefined),
    context_length: firstSize(row.context_length, row.context_window, row.max_context_length, row.max_input_tokens, row.inputTokenLimit, at(row, "limit", "context"), hostLimit(row, "context_length")),
    modalities: { input: readsImages(row) ? ["image"] : [] },
    reasoning_levels: thinkingLevels(row),
  });
  const api = LISTED_APIS.get(row.recommended_api);
  const maxTokens = firstSize(row.max_completion_tokens, row.max_tokens, row.outputTokenLimit, at(row, "top_provider", "max_completion_tokens"), at(row, "limit", "output"), hostLimit(row, "max_completion_tokens"));

  return listing && { ...listing, ...(api ? { api } : {}), ...(maxTokens ? { maxTokens } : {}) };
}

// WHY: ids this build knows are left out, so they keep the measured details that ship with it.
export function newLiveModels(body: unknown, bundled: readonly Model<Api>[]): LiveModel[] {
  const rows = Array.isArray(body) ? body : isRecord(body) ? [body.data, body.models].find(Array.isArray) : undefined;

  if (!rows?.length) throw new Error("服务商没有返回模型列表");
  const seen = new Set(bundled.map((model) => model.id));

  return rows.flatMap((row: unknown) => {
    const model = liveModel(row);

    if (!model || seen.has(model.id) || NOT_CHAT.test(model.id)) return [];
    seen.add(model.id);

    return [model];
  });
}

// WHY: an error or an empty answer throws, so callers keep the list they had.
export async function requestLiveModels(bundled: readonly Model<Api>[], access: { apiKey?: string; headers?: Record<string, string | null> } | undefined, signal: AbortSignal): Promise<LiveModel[] | undefined> {
  const endpoint = listEndpoint(bundled);

  if (!endpoint) return undefined;
  if (!access) throw new Error("还没有登录或填写密钥");
  const response = await fetch(endpoint.url, { signal, credentials: "omit", headers: listHeaders(endpoint.api, access.apiKey, access.headers) });

  if (!response.ok) throw new Error(`模型清单返回 ${response.status}`);

  return newLiveModels(await response.json(), bundled);
}

export function readLiveModels(value: unknown): LiveModel[] {
  if (!Array.isArray(value)) return [];

  return value.flatMap((item: unknown): LiveModel[] => {
    const listing = isRecord(item) ? customCatalogListing({ ...item, context_length: item.contextWindow, reasoning_levels: item.thinking }) : undefined;

    if (!listing || !isRecord(item)) return [];
    const api = [...LIST_ROUTES.keys()].find((known) => known === item.api);

    const maxTokens = firstSize(item.maxTokens);

    return [{ ...listing, ...(item.images === true ? { images: true } : {}), ...(api ? { api } : {}), ...(maxTokens ? { maxTokens } : {}) }];
  });
}

function sharedPrefix(a: string, b: string): number {
  let length = 0;
  while (length < a.length && length < b.length && a[length] === b[length]) length += 1;

  return length;
}

function nearestSibling(listing: LiveModel, bundled: readonly Model<Api>[]): Model<Api> | undefined {
  const sameApi = bundled.filter((model) => model.api === listing.api);
  const candidates = sameApi.length ? sameApi : bundled;
  const first = candidates.find((model) => model.api === "openai-completions") ?? candidates[0];

  return candidates.reduce((best, model) => best && sharedPrefix(model.id, listing.id) > sharedPrefix(best.id, listing.id) ? model : best, first);
}

const UNSTATED_CONTEXT = 128_000;

function describe(listing: LiveModel, bundled: readonly Model<Api>[]): Model<Api> | undefined {
  const sibling = nearestSibling(listing, bundled);
  const base = sibling && unlistedModel(sibling.provider, listing.id, [sibling]);

  if (!base) return undefined;
  // WHY: older members of a family often hold far less than the newest one; guessing high makes long conversations fail.
  const contextWindow = listing.contextWindow ?? Math.min(base.contextWindow, UNSTATED_CONTEXT);
  // WHY: a level the provider did not list may be refused, so thinking is offered only when the list names its levels.
  const thinking = listing.thinking?.some((level) => LISTED_THINKING_LEVELS.includes(level)) ? listing.thinking : undefined;

  return withMeasuredCapability({
    ...base, name: listing.name ?? listing.id, contextWindow, maxTokens: Math.min(base.maxTokens, contextWindow, listing.maxTokens ?? contextWindow),
    input: listing.images ? ["text", "image"] : base.input,
    ...(thinking ? { reasoning: true, thinkingLevelMap: listedThinkingMap(thinking) } : {}),
  });
}

export function withLiveModels(bundled: readonly Model<Api>[], live: readonly LiveModel[]): Model<Api>[] {
  const merged = [...bundled];
  const provider = bundled[0]?.provider ?? "";

  for (const listing of live) {
    if (servedModelId(provider, listing.id) !== listing.id) continue;
    if (merged.some((model) => model.id === listing.id)) continue;
    const model = describe(listing, bundled);

    if (!model) continue;
    const next = merged.findIndex((other) => other.id.localeCompare(model.id, "en", { numeric: true }) > 0);
    // WHY: the first entry is the default choice of a provider, so a new model never takes that place.
    merged.splice(next < 0 ? merged.length : Math.max(1, next), 0, model);
  }

  return merged;
}
