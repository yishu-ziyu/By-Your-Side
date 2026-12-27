import { NUDGE_PANEL_KEY, NUDGE_RESULTS_KEY, nudgeReceipts, isStoredNudgeOffer, isHttpUrl, type NudgePreparationResult, type PreparedNudgeTab, type StoredNudgeOffer } from '../shared/nudge.js';
import { getTabResource } from './state.js';
import { readNudgeLinks } from './nudge-links.js';

type NudgeReceipt = ReturnType<typeof nudgeReceipts>[number];
type TabUpdateChange = { url?: string; status?: string; pinned?: boolean };
type TabUpdateSnapshot = { active?: boolean; pinned?: boolean };

const MAX_RECEIPTS = 30;
const pageKey = (url: string) => url.split('#')[0]!;
const isProtectedReceipt = (offer: NudgeReceipt) => offer.result.state === 'opening' || offer.result.opened.some(tab => tab.canUndo);

function pruneReceipts(receipts: NudgeReceipt[]): { next: NudgeReceipt[]; pruned: boolean } {
  let excess = receipts.length - MAX_RECEIPTS;
  if (excess <= 0) return { next: receipts, pruned: false };
  const next: NudgeReceipt[] = [];
  let pruned = false;
  for (const offer of receipts) {
    if (excess > 0 && !isProtectedReceipt(offer)) {
      excess -= 1;
      pruned = true;
      continue;
    }
    next.push(offer);
  }
  return { next, pruned };
}

function applyTabUpdate(item: PreparedNudgeTab, change: TabUpdateChange, tab: TabUpdateSnapshot): boolean {
  let dirty = false;
  if (item.canUndo && (tab.active || tab.pinned || (item.loaded && (change.url !== undefined || change.status === 'loading')))) {
    item.canUndo = false;
    dirty = true;
  }
  if (!item.loaded && change.url) {
    if (isHttpUrl(change.url)) {
      if (item.actualUrl !== change.url) { item.actualUrl = change.url; dirty = true; }
    } else if (item.canUndo) {
      item.canUndo = false;
      dirty = true;
    }
  }
  if (change.status === 'complete' && !item.loaded) {
    item.loaded = true;
    dirty = true;
  }
  return dirty;
}

export async function storedNudgeOffer(): Promise<StoredNudgeOffer | null> {
  const value: unknown = (await chrome.storage.session.get(NUDGE_PANEL_KEY))[NUDGE_PANEL_KEY];
  return isStoredNudgeOffer(value) ? value : null;
}

