import { normalizePageNoteUrl, PAGE_NOTES_STORAGE_KEY, parsePageNotesStore, removePersistedNote, upsertPersistedNote, type PersistedPageNote } from "../shared/page-notes-store.js";

// WHY: content scripts on different sites share one extension storage key but not a document lock.
let writing: Promise<void> = Promise.resolve();

export function savePageNote(url: string, change: { note: PersistedPageNote } | { remove: string }): Promise<void> {
  const key = normalizePageNoteUrl(url);
  if (!key) return Promise.reject(new Error("当前页面不能保存批注。"));
  const write = async () => {
    const data = await chrome.storage.local.get(PAGE_NOTES_STORAGE_KEY);
    const current = parsePageNotesStore(data[PAGE_NOTES_STORAGE_KEY]);
    const next = "note" in change ? upsertPersistedNote(current, key, change.note) : removePersistedNote(current, key, change.remove);
    if (current !== next) await chrome.storage.local.set({ [PAGE_NOTES_STORAGE_KEY]: next });
  };
  writing = writing.then(write, write);
  return writing;
}
