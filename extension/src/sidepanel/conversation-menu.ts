import { createElement as icon, Check, ChevronDown, Search, X as XIcon } from "lucide";
import type { ConversationSummary } from "../../../shared/protocol.js";
import type { TaskHistoryEntry } from "../../../shared/task-history.js";
import { conversationDayGroup, conversationOutcome, conversationRelativeTime, otherTaskCopy, type ConversationOutcome } from "./selectors.js";

export type ConversationDotKind = "running" | "waiting" | "error" | null;

export function isConversationAttention(
  c: Pick<ConversationSummary, "state" | "checkpoint">,
  outcome: Pick<ConversationOutcome, "kind">,
): boolean {
  return c.state === "running" || c.state === "user" || c.checkpoint === "interrupted" || outcome.kind === "waiting";
}

export function conversationMenuTier(
  c: Pick<ConversationSummary, "state" | "checkpoint">,
  outcome: Pick<ConversationOutcome, "kind">,
): 0 | 1 | 2 {
  if (c.state === "running") return 0;
  if (c.state === "user" || c.checkpoint === "interrupted" || outcome.kind === "waiting") return 1;
  return 2;
}

export function conversationMenuGroup(
  c: Pick<ConversationSummary, "state" | "checkpoint" | "updatedAt">,
  outcome: Pick<ConversationOutcome, "kind">,
  now: number,
): string {
  const tier = conversationMenuTier(c, outcome);
  if (tier === 0) return "进行中";
  if (tier === 1) return "等你";
  return conversationDayGroup(c.updatedAt, now);
}

export function conversationDotKind(
  c: Pick<ConversationSummary, "state" | "checkpoint">,
  outcome: Pick<ConversationOutcome, "kind">,
): ConversationDotKind {
  if (c.state === "running") return "running";
  if (c.state === "user" || c.checkpoint === "interrupted" || outcome.kind === "waiting") return "waiting";
  if (outcome.kind === "error") return "error";
  return null;
}

export function shouldShowConversationEnding(
  outcome: Pick<ConversationOutcome, "kind" | "line" | "generic">,
  query: string,
  attention: boolean,
): boolean {
  const line = outcome.line.trim();
  if (!line) return false;
  if (attention || outcome.kind === "error") return true;
  if (query && line.toLowerCase().includes(query)) return true;
  if (outcome.kind === "stopped") return false;
  if (outcome.generic) return false;
  return true;
}

export function moveConversationIndex(current: number, delta: number, total: number): number {
  if (total <= 0) return -1;
  if (current < 0 || current >= total) return delta >= 0 ? 0 : total - 1;
  return (current + delta + total) % total;
}

export interface ConversationMenuRenderInput {
  conversations: ConversationSummary[];
  selectedId: string;
  completedIds: ReadonlySet<string>;
  latestTaskFor: (id: string) => TaskHistoryEntry | undefined;
  isElsewhere: (c: ConversationSummary) => boolean;
  now?: number;
}

export interface ConversationMenuController {
  render: (input: ConversationMenuRenderInput) => void;
  close: (restoreFocus?: boolean) => void;
  reset: () => void;
  isOpen: () => boolean;
}

interface ConversationMenuMountOptions {
  switcher: HTMLButtonElement;
  menu: HTMLElement;
  shade: HTMLButtonElement;
  onBeforeOpen: () => void;
  onSelect: (id: string) => void;
}

