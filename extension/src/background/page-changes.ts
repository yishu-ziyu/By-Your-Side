import { itemNote, renderBudgeted, type AxLine, type RepeatedItems } from "./axtree.js";

const PAGE_CHANGES_MAX_CHARS = 2000;

const FIELD_LINE = /^(textbox|searchbox|combobox|spinbutton|slider|Date|DateTime|InputTime|InputMonth|InputWeek|checkbox|radio|switch|listbox|option)\b/;

const keyOf = (tabId: number, session: string) => `${tabId}:${session}`;
const baselines = new Map<string, Map<number, string>>();

const pageItems = new Map<string, RepeatedItems>();

const outdated = new Set<number>();

// WHY: when the assistant's own action opens another page, what that action changed is still compared with the page before it.
export function forgetPageLater(tabId: number): void {
  outdated.add(tabId);
}

export function flushDeferredPageChanges(tabId: number): void {
  if (outdated.has(tabId)) forgetPage(tabId);
}

export function rememberPage(tabId: number, lines: readonly AxLine[], items: RepeatedItems, session = ""): void {
  outdated.delete(tabId);
  baselines.set(keyOf(tabId, session), new Map(lines.flatMap(line => line.ref === undefined ? [] : [[line.ref, line.body] as const])));
  pageItems.set(keyOf(tabId, session), items);
}

export function forgetPage(tabId: number): void {
  outdated.delete(tabId);
  for (const key of baselines.keys()) if (key.startsWith(tabId + ":")) {
    baselines.delete(key);
    pageItems.delete(key);
  }
}

export function knownItems(tabId: number, session = ""): RepeatedItems {
  return pageItems.get(keyOf(tabId, session)) ?? { byRef: new Map(), items: new Set() };
}

export function hasPageBaseline(tabId: number, session?: string): boolean {
  if (session === undefined) return [...baselines.keys()].some(key => key.startsWith(tabId + ":"));
  return baselines.has(keyOf(tabId, session));
}

export function freshLines(tabId: number, lines: readonly AxLine[], session = ""): AxLine[] | null {
  const base = baselines.get(keyOf(tabId, session));

  if (!base) return null;

  return lines.filter(line => {
    if ((line.inField && line.body.startsWith("text:")) || line.ref === undefined) return false;
    const before = base.get(line.ref);

    return before === undefined || (before !== line.body && !FIELD_LINE.test(line.body));
  });
}

export function pageChangesSince(tabId: number, lines: readonly AxLine[], scrub: (body: string) => string, items: ReadonlyMap<number, string>, found: RepeatedItems, session = ""): { text: string; refs: number[] } | null {
  const fresh = freshLines(tabId, lines, session);
  const base = baselines.get(keyOf(tabId, session));

  if (!fresh || !base) return null;

  for (const line of lines) if (line.ref !== undefined) base.set(line.ref, line.body);
  const known = knownItems(tabId, session);

  for (const [ref, item] of found.byRef) known.byRef.set(ref, item);

  for (const item of found.items) known.items.add(item);
  pageItems.set(keyOf(tabId, session), known);

  if (!fresh.length) return { text: "", refs: [] };
  const shownText = new Set(fresh.flatMap(line => line.body.startsWith("text: ") ? [line.body.slice(6)] : []));
  const open: Array<{ depth: number; item: string }> = [];
  const noteOf = (line: AxLine) => {
    const item = line.ref === undefined ? undefined : items.get(line.ref);

    while (open.length && open[open.length - 1]!.depth >= line.depth) open.pop();

    if (!item || shownText.has(item) || open.some(o => o.item === item)) return "";
    open.push({ depth: line.depth, item });
    const clean = scrub(item);

    return clean ? itemNote(clean) : "";
  };
  const top = Math.min(...fresh.map(line => line.depth));
  const shifted = fresh.map(line => {
    const body = scrub(line.body);
    const expandedBody = line.expandedBody && scrub(line.expandedBody);
    const prefix = line.text.slice(top * 2, line.text.length - line.body.length);
    return { ...line, body, expandedBody, text: prefix + body + noteOf(line) };
  });
  const { text, truncated, keptRefs } = renderBudgeted(shifted, PAGE_CHANGES_MAX_CHARS);

  return { text: truncated ? `${text}\n… [more new lines not shown; snapshot to read them]` : text, refs: keptRefs };
}

if (typeof chrome !== "undefined" && chrome.tabs?.onUpdated) {
  chrome.tabs.onUpdated.addListener((tabId, info) => {
    if (info.status === "loading") forgetPage(tabId);
  });
}

if (typeof chrome !== "undefined" && chrome.tabs?.onRemoved) {
  chrome.tabs.onRemoved.addListener((tabId) => {
    forgetPage(tabId);
  });
}
