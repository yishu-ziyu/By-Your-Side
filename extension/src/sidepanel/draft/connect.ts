import { activeTargetTab, targetWindowId } from "../target-window.js";
import { draftPort, type Source, type Scope, type DraftMessage, type Columns, type DraftAction } from "../../shared/draft-scope.js";
import type { PageContext } from "../../../../shared/protocol.js";
import { metricName } from "./table-intent.js";
import { readDraft, bestSource } from "./language.js";
import { mountLiveDraft } from "./view.js";
import { asPicks } from "./material.js";

export function connectDraft(input: HTMLTextAreaElement, available: () => void, allowed: () => boolean) {
  let serial = 0,
    pending = false,
    link: chrome.runtime.Port | undefined;
  let page: PageContext | undefined,
    items: Source[] = [],
    selected = -1,
    version = 0;
  let scoped: Scope | null = null,
    dirty = false,
    manual = false;
  let collection: Columns | null = null;
  type Saved = { table: Columns; page: PageContext; text: string };
  const history = new Map<string, Saved>();
  let fixed: Saved | undefined;
  const list = () => (fixed ? [fixed.table] : collection ? [collection] : items);
  const source = () => list()[selected];
  const tableEntries = () => list().flatMap((t, i) => (t.kind === "table" ? [{ name: t.title || `表 ${i + 1}`, id: i }] : []));
  const relay = (extra: Partial<DraftAction> = {}) => {
    if (link && !collection && !fixed) {
      try {
        link.postMessage({ scope: scoped, source: selected, version, ...extra } satisfies DraftAction);
      } catch {}
    }
  };
  const draft = mountLiveDraft({
    input,
    show(scope, reason) {
      scoped = scope;
      const field = scope?.kind === "table" && collection ? collection.columns[scope.column]?.name : undefined;
      for (const [i, tr] of document.querySelectorAll("#collector-card .bys-tray-row").entries()) {
        for (const td of tr.querySelectorAll("td")) {
          const included = scope?.kind === "table" && field && td.dataset.field === field && i >= scope.first && i <= scope.last;
          if (included) td.setAttribute("aria-selected", "true");
          else td.removeAttribute("aria-selected");
        }
      }
      if (scope && reason !== "source" && reason !== "typing") dirty = true;
      const seek = scope?.kind === "video" ? (reason === "first" ? scope.start : reason === "last" ? scope.end : undefined) : undefined;
      relay({ reveal: reason === "table-switch", seek });
    },
    sourceIndex: () => tableEntries().findIndex((e) => e.id === selected),
    tableTitles: () => tableEntries().map((e) => e.name),
    choose(i) {
      const idx = tableEntries()[i]?.id;
      if (idx === undefined || list()[idx]?.kind !== "table") return;
      relay({ selecting: false });
      draft.stopSelection();
      selected = idx;
      manual = true;
      draft.changeTable(list()[idx] as Columns);
    },
    selectCells(selecting) {
      relay({ selecting });
    },
    reveal() {
      relay({ reveal: true });
    },
    frozen: () => !!fixed,
    pin() {
      const table = source();
      if (fixed) {
        fixed = undefined;
        manual = false;
        selected = -1;
        draft.setSource(null, true);
        setCandidate(true);
        void check();
        return;
      }
      if (table?.kind !== "table" || !page) return;
      relay({ scope: null, selecting: false });
      fixed = { table, page, text: input.value };
      manual = true;
      selected = 0;
      dirty = true;
      draft.setSource(table, true);
    },
  });
  function setCandidate(restore = false) {
    if (!allowed()) {
      selected = -1;
      draft.setSource(null, restore);
      return;
    }
    const next = manual && source() ? selected : bestSource(list(), input.value);
    if (next !== selected) dirty = false;
    selected = next;
    draft.setSource(source() ?? null, restore);
  }
  function receive(m: DraftMessage) {
    if ("sources" in m) {
      if (!page || m.url !== page.url || m.version < version) return;
      const prev = source();
      items = m.sources;
      version = m.version;
      if (!collection && !fixed) {
        const wanted = prev?.kind === "table" ? items.findIndex((s) => s.kind === "table" && s.title === prev.title) : -1;
        if (wanted !== -1) selected = wanted;
        else {
          manual = false;
          selected = -1;
        }
        setCandidate();
      }
      available();
      return;
    }
    if (collection || fixed) return;
    if ("position" in m) {
      const item = items[m.source];
      if (item?.kind === "video") item.position = m.position;
    } else if (m.version === version && m.source === selected) {
      if ("selecting" in m) draft.stopSelection();
      else if (scoped?.kind === "table") {
        manual = true;
        draft.plot(m.start, m.end, m.column);
      }
    }
  }
  function clear() {
    serial++;
    pending = false;
    link?.disconnect();
    link = undefined;
    page = undefined;
    version = 0;
    items = [];
    if (!collection && !fixed) {
      manual = false;
      selected = -1;
      dirty = false;
      draft.setSource(null);
    }
    available();
  }
  async function check() {
    if (document.documentElement.hasAttribute("data-free-exploration")) return;
    if (link || pending || collection) return;
    pending = true;
    const turn = ++serial;
    const tab = await activeTargetTab().catch(() => undefined);
    if (turn !== serial) return;
    if (!tab?.id || !/^https?:/.test(tab.url ?? "")) {
      pending = false;
      return;
    }
    // WHY: 页面主体可能先于图片和统计脚本出现。只在打开侧栏的标签里装一次监听，避免等 document_idle。
    const installed = await chrome.scripting
      ?.executeScript({ target: { tabId: tab.id }, files: ["content-draft.js"], injectImmediately: true })
      .catch(() => null);
    if (turn !== serial) return;
    pending = false;
    if (!installed) return;
    page = { tabId: tab.id, title: tab.title ?? "", url: tab.url! };
    const port = chrome.tabs.connect(tab.id, { name: draftPort, frameId: 0 });
    link = port;
    port.onMessage.addListener((m: DraftMessage) => {
      if (link === port) receive(m);
    });
    port.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      if (link === port) {
        link = undefined;
        clear();
      }
    });
  }
  function reset() {
    const detached = !!collection;
    fixed = undefined;
    collection = null;
    manual = false;
    dirty = false;
    selected = -1;
    draft.setSource(null, true);
    if (detached) void check();
  }
  input.addEventListener(
    "input",
    (event) => {
      if (!input.value.trim()) {
        reset();
        return;
      }
      if ((event as InputEvent).isComposing) return;
      if (event.isTrusted && !fixed && !collection) manual = false;
      if (!manual && !draft.active() && !draft.suppressed()) setCandidate();
      void check();
    },
    true,
  );
  input.addEventListener("compositionend", () => {
    setCandidate();
    void check();
  });
  chrome.tabs.onActivated.addListener(async (change) => {
    if (change.windowId === (await targetWindowId())) {
      clear();
      void check();
    }
  });
  chrome.tabs.onUpdated.addListener((id, change) => {
    if ((!change.url && change.status !== "complete") || (id !== page?.tabId && link)) return;
    if (id === page?.tabId || !link) {
      clear();
      void check();
    }
  });
  const openTable = () => {
    const first = tableEntries()[0];
    if (!first) return;
    selected = first.id;
    manual = true;
    draft.setSource(source()!, true);
    if (!input.value.trim()) {
      const current = source();
      input.value = current?.kind === "table" ? "看看这张表的" + metricName(current, 0) : "看看这张表";
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
    input.focus({ preventScroll: true });
    draft.open();
    relay({ reveal: true });
  };
  return {
    start: () => void check(),
    offer: () => (!collection && !fixed && tableEntries().length > 0 ? openTable : undefined),
    sync() {
      if (!input.value.trim()) reset();
      else {
        setCandidate();
        draft.refresh();
        void check();
      }
    },
    restore() {
      reset();
      setCandidate(true);
      void check();
    },
    collect(next: Columns | null, open = false) {
      if (!open && !collection) return;
      relay({ scope: null, selecting: false });
      fixed = undefined;
      collection = next;
      selected = next ? 0 : -1;
      manual = !!next;
      if (!next) {
        draft.setSource(null);
        setCandidate();
        void check();
        return;
      }
      draft.setSource(next, true);
      if (open) {
        const phrase = "对比表中" + metricName(next, 0);
        if (!input.value.includes(phrase)) input.value = input.value.trim() ? input.value.trimEnd() + "，" + phrase : phrase;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.focus({ preventScroll: true });
      }
    },
    forget() {
      history.clear();
      reset();
    },
    canRestore(id: string) {
      return history.has(id);
    },
    reopen(id: string) {
      const saved = history.get(id);
      if (!saved || input.value.trim() || !allowed()) return false;
      relay({ scope: null, selecting: false });
      fixed = saved;
      collection = null;
      manual = true;
      selected = 0;
      dirty = true;
      input.value = saved.text;
      draft.setSource(saved.table, true);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.focus({ preventScroll: true });
      return true;
    },
    material() {
      const s = source(),
        v = draft.active(),
        ref = fixed?.page ?? collection?.origins?.[0] ?? page;
      if (!s || !v || !ref || !allowed()) return null;
      if (
        v.kind === "table" &&
        !dirty &&
        s.kind === "table" &&
        s.columns.length > 1 &&
        !readDraft(input.value, s)?.marks.some((m) => m.field === "metric")
      )
        return null;
      const picks = asPicks(s, v, ref);
      if (s.kind === "table" && picks.length) {
        const saved = { table: s, page: ref, text: input.value };
        for (const { pick } of picks) history.set(pick.id, saved);
        while (history.size > 24) history.delete(history.keys().next().value!);
      }
      return picks.length ? { page: ref, picks } : null;
    },
  };
}
