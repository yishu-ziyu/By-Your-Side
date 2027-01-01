import { createElement as icon, ChevronDown, Pencil, Search, Trash2, X as XIcon } from "lucide";
import { CONVERSATION_TITLE_MAX, type ConversationSummary } from "../../../shared/protocol.js";
import { confirmAction } from "../shared/confirm-action.js";
import type { TaskHistoryEntry } from "../../../shared/task-history.js";
import { conversationDayGroup, conversationDaysAgo, conversationOutcome, conversationRelativeTime, otherWaitingCopy, type ConversationOutcome } from "./selectors.js";

export interface ConversationStatus { kind: "running" | "waiting" | "error"; label: string }

export function conversationStatus(
  c: Pick<ConversationSummary, "state" | "checkpoint">,
  outcome: Pick<ConversationOutcome, "kind">,
): ConversationStatus | null {
  if (outcome.kind === "waiting") return { kind: "waiting", label: "等你" };
  if (c.state === "running") return { kind: "running", label: "进行中" };
  if (c.checkpoint === "interrupted") return { kind: "waiting", label: "没做完" };
  if (outcome.kind === "error") return { kind: "error", label: "出错" };
  return null;
}

export function conversationMenuTier(status: ConversationStatus | null): 0 | 1 | 2 {
  if (status?.kind === "waiting") return 0;
  if (status?.kind === "running") return 1;
  return 2;
}

// WHY: 菜单关闭时顶栏只需找出优先级最高的待处理/进行中他处会话，不依赖 pastTasks 与完整排序即可保持与展开态一致的排序优先级。
export function switcherWaitingTier(c: Pick<ConversationSummary, "state" | "checkpoint" | "waiting">): 0 | 1 | 2 {
  if (c.checkpoint === "unavailable") return c.state === "running" ? 1 : 2;
  if (c.checkpoint === "interrupted") return c.state === "running" ? 1 : 0;
  if (c.state === "running") return c.waiting ? 0 : 1;
  if (c.state === "user") return 0;
  return 2;
}

// WHY: 顶栏只提示“不处理就一直停着”的会话；进行中和没做完的不催人，打开列表就能看到。
export function blocksOnYou(c: Pick<ConversationSummary, "state" | "checkpoint" | "waiting">): boolean {
  return c.checkpoint !== "interrupted" && switcherWaitingTier(c) === 0;
}

// WHY: the group heading already says 昨天 or 更早, so the row adds the part it does not say.
export function conversationMenuTime(at: number, now: number): string {
  const days = conversationDaysAgo(at, now);
  if (days === 0) return conversationRelativeTime(at, now);
  const d = new Date(at);
  if (days === 1) return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  return `${d.getMonth() + 1}月${d.getDate()}日`;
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
}

export interface ConversationMenuController {
  render: (input: ConversationMenuRenderInput) => void;
  close: (restoreFocus?: boolean) => void;
  reset: () => void;
  renameCurrent: () => void;
  deleteCurrent: () => void;
}

interface ConversationMenuMountOptions {
  switcher: HTMLButtonElement;
  menu: HTMLElement;
  shade: HTMLButtonElement;
  onBeforeOpen: () => void;
  onSelect: (id: string) => void;
  onRename: (id: string, title: string) => boolean;
  onDelete: (id: string) => boolean;
}

