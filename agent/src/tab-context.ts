import type { TabInfo } from "../../shared/protocol.js";
import { redactCredentialText, wrapPageContent } from "../../shared/untrusted.js";

const OPEN_TABS_AT_START_MAX = 20;
const OPEN_TAB_TITLE_MAX = 80;

function tabAddress(url: string): string {
  if (!URL.canParse(url)) return url ? "(unreadable address)" : "(no address)";
  const u = new URL(url);
  const address = u.origin !== "null" ? `${u.origin}${u.pathname}` : `${u.protocol}${u.host ? `//${u.host}` : ""}${u.pathname}`;

  return address.length > 200 ? `${address.slice(0, 200)}…` : address;
}

export type QuestionPage = { tabId: number; url: string };
export interface PageReferences {
  current: number;
  previous?: number;
  earlierQuestions: number[];
  pages: Array<{ id: number; title: string; address: string }>;
}

export function openTabsAtStart(tabs: readonly TabInfo[], currentTabId?: number, previousTabId?: number, earlier: readonly QuestionPage[] = []) {
  const current = tabs.find(t => t.id === currentTabId);
  const previous = current?.active && currentTabId !== previousTabId
    ? tabs.find(t => t.id === previousTabId && !t.active && t.windowId === current.windowId && /^https?:/i.test(t.url))
    : undefined;
  const earlierPages = current?.active ? earlier.flatMap(({ tabId, url }) => {
    const page = tabs.find(t => t.id === tabId && t.windowId === current.windowId && t.url === url && /^https?:/i.test(url));
    return page ? [page] : [];
  }).slice(-6) : [];
  const pinned = new Set([current, previous, ...earlierPages].filter(t => t !== undefined));
  const references: PageReferences | undefined = current && (previous || earlierPages.length) ? {
    current: current.id, ...(previous ? { previous: previous.id } : {}),
    earlierQuestions: earlierPages.map(t => t.id),
    pages: [...pinned].map(t => ({ id: t.id, title: redactCredentialText(t.title.slice(0, OPEN_TAB_TITLE_MAX)), address: redactCredentialText(tabAddress(t.url)) })),
  } : undefined;
  const other = tabs.filter(t => !pinned.has(t)).slice(0, OPEN_TABS_AT_START_MAX - pinned.size);
  const shown = tabs.filter(t => pinned.has(t) || other.includes(t));

  const lines = shown.map(t => {
    const title = (t.title || "(untitled)").replace(/\s+/g, " ");
    const marks = [t.id === currentTabId ? "user's current tab" : "", t.working ? "working" : ""].filter(Boolean).join(", ");

    return `[${t.id}] ${title.length > OPEN_TAB_TITLE_MAX ? `${title.slice(0, OPEN_TAB_TITLE_MAX)}…` : title} — ${tabAddress(t.url)}${marks ? ` (${marks})` : ""}`;
  });

  const text = [
    `[OPEN TABS — every open tab at task start, read by the runtime just now${tabs.length > shown.length ? ` (showing ${shown.length} of ${tabs.length})` : ""}. No need to call tabs action:"list" unless tabs may have changed since.]`,
    lines.length > 0 ? wrapPageContent(redactCredentialText(lines.join("\n"))) : "No open tabs.",
  ].join("\n");
  return { text, references };
}

export function referenceNote(refs?: PageReferences): string {
  if (!refs) return "";
  const roles = [
    ["当前页", refs.current],
    ["刚浏览的上一页", refs.previous],
    ...refs.earlierQuestions.map(id => ["此前提问所在页", id]),
  ] as const;
  const rows = roles.flatMap(([role,id]) => {
    const page = refs.pages.find(p => p.id === id);
    return page ? [`${role} → tab ${page.id} ${JSON.stringify(page.title)} ${page.address}`] : [];
  });
  return [
    "[Page references at the time of this question. For a previously viewed page use the prior active tab below. Earlier questions list only recent, still-matching pages in chronological order. Use the conversation for question numbers. Read any missing requested source with snapshot({tabId}) before comparing. Explicit selections take precedence. No action is authorized by this context.]",
    wrapPageContent(rows.join("\n")),
  ].join("\n");
}
