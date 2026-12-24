import { INPROC_VOICE_KEY, INPROC_CREDENTIAL_PREFIX, pickCredentials, resolveVoiceKey } from "../inproc/shared.js";
import { withModelSettings } from "./connections.js";
import { isSubscriptionKey } from "./ptt.js";

export const DICTATION_CONFIG_KEY = "dictation_config";
export const DICTATION_KEY_PREFIX = "dictation_key:";
export type DictationProvider = "chrome" | "stepfun-realtime" | "stepfun" | "minimax-cn" | "siliconflow";
export type CloudDictationProvider = Exclude<DictationProvider, "chrome" | "stepfun-realtime">;
export const DICTATION_PROVIDERS: Record<DictationProvider, { name: string; description: string }> = {
  chrome: { name: "Chrome 自带", description: "边说边出字，无需密钥。语音由 Chrome 的识别服务处理，需要网络。" },
  "stepfun-realtime": { name: "阶跃星辰 · Realtime 3", description: "边说边出字，只转写、不回答。语音发给阶跃星辰，使用按量实时语音额度，不走 Step Plan。" },
  stepfun: { name: "阶跃星辰 · Step Plan", description: "支持中文，说完出字。录音发给阶跃星辰，使用 Step Plan 套餐。" },
  "minimax-cn": { name: "MiniMax · 国内套餐", description: "支持中文，说完出字。录音发给 MiniMax，计入套餐用量；套餐额度用完后，可能扣你买过的积分包。" },
  siliconflow: { name: "硅基流动 · SenseVoice", description: "支持普通话和粤语，说完出字。录音发给硅基流动，按服务商规则计费。" },
};
export const isDictationProvider = (value: unknown): value is DictationProvider => value === "chrome" || value === "stepfun-realtime" || value === "stepfun" || value === "minimax-cn" || value === "siliconflow";
function parseDictationProvider(value: unknown): DictationProvider {
  if (typeof value === "object" && value !== null && "provider" in value && isDictationProvider(value.provider)) return value.provider;
  return "chrome";
}
type DictationKeySource = "own" | "voice";
function parseDictationKeySource(value: unknown): DictationKeySource {
  return typeof value === "object" && value !== null && "keySource" in value && value.keySource === "voice" ? "voice" : "own";
}
export async function readVoiceDictationKey(): Promise<{ key: string; description: string }> {
  const stored = await chrome.storage.local.get([INPROC_VOICE_KEY, `${INPROC_CREDENTIAL_PREFIX}stepfun`]);
  const key = resolveVoiceKey(Object.entries(stored));
  const own: unknown = stored[INPROC_VOICE_KEY];
  return { key, description: !key ? "尚未配置语音对话密钥" : typeof own === "string" && own.trim() ? "来自「语音对话」的阶跃星辰密钥" : "来自「连接」中的阶跃星辰模型密钥" };
}
export const MINIMAX_CONNECTION_KEY = `${INPROC_CREDENTIAL_PREFIX}minimax-cn`;
type MiniMaxConnection = "plan" | "not_plan" | "missing";
export const MINIMAX_CONNECTION_NOTES: Record<MiniMaxConnection, string> = {
  plan: "使用已连接的 MiniMax 套餐密钥，不用再填。套餐是否包含听写，以测试结果为准。",
  not_plan: "已连接的 MiniMax 不是套餐密钥，不会用它听写，以免按量扣费。",
  missing: "还没有连接 MiniMax 国内套餐。",
};
export async function readMiniMaxConnection(): Promise<{ state: MiniMaxConnection; key: string }> {
  const credential = pickCredentials(Object.entries(await chrome.storage.local.get(MINIMAX_CONNECTION_KEY)))["minimax-cn"];
  const key = credential?.type === "api_key" ? credential.key?.trim() ?? "" : "";
  if (!key) return { state: "missing", key: "" };
  return isSubscriptionKey(key) ? { state: "plan", key } : { state: "not_plan", key: "" };
}
export function chooseMiniMaxDictation(testedKey: string): Promise<boolean> {
  return withModelSettings(async () => {
    if ((await readMiniMaxConnection()).key !== testedKey) return false;
    await chrome.storage.local.set({ [DICTATION_CONFIG_KEY]: { provider: "minimax-cn", keySource: "own" } });
    return true;
  });
}
export async function readDictationSettings(): Promise<{ provider: DictationProvider; key: string; keySource: DictationKeySource }> {
  const stored = await chrome.storage.local.get([DICTATION_CONFIG_KEY, `${DICTATION_KEY_PREFIX}stepfun-realtime`, `${DICTATION_KEY_PREFIX}stepfun`, `${DICTATION_KEY_PREFIX}siliconflow`]);
  const provider = parseDictationProvider(stored[DICTATION_CONFIG_KEY]);
  const keySource = parseDictationKeySource(stored[DICTATION_CONFIG_KEY]);
  if (provider === "minimax-cn") return { provider, keySource, key: (await readMiniMaxConnection()).key };
  const key: unknown = stored[`${DICTATION_KEY_PREFIX}${provider}`];
  return { provider, keySource, key: provider === "stepfun-realtime" && keySource === "voice" ? (await readVoiceDictationKey()).key : typeof key === "string" ? key.trim() : "" };
}
