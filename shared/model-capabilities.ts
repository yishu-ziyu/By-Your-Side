import type { Api, Model, ModelThinkingLevel, ThinkingLevelMap } from "@earendil-works/pi-ai";

const EXTENDED_THINKING_LEVELS: readonly ModelThinkingLevel[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
const BINARY_ON_ORDER: readonly ModelThinkingLevel[] = ["high", "medium", "low", "minimal", "xhigh", "max"];

function binaryThinkingState<TApi extends Api>(model: Model<TApi>): { binary: boolean; canTurnOff: boolean } {
  if (model.api !== "openai-completions" || !model.compat || typeof model.compat !== "object") {
    return { binary: false, canTurnOff: true };
  }
  const compat = model.compat as {
    supportsReasoningEffort?: boolean;
    thinkingFormat?: string;
    thinkingTokenBudgetField?: string;
    chatTemplateKwargs?: unknown;
    chatTemplateArgs?: unknown;
  };
  if (compat.supportsReasoningEffort !== false || compat.thinkingTokenBudgetField || compat.chatTemplateKwargs || compat.chatTemplateArgs) {
    return { binary: false, canTurnOff: true };
  }
  return { binary: true, canTurnOff: Boolean(compat.thinkingFormat) };
}

function supportedThinkingLevels<TApi extends Api>(model: Model<TApi>): ModelThinkingLevel[] {
  if (!model.reasoning) return ["off"];

  const raw = EXTENDED_THINKING_LEVELS.filter((level) => {
    const mapped = model.thinkingLevelMap?.[level];
    if (mapped === null) return false;
    if (level === "xhigh" || level === "max") return mapped !== undefined;
    return true;
  });
  const { binary, canTurnOff } = binaryThinkingState(model);
  if (!binary) return raw;
  const onLevel = BINARY_ON_ORDER.find((level) => raw.includes(level));
  return [
    ...(canTurnOff && raw.includes("off") ? ["off" as const] : []),
    ...(onLevel ? [onLevel] : []),
  ];
}

interface MeasuredCapability {
  reasoning?: boolean;
  forceAdaptiveThinking?: true;
  thinkingLevelMap?: ThinkingLevelMap;
  input?: ("text" | "image")[];
  systemRole?: true;
  template?: string;
  contextWindow?: number;
  start?: ModelThinkingLevel;
  hedgeMs?: number;
}

const MEASURED = new Map<string, MeasuredCapability>([
  ["inception/mercury-3", { reasoning: true, input: ["text"], thinkingLevelMap: { off: null, minimal: "instant" }, systemRole: true, start: "low" }],
  ...(["gpt-6-luna", "gpt-6-sol", "gpt-6-astra", "gpt-6.1-sol"] as const).map((id): [string, MeasuredCapability] => [
    `openai-codex/${id}`,
    {
      reasoning: true, input: ["text", "image"], start: "low",
      ...(id === "gpt-6-luna" ? { hedgeMs: 6_000 } : id === "gpt-6.1-sol" ? { hedgeMs: 8_000 } : {}),
      thinkingLevelMap: id === "gpt-6.1-sol" ? { off: null, minimal: null, xhigh: "xhigh", max: "max" } : { xhigh: "xhigh", max: "max", minimal: "low" },
    },
  ]),
  ["minimax-cn/MiniMax-M3.1-Flash-Preview", {
    template: "MiniMax-M3", reasoning: true, forceAdaptiveThinking: true, input: ["text", "image"], hedgeMs: 12_000,
    thinkingLevelMap: { off: null, minimal: null, xhigh: "xhigh", max: "max" },
  }],
  ...(["minimax-cn", "minimax"] as const).map((provider): [string, MeasuredCapability] => [
    `${provider}/DeepSeek-Flash`,
    {
      template: "MiniMax-M4", reasoning: true, forceAdaptiveThinking: true, input: ["text", "image"],
      contextWindow: 400_000, thinkingLevelMap: { off: null, minimal: null, xhigh: "xhigh", max: "max" },
    },
  ]),
  ["opencode-go/mimo-v2.6-flash", { reasoning: true, input: ["text"], thinkingLevelMap: { minimal: null } }],
  ["commandcode/xiaomi/mimo-v2.6-flash", { reasoning: true, input: ["text", "image"], thinkingLevelMap: { off: null, minimal: null }, start: "low" }],
  ["stepfun/step-3.7-flash", { reasoning: true, input: ["text", "image"], thinkingLevelMap: { off: null }, systemRole: true }],
  ["stepfun/step-5", { reasoning: true, input: ["text", "image"], thinkingLevelMap: { off: null, minimal: null }, systemRole: true, start: "low", hedgeMs: 11_000 }],
  ["stepfun/step-3.5-flash-2603", { reasoning: true, input: ["text"], thinkingLevelMap: { off: null, minimal: null, medium: null }, systemRole: true }],
  ["kimi-coding/k3.2-flash", { reasoning: true, input: ["text", "image"], thinkingLevelMap: { off: null, minimal: null, medium: null, max: "max" }, contextWindow: 1_048_576, hedgeMs: 0 }],
]);

const key = (model: Pick<Model<Api>, "provider" | "id">) => `${model.provider}/${model.id}`;

export function measuredModelIds(provider: string): string[] {
  const prefix = `${provider}/`;

  return [...MEASURED.keys()].flatMap((id) => id.startsWith(prefix) ? [id.slice(prefix.length)] : []);
}

export function measuredContextWindow(provider: string, id: string): number | undefined {
  return MEASURED.get(`${provider}/${id}`)?.contextWindow;
}

export function withMeasuredCapability<TApi extends Api>(model: Model<TApi>): Model<TApi> {
  if ("codexCatalogCapability" in model && model.codexCatalogCapability === true) return model;
  const measured = MEASURED.get(key(model));

  if (measured?.reasoning === undefined || !measured.input) return model;
  const resolved: Model<TApi> = { ...model, reasoning: measured.reasoning, thinkingLevelMap: measured.thinkingLevelMap, input: measured.input };

  if (measured.forceAdaptiveThinking && model.api === "anthropic-messages") {
    resolved.compat = { ...model.compat, forceAdaptiveThinking: true } as Model<TApi>["compat"];
  }

  if (measured.systemRole && model.api === "openai-completions") {
    resolved.compat = { ...model.compat, supportsDeveloperRole: false } as Model<TApi>["compat"];
  }

  return resolved;
}

export function unlistedModel(provider: string, id: string, siblings: readonly Model<Api>[]): Model<Api> | undefined {
  const named = MEASURED.get(`${provider}/${id}`)?.template;

  const template = (named ? siblings.find(model => model.id === named) : undefined)
    ?? siblings.find(model => model.api === "openai-completions") ?? siblings[0];

  if (!template) return undefined;
  const { thinkingLevelMap: _inherited, ...transport } = template;

  const measured = MEASURED.get(`${provider}/${id}`);

  return withMeasuredCapability({
    ...transport, id, name: id, reasoning: false, input: ["text"],
    contextWindow: measured?.contextWindow ?? template.contextWindow,
    maxTokens: measured?.contextWindow ? template.maxTokens : Math.min(template.maxTokens, 32_768),
  });
}

function isOpenDesignRoute(model: Pick<Model<Api>, "provider" | "id">): boolean {
  return model.provider === "opendesign" || (model.provider === "custom" && /^opendesign\//i.test(model.id));
}

export function firstEventTimeout(model: Pick<Model<Api>, "provider" | "id">): number | undefined {
  if (model.provider === "openai-codex") return 30_000;
  // WHY: OpenDesign Router queues upstream prefill (especially on -eco batch tiers), often taking 15-25s before the first SSE chunk.
  if (isOpenDesignRoute(model)) return /(?:^|[-/])eco(?:$|[-/])/i.test(model.id) ? 45_000 : 30_000;
  return undefined;
}

export function hedgeAfter(model: Pick<Model<Api>, "provider" | "id">): number | undefined {
  // WHY: OpenDesign Router already manages upstream failover; firing an 8s duplicate request wastes workspace concurrency slots and doubles large image uploads.
  if (isOpenDesignRoute(model)) return 0;
  // WHY: a provider that takes one request at a time would queue the spare request behind the slow one.
  return MEASURED.get(key(model))?.hedgeMs ?? (providerConcurrency(model.provider) === 1 ? 0 : undefined);
}

interface ThinkingProfile {
  levels: ModelThinkingLevel[];
  canDisable: boolean;
  image: boolean;
  start?: ModelThinkingLevel;
}

export const FIXED_THINKING_LEVELS: ThinkingLevelMap = {
  off: null, minimal: null, low: null, medium: null, xhigh: null, max: null,
};

export const QWEN_CHAT_TEMPLATE_LEVELS: ThinkingLevelMap = {
  minimal: null, low: null, high: null, xhigh: null, max: null,
};

export function isCustomQwenThinkingModel(modelId: string): boolean {
  return /(?:^|\/)qwen[34](?:[.-]|$)/i.test(modelId) && !/(?:^|[-_/.])instruct(?:$|[-_/.])/i.test(modelId);
}

export function hasQwenChatTemplate(model: Pick<Model<Api>, "api"> & { compat?: unknown }): boolean {
  if (model.api !== "openai-completions" || !model.compat || typeof model.compat !== "object") return false;

  return "thinkingFormat" in model.compat && model.compat.thinkingFormat === "qwen-chat-template";
}

function stripChatTemplateKwargs(body: string): string | null {
  if (!body.includes("chat_template_kwargs")) return null;
  try {
    const parsed: unknown = JSON.parse(body);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || !("chat_template_kwargs" in parsed)) return null;
    const { chat_template_kwargs: _removed, ...rest } = parsed as Record<string, unknown>;
    return JSON.stringify(rest);
  } catch {
    return null;
  }
}

function isChatTemplateRejection(bodyText: string): boolean {
  return /chat_template_kwargs/i.test(bodyText)
    || /extra[_ ]?(?:inputs?|fields?|params?).*not permitted|unrecognized request argument|unknown (?:field|parameter)|additional properties are not allowed/i.test(bodyText);
}

export function withChatTemplateFallback(baseFetch: typeof fetch, endpointKey: string, rejected: Set<string>): typeof fetch {
  return async (input, init) => {
    const body = typeof init?.body === "string" ? init.body : undefined;
    const stripped = body ? stripChatTemplateKwargs(body) : null;
    if (!stripped) return baseFetch(input, init);
    if (rejected.has(endpointKey)) return baseFetch(input, { ...init, body: stripped });
    const response = await baseFetch(input, init);
    if (response.status !== 400 && response.status !== 422) return response;
    const text = await response.clone().text().catch(() => "");
    if (!isChatTemplateRejection(text)) return response;
    rejected.add(endpointKey);

    return baseFetch(input, { ...init, body: stripped });
  };
}

export function thinkingProfile(model: Model<Api>): ThinkingProfile {
  const resolved = withMeasuredCapability(model);
  const supported = supportedThinkingLevels(resolved);
  const distinct = supported.filter(level => {
    const mapped = resolved.thinkingLevelMap?.[level];
    return !(typeof mapped === 'string' && mapped !== level && supported.some(other => other === mapped));
  });
  const levels = distinct.length ? distinct : ["off" as const];
  const start = MEASURED.get(key(model))?.start;
  return { levels, canDisable: levels.includes("off"), image: (resolved.input ?? []).includes("image"), start: start && levels.includes(start) ? start : undefined };
}

const PROVIDER_CONCURRENCY = new Map<string, number>([
  ["kimi-coding", 1],
]);

export function providerConcurrency(provider: string): number | undefined {
  return PROVIDER_CONCURRENCY.get(provider);
}
