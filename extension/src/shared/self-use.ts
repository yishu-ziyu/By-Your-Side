export const SELF_USE_KEY = "sideagent_self_use";

export function selfUseActive(value: unknown, now = Date.now()): boolean {
  return !!value && typeof value === "object" && typeof (value as { until?: unknown }).until === "number" && (value as { until: number }).until > now;
}

export function watchSelfUse(onChange?: (active: boolean) => void): () => boolean {
  let value: unknown = null;

  let timer: ReturnType<typeof setTimeout> | undefined;
  let changed = false;
  const refresh = () => {
    clearTimeout(timer);
    const active = selfUseActive(value);
    if (active && onChange) {
      const remaining = (value as { until: number }).until - Date.now();
      timer = setTimeout(refresh, Math.min(remaining, 2_147_483_647));
    }
    onChange?.(active);
  };
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !(SELF_USE_KEY in changes)) return;
    changed = true;
    value = changes[SELF_USE_KEY]!.newValue;
    refresh();
  });
  void chrome.storage.local.get(SELF_USE_KEY).then(stored => {
    if (changed) return;
    value = stored[SELF_USE_KEY];
    refresh();
  }, () => {});

  return () => selfUseActive(value);
}
