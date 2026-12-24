// WHY: StepFun stopped serving this id on Step Plan on 2026-12-18; choices saved before then still hold it.
const RETIRED_MODELS = new Map([["stepfun/step-5-preview", "step-5"]]);

export function servedModelId(provider: string, id: string): string {
  return RETIRED_MODELS.get(`${provider}/${id}`) ?? id;
}

export function servedModelKey(key: string): string {
  const slash = key.indexOf("/");

  return slash > 0 ? `${key.slice(0, slash)}/${servedModelId(key.slice(0, slash), key.slice(slash + 1))}` : key;
}

export function servedConfig<T extends { provider: string; modelId: string }>(config: T): T;
export function servedConfig<T extends { provider: string; modelId: string }>(config: T | null | undefined): T | null;
export function servedConfig<T extends { provider: string; modelId: string }>(config: T | null | undefined): T | null {
  return config ? { ...config, modelId: servedModelId(config.provider, config.modelId) } : null;
}
