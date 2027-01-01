import type { PermanentModelErrorKind } from "../../../shared/permanent-model-error.js";

export const FAST_MODEL_ALERT_EVENT = "inproc_fast_model_alert";
export const FAST_MODEL_ALERT_QUERY = "inproc_fast_model_alert_query";
export const FAST_MODEL_ALERT_SEEN_KEY = "sideagent_fast_model_alert_seen";

export interface FastModelAlert {
  signature: string;
  provider: string;
  modelId: string;
  kind: PermanentModelErrorKind;
}

export function isFastModelAlert(value: unknown): value is FastModelAlert {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  return typeof item.signature === "string" && item.signature.length > 0
    && typeof item.provider === "string" && item.provider.length > 0
    && typeof item.modelId === "string" && item.modelId.length > 0
    && (item.kind === "auth" || item.kind === "missing");
}

export function fastModelAlertCopy(alert: FastModelAlert): string {
  return alert.kind === "missing"
    ? "辅助模型不可用，已临时切回主模型，请检查设置中的辅助模型。"
    : "辅助模型连接或密钥异常，已临时切回主模型，请检查设置中的密钥。";
}
