import { getTabResource } from "./state.js";

const KEY = "sideagent_quieted_tabs";
const opened = new Set<number>();
const unseen = new Set<number>();

// WHY: Tab IDs belong to one browser session. Serialize restoration, activation and updates so a stale read cannot drop another tab.
let pending = Promise.resolve();
function serial(update: () => Promise<void>): Promise<void> {
  const next = pending.then(update);
  pending = next.catch(() => {});
  return next;
}

async function quieted(): Promise<number[]> {
  const value = (await chrome.storage.session.get(KEY))[KEY];

  return Array.isArray(value) ? value.filter((id): id is number => typeof id === "number") : [];
}

async function setQuieted(ids: number[]): Promise<void> {
  await chrome.storage.session.set({ [KEY]: ids.slice(-200) });
}

async function isAssistantTab(tabId: number): Promise<boolean> {
  return opened.has(tabId) || !!await getTabResource(tabId).catch(() => null);
}

export async function quietIfBackground(tabId: number): Promise<void> {
  return serial(async () => {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab || tab.active || tab.mutedInfo?.muted) return;
    await chrome.tabs.update(tabId, { muted: true });
    await setQuieted([...(await quieted()).filter(id => id !== tabId), tabId]);
  });
}

export async function quietOpenedTab(tabId: number): Promise<void> {
  opened.add(tabId);
  unseen.add(tabId);
  await quietIfBackground(tabId).catch(() => {});
}

// WHY: a page the assistant opened in the background counts as visited only when the user first looks at it; that look is not the user's own browsing.
export const takeFirstView = (tabId: number): boolean => unseen.delete(tabId);

async function requiet(): Promise<void> {
  const ids = await quieted();

  if (!ids.length) return;
  const keep: number[] = [];
  for (const id of ids) {
    const tab = await chrome.tabs.get(id).catch(() => null);
    if (!tab || tab.mutedInfo?.reason === "user") continue;
    if (!tab.active) keep.push(id);
    if (tab.active === !!tab.mutedInfo?.muted) await chrome.tabs.update(id, { muted: !tab.active }).catch(() => {});
  }
  await setQuieted(keep);
}

export function installQuietTabs(): void {
  void serial(requiet).catch(() => {});
  chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
    if (change.audible && !tab.active) void isAssistantTab(tabId).then(mine => (mine ? quietIfBackground(tabId) : undefined)).catch(() => {});
  });
  chrome.tabs.onActivated.addListener(({ tabId }) => {
    void serial(async () => {
      const ids = await quieted();
      if (!ids.includes(tabId)) return;
      await setQuieted(ids.filter(id => id !== tabId));
      const tab = await chrome.tabs.get(tabId);
      if (tab.mutedInfo?.reason !== "user") await chrome.tabs.update(tabId, { muted: false });
    }).catch(() => {});
  });
  chrome.tabs.onRemoved.addListener(tabId => {
    opened.delete(tabId);
    unseen.delete(tabId);
    void serial(async () => {
      const ids = await quieted();
      if (ids.includes(tabId)) await setQuieted(ids.filter(id => id !== tabId));
    }).catch(() => {});
  });
}