function buildRow(params: {
  summary: ConversationSummary;
  status: ConversationStatus | null;
  selected: boolean;
  line: string;
  matchedLine: boolean;
  time: string;
  flash: boolean;
  index: number;
  onSelect: (id: string) => void;
  onHover: (index: number) => void;
  onStartRename: () => void;
  onStartDelete: () => void;
  pencil: Node;
  trash: Node;
  asMenu: boolean;
}): HTMLElement {
  const { summary, status, selected, line, matchedLine, time, flash, index, onSelect, onHover, onStartRename, onStartDelete, pencil, trash } = params;
  const item = document.createElement("div");
  item.className = "conversation-menu-item";
  if (flash) item.classList.add("conversation-row-flash");
  item.title = [summary.title || "新会话", line, summary.site].filter(Boolean).join("\n");

  const button = document.createElement("button");
  button.type = "button";
  button.id = `conv-opt-${index}`;
  button.className = "conversation-menu-row";
  if (params.asMenu) {
    button.setAttribute("role", "menuitemradio");
    button.setAttribute("aria-checked", String(selected));
  } else if (selected) {
    button.setAttribute("aria-current", "true");
  }
  button.setAttribute("aria-keyshortcuts", "F2 Delete");
  button.dataset.conversationId = summary.id;

  const title = document.createElement("span");
  title.className = "conversation-menu-title";
  title.textContent = summary.title || "新会话";
  button.append(title);

  if (!summary.title || summary.isUntitled) {
    title.classList.add("is-untitled");
    if (summary.site) title.append(` · ${summary.site.replace(/^www\./, "")}`);
  }

  // WHY: 铅笔、垃圾桶不能塞进整行的按钮里，所以整行外套一层放它们；键盘用户走 F2 和 Delete，这里不进 Tab 顺序
  const action = (name: string, kind: "rename" | "delete", svg: Node, onStart: () => void) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `conversation-menu-action conversation-menu-${kind}`;
    button.tabIndex = -1;
    button.title = name;
    if (params.asMenu) button.setAttribute("role", "menuitem");
    button.setAttribute("aria-label", `${name} · ${summary.title || "新会话"}`);
    button.append(svg.cloneNode(true));
    button.addEventListener("click", (e) => { e.stopPropagation(); onStart(); });
    return button;
  };
  const rename = action("重命名会话", "rename", pencil, onStartRename);
  const remove = action("删除会话", "delete", trash, onStartDelete);

  const side = document.createElement("span");
  side.className = "conversation-menu-side";
  side.textContent = status?.label ?? time;
  if (status) side.dataset.status = status.kind;

  button.append(side);
  item.append(button, rename, remove);

  if (matchedLine) {
    const found = document.createElement("span");
    found.className = "conversation-menu-line";
    found.textContent = line;
    item.append(found);
  }

  item.addEventListener("pointermove", () => onHover(index));
  item.addEventListener("click", () => onSelect(summary.id));
  return item;
}

