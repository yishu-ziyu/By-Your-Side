import type { Api, Model } from "@earendil-works/pi-ai";
import { isObjectValue as isRecord } from "../../../shared/record.js";
import { unlistedModel, withMeasuredCapability } from "../../../shared/model-capabilities.js";
import { customCatalogListing, type CustomCatalogModel } from "./shared.js";

export interface LiveModel extends CustomCatalogModel { api?: Api }

const LIST_APIS: readonly Api[] = ["openai-completions", "openai-responses", "anthropic-messages", "google-generative-ai", "mistral-conversations"];

const LISTED_APIS = new Map<unknown, Api>([
  ["chat-completions", "openai-completions"], ["responses", "openai-responses"], ["messages", "anthropic-messages"],
  ["generate-content", "google-generative-ai"], ["interactions", "google-generative-ai"],
]);

const CHAT_TYPES = new Set<unknown>([undefined, "model", "chat", "language", "text"]);

const NOT_CHAT = /embed|rerank|retriever|moderation|guard|whisper|transcri|tts|speech|realtime|image|video|audio|ocr|clip\b|detector|decision|decider/i;

export const LISTED_THINKING_LEVELS: readonly string[] = ["minimal", "low", "medium", "high", "xhigh", "max"];

export function listedThinkingMap(listed: readonly string[]): Model<Api>["thinkingLevelMap"] {
  return {
    ...Object.fromEntries(LISTED_THINKING_LEVELS.map((level) => [level, listed.includes(level) ? level : null])),
    ...(listed.includes("none") || listed.includes("off") ? {} : { off: null }),
  };
}

export interface ListEndpoint { url: string; api: Api }

export function listEndpoint(models: readonly Model<Api>[]): ListEndpoint | undefined {
  for (const api of LIST_APIS) {
    const baseUrl = models.find((model) => model.api === api && model.baseUrl && !model.baseUrl.includes("{"))?.baseUrl.replace(/\/+$/, "");

    if (!baseUrl) continue;
    if (api === "anthropic-messages") return { api, url: `${baseUrl}/v1/models?limit=1000` };
    if (api === "google-generative-ai") return { api, url: `${baseUrl}/models?pageSize=1000` };
    if (api === "mistral-conversations") return { api, url: `${baseUrl}/v1/models` };

    return { api, url: `${baseUrl}/models` };
  }

  return undefined;
}

export function listHeaders(api: Api, key: string | undefined, extra: Record<string, string | null> | undefined): Record<string, string> {
  const own: Record<string, string> = !key ? {}
    : api === "anthropic-messages" ? { "x-api-key": key, "anthropic-version": "2023-06-01", "anthropic-dangerous-direct-browser-access": "true" }
      : api === "google-generative-ai" ? { "x-goog-api-key": key }
        : { authorization: `Bearer ${key}` };

  return { ...own, ...Object.fromEntries(Object.entries(extra ?? {}).filter((entry): entry is [string, string] => typeof entry[1] === "string")) };
}

function googleListing(value: Record<string, unknown>): LiveModel | undefined {
  const methods = value.supportedGenerationMethods;

  if (typeof value.name !== "string" || !Array.isArray(methods) || !methods.includes("generateContent")) return undefined;

  return customCatalogListing({ id: value.name.replace(/^models\//, ""), display_name: value.displayName, context_length: value.inputTokenLimit });
}

function liveModel(value: unknown): LiveModel | undefined {
  if (!isRecord(value)) return undefined;
  if ("supportedGenerationMethods" in value) return googleListing(value);
  if (!CHAT_TYPES.has(value.type)) return undefined;
  const outputs = [value.modalities, value.architecture].flatMap((part) => isRecord(part) ? [part.output ?? part.output_modalities] : []).find(Array.isArray);

  if (outputs && !outputs.includes("text")) return undefined;
  if (isRecord(value.capabilities) && value.capabilities.completion_chat === false) return undefined;
  const listing = customCatalogListing(value);
  const api = LISTED_APIS.get(value.recommended_api);

  return listing && { ...listing, ...(api ? { api } : {}) };
}

/** Models the provider offers now that this build does not know. Known ids keep the measured details that ship with the build. */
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

/** The list request itself. A provider that answers with an error or no models fails, so callers can keep what they had. */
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
    const api = LIST_APIS.find((known) => known === item.api);

    return [{ ...listing, ...(item.images === true ? { images: true } : {}), ...(api ? { api } : {}) }];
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

function describe(listing: LiveModel, bundled: readonly Model<Api>[]): Model<Api> | undefined {
  const sibling = nearestSibling(listing, bundled);
  const base = sibling && unlistedModel(sibling.provider, listing.id, [sibling]);

  if (!base) return undefined;
  const contextWindow = listing.contextWindow ?? base.contextWindow;
  // WHY: a level the provider did not list may be refused, so thinking is offered only when the list names its levels.
  const thinking = listing.thinking?.some((level) => LISTED_THINKING_LEVELS.includes(level)) ? listing.thinking : undefined;

  return withMeasuredCapability({
    ...base, name: listing.name ?? listing.id, contextWindow, maxTokens: Math.min(base.maxTokens, contextWindow),
    input: listing.images ? ["text", "image"] : base.input,
    ...(thinking ? { reasoning: true, thinkingLevelMap: listedThinkingMap(thinking) } : {}),
  });
}

export function withLiveModels(bundled: readonly Model<Api>[], live: readonly LiveModel[]): Model<Api>[] {
  const merged = [...bundled];

  for (const listing of live) {
    if (merged.some((model) => model.id === listing.id)) continue;
    const model = describe(listing, bundled);

    if (!model) continue;
    const next = merged.findIndex((other) => other.id.localeCompare(model.id, "en", { numeric: true }) > 0);
    // WHY: the first entry is the default choice of a provider, so a new model never takes that place.
    merged.splice(next < 0 ? merged.length : Math.max(1, next), 0, model);
  }

  return merged;
}
