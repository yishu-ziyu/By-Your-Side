import { withoutIconGlyphs, type AxNodeLite } from "./axtree.js";

const CONTROL_ROLES = new Set(["button", "link", "tab", "menuitem", "menuitemcheckbox", "menuitemradio", "checkbox", "radio", "combobox", "textbox", "searchbox", "switch", "option", "slider", "spinbutton", "popupbutton"]);

const LINE = /\[ref=(\d+)\]\s+([A-Za-z]+)\s+"((?:[^"\\]|\\.){1,40})"/g;

const byTab = new Map<number, Map<string, number | null>>();

const namesByTab = new Map<number, Map<number, string>>();

const circledByTab = new Map<number, Map<string, number>>();

function nameKey(name: string): string {
  return name.replace(/\s+/g, "").trim();
}

function saveLocatedEntry(known: Map<string, number | null>, refNames: Map<number, string>, ref: number, role: string, rawName: string): void {
  const cleaned = rawName.replace(/\s+/g, " ").trim();
  const key = nameKey(cleaned);

  if (!CONTROL_ROLES.has(role.toLowerCase()) || !key || !Number.isSafeInteger(ref) || ref <= 0) return;
  refNames.set(ref, cleaned);
  const had = known.get(key);
  known.set(key, had === undefined || had === ref ? ref : null);
}

export function recordLocatedNodes(tabId: number, nodes: readonly AxNodeLite[]): void {
  const known = byTab.get(tabId) ?? new Map<string, number | null>();
  const refNames = namesByTab.get(tabId) ?? new Map<number, string>();

  for (const node of nodes) {
    if (node.ignored || node.backendDOMNodeId === undefined) continue;
    const role = node.role?.value;
    const rawName = node.name?.value;

    if (typeof role !== "string" || typeof rawName !== "string") continue;
    saveLocatedEntry(known, refNames, node.backendDOMNodeId, role, withoutIconGlyphs(rawName));
  }

  byTab.set(tabId, known);
  namesByTab.set(tabId, refNames);
}

export function recordLocatedNames(tabId: number, snapshotText: string): void {
  const known = byTab.get(tabId) ?? new Map<string, number | null>();
  const refNames = namesByTab.get(tabId) ?? new Map<number, string>();

  for (const match of snapshotText.matchAll(LINE)) {
    saveLocatedEntry(known, refNames, Number(match[1]), match[2]!, match[3]!.replace(/\\(.)/g, "$1"));
  }

  byTab.set(tabId, known);
  namesByTab.set(tabId, refNames);
}

export function locatedRef(tabId: number, name: string): number | undefined {
  return circledByTab.get(tabId)?.get(nameKey(name)) ?? byTab.get(tabId)?.get(nameKey(name)) ?? undefined;
}

export function recordCircled(tabId: number, ref: number): void {
  const name = namesByTab.get(tabId)?.get(ref);

  if (!name) return;
  const circled = circledByTab.get(tabId) ?? new Map<string, number>();
  circled.set(nameKey(name), ref);
  circledByTab.set(tabId, circled);
}

export function circledNames(tabId: number): string[] {
  const refNames = namesByTab.get(tabId);

  return [...(circledByTab.get(tabId)?.values() ?? [])].flatMap(ref => refNames?.get(ref) ?? []);
}

export function clearLocatedNames(tabId: number): void {
  byTab.delete(tabId);
  namesByTab.delete(tabId);
  circledByTab.delete(tabId);
}

if (typeof chrome !== "undefined" && chrome.tabs?.onUpdated) {
  chrome.tabs.onUpdated.addListener((tabId, info) => {
    if (info.status === "loading") clearLocatedNames(tabId);
  });
}

if (typeof chrome !== "undefined" && chrome.tabs?.onRemoved) {
  chrome.tabs.onRemoved.addListener((tabId) => { clearLocatedNames(tabId); });
}
