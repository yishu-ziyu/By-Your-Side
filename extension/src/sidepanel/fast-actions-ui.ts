import { isPluginOn, PLUGINS_KEY } from "../../../shared/plugins.js";
import { changeStored } from "../shared/own-plugins.js";
import { LOCAL_FAST_ACTIONS_KEY, rankFastActionsForSite, recordFastActionUse, type FastActionPayload, type FastActionRunResult, type LocalFastAction } from "../../../shared/fast-actions.js";

function hostOfUrl(rawUrl: string | null): string | null {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.host.replace(/^www\./, "");
  } catch {
    return null;
  }
}

const listed = (stored: unknown): LocalFastAction[] => Array.isArray(stored) ? (stored as LocalFastAction[]) : [];

export async function loadLocalFastActions(): Promise<LocalFastAction[]> {
  return listed((await chrome.storage.local.get(LOCAL_FAST_ACTIONS_KEY))[LOCAL_FAST_ACTIONS_KEY]);
}

export async function saveLocalFastAction(draft: { site: string; name: string; payload: FastActionPayload }): Promise<LocalFastAction> {
  const now = Date.now();
  const saved: LocalFastAction = {
    id: `fa_${now}_${Math.random().toString(36).slice(2, 7)}`,
    site: draft.site,
    name: draft.name,
    payload: draft.payload,
    runCount: 1,
    lastUsedAt: now,
  };
  await changeStored(LOCAL_FAST_ACTIONS_KEY, (stored) => {
    const existing = listed(stored);
    const others = existing.filter((item) => item.site === draft.site);
    const same = others.find((item) => JSON.stringify(item.payload) === JSON.stringify(draft.payload));
    if (same) saved.name = same.name;
    for (let n = 2; !same && others.some((item) => item.name === saved.name); n++) saved.name = `${draft.name} ${n}`;

    return [saved, ...existing.filter((item) => item !== same)].slice(0, 60);
  });
  return saved;
}

export async function recordLocalFastActionRun(actionId: string): Promise<void> {
  await changeStored(LOCAL_FAST_ACTIONS_KEY, (stored) => recordFastActionUse(listed(stored), actionId, Date.now()));
}

export async function fastActionsForUrl(url: string | null, limit = 2): Promise<LocalFastAction[]> {
  const site = hostOfUrl(url);
  if (!site) return [];
  const [all, stored] = await Promise.all([loadLocalFastActions(), chrome.storage.local.get(PLUGINS_KEY)]);
  return rankFastActionsForSite(all.filter(action => isPluginOn(stored[PLUGINS_KEY], `fast:${action.id}`)), site, limit);
}

