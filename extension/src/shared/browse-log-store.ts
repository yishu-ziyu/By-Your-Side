import type { BrowseEvent } from "./browse-habits.js";
import { localStore, readRequest } from "./durable-store.js";

const steps = localStore("sideagent-browse-log", "steps", "relaxed");

// WHY: every step a person takes on the web adds one small row here. In chrome.storage the whole log, hundreds of kilobytes, was written again for each click and sent to every open tab as a change.
export const browseLogStore = {
  add: (events: readonly BrowseEvent[], oldest: number, max: number): Promise<void> => steps(true, async store => {
    // WHY: two steps can fall in the same millisecond, so the line is part of the key; an old log copied over twice lands on the same rows.
    await Promise.all(events.map(event => readRequest(store.put(event, [event.at, event.line]))));
    await readRequest(store.delete(IDBKeyRange.upperBound([oldest])));
    const extra = await readRequest(store.count()) - max;

    if (extra > 0) await readRequest(store.delete(IDBKeyRange.upperBound((await readRequest(store.getAllKeys(null, extra))).at(-1)!)));
  }),
  all: (): Promise<BrowseEvent[]> => steps(false, store => readRequest(store.getAll())),
  clear: (): Promise<void> => steps(true, store => readRequest(store.clear())),
};
