import { isRecord } from "./record.js";

export const PLUGINS_KEY = "sideagent_plugins";

export interface OfficialPlugin {
  id: string;
  name: string;
  summary: string;
  tools: readonly string[];
  offNote: string;
  backOnNote: string;
}

export const OFFICIAL_PLUGINS = [
  {
    id: "translation",
    name: "翻译",
    summary: "把整页译在网页上，或翻译选中的文字。",
    tools: ["page_translation"],
    offNote: "翻译: in-page translation is unavailable. Do not write translations into the page by any other means. When the user asks to translate a page in place, say the 翻译 plugin is off and can be turned on in 设置 → 插件; translating text in your reply is still fine.",
    backOnNote: "翻译: turned back on, so earlier notes that it is off no longer apply. Translate pages in place only with page_translation; it lets the user restore the original in one click.",
  },
] as const satisfies readonly OfficialPlugin[];

export type PluginId = typeof OFFICIAL_PLUGINS[number]["id"];
export type OwnPluginId = `${"experience" | "skill" | "operation" | "tool" | "fast"}:${string}`;

export function isPluginOn(stored: unknown, id: PluginId | OwnPluginId): boolean {
  return !isRecord(stored) || stored[id] !== false;
}

export function withPlugin(stored: unknown, id: PluginId | OwnPluginId, on: boolean): Record<string, unknown> {
  return { ...(isRecord(stored) ? stored : {}), [id]: on };
}

export function withoutPlugin(stored: unknown, id: OwnPluginId): Record<string, unknown> {
  return isRecord(stored) ? Object.fromEntries(Object.entries(stored).filter(([key]) => key !== id)) : {};
}

const pluginsOff = (stored: unknown) => OFFICIAL_PLUGINS.filter(plugin => !isPluginOn(stored, plugin.id));

export function toolsTurnedOff(stored: unknown): ReadonlySet<string> {
  return new Set(pluginsOff(stored).flatMap(plugin => plugin.tools));
}

export function pluginsNote(stored: unknown, toldOff: ReadonlySet<PluginId>): { text: string; off: ReadonlySet<PluginId> } {
  const off = pluginsOff(stored);
  const backOn = OFFICIAL_PLUGINS.filter(plugin => toldOff.has(plugin.id) && !off.includes(plugin));
  const section = (title: string, notes: string[]) => notes.length ? `\n\n# ${title}\n${notes.map(note => `- ${note}`).join("\n")}` : "";

  return {
    text: section("Plugins the user turned off", off.map(plugin => plugin.offNote)) + section("Plugins the user turned back on", backOn.map(plugin => plugin.backOnNote)),
    off: new Set(off.map(plugin => plugin.id)),
  };
}
