import type { BrowseEvent } from "./browse-habits.js";
import { readRequest } from "./durable-store.js";

const STEPS = "steps";

let opening: Promise<IDBDatabase> | undefined;

function open(): Promise<IDBDatabase> {
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("sideagent-browse-log", 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STEPS);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }).catch(error => { opening = undefined; throw error; });

  return opening;
}

async function steps(mode: IDBTransactionMode): Promise<IDBObjectStore> {
  return (await open()).transaction(STEPS, mode).objectStore(STEPS);
}

// WHY: every step a person takes on the web adds one small row here. In chrome.storage the whole log, hundreds of kilobytes, was written again for each click and sent to every open tab as a change.
export const browseLogStore = {
  async add(events: readonly BrowseEvent[]): Promise<void> {
    const store = await steps("readwrite");
    // WHY: two steps can fall in the same millisecond; the fraction keeps both, and the keys still sort by time.
    await Promise.all(events.map(event => readRequest(store.put(event, event.at + Math.random()))));
  },
  async all(): Promise<BrowseEvent[]> {
    return readRequest((await steps("readonly")).getAll());
  },
  async trim(oldest: number, max: number): Promise<void> {
    const store = await steps("readwrite");
    await readRequest(store.delete(IDBKeyRange.upperBound(oldest)));
    const keys = await readRequest(store.getAllKeys());

    if (keys.length > max) await readRequest(store.delete(IDBKeyRange.upperBound(keys[keys.length - max]!, true)));
  },
  async clear(): Promise<void> {
    await readRequest((await steps("readwrite")).clear());
  },
};
