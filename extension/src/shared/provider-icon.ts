import { CUSTOM_PROVIDER_ID } from "../inproc/shared.js";

const ICONS = new Map(Object.entries({
  stepfun: "stepfun", "opencode-go": "opencode", opencode: "opencode", "zai-coding-cn": "zhipu", zai: "zai", "kimi-coding": "kimi",
  "ant-ling": "antgroup", anthropic: "anthropic", azure: "azure", baseten: "baseten", cerebras: "cerebras", deepseek: "deepseek", fireworks: "fireworks",
  "github-copilot": "githubcopilot", google: "gemini", groq: "groq", huggingface: "huggingface", meta: "meta", minimax: "minimax", "minimax-cn": "minimax",
  mistral: "mistral", moonshotai: "moonshot", "moonshotai-cn": "moonshot", nvidia: "nvidia", openai: "openai", "openai-codex": "openai",
  openrouter: "openrouter", "qwen-token-plan": "qwen", "qwen-token-plan-cn": "qwen", "qwen-token-plan-individual": "qwen", together: "together",
  "vercel-ai-gateway": "vercel", xai: "xai", xiaomi: "xiaomi", "xiaomi-token-plan-cn": "xiaomi", "xiaomi-token-plan-sgp": "xiaomi", "xiaomi-token-plan-ams": "xiaomi",
  "step-plan": "stepfun", kimi: "kimi", moonshot: "moonshot", gemini: "gemini",
}));

// WHY: 自定义地址和聚合型服务商（如 OpenDesign）的模型名里就能看出是哪家的模型：
// 先按 "/" 前的前缀、再按名字里的品牌关键字认出图标，认不出才退回服务商图标或字母徽标。
const MODEL_BRAND_PREFIX = new Map(Object.entries({
  minimaxcode: "minimax", minmax: "minimax", qwen: "qwen", dashscope: "qwen", zhipu: "zhipu", glm: "zhipu",
  gpt: "openai", claude: "anthropic", grok: "xai", llama: "meta", step: "stepfun", hf: "huggingface",
  github: "githubcopilot", copilot: "githubcopilot", vercel: "vercel", antgroup: "antgroup", ling: "antgroup",
}));

const MODEL_BRAND_KEYWORDS: ReadonlyArray<readonly [string, string]> = [
  ["minimax", "minimax"], ["kimi", "kimi"], ["deepseek", "deepseek"], ["qwen", "qwen"],
  ["glm", "zhipu"], ["claude", "anthropic"], ["gemini", "gemini"], ["grok", "xai"],
  ["mistral", "mistral"], ["llama", "meta"], ["step-", "stepfun"], ["mimo", "xiaomi"], ["gpt-", "openai"],
];

function maskedIcon(file: string): HTMLElement {
  const el = document.createElement("span");
  el.setAttribute("aria-hidden", "true");
  el.className = "pv";
  el.style.setProperty("--icon", `url("icons/providers/${file}.svg")`);
  return el;
}

function letterIcon(name: string): HTMLElement {
  const el = document.createElement("span");
  el.setAttribute("aria-hidden", "true");
  el.className = "pv pv-letter";
  el.textContent = /^[一-鿿]/.test(name) ? name.charAt(0) : name.replace(/[^A-Za-z0-9]/g, "")[0]?.toUpperCase() ?? "?";
  return el;
}

function modelBrand(modelId: string): string {
  const slash = modelId.indexOf("/");
  const prefix = (slash > 0 ? modelId.slice(0, slash) : modelId).toLowerCase().replace(/[^a-z0-9]/g, "");
  const mapped = MODEL_BRAND_PREFIX.get(prefix) ?? ICONS.get(prefix);
  if (mapped) return mapped;
  const low = modelId.toLowerCase();
  return MODEL_BRAND_KEYWORDS.find(([word]) => low.includes(word))?.[1] ?? "";
}

export function providerIcon(id: string, name: string): HTMLElement {
  const file = ICONS.get(id);
  return file ? maskedIcon(file) : letterIcon(name);
}

export function providerModelIcon(id: string, modelId: string, name: string): HTMLElement {
  const brand = modelId ? modelBrand(modelId) : "";
  if (brand) return maskedIcon(brand);
  if (id === CUSTOM_PROVIDER_ID) return maskedIcon("custom");
  return providerIcon(id, name);
}
