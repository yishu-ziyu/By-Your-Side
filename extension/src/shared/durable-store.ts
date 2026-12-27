export function readRequest<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
}

type Transaction = <T>(write: boolean, fn: (store: IDBObjectStore) => Promise<T>) => Promise<T>;

export function localStore(name: string, table: string, durability: IDBTransactionDurability): Transaction {
  let database: Promise<IDBDatabase> | undefined;

  const open = () => database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(name, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(table);
    req.onsuccess = () => {
      // WHY: the browser can cut the connection by itself; kept, a dead one would fail every later save until the extension restarts.
      req.result.onclose = () => { database = undefined; };
      resolve(req.result);
    };
    req.onerror = () => reject(req.error);
  }).catch(error => { database = undefined; throw error; });

  return async (write, fn) => committed((await open()).transaction(table, write ? 'readwrite' : 'readonly', { durability }), table, fn);
}

export const durableTransaction = localStore('sideagent-session-data', 'items', 'strict');

export const conversationsDb = localStore('sideagent-conversations', 'kv', 'strict');

async function committed<T>(tx: IDBTransaction, table: string, fn: (store: IDBObjectStore) => Promise<T>): Promise<T> {
  const done = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = tx.onerror = () => reject(tx.error ?? new Error('保存失败'));
  });

  void done.catch(() => {});

  try {
    const value = await fn(tx.objectStore(table));
    await done;

    return value;
  } catch (error) {
    try { tx.abort(); } catch {  }

    throw error;
  }
}

type StoredArtifact = { filename: string; content: string; encoding?: 'base64' };

const artifactKey = (conversationId: string, filename: string) => `artifact:${JSON.stringify([conversationId, filename])}`;

export async function readArtifact(conversationId: string, filename: string): Promise<StoredArtifact | undefined> {
  return durableTransaction(false, store => readRequest<StoredArtifact | undefined>(store.get(artifactKey(conversationId, filename))));
}

export function writeArtifact(conversationId: string, item: StoredArtifact): Promise<void> {
  return durableTransaction(true, async store => { await readRequest(store.put(item, artifactKey(conversationId, item.filename))); });
}

export function deleteArtifact(conversationId: string, filename: string): Promise<void> {
  return durableTransaction(true, async store => { await readRequest(store.delete(artifactKey(conversationId, filename))); });
}

export async function listArtifacts(conversationId: string): Promise<StoredArtifact[]> {
  const prefix = `artifact:${JSON.stringify([conversationId]).slice(0,-1)},`;

  return durableTransaction(false, store => readRequest<StoredArtifact[]>(store.getAll(IDBKeyRange.bound(prefix, prefix+'\uffff'))));
}

export async function deleteArtifacts(conversationId: string): Promise<void> {
  const prefix = `artifact:${JSON.stringify([conversationId]).slice(0,-1)},`;

  await durableTransaction(true, async store => {
    const keys = await readRequest(store.getAllKeys(IDBKeyRange.bound(prefix, prefix+'\uffff')));

    for (const key of keys) await readRequest(store.delete(key));
  });
}

export const durableDirName = (conversationId: string) => conversationId.replace(/[^a-zA-Z0-9_-]/g, "_") || "default";

export function clearAllSessionData(): Promise<void> {
  return durableTransaction(true, store => readRequest(store.clear()));
}

export function clearConversationsDb(): Promise<void> {
  return conversationsDb(true, store => readRequest(store.clear()));
}

export async function clearDurableStorage(): Promise<void> {
  if (!navigator.storage?.getDirectory) return;

  try {
    const root = await navigator.storage.getDirectory();
    await root.removeEntry('pi-durable', { recursive: true });
  } catch (error) {
    if ((error as { name?: string })?.name !== 'NotFoundError') throw error;
  }
}

export async function deleteDurableStorage(conversationId: string): Promise<void> {
  if (!navigator.storage?.getDirectory) return;

  try {
    const parent = await (await navigator.storage.getDirectory()).getDirectoryHandle('pi-durable');
    await parent.removeEntry(durableDirName(conversationId), { recursive: true });
  } catch (error) {
    if ((error as { name?: string })?.name !== 'NotFoundError') throw error;
  }
}
