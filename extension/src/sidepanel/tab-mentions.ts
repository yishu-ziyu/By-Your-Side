import { el } from "../shared/display.js";
import { plainError } from "../../../shared/user-facing.js";
import { targetWindowId } from "./target-window.js";
import { siteGlyph } from "./answer-actions.js";
import { reducedMotion } from "./branch-graph.js";
import { suggestList } from "./suggest-list.js";

export type MentionStatus = "pending" | "read" | "unread";

export interface MentionedTab {
  tabId: number;
  title: string;
  url: string;
  status: MentionStatus;
  reason?: string;
}

interface TabMentions {
  handleKeydown: (event: KeyboardEvent) => boolean;
  pages: () => Array<{ tabId: number; title: string; url: string }>;
  items: () => MentionedTab[];
  clear: () => void;
  remove: (tabId: number) => void;
  restore: (items: MentionedTab[], options?: { keepStatus?: boolean }) => void;
}

const MAX = 6;
const FLIP_MS = 200;
const EXIT_MS = 110;

export function hostOf(url: string): string {
  try { return new URL(url).host.replace(/^www\./, ""); } catch { return ""; }
}

function isBrowserPage(url: string): boolean {
  return /^(chrome|edge|about|devtools|chrome-extension):/i.test(url);
}

function mentionQuery(value: string, cursor: number): { start: number; query: string } | null {
  const before = value.slice(0, cursor);
  const at = before.lastIndexOf("@");
  if (at < 0) return null;
  if (at > 0 && /[\w.@-]/i.test(before.charAt(at - 1))) return null;
  const query = before.slice(at + 1);
  if (/[\s\n]/.test(query)) return null;
  return { start: at, query };
}

