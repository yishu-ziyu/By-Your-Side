import { isRecord as record } from "../../../shared/record.js";
import { ANTIGRAVITY_PORT } from "../inproc/shared.js";

export const ANTIGRAVITY_SETUP_URL = "https://antigravity.google/docs/getting-started?tab=cli";
export const ANTIGRAVITY_CONNECTOR_URL = "https://github.com/yishu-ziyu/By-Your-Side/blob/main/README.zh-CN.md#%E4%BD%BF%E7%94%A8-google-antigravity-%E8%B4%A6%E5%8F%B7";
export const ANTIGRAVITY_CONNECTOR_COMMAND = "node connector/bys-connector.mjs install";
export const ANTIGRAVITY_MISSING_HOST = "请安装或更新 By Your Side 本机连接程序，再连接 Antigravity。";

export interface AntigravityCatalogModel { id: string; name: string }
export interface AntigravityCatalog { models: AntigravityCatalogModel[]; current: string; images: boolean }

export function readAntigravityCatalog(value: unknown): AntigravityCatalog | null {
  if (!record(value) || !Array.isArray(value.models)) return null;
  const models = new Map<string, AntigravityCatalogModel>();
  for (const model of value.models as unknown[]) {
    if (record(model) && typeof model.id === "string" && model.id && typeof model.name === "string") {
      models.set(model.id, { id: model.id, name: model.name });
    }
  }
  const [first] = models.values();
  if (!first) return null;
  const current = typeof value.current === "string" && models.has(value.current) ? value.current : first.id;
  return { models: [...models.values()], current, images: value.images === true };
}

export function requestAntigravityNative<T>(
  request: Record<string, unknown>,
  signal: AbortSignal,
  receive: (message: Record<string, unknown>) => T | undefined,
): Promise<T> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const port = chrome.runtime.connect({ name: ANTIGRAVITY_PORT });
    const dispose = () => {
      signal.removeEventListener("abort", abort);
      port.onMessage.removeListener(onMessage);
      port.onDisconnect.removeListener(onDisconnect);
      port.disconnect();
    };
    const abort = () => { dispose(); reject(signal.reason); };
    const onDisconnect = () => {
      void chrome.runtime.lastError;
      dispose();
      reject(new Error("与 Antigravity 的本机连接已中断。"));
    };
    const onMessage = (message: unknown) => {
      if (!record(message)) return;
      try {
        if (message.type === "host_missing") throw new Error(ANTIGRAVITY_MISSING_HOST);
        if (message.type === "error") throw new Error(typeof message.message === "string" ? message.message : "Antigravity 请求失败。");
        const result = receive(message);
        if (result !== undefined) { dispose(); resolve(result); }
      } catch (error) { dispose(); reject(error); }
    };
    port.onMessage.addListener(onMessage);
    port.onDisconnect.addListener(onDisconnect);
    signal.addEventListener("abort", abort, { once: true });
    try { port.postMessage(request); } catch (error) { dispose(); reject(error); }
  });
}

export function connectAntigravity(signal: AbortSignal, showLogin: (url: string) => void): Promise<AntigravityCatalog> {
  return requestAntigravityNative({ type: "catalog", signIn: true }, AbortSignal.any([signal, AbortSignal.timeout(305_000)]), message => {
    if (message.type === "auth_url" && typeof message.url === "string") {
      const url = new URL(message.url);
      if (url.origin === "https://accounts.google.com" && /^\/o\/oauth2\/(?:v2\/)?auth$/.test(url.pathname)) showLogin(url.href); // WHY: hardcode-ok Only Google's OAuth authorization page may be opened from a native response.
    }
    if (message.type !== "catalog") return undefined;
    const catalog = readAntigravityCatalog(message);
    if (!catalog) throw new Error("这个 Antigravity 账号没有可用模型。");
    return catalog;
  });
}