export function installNudgePreparation() {
  let queue: Promise<unknown> = Promise.resolve();
  let readySettled = false;
  let openingCount = 0;
  let undoingCount = 0;
  const touched = new Set<number>();
  const pendingTabIds = new Set<number>();
  const closedDuringOpen = new Set<number>();
  const unclosedTabIds = new Set<number>();
  const undoableTabIds = new Set<number>();
  const loadingTabIds = new Set<number>();
  const loadedUndoableTabIds = new Set<number>();
  const eagerLoadedTabIds = new Set<number>();

  const read = async () => nudgeReceipts((await chrome.storage.session.get(NUDGE_RESULTS_KEY))[NUDGE_RESULTS_KEY]);
  const receipt = async (id: string) => (await read()).find(offer => offer.card.id === id) ?? null;
  const serial = <T>(action: () => Promise<T>): Promise<T> => {
    const next = queue.then(action);
    queue = next.catch(() => {});
    return next;
  };
  const pruneTouched = () => {
    for (const tabId of touched) {
      if (!unclosedTabIds.has(tabId) && !pendingTabIds.has(tabId)) touched.delete(tabId);
    }
  };
  const syncTracked = (receipts: readonly NudgeReceipt[]) => {
    unclosedTabIds.clear();
    undoableTabIds.clear();
    loadingTabIds.clear();
    loadedUndoableTabIds.clear();
    for (const offer of receipts) {
      for (const tab of offer.result.opened) {
        if (tab.closed) continue;
        unclosedTabIds.add(tab.tabId);
        if (tab.canUndo) undoableTabIds.add(tab.tabId);
        if (!tab.loaded) loadingTabIds.add(tab.tabId);
        else if (tab.canUndo) loadedUndoableTabIds.add(tab.tabId);
      }
    }
    for (const tabId of eagerLoadedTabIds) {
      if (!loadingTabIds.has(tabId) || !undoableTabIds.has(tabId)) eagerLoadedTabIds.delete(tabId);
    }
    if (readySettled && openingCount === 0 && undoingCount === 0) pruneTouched();
  };
  const update = (id: string | null, change: (result: NudgePreparationResult, offer: StoredNudgeOffer) => boolean) => {
    return serial(async () => {
      const receipts = await read();
      let changed = false;
      for (const offer of receipts) {
        if (id !== null && offer.card.id !== id) continue;
        if (change(offer.result, offer)) changed = true;
      }
      const { next, pruned } = pruneReceipts(receipts);
      if (changed || pruned) await chrome.storage.session.set({ [NUDGE_RESULTS_KEY]: next });
      readySettled = true;
      syncTracked(next);
    });
  };
  // WHY: MV3 service worker restarts clear in-memory tab indexes; keep the event gate open until ready restores receipts so early events serialize behind recovery.
  const ready = update(null, result => {
    if (result.state !== 'opening') return false;
    result.state = 'stopped';
    result.message = '准备中断了，已经打开的入口仍保留。';
    result.completedAt = Date.now();
    return true;
  });

  const protect = (tabId: number) => {
    const tracked = !readySettled || undoableTabIds.has(tabId) || pendingTabIds.has(tabId);
    // WHY: Chrome can fire activation, move, or detach before chrome.tabs.create resolves; track touched while any open() is in flight and prune unrelated IDs after.
    if (tracked || unclosedTabIds.has(tabId) || openingCount > 0) touched.add(tabId);
    if (!tracked) return;
    if (readySettled && !pendingTabIds.has(tabId)) {
      undoableTabIds.delete(tabId);
      loadedUndoableTabIds.delete(tabId);
      eagerLoadedTabIds.delete(tabId);
    }
    void update(null, result => {
      const item = result.opened.find(tab => tab.tabId === tabId);
      if (!item || !item.canUndo) return false;
      item.canUndo = false;
      return true;
    }).catch(() => { readySettled = false; });
  };
  chrome.tabs.onActivated.addListener(info => protect(info.tabId));
  chrome.tabs.onMoved.addListener(tabId => protect(tabId));
  chrome.tabs.onDetached.addListener(tabId => protect(tabId));
  chrome.tabs.onRemoved.addListener(tabId => {
    touched.delete(tabId);
    if (openingCount > 0) closedDuringOpen.add(tabId);
    if (readySettled && !unclosedTabIds.has(tabId) && !pendingTabIds.has(tabId)) return;
    if (readySettled && !pendingTabIds.has(tabId)) {
      unclosedTabIds.delete(tabId);
      undoableTabIds.delete(tabId);
      loadingTabIds.delete(tabId);
      loadedUndoableTabIds.delete(tabId);
      eagerLoadedTabIds.delete(tabId);
    }
    void update(null, result => {
      const item = result.opened.find(tab => tab.tabId === tabId);
      if (!item || (item.closed && !item.canUndo)) return false;
      item.canUndo = false;
      item.closed = true;
      return true;
    }).catch(() => { readySettled = false; });
  });
  chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
    if (!change.url && !change.status && change.pinned === undefined) return;
    if (readySettled && !pendingTabIds.has(tabId)) {
      const undoable = undoableTabIds.has(tabId);
      const loading = loadingTabIds.has(tabId);
      if (!undoable && !loading) return;
      const loadedUndoable = loadedUndoableTabIds.has(tabId) || (undoable && eagerLoadedTabIds.has(tabId));
      const mayMutate = (loading && (change.url !== undefined || change.status === 'complete'))
        || (undoable && (Boolean(tab.active) || Boolean(tab.pinned)))
        || (loadedUndoable && (change.url !== undefined || change.status === 'loading'));
      if (!mayMutate) return;
      const clearsUndo = Boolean(tab.active) || Boolean(tab.pinned)
        || (!loading && loadedUndoable && (change.url !== undefined || change.status === 'loading'))
        || (loading && !loadedUndoable && Boolean(change.url) && !isHttpUrl(change.url));
      if (clearsUndo) {
        // WHY: undo reads receipts outside the write queue and can still see the old canUndo until storage settles.
        touched.add(tabId);
        undoableTabIds.delete(tabId);
        loadedUndoableTabIds.delete(tabId);
        eagerLoadedTabIds.delete(tabId);
      }
      // WHY: mirror imminent complete/canUndo transitions synchronously so back-to-back events on the same tab neither drop reloads nor queue redundant storage reads before the queued write settles.
      if (change.status === 'complete') {
        loadingTabIds.delete(tabId);
        if (undoable && !clearsUndo) {
          loadedUndoableTabIds.add(tabId);
          eagerLoadedTabIds.add(tabId);
        }
      }
    }
    void update(null, result => {
      const item = result.opened.find(entry => entry.tabId === tabId);
      return item ? applyTabUpdate(item, change, tab) : false;
    }).catch(() => { readySettled = false; });
  });

  const open = async (offer: StoredNudgeOffer, guard: () => Promise<string | null>, clickedAt = Date.now()): Promise<void> => {
    await ready;
    const preparation = offer.card.preparation;
    if (!preparation) return;
    const started = await serial(async () => {
      const receipts = await read();
      if (receipts.some(item => item.card.id === offer.card.id)) return false;
      const current = await storedNudgeOffer();
      if (current?.card.id !== offer.card.id || current.result) return false;
      const result: NudgePreparationResult = { state: 'opening', opened: [], reused: [], message: '正在准备入口…', clickedAt };
      const { next } = pruneReceipts([...receipts, { ...current, result }]);
      await chrome.storage.session.set({ [NUDGE_RESULTS_KEY]: next });
      syncTracked(next);
      return true;
    });
    if (!started) return;
    let stopped = '';
    try {
      let index = 1;
      for (const link of preparation.links) {
        const reason = await guard();
        if (reason) { stopped = reason; break; }
        const page = await readNudgeLinks(offer.tabId);
        if (!page || pageKey(page.url) !== pageKey(offer.url) || !page.links.some(actual => actual.url === link.url)) {
          stopped = '页面里的入口变了，先前的建议已停止。'; break;
        }
        const existing = (await chrome.tabs.query({})).find(tab => pageKey(tab.pendingUrl ?? tab.url ?? '') === pageKey(link.url));
        if (existing) {
          await update(offer.card.id, result => { result.reused.push(link); return true; });
          continue;
        }
        const origin = await chrome.tabs.get(offer.tabId);
        if (!origin.active || pageKey(origin.pendingUrl ?? origin.url ?? '') !== pageKey(offer.url)) {
          stopped = '你已经换了页面，先前的建议已停止。'; break;
        }
        let createdTabId: number | undefined;
        openingCount += 1;
        try {
          const opened = await chrome.tabs.create({ url: link.url, active: false, windowId: origin.windowId, index: origin.index + index++ });
          if (opened.id === undefined) throw new Error('入口没有打开。');
          createdTabId = opened.id;
          // WHY: register the new tab ID before awaiting chrome.tabs.get so immediate activation, navigation, or close events are never dropped by the in-memory gate.
          pendingTabIds.add(createdTabId);
          const firstActionAt = Date.now();
          const tab = await chrome.tabs.get(createdTabId).catch(() => null);
          await update(offer.card.id, result => {
            result.firstActionAt ??= firstActionAt;
            const gone = !tab || closedDuringOpen.has(createdTabId!);
            result.opened.push({
              ...link,
              actualUrl: tab?.pendingUrl ?? tab?.url ?? link.url,
              tabId: createdTabId!,
              windowId: opened.windowId,
              canUndo: !gone && !!tab && !tab.active && !tab.pinned && !touched.has(createdTabId!),
              loaded: !gone && tab?.status === 'complete',
              ...(gone ? { closed: true } : {}),
            });
            return true;
          });
        } finally {
          if (createdTabId !== undefined) pendingTabIds.delete(createdTabId);
          openingCount -= 1;
          if (openingCount === 0) {
            closedDuringOpen.clear();
            if (readySettled && undoingCount === 0) pruneTouched();
          }
        }
      }
    } catch { stopped = '有入口没能打开，已打开的仍保留。'; }
    await update(offer.card.id, result => {
      result.state = stopped ? 'stopped' : 'opened';
      const count = result.opened.filter(tab => !tab.closed).length;
      result.message = stopped || (count ? '已打开 ' + count + ' 个入口' : '这些入口已经开着');
      result.completedAt = Date.now();
      return true;
    });
  };

  const undo = async (id: string): Promise<boolean> => {
    await ready;
    const offer = await receipt(id);
    if (!offer || offer.result.state === 'opening' || offer.result.state === 'undone') return false;
    undoingCount += 1;
    try {
      for (const item of offer.result.opened) {
        if (!item.canUndo || item.closed) continue;
        const resource = await getTabResource(item.tabId);
        const fresh = await receipt(id);
        const tab = await chrome.tabs.get(item.tabId).catch(() => null);
        if (fresh?.card.id !== id || !fresh.result?.opened.find(t => t.tabId === item.tabId)?.canUndo
          || !tab || resource || touched.has(item.tabId) || tab.active || tab.pinned || tab.windowId !== item.windowId
          || (tab.pendingUrl ?? tab.url) !== item.actualUrl) continue;
        const closed = await chrome.tabs.remove(item.tabId).then(() => true, () => false);
        if (closed) await update(id, result => {
          const entry = result.opened.find(t => t.tabId === item.tabId);
          if (!entry || (entry.closed && !entry.canUndo)) return false;
          entry.closed = true;
          entry.canUndo = false;
          return true;
        });
      }
      await update(id, result => {
        const closed = result.opened.filter(tab => tab.closed).length;
        const kept = result.opened.length - closed;
        result.state = 'undone';
        result.message = '已收起 ' + closed + ' 个新入口' + (kept ? '；保留了 ' + kept + ' 个已使用或变化的标签页' : '');
        result.opened.forEach(tab => { tab.canUndo = false; });
        return true;
      });
      return true;
    } finally {
      undoingCount -= 1;
      if (readySettled && openingCount === 0 && undoingCount === 0) pruneTouched();
    }
  };

  const dismiss = async (id: string) => {
    await serial(async () => {
      const receipts = await read();
      const remaining = receipts.filter(offer => offer.card.id !== id);
      if (remaining.length === receipts.length) {
        syncTracked(receipts);
        return;
      }
      await chrome.storage.session.set({ [NUDGE_RESULTS_KEY]: remaining });
      syncTracked(remaining);
    });
  };
  return { open, undo, receipt, dismiss, busy: async () => (await read()).some(offer => offer.result.state === 'opening') };
}
