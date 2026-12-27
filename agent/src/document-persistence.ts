export interface DocumentPersistence {
  read(): Promise<string | null>;
  exclusive<T>(fn: () => Promise<T>): Promise<T>;
  write(text: string, commitGuard?: () => boolean): Promise<void>;
}

export class InProcessLock {
  private tail: Promise<unknown> = Promise.resolve();

  run<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.tail.then(fn, fn);
    this.tail = next.catch(() => {});

    return next;
  }
}

// WHY: cache-only usage edits and persisted content edits must take turns even while the first read is pending.
const mutations = new WeakMap<DocumentPersistence, InProcessLock>();

export function queueDocumentMutation<T>(doc: DocumentPersistence, fn: () => Promise<T>): Promise<T> {
  let lock = mutations.get(doc);
  if (!lock) {
    lock = new InProcessLock();
    mutations.set(doc, lock);
  }
  return lock.run(fn);
}
