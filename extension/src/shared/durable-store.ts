export function readRequest<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
}

type Transaction = <T>(write: boolean, fn: (store: IDBObjectStore) => Promise<T>) => Promise<T>;

export function localStore(name: string, table: string, durability: IDBTransactionDurability): Transaction {
  let database: Promise<IDBDatabase> | undefined;

  const open = () => database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(name, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(table);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }).catch(error => { database = undefined; throw error; });

  return async (write, fn) => committed((await open()).transaction(table, write ? 'readwrite' : 'readonly', { durability }), table, fn);
}

export const durableTransaction = localStore('sideagent-session-data', 'items', 'strict');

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

export async function clearAllSessionData(): Promise<void> {
  await durableTransaction(true, async store => { await readRequest(store.clear()); });
}

export async function clearConversationsDb(): Promise<void> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open('sideagent-conversations', 1);
    req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains('kv')) req.result.createObjectStore('kv'); };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('会话列表没能打开'));
  });

  try {
    const tx = db.transaction('kv', 'readwrite', { durability: 'strict' });
    const committed = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = tx.onerror = () => reject(tx.error ?? new Error('会话列表未能清空'));
    });
    await readRequest(tx.objectStore('kv').clear());
    await committed;
  } finally {
    db.close();
  }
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
