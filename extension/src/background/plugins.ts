import { isPluginOn, OFFICIAL_PLUGINS, PLUGINS_KEY, type PluginId } from "../../../shared/plugins.js";

let stored: unknown;
let known = false;

const ready = chrome.storage.local.get(PLUGINS_KEY).then(values => { if (!known) stored = values[PLUGINS_KEY]; }, () => {}).then(() => { known = true; });

export async function pluginOn(id: PluginId): Promise<boolean> {
  await ready;

  return isPluginOn(stored, id);
}

export function pluginOnNow(id: PluginId): boolean {
  return isPluginOn(stored, id);
}

export function watchPlugins(turnedOff: Partial<Record<PluginId, () => void>>): void {
  chrome.storage.onChanged.addListener((changes, area) => {
    const change = area === "local" ? changes[PLUGINS_KEY] : undefined;

    if (!change) return;
    known = true;
    stored = change.newValue;

    for (const { id } of OFFICIAL_PLUGINS) if (isPluginOn(change.oldValue, id) && !isPluginOn(change.newValue, id)) turnedOff[id]?.();
  });
}