function buildRow(params: {
  summary: ConversationSummary;
  outcome: ConversationOutcome;
  attention: boolean;
  selected: boolean;
  dotKind: ConversationDotKind;
  showEnding: boolean;
  updatedText: string;
  flash: boolean;
  index: number;
  onSelect: (id: string) => void;
  onHover: (index: number) => void;
}): HTMLButtonElement {
  const { summary, outcome, attention, selected, dotKind, showEnding, updatedText, flash, index, onSelect, onHover } = params;
  const titleText = summary.title || "新会话";
  const button = document.createElement("button");
  button.type = "button";
  button.id = `conv-opt-${index}`;
  button.className = "conversation-menu-row";
  button.setAttribute("role", "menuitemradio");
  button.setAttribute("aria-checked", String(selected));
  button.dataset.conversationId = summary.id;
  button.dataset.outcome = outcome.kind;
  button.dataset.attention = String(attention);
  button.title = summary.site ? `${titleText} · ${summary.site}` : titleText;

  const head = document.createElement("div");
  head.className = "conversation-menu-head";

  if (dotKind) {
    const dot = document.createElement("span");
    dot.className = "conversation-menu-dot";
    dot.dataset.dot = dotKind;
    dot.setAttribute("aria-hidden", "true");
    head.append(dot);
  }

  const title = document.createElement("span");
  title.className = "conversation-menu-title";
  title.textContent = titleText;
  head.append(title);

  const right = document.createElement("div");
  right.className = "conversation-menu-right";
  if (attention && !selected) {
    const cta = document.createElement("span");
    cta.className = summary.state === "running" ? "conversation-menu-cta is-live" : "conversation-menu-cta";
    cta.textContent = summary.state === "running" ? "查看" : "继续";
    right.append(cta);
  } else {
    const updated = document.createElement("small");
    updated.className = "conversation-menu-updated";
    updated.textContent = updatedText;
    right.append(updated);
    if (selected) {
      const check = document.createElement("span");
      check.className = "conversation-menu-check";
      check.setAttribute("aria-hidden", "true");
      check.append(icon(Check));
      right.append(check);
    }
  }
  head.append(right);
  button.append(head);

  if (showEnding) {
    const sub = document.createElement("div");
    sub.className = dotKind ? "conversation-menu-sub has-dot" : "conversation-menu-sub";
    const ending = document.createElement("small");
    ending.className = "conversation-menu-ending";
    ending.textContent = outcome.line;
    sub.append(ending);
    if (attention && !selected) {
      const sep = document.createElement("span");
      sep.className = "conversation-menu-sep";
      sep.setAttribute("aria-hidden", "true");
      sep.textContent = "·";
      const updated = document.createElement("small");
      updated.className = "conversation-menu-updated";
      updated.textContent = updatedText;
      sub.append(sep, updated);
    }
    button.append(sub);
  }

  if (flash) button.classList.add("conversation-row-flash");
  button.addEventListener("pointerenter", () => onHover(index));
  button.addEventListener("click", () => onSelect(summary.id));
  return button;
}

