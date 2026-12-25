import { LOCAL_FAST_ACTIONS_KEY } from "../../../shared/fast-actions.js";
import { isLearnedOperationFile, type LearnedOperation } from "../../../shared/learned-operations.js";
import { isPluginOn, PLUGINS_KEY, withoutPlugin, withPlugin, type OwnPluginId, type PluginId } from "../../../shared/plugins.js";
import { isRecord } from "../../../shared/record.js";
import { EXPERIENCE_DOCUMENT, experiencesIn, withExperiences } from "../../../shared/site-experience.js";
import { describeSavedToolCapabilities, SAVED_TOOLS_KEY, sanitizeSavedTools } from "../../../shared/saved-tools.js";
import { sanitizeSkillPackageConfigs, SKILL_PACKAGES_KEY } from "../../../shared/skill-packages.js";
import { readRequest } from "./durable-store.js";
import { MEMORY_BACKUP_DIRTY, MEMORY_CHANGED, MEMORY_DB_NAME, MEMORY_RESTORE_JOURNAL, memoryDb } from "./memory-backup.js";
import { isMiniAppsOn, MINI_APPS_KEY } from "./mini-apps.js";
import { DEFAULT_PROMPT_SKILLS, PROMPT_SKILLS_KEY, storedPromptSkills } from "./prompt-skills.js";

const OPERATIONS_DOCUMENT = "learned-operations";
const DOCUMENTS = [OPERATIONS_DOCUMENT, EXPERIENCE_DOCUMENT] as const;

export const OWN_PLUGIN_KEYS = [PROMPT_SKILLS_KEY, SAVED_TOOLS_KEY, LOCAL_FAST_ACTIONS_KEY, MINI_APPS_KEY, PLUGINS_KEY];

export interface OwnPlugin {
  id: OwnPluginId;
  name: string;
  detail: string;
  on: boolean;
  blocked: boolean;
}

type Fields = Record<string, unknown>;

const listed = (raw: unknown): Fields[] => Array.isArray(raw) ? raw.filter(isRecord) : [];

function hostOf(site: string): string {
  try { return new URL(site).host.replace(/^www\./, ""); } catch { return site; }
}

function parseOperations(text: string | undefined): LearnedOperation[] | null {
  if (text === undefined) return [];
  try {
    const parsed: unknown = JSON.parse(text);

    return isLearnedOperationFile(parsed) ? parsed.operations : null;
  } catch { return null; }
}

export function listOwnPlugins(stored: Fields, operationsText: string | undefined, experiencesText?: string): { items: OwnPlugin[]; unreadable: boolean } {
  const operations = parseOperations(operationsText);
  const experiences = experiencesIn(experiencesText ?? null);
  const miniApps = isMiniAppsOn(stored[MINI_APPS_KEY]);
  const item = (id: OwnPluginId, name: string, detail: string, blocked = false): OwnPlugin => ({ id, name, detail, on: isPluginOn(stored[PLUGINS_KEY], id), blocked });

  return {
    unreadable: operations === null || experiences === null,
    items: [
      ...(experiences ?? []).filter(experience => experience.state === "kept").sort((a, b) => b.at - a.at)
        .map(experience => item(`experience:${experience.id}`, experience.fix, `${hostOf(experience.origin)} · 走不通的：${experience.problem}`)),
      ...(operations ?? []).map(operation => item(`operation:${operation.id}`, operation.name, `${hostOf(operation.site)} · ${operation.purpose}`)),
      ...sanitizeSavedTools(stored[SAVED_TOOLS_KEY]).map(tool => item(`tool:${tool.id}`, tool.name, miniApps ? `${hostOf(tool.site)} · ${describeSavedToolCapabilities(tool)}` : "小工具已在「实验功能」里关掉", !miniApps)),
      ...listed(stored[LOCAL_FAST_ACTIONS_KEY]).flatMap(({ id, site, name }) => typeof id === "string" && typeof site === "string" && typeof name === "string"
        ? [item(`fast:${id}`, name, `${site} · 在这个网站一点就做，不经过模型`)] : []),
      ...(storedPromptSkills(stored[PROMPT_SKILLS_KEY]) ?? DEFAULT_PROMPT_SKILLS).map(skill => item(`skill:${skill.id}`, skill.name, skill.body.replace(/\{\d\}/g, "…").replace(/\s+/g, " "))),
    ],
  };
}

export async function loadOwnPlugins(): Promise<{ items: OwnPlugin[]; unreadable: boolean }> {
  const [stored, texts] = await Promise.all([
    chrome.storage.local.get(OWN_PLUGIN_KEYS),
    memoryDb(false, store => Promise.all(DOCUMENTS.map(name => readRequest<unknown>(store.get(name))))),
  ]);
  const [operations, experiences] = texts.map(text => typeof text === "string" ? text : undefined);

  return listOwnPlugins(stored, operations, experiences);
}

export function changeStored(key: string, change: (value: unknown) => unknown): Promise<void> {
  return navigator.locks.request(`sideagent-plugins:${key}`, async () => {
    const stored = await chrome.storage.local.get(key);
    await chrome.storage.local.set({ [key]: change(stored[key]) });
  });
}

export function setPlugin(id: PluginId | OwnPluginId, on: boolean): Promise<void> {
  return changeStored(PLUGINS_KEY, stored => withPlugin(stored, id, on));
}

async function changeDocument(name: typeof DOCUMENTS[number], change: (text: string | null) => string): Promise<void> {
  await navigator.locks.request(`${MEMORY_DB_NAME}:${name}`, () => memoryDb(true, async store => {
    if (await readRequest<unknown>(store.get(MEMORY_RESTORE_JOURNAL)) !== undefined) throw new Error("记忆恢复尚未完成，请稍后重试。");
    const text = await readRequest<unknown>(store.get(name));
    await readRequest(store.put(change(typeof text === "string" ? text : null), name));
    await readRequest(store.put(crypto.randomUUID(), MEMORY_BACKUP_DIRTY));
  }));
  void chrome.runtime.sendMessage({ type: MEMORY_CHANGED }).catch(() => {});
}

async function removeOperation(id: string): Promise<void> {
  await changeDocument(OPERATIONS_DOCUMENT, text => {
    const operations = parseOperations(text ?? undefined);

    if (!operations) throw new Error("已保存的做法无法读取，没有改动它。");

    return `${JSON.stringify({ format: 1, operations: operations.filter(operation => operation.id !== id) })}\n`;
  });
  await changeStored(SKILL_PACKAGES_KEY, raw => Object.fromEntries(Object.entries(sanitizeSkillPackageConfigs(raw)).filter(([key]) => key !== id)));
}

export async function removeOwnPlugin(id: OwnPluginId): Promise<void> {
  const at = id.indexOf(":"), kind = id.slice(0, at), key = id.slice(at + 1);
  const without = (raw: unknown) => listed(raw).filter(item => item.id !== key);

  if (kind === "operation") await removeOperation(key);
  else if (kind === "experience") await changeDocument(EXPERIENCE_DOCUMENT, text => withExperiences(text, current => current.map(item => item.id === key ? { ...item, state: "declined" } : item)));
  else if (kind === "tool") await changeStored(SAVED_TOOLS_KEY, without);
  else if (kind === "fast") await changeStored(LOCAL_FAST_ACTIONS_KEY, without);
  else await changeStored(PROMPT_SKILLS_KEY, raw => without(raw ?? DEFAULT_PROMPT_SKILLS));
  await changeStored(PLUGINS_KEY, stored => withoutPlugin(stored, id));
}
