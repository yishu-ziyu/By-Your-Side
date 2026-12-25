import { isPluginOn, PLUGINS_KEY, type OwnPluginId } from "../../../shared/plugins.js";

let stored: unknown;
const listeners = new Set<() => void>();

function apply(next: unknown): void {
  stored = next;
  for (const listener of listeners) listener();
}

void chrome.storage.local.get(PLUGINS_KEY).then(values => apply(values[PLUGINS_KEY])).catch(() => {});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && PLUGINS_KEY in changes) apply(changes[PLUGINS_KEY]!.newValue);
});

export const pluginOn = (id: OwnPluginId): boolean => isPluginOn(stored, id);

export const onPluginsChange = (listener: () => void): void => { listeners.add(listener); };