export function mountTabMentions(opts: {
  composerEl: HTMLElement;
  inputEl: HTMLTextAreaElement;
  stripEl: HTMLElement;
  onChange?: () => void;
}): TabMentions {
  const { composerEl, inputEl, stripEl } = opts;
  const host = composerEl.parentElement ?? composerEl;
  const menu = el("div", "tab-mention-menu");
  menu.id = "tab-mention-menu";
  menu.setAttribute("aria-label", "打开的标签页");
  host.insertBefore(menu, composerEl);

  const picked: MentionedTab[] = [];
  let rows: chrome.tabs.Tab[] = [];
  let dismissedFor: string | null = null;
  const choices = suggestList({ menu, field: inputEl, id: "tab-mention-opt", pick: index => { void pick(index); }, leave });

  const syncStrip = (): void => {
    stripEl.hidden = picked.length === 0;
    stripEl.replaceChildren();
    for (const item of picked) {
      stripEl.append(chipEl(item));
    }
  };

  function chipEl(item: MentionedTab): HTMLElement {
    const chip = el("span", "tab-mention-chip");
    chip.dataset.tabId = String(item.tabId);
    chip.dataset.status = item.status;
    const reason = plainError(item.reason, "");
    chip.title = reason ? `${item.title}\n${reason}` : `${item.title}\n${item.url}`;
    chip.setAttribute("aria-label", item.status === "unread"
      ? `读不到：${item.title}${reason ? `，${reason}` : ""}`
      : item.status === "read" ? `已读：${item.title}` : `待读：${item.title}`);
    const glyph = siteGlyph(item.url, hostOf(item.url) || item.title);
    glyph.className = "tab-mention-glyph";
    const label = el("span", "tab-mention-label", item.title || hostOf(item.url) || "标签页");
    chip.append(glyph, label);
    if (item.status === "read") chip.append(el("span", "tab-mention-ok", "✓"));
    const remove = el("button", "tab-mention-remove", "×");
    remove.type = "button";
    remove.setAttribute("aria-label", `去掉 ${item.title || "这一页"}`);
    remove.addEventListener("click", () => drop(item.tabId));
    chip.append(remove);
    return chip;
  }

  function drop(tabId: number): void {
    const index = picked.findIndex((item) => item.tabId === tabId);
    if (index < 0) return;
    picked.splice(index, 1);
    syncStrip();
    opts.onChange?.();
  }

  function leave(): void {
    dismissedFor = inputEl.value;
    if (reducedMotion()) return choices.hide();
    menu.classList.add("tab-mention-out");
    window.setTimeout(() => { menu.classList.remove("tab-mention-out"); choices.hide(); }, EXIT_MS);
  }

  async function listTabs(): Promise<chrome.tabs.Tab[]> {
    const targetWindow = await targetWindowId();
    const tabs = await chrome.tabs.query({});
    const usable = tabs.filter((t) => t.id != null && t.url && !isBrowserPage(t.url));
    const currentId = (await chrome.tabs.query({ active: true, windowId: targetWindow })).find((t) => t.id)?.id;
    usable.sort((a, b) => {
      if (a.id === currentId) return -1;
      if (b.id === currentId) return 1;
      if (a.active !== b.active) return a.active ? -1 : 1;
      return (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0);
    });
    return usable;
  }

  function paint(tabs: chrome.tabs.Tab[], query: string): void {
    const q = query.trim().toLowerCase();
    const taken = new Set(picked.map((p) => p.tabId));
    rows = tabs.filter((t) => {
      if (t.id == null || taken.has(t.id)) return false;
      if (!q) return true;
      const hay = `${t.title ?? ""} ${hostOf(t.url ?? "")} ${t.url ?? ""}`.toLowerCase();
      return hay.includes(q);
    }).slice(0, 12);
    choices.show(rows.map((tab) => {
      const item = el("div", "tab-mention-item");
      const hostName = hostOf(tab.url ?? "");
      item.append(siteGlyph(tab.url ?? "", hostName || "·"), el("span", "tab-mention-name", tab.title || hostName || "标签页"), el("span", "tab-mention-host", hostName));
      if (tab.active) item.append(el("span", "tab-mention-now", "当前页"));
      return item;
    }), rows.length ? undefined : el("div", "tab-mention-empty", tabs.length ? "没有匹配的标签页" : "没有可拉进来的标签页"));
  }

  async function refresh(): Promise<void> {
    const found = mentionQuery(inputEl.value, inputEl.selectionStart ?? inputEl.value.length);
    if (!found || picked.length >= MAX || dismissedFor === inputEl.value) { choices.hide(); return; }
    if (dismissedFor !== null) dismissedFor = null;
    const tabs = await listTabs();
    const now = mentionQuery(inputEl.value, inputEl.selectionStart ?? inputEl.value.length);
    if (now?.start !== found.start || now.query !== found.query) return;
    if (!choices.isOpen() || shownQuery !== found.query) choices.first();
    shownQuery = found.query;
    paint(tabs, found.query);
  }

  async function pick(index: number): Promise<void> {
    const found = mentionQuery(inputEl.value, inputEl.selectionStart ?? inputEl.value.length);
    const tab = rows[index];
    const from = menu.querySelector<HTMLElement>(`#tab-mention-opt-${index}`)?.getBoundingClientRect();
    choices.hide();
    if (!tab?.id || !found) return;
    if (picked.some((p) => p.tabId === tab.id)) return;
    const next: MentionedTab = {
      tabId: tab.id,
      title: (tab.title ?? "").trim() || hostOf(tab.url ?? "") || "标签页",
      url: tab.url ?? "",
      status: "pending",
    };
    picked.push(next);
    inputEl.value = `${inputEl.value.slice(0, found.start)}${inputEl.value.slice(inputEl.selectionStart ?? found.start + 1 + found.query.length)}`;
    inputEl.dispatchEvent(new Event("input", { bubbles: true }));
    inputEl.focus({ preventScroll: true });
    syncStrip();
    const chip = stripEl.querySelector<HTMLElement>(`.tab-mention-chip[data-tab-id="${tab.id}"]`);
    if (from && chip && !reducedMotion()) fly(from, chip);
  }

  // WHY: Enter pressed right after a letter comes before the list for that letter; it would pick from the old list, or send the message without the page.
  function handleKeydown(event: KeyboardEvent): boolean {
    const found = mentionQuery(inputEl.value, inputEl.selectionStart ?? inputEl.value.length);
    if (event.key !== "Enter" || event.shiftKey || event.isComposing || !found || (choices.isOpen() && found.query === shownQuery) || resending || picked.length >= MAX || dismissedFor === inputEl.value) return choices.handleKeydown(event);
    event.preventDefault();
    const { metaKey, ctrlKey, altKey } = event;
    void refresh().then(() => {
      if (shownQuery !== found.query) return;
      if (choices.isOpen() && rows.length) void pick(0);
      else {
        resending = true;
        inputEl.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", metaKey, ctrlKey, altKey, bubbles: true, cancelable: true }));
        resending = false;
      }
    });
    return true;
  }

  function fly(from: DOMRect, to: HTMLElement): void {
    const dest = to.getBoundingClientRect();
    const ghost = to.cloneNode(true) as HTMLElement;
    ghost.classList.add("tab-mention-fly");
    ghost.style.left = `${dest.left}px`;
    ghost.style.top = `${dest.top}px`;
    ghost.style.width = `${dest.width}px`;
    ghost.style.height = `${dest.height}px`;
    ghost.style.transform = `translate(${from.left - dest.left}px, ${from.top - dest.top}px)`;
    document.body.append(ghost);
    to.style.opacity = "0";
    requestAnimationFrame(() => {
      ghost.style.transform = "translate(0,0)";
    });
    window.setTimeout(() => { ghost.remove(); to.style.opacity = ""; }, FLIP_MS);
  }

  let shownQuery = "";
  let resending = false;
  let timer = 0;
  inputEl.addEventListener("input", () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => { void refresh(); }, 40);
  });
  inputEl.addEventListener("click", () => { void refresh(); });
  inputEl.addEventListener("keyup", () => { void refresh(); });
  document.addEventListener("mousedown", (e) => {
    if (!menu.contains(e.target as Node) && !inputEl.contains(e.target as Node)) choices.hide();
  });

  return {
    handleKeydown,
    pages: () => picked.filter((p) => p.status !== "unread").map(({ tabId, title, url }) => ({ tabId, title, url })),
    items: () => picked.map((p) => ({ ...p })),
    clear: () => { picked.length = 0; syncStrip(); choices.hide(); },
    remove: drop,
    restore: (items, options) => {
      picked.length = 0;
      for (const item of items.slice(0, MAX)) {
        if (typeof item?.tabId === "number") picked.push({ ...item, status: options?.keepStatus ? item.status : "pending", reason: options?.keepStatus ? item.reason : undefined });
      }
      syncStrip();
      choices.hide();
    },
  };
}