export function mountConversationMenu(opts: ConversationMenuMountOptions): ConversationMenuController {
  const { switcher, menu, shade, onBeforeOpen, onSelect, onRename, onDelete } = opts;

  let filterText = "";
  let rowsSig = "";
  let switcherSig = "";
  let suppressNextFlash = false;
  let activeIndex = -1;
  let lastInput: ConversationMenuRenderInput | null = null;
  let editing: { id: string; inSwitcher: boolean; original: string; input: HTMLInputElement } | null = null;
  const invalidateList = () => { rowsSig = ""; };
  // WHY: 每行一个铅笔，图标只建一次，其余克隆，列表重绘时省掉重复建 SVG
  const pencilIcon = icon(Pencil);
  const trashIcon = icon(Trash2);
  let deleteFailed = false;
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
  listEl.id = "conversation-menu-list";
  filterEl.setAttribute("aria-controls", listEl.id);
  listEl.setAttribute("aria-label", "会话列表");

  menu.replaceChildren(searchBar, listEl);

  // WHY: 切换会话或离线失焦后还能取回原输入。只在当前侧栏保留，不在重连时自动覆盖另一窗口的新名称。
  const unsaved = new Map<string, string>();
  const notice = document.createElement("div");
  notice.className = "conversation-rename-notice";
  notice.setAttribute("role", "status");
  const updateNotice = () => {
    notice.hidden = !deleteFailed && unsaved.size === 0;
    if (notice.hidden) return;
    const anchor = menu.hidden ? switcher.closest("header") ?? switcher : searchBar;
    if (anchor.nextElementSibling !== notice) anchor.after(notice);
    const text = deleteFailed ? "没删成。连接恢复后再试一次。" : editing && unsaved.has(editing.id)
      ? "名称未保存。连接恢复后按回车重试，或按 Esc 取消。"
      : "有会话名称未保存。再次点该会话的铅笔，按回车重试。";
    if (notice.textContent !== text) notice.textContent = text;
  };

  const getRows = () => Array.from(listEl.querySelectorAll<HTMLButtonElement>("button.conversation-menu-row"));
  // WHY: 按住另一行时先失焦会触发重绘，松开鼠标后 click 就找不到原来的行了。让选中或改名动作自己收尾。
  listEl.addEventListener("mousedown", (event) => {
    if (editing && event.button === 0 && event.target instanceof Element &&
        event.target.closest(".conversation-menu-item")?.querySelector(".conversation-menu-row")) {
      event.preventDefault();
    }
  });

  const makeRenameInput = () => {
    const input = document.createElement("input");
    input.type = "text";
    input.className = "conversation-rename-input";
    input.maxLength = CONVERSATION_TITLE_MAX;
    input.spellcheck = false;
    input.setAttribute("aria-label", "会话名称");
    input.autocomplete = "off";
    input.addEventListener("blur", () => {
      if (editing?.input === input) finishRename(true, false);
    });
    input.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === "Enter") { e.preventDefault(); finishRename(true, true); }
      else if (e.key === "Escape") { e.preventDefault(); finishRename(false, true); }
    });
    return input;
  };

  const titleInput = makeRenameInput();
  titleInput.hidden = true;
  switcher.after(titleInput);

  const beginRename = (id: string, inSwitcher: boolean) => {
    if (editing) finishRename(true, false);
    const original = lastInput?.conversations.find(c => c.id === id)?.title ?? "";
    const input = inSwitcher ? titleInput : makeRenameInput();
    input.value = unsaved.get(id) ?? original;
    editing = { id, inSwitcher, original, input };
    invalidateList();
    rerender();
    input.select();
  };

  const renameCurrent = () => {
    const current = lastInput?.conversations.find((c) => c.id === lastInput?.selectedId);
    if (!current) return;
    if (!menu.hidden) close(false);
    beginRename(current.id, true);
  };

  // WHY: 删除找不回来，先问一句。对话框是模态的，列表开着也不挡。
  const requestDelete = async (id: string) => {
    if (document.querySelector(".confirm-dialog")) return;
    const title = lastInput?.conversations.find(c => c.id === id)?.title || "新会话";
    if (!await confirmAction({ title: `删除「${title}」？`, confirmLabel: "删除", initialFocus: "confirm" })) return;
    deleteFailed = !onDelete(id);
    updateNotice();
  };

  const deleteCurrent = () => {
    const current = lastInput?.conversations.find(c => c.id === lastInput?.selectedId);
    if (current) void requestDelete(current.id);
  };

  const finishRename = (keep: boolean, refocus: boolean) => {
    if (!editing) return;
    const { id, original, input } = editing;
    const title = input.value.trim();
    const current = lastInput?.conversations.find((c) => c.id === id)?.title;

    // WHY: 另一窗口可能已经改了名。没有编辑过的输入框失焦时不能写回旧标题。
    const changed = current !== undefined && title && title !== original.trim() && title !== current;
    if (!keep || !changed) {
      unsaved.delete(id);
    } else if (refocus || unsaved.get(id) !== title) {
      if (onRename(id, title)) unsaved.delete(id);
      else unsaved.set(id, title);
    }
    if (refocus && keep && unsaved.has(id)) {
      updateNotice();
      return;
    }
    editing = null;
    invalidateList();
    updateNotice();
    if (!refocus) {
      setTimeout(() => { if (!editing) rerender(); }, 0);
      return;
    }

    // WHY: 回车后立刻还原焦点，紧接着按 Esc 应先清空搜索，不能直接关掉列表。
    rerender();
    if (menu.hidden) {
      switcher.focus();
    } else {
      activeIndex = getRows().findIndex(row => row.dataset.conversationId === id);
      syncActiveRow(true);
      filterEl.focus({ preventScroll: true });
    }
  };

  const renameRow = (input: HTMLInputElement) => {
    const item = document.createElement("div");
    item.className = "conversation-menu-item";
    item.append(input);
    return item;
  };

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
    if (editing) finishRename(true, false);
    menu.hidden = true;
    updateNotice();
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

  const clearFilter = () => {
    filterText = "";
    activeIndex = -1;
    rerender();
    filterEl.focus();
  };

  const updateSwitcher = (input: ConversationMenuRenderInput) => {
    if (editing?.inSwitcher) {
      switcherSig = "";
      switcher.hidden = true;
      titleInput.hidden = false;
      return;
    }

    let current: ConversationSummary | undefined;
    let blockedCount = 0;
    let blockedFirst: ConversationSummary | undefined;

    for (const c of input.conversations) {
      if (c.id === input.selectedId) current = c;
      if (input.isElsewhere(c) && blocksOnYou(c)) {
        blockedCount += 1;
        if (!blockedFirst || c.updatedAt > blockedFirst.updatedAt) blockedFirst = c;
      }
    }

    const rawTitle = current?.title ?? "";
    const blockedTitle = blockedFirst?.title ?? "";
    const nextSig = `${rawTitle}\u0001${blockedCount}\u0001${blockedTitle}`;
    switcher.hidden = false;
    titleInput.hidden = true;
    if (nextSig === switcherSig) return;
    switcherSig = nextSig;

    const titleEl = document.createElement("span");
    titleEl.className = "conversation-title";
    titleEl.textContent = rawTitle || "新会话";
    const chevron = document.createElement("span");
    chevron.className = "conversation-chevron";
    chevron.setAttribute("aria-hidden", "true");
    chevron.append(icon(ChevronDown));

    const parts: HTMLElement[] = [titleEl];
    if (blockedCount > 0) {
      const dot = document.createElement("span");
      dot.className = "conversation-dot";
      dot.setAttribute("aria-hidden", "true");
      parts.push(dot);
      switcher.dataset.other = String(blockedCount);
      switcher.title = otherWaitingCopy(blockedCount, blockedTitle);
      switcher.setAttribute("aria-label", `${titleEl.textContent}。${switcher.title}`);
    } else {
      switcher.removeAttribute("data-other");
      switcher.removeAttribute("aria-label");
      switcher.title = rawTitle || "切换会话";
    }
    parts.push(chevron);
    switcher.replaceChildren(...parts);
  };

  const render = (input: ConversationMenuRenderInput) => {
    lastInput = input;
    if (editing && !input.conversations.some(c => c.id === editing?.id)) {
      editing = null;
      invalidateList();
    }
    if (unsaved.size > 0) {
      for (const [id, title] of unsaved) {
        const saved = input.conversations.find(c => c.id === id);
        if (!saved || saved.title === title) unsaved.delete(id);
      }
    }
    updateNotice();
    updateSwitcher(input);

    // WHY: 菜单收起时列表不可见，只更新顶栏按钮并把列表重建推迟到展开时执行，避免后台 conversation_updated 反复全量排序与构建数百行 DOM。
    if (menu.hidden) {
      invalidateList();
      return;
    }

    // WHY: 输入法选词时复用原输入框，后台进度或另一窗口的更新不应打断输入。
    if (editing && !editing.inSwitcher && listEl.contains(editing.input)) return;

    const now = Date.now();
    const entries = input.conversations.map((summary) => {
      const outcome = conversationOutcome(summary, {
        completed: input.completedIds.has(summary.id),
        task: input.latestTaskFor(summary.id),
      });
      const status = conversationStatus(summary, outcome);
      return { summary, outcome, status, tier: conversationMenuTier(status) };
    });

    entries.sort((a, b) => (a.tier !== b.tier ? a.tier - b.tier : b.summary.updatedAt - a.summary.updatedAt));

    const query = filterText.trim().toLowerCase();
    const shown = entries.filter(({ summary, outcome }) => {
      if (!query) return true;
      return (summary.title || "新会话").toLowerCase().includes(query)
        || outcome.line.toLowerCase().includes(query)
        || (summary.site ?? "").toLowerCase().includes(query);
    });

    if (filterEl.value !== filterText) filterEl.value = filterText;
    syncClearButton();

    const asMenu = shown.length > 0 && (!editing || editing.inSwitcher);
    listEl.setAttribute("role", asMenu ? "menu" : "group");

    const allowFlash = !suppressNextFlash;
    suppressNextFlash = false;
    const sig: string[] = [query];
    const planned: Array<
      | { kind: "group"; group: string }
      | { kind: "editing"; input: HTMLInputElement }
      | { kind: "row"; summary: ConversationSummary; status: ConversationStatus | null; selected: boolean; line: string; matchedLine: boolean; time: string; flash: boolean; index: number }
    > = [];
    let lastGroup = "";

    shown.forEach(({ summary, outcome, status, tier }, index) => {
      const group = tier < 2 ? "" : conversationDayGroup(summary.updatedAt, now);
      if (group !== lastGroup) {
        lastGroup = group;
        planned.push({ kind: "group", group });
        sig.push(group);
      }

      if (summary.id === editing?.id && !editing.inSwitcher) {
        planned.push({ kind: "editing", input: editing.input });
        sig.push("editing:" + summary.id);
        return;
      }

      const selected = summary.id === input.selectedId;
      const matchedLine = !!query && !(summary.title || "新会话").toLowerCase().includes(query) && outcome.line.toLowerCase().includes(query);
      const time = conversationMenuTime(summary.updatedAt, now);
      const prev = outcomeWas.get(summary.id);
      const flash = allowFlash && !!prev && prev !== outcome.kind;
      outcomeWas.set(summary.id, outcome.kind);

      planned.push({ kind: "row", summary, status, selected, line: outcome.line, matchedLine, time, flash, index });
      sig.push([summary.id, summary.title, summary.site ?? "", outcome.kind, outcome.line, status?.label ?? "", matchedLine, time, selected, flash].join("\u0001"));
    });

    if (shown.length === 0) sig.push(`empty:${query ? 1 : 0}`);

    const signature = sig.join("\u0002");
    if (signature === rowsSig) return;
    rowsSig = signature;

    const nodes: HTMLElement[] = [];
    for (const item of planned) {
      if (item.kind === "group") {
        const head = document.createElement("div");
        head.className = "conversation-menu-group";
        head.textContent = item.group;
        nodes.push(head);
      } else if (item.kind === "editing") {
        nodes.push(renameRow(item.input));
      } else {
        nodes.push(buildRow({
          summary: item.summary,
          status: item.status,
          selected: item.selected,
          line: item.line,
          matchedLine: item.matchedLine,
          time: item.time,
          flash: item.flash,
          index: item.index,
          onSelect: (id) => {
            close(false);
            onSelect(id);
          },
          onStartRename: () => beginRename(item.summary.id, false),
          onStartDelete: () => void requestDelete(item.summary.id),
          pencil: pencilIcon,
          trash: trashIcon,
          asMenu,
          onHover: (hoveredIndex) => {
            if (activeIndex === hoveredIndex) return;
            activeIndex = hoveredIndex;
            syncActiveRow(false);
          },
        }));
      }
    }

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
        resetBtn.onclick = clearFilter;
        empty.append(resetBtn);
      }
      nodes.push(empty);
    }

    listEl.replaceChildren(...nodes);
    activeIndex = query && shown.length > 0 ? 0 : -1;
    syncActiveRow(false);
  };

  filterEl.addEventListener("input", () => {
    filterText = filterEl.value;
    rerender();
  });

  clearBtn.addEventListener("click", clearFilter);

  const handleMenuKeydown = (e: KeyboardEvent) => {
    if (menu.hidden || editing || e.isComposing || e.keyCode === 229) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const rows = getRows();
      if (!rows.length) return;
      e.preventDefault();
      activeIndex = moveConversationIndex(activeIndex, e.key === "ArrowDown" ? 1 : -1, rows.length);
      syncActiveRow(true);
      if (document.activeElement !== filterEl) rows[activeIndex]?.focus({ preventScroll: true });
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
        clearFilter();
      } else {
        close(true);
      }
    }
    if (e.key === "F2") {
      const rows = getRows();
      const target = rows.find(row => row === document.activeElement) ?? rows[activeIndex];
      const id = target?.dataset.conversationId;
      if (!id) return;
      e.preventDefault();
      beginRename(id, false);
    }
    // WHY: Delete 在搜索框里是删字符，只有焦点在某一整行上时才当成删会话
    if (e.key === "Delete") {
      const target = getRows().find(row => row === document.activeElement);
      const id = target?.dataset.conversationId;
      if (!id) return;
      e.preventDefault();
      void requestDelete(id);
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
    deleteFailed = false;
    activeIndex = -1;
    suppressNextFlash = true;
    invalidateList();
    onBeforeOpen();
    rerender();
    listEl.scrollTop = 0;
    filterEl.focus({ preventScroll: true });
  });

  shade.addEventListener("click", () => close(false));

  document.addEventListener("click", (e) => {
    if (menu.hidden) return;
    const path = e.composedPath();
    // WHY: 删除确认框挂在整个页面上，点它的按钮不能算“点到了列表外面”
    const dialog = document.querySelector(".confirm-dialog");
    if (dialog && path.includes(dialog)) return;
    if (!path.includes(menu) && !path.includes(switcher)) close(false);
  });

  document.addEventListener("keydown", (e) => {
    // WHY: 确认框开着时 Esc 是关确认框。这里若先响应并阻止默认行为，确认框就关不掉了
    if (document.querySelector("dialog.confirm-dialog")) return;
    if (e.key === "Escape" && !e.isComposing && e.keyCode !== 229 && !menu.hidden) {
      e.preventDefault();
      close(true);
    }
  });

  return {
    render,
    close,
    reset: () => {
      outcomeWas.clear();
      unsaved.clear();
      updateNotice();
      switcherSig = "";
      suppressNextFlash = false;
      invalidateList();
      activeIndex = -1;
      editing = null;
    },
    renameCurrent,
    deleteCurrent,
  };
}