export function mountConversationMenu(opts: ConversationMenuMountOptions): ConversationMenuController {
  const { switcher, menu, shade, onBeforeOpen, onSelect } = opts;

  let filterText = "";
  let rowsSig = "";
  let activeIndex = -1;
  let lastInput: ConversationMenuRenderInput | null = null;
  const outcomeWas = new Map<string, string>();

  const searchBar = document.createElement("div");
  searchBar.className = "conversation-menu-search";

  const searchIcon = document.createElement("span");
  searchIcon.className = "conversation-menu-search-icon";
  searchIcon.setAttribute("aria-hidden", "true");
  searchIcon.append(icon(Search));

  const filterEl = document.createElement("input");
  filterEl.type = "search";
  filterEl.className = "conversation-menu-filter";
  filterEl.placeholder = "搜索会话…";
  filterEl.setAttribute("aria-label", "筛选会话");
  filterEl.autocomplete = "off";
  filterEl.spellcheck = false;

  const clearBtn = document.createElement("button");
  clearBtn.type = "button";
  clearBtn.className = "conversation-menu-clear";
  clearBtn.setAttribute("aria-label", "清空搜索");
  clearBtn.hidden = true;
  clearBtn.append(icon(XIcon));

  searchBar.append(searchIcon, filterEl, clearBtn);

  const listEl = document.createElement("div");
  listEl.className = "conversation-menu-list";
  listEl.setAttribute("role", "menu");
  listEl.setAttribute("aria-label", "会话列表");

  menu.replaceChildren(searchBar, listEl);

  const getRows = () => Array.from(listEl.querySelectorAll<HTMLButtonElement>("button.conversation-menu-row"));

  const syncActiveRow = (scrollIntoView: boolean) => {
    const rows = getRows();
    if (rows.length === 0) {
      activeIndex = -1;
      filterEl.removeAttribute("aria-activedescendant");
      return;
    }
    if (activeIndex >= rows.length) activeIndex = rows.length - 1;
    rows.forEach((row, idx) => {
      const isActive = idx === activeIndex;
      row.dataset.active = String(isActive);
      if (isActive) {
        filterEl.setAttribute("aria-activedescendant", row.id);
        if (scrollIntoView) row.scrollIntoView({ block: "nearest" });
      }
    });
    if (activeIndex < 0) filterEl.removeAttribute("aria-activedescendant");
  };

  const syncClearButton = () => {
    clearBtn.hidden = filterText.length === 0;
  };

  const close = (restoreFocus = false) => {
    const wasOpen = !menu.hidden;
    menu.hidden = true;
    menu.classList.remove("keyboard-open");
    shade.hidden = true;
    switcher.setAttribute("aria-expanded", "false");
    filterText = "";
    filterEl.value = "";
    activeIndex = -1;
    syncClearButton();
    filterEl.removeAttribute("aria-activedescendant");
    if (restoreFocus && wasOpen) switcher.focus();
  };

  const rerender = () => {
    if (lastInput) render(lastInput);
  };

  const updateSwitcher = (input: ConversationMenuRenderInput, sorted: ConversationSummary[]) => {
    const current = input.conversations.find((c) => c.id === input.selectedId);
    const waiting = sorted.filter((c) => input.isElsewhere(c) && (c.state === "running" || c.state === "user" || c.checkpoint === "interrupted"));
    const titleEl = document.createElement("span");
    titleEl.className = "conversation-title";
    titleEl.textContent = current?.title || "新会话";
    const chevron = document.createElement("span");
    chevron.className = "conversation-chevron";
    chevron.setAttribute("aria-hidden", "true");
    chevron.append(icon(ChevronDown));

    const parts: HTMLElement[] = [titleEl];
    if (waiting.length > 0) {
      const badge = document.createElement("span");
      badge.className = "conversation-badge";
      badge.setAttribute("aria-hidden", "true");
      badge.textContent = String(waiting.length);
      parts.push(badge);
      switcher.dataset.other = String(waiting.length);
      switcher.title = otherTaskCopy(waiting.length, waiting[0]!.title).line;
    } else {
      switcher.removeAttribute("data-other");
      switcher.title = current?.title || "切换会话";
    }
    parts.push(chevron);
    switcher.replaceChildren(...parts);
  };

  const render = (input: ConversationMenuRenderInput) => {
    lastInput = input;
    const now = input.now ?? Date.now();
    const entries = input.conversations.map((summary) => {
      const outcome = conversationOutcome(summary, {
        completed: input.completedIds.has(summary.id),
        task: input.latestTaskFor(summary.id),
      });
      const attention = isConversationAttention(summary, outcome);
      const tier = conversationMenuTier(summary, outcome);
      return { summary, outcome, attention, tier };
    });

    entries.sort((a, b) => (a.tier !== b.tier ? a.tier - b.tier : b.summary.updatedAt - a.summary.updatedAt));
    updateSwitcher(input, entries.map((e) => e.summary));

    const query = filterText.trim().toLowerCase();
    const shown = entries.filter(({ summary, outcome }) => {
      if (!query) return true;
      return (summary.title || "新会话").toLowerCase().includes(query)
        || outcome.line.toLowerCase().includes(query)
        || (summary.site ?? "").toLowerCase().includes(query);
    });

    if (filterEl.value !== filterText) filterEl.value = filterText;
    syncClearButton();

    const nodes: HTMLElement[] = [];
    const sig: string[] = [query];
    let lastGroup = "";
    let prevAttentionGroup = false;

    shown.forEach(({ summary, outcome, attention, tier }, index) => {
      const group = conversationMenuGroup(summary, outcome, now);
      const isAttentionGroup = tier < 2;
      if (group !== lastGroup) {
        if (lastGroup && prevAttentionGroup && !isAttentionGroup) {
          const divider = document.createElement("hr");
          divider.className = "conversation-menu-divider";
          nodes.push(divider);
          sig.push("---");
        }
        lastGroup = group;
        prevAttentionGroup = isAttentionGroup;
        const head = document.createElement("div");
        head.className = isAttentionGroup ? "conversation-menu-group is-attention" : "conversation-menu-group";
        head.textContent = group;
        nodes.push(head);
        sig.push(group);
      }

      const selected = summary.id === input.selectedId;
      const dotKind = conversationDotKind(summary, outcome);
      const showEnding = shouldShowConversationEnding(outcome, query, attention);
      const updatedText = conversationRelativeTime(summary.updatedAt, now);
      const prev = outcomeWas.get(summary.id);
      const flash = !!prev && prev !== outcome.kind && !menu.hidden;
      outcomeWas.set(summary.id, outcome.kind);

      const row = buildRow({
        summary,
        outcome,
        attention,
        selected,
        dotKind,
        showEnding,
        updatedText,
        flash,
        index,
        onSelect: (id) => {
          close(false);
          onSelect(id);
        },
        onHover: (hoveredIndex) => {
          if (activeIndex === hoveredIndex) return;
          activeIndex = hoveredIndex;
          syncActiveRow(false);
        },
      });
      nodes.push(row);
      sig.push([summary.id, summary.title, summary.site ?? "", outcome.kind, outcome.line, showEnding, attention, updatedText, selected, flash].join("\u0001"));
    });

    if (shown.length === 0) {
      const empty = document.createElement("div");
      empty.className = "conversation-menu-empty";
      const label = document.createElement("p");
      label.textContent = query ? "没有匹配的会话" : "还没有会话";
      empty.append(label);
      if (query) {
        const resetBtn = document.createElement("button");
        resetBtn.type = "button";
        resetBtn.className = "conversation-menu-empty-reset";
        resetBtn.textContent = "清空筛选";
        resetBtn.onclick = () => {
          filterText = "";
          activeIndex = -1;
          rerender();
          filterEl.focus();
        };
        empty.append(resetBtn);
      }
      nodes.push(empty);
      sig.push(`empty:${query ? 1 : 0}`);
    }

    const signature = sig.join("\u0002");
    if (signature !== rowsSig) {
      rowsSig = signature;
      listEl.replaceChildren(...nodes);
      activeIndex = query && shown.length > 0 ? 0 : -1;
      syncActiveRow(false);
    }
  };

  filterEl.addEventListener("input", () => {
    filterText = filterEl.value;
    syncClearButton();
    rerender();
  });

  clearBtn.addEventListener("click", () => {
    filterText = "";
    activeIndex = -1;
    syncClearButton();
    rerender();
    filterEl.focus();
  });

  const handleMenuKeydown = (e: KeyboardEvent) => {
    if (menu.hidden) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const rows = getRows();
      if (!rows.length) return;
      e.preventDefault();
      activeIndex = moveConversationIndex(activeIndex, e.key === "ArrowDown" ? 1 : -1, rows.length);
      syncActiveRow(true);
      return;
    }
    if (e.key === "Enter" && !e.isComposing && document.activeElement === filterEl) {
      const rows = getRows();
      if (!rows.length) return;
      e.preventDefault();
      const target = activeIndex >= 0 && activeIndex < rows.length ? rows[activeIndex]! : rows[0]!;
      target.click();
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (filterText.length > 0) {
        filterText = "";
        activeIndex = -1;
        syncClearButton();
        rerender();
        filterEl.focus();
      } else {
        close(true);
      }
    }
  };

  menu.addEventListener("keydown", handleMenuKeydown);

  switcher.addEventListener("click", (e) => {
    const opening = menu.hidden;
    if (!opening) {
      close(false);
      return;
    }
    const viaKeyboard = e.detail === 0;
    menu.classList.toggle("keyboard-open", viaKeyboard);
    menu.hidden = false;
    shade.hidden = false;
    switcher.setAttribute("aria-expanded", "true");
    filterText = "";
    activeIndex = -1;
    rowsSig = "";
    onBeforeOpen();
    rerender();
    listEl.scrollTop = 0;
    filterEl.focus({ preventScroll: true });
  });

  shade.addEventListener("click", () => close(false));

  document.addEventListener("click", (e) => {
    if (menu.hidden) return;
    const path = e.composedPath();
    if (!path.includes(menu) && !path.includes(switcher)) close(false);
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !menu.hidden) {
      e.preventDefault();
      close(true);
    }
  });

  return {
    render,
    close,
    reset: () => {
      outcomeWas.clear();
      rowsSig = "";
      activeIndex = -1;
    },
    isOpen: () => !menu.hidden,
  };
}