async function resolveTargetHttpTabId(preferredUrl?: string | null): Promise<number | null> {
  const tabs = await chrome.tabs.query({ currentWindow: true });
  if (hostOfUrl(preferredUrl ?? null)) {
    const same = tabs.filter((tab) => typeof tab.id === "number" && tab.url === preferredUrl);
    const exact = same.find((tab) => tab.active) ?? same[0];
    if (exact?.id !== undefined) return exact.id;
  }
  const activeHttp = tabs.find((tab) => tab.active && typeof tab.id === "number" && typeof tab.url === "string" && /^https?:\/\//i.test(tab.url));
  if (activeHttp?.id !== undefined) return activeHttp.id;
  const recentHttp = tabs.find((tab) => typeof tab.id === "number" && typeof tab.url === "string" && /^https?:\/\//i.test(tab.url));
  return recentHttp?.id ?? null;
}

export async function runFastActionNow(action: LocalFastAction, preferredUrl?: string | null): Promise<FastActionRunResult> {
  const started = performance.now();
  const tabId = await resolveTargetHttpTabId(preferredUrl);
  if (tabId == null) {
    return { ok: false, summary: "没有找到可执行的网页标签页" };
  }

  const { payload } = action;
  // WHY: a page still loading, or opened before the extension was updated, has no script of ours to answer.
  const reply: unknown = await chrome.tabs.sendMessage(tabId, payload.kind === "page_transform"
    ? { type: "bys_page_transform_apply", actions: payload.actions }
    : { type: "bys_selector_extract", fields: payload.fields }).catch(() => undefined);
  if (!reply) return { ok: false, summary: "没连上这个网页，这次没有执行。刷新网页后再点一次。" };
  await recordLocalFastActionRun(action.id).catch(() => {});

  if (payload.kind === "page_transform") {
    const res = reply as { affected?: number };
    const affected = res.affected ?? 0;
    return {
      tabId,
      ok: affected > 0,
      restorable: affected > 0,
      summary: affected > 0 ? `已秒跑「${action.name}」（${Math.round(performance.now() - started)}ms）` : "当前页面未匹配到目标区域",
    };
  }

  const filled = Object.values((reply as { data?: Record<string, string> }).data ?? {}).filter(Boolean).length;
  return {
    tabId,
    ok: filled > 0,
    summary: `已抓取 ${filled}/${payload.fields.length} 项（${Math.round(performance.now() - started)}ms）`,
  };
}

interface PageDraft { tabId?: number; url: string; name: string; payload: FastActionPayload }

export interface FastActionBannerHandle {
  offerSave: (draft: PageDraft) => void;
  showRunResult: (result: FastActionRunResult, preferredUrl?: string | null) => void;
  clear: () => void;
}

export function mountFastActionBanner(opts: {
  composerEl: HTMLElement;
  onChanged: () => void;
}): FastActionBannerHandle {
  const bar = document.createElement("div");
  bar.id = "fast-action-bar";
  bar.className = "bys-fast-bar";
  bar.hidden = true;
  opts.composerEl.parentElement!.insertBefore(bar, opts.composerEl);

  const clear = (): void => {
    bar.hidden = true;
    bar.replaceChildren();
  };

  const restoreButton = (text: HTMLElement, page: string | number | null | undefined, forget: boolean): HTMLButtonElement => {
    const restoreBtn = document.createElement("button");
    restoreBtn.type = "button";
    restoreBtn.className = "bys-tray-btn";
    restoreBtn.textContent = "恢复原页";
    restoreBtn.addEventListener("click", async () => {
      const tabId = typeof page === "number" ? page : await resolveTargetHttpTabId(page);
      const reply: unknown = tabId == null ? undefined : await chrome.tabs.sendMessage(tabId, { type: "bys_page_transform_restore" }).catch(() => undefined);
      text.textContent = (reply as { restored?: number } | undefined)?.restored ? "已恢复原页" : "没有恢复成。刷新改过的那个网页，就会回到原样。";
      restoreBtn.remove();
      if (forget) void chrome.storage.local.remove("bys_last_page_transform").catch(() => {});
    });
    return restoreBtn;
  };

  const offerSave = (draft: PageDraft): void => {
    const site = hostOfUrl(draft.url);
    if (!site) return;

    const text = document.createElement("span");
    text.className = "bys-fast-text";
    text.textContent = "这页已在本地改动";

    const saveBtn = document.createElement("button");
    saveBtn.type = "button";
    saveBtn.className = "bys-tray-btn primary";
    saveBtn.textContent = "存成这页快捷动作";
    saveBtn.addEventListener("click", async () => {
      const saved = await saveLocalFastAction({ site, name: draft.name, payload: draft.payload });
      text.textContent = `已保存「${saved.name}」，下次同站可直接秒开`;
      saveBtn.remove();
      opts.onChanged();
    });

    const dismissBtn = document.createElement("button");
    dismissBtn.type = "button";
    dismissBtn.className = "bys-tray-btn";
    dismissBtn.textContent = "忽略";
    dismissBtn.addEventListener("click", clear);

    bar.replaceChildren(text, saveBtn, restoreButton(text, draft.tabId ?? draft.url, true), dismissBtn);
    bar.hidden = false;
  };

  const showRunResult = (result: FastActionRunResult, preferredUrl?: string | null): void => {
    const text = document.createElement("span");
    text.className = "bys-fast-text";
    text.textContent = result.summary;

    const dismissBtn = document.createElement("button");
    dismissBtn.type = "button";
    dismissBtn.className = "bys-tray-btn";
    dismissBtn.textContent = "关闭";
    dismissBtn.addEventListener("click", clear);

    bar.replaceChildren(text, ...(result.ok && result.restorable ? [restoreButton(text, result.tabId ?? preferredUrl, false)] : []), dismissBtn);
    bar.hidden = false;
  };

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !("bys_last_page_transform" in changes)) return;
    const val = changes.bys_last_page_transform?.newValue as Partial<PageDraft> | undefined;
    const draft = val?.url && val.name && val.payload ? { tabId: val.tabId, url: val.url, name: val.name, payload: val.payload } : null;
    if (!draft) { clear(); return; }
    void chrome.tabs.query({ currentWindow: true }).then((tabs) => {
      if (tabs.some((tab) => tab.url === draft.url)) offerSave(draft);
    }).catch(() => {});
  });

  return { offerSave, showRunResult, clear };
}
