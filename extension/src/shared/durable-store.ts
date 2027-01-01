import { base64ByteLength, base64ToBlob, blobToBase64, makeImageThumbnail } from "./image-thumb.js";

export function readRequest<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
}

type Transaction = <T>(write: boolean, fn: (store: IDBObjectStore) => Promise<T>) => Promise<T>;

export function localStore(name: string, table: string, durability: IDBTransactionDurability): Transaction {
  let database: Promise<IDBDatabase> | undefined;
  let owner: IDBFactory | undefined;

  const open = () => {
    if (owner !== globalThis.indexedDB) {
      database = undefined;
      owner = globalThis.indexedDB;
    }

    return database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(name, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(table);
    req.onsuccess = () => {
      // WHY: the browser can cut the connection by itself; kept, a dead one would fail every later save until the extension restarts.
      req.result.onclose = () => { database = undefined; };
      resolve(req.result);
    };
    req.onerror = () => reject(req.error);
  }).catch(error => { database = undefined; throw error; });
  };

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

export type StoredArtifactMeta = {
  filename: string;
  encoding?: "base64";
  mimeType?: string;
  bytes: number;
  chars: number;
  lines?: number;
  shown?: boolean;
  thumbnail?: string;
};

export type StoredArtifact = StoredArtifactMeta & { content: string };

export type StoredArtifactBlob = {
  filename: string;
  blob: Blob;
  mimeType: string;
  encoding?: "base64";
  bytes: number;
  shown?: boolean;
  thumbnail?: string;
};

type StoredArtifactRecord =
  | { filename: string; content: string; encoding?: "base64"; mimeType?: string; bytes?: number; chars?: number; lines?: number; shown?: boolean; thumbnail?: string }
  | { filename: string; blob: Blob; encoding: "base64"; mimeType: string; bytes: number; chars: number; shown?: boolean; thumbnail?: string };

export type StoredAttachmentBlob = {
  id: string;
  mimeType: string;
  blob: Blob;
  bytes: number;
  thumbnail?: string;
};

type StoredToolImageRecord =
  | { blob: Blob; mimeType: string }
  | { data: string; mimeType: string };

const ARTIFACT_MIME: Record<string, string> = {
  csv: "text/csv", md: "text/markdown", txt: "text/plain", json: "application/json",
  html: "text/html", htm: "text/html", svg: "image/svg+xml", js: "text/javascript", css: "text/css",
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", pdf: "application/pdf",
};

function artifactMimeOf(filename: string, encoding?: "base64"): string {
  const ext = filename.slice(filename.lastIndexOf(".") + 1).toLowerCase();
  if (Object.hasOwn(ARTIFACT_MIME, ext)) return ARTIFACT_MIME[ext]!;

  return encoding === "base64" ? "image/png" : "text/plain";
}

function textLines(content: string): number {
  return content.split("\n").length - (content.endsWith("\n") ? 1 : 0);
}

const artifactKey = (conversationId: string, filename: string) => `artifact:${JSON.stringify([conversationId, filename])}`;
const artifactMetaKey = (conversationId: string, filename: string) => `artifact-meta:${JSON.stringify([conversationId, filename])}`;
const attachmentBlobKey = (conversationId: string, id: string) => `attachment-blob:${JSON.stringify([conversationId, id])}`;
const toolImageKey = (conversationId: string, key: string) => `tool-image:${JSON.stringify([conversationId, key])}`;
const scopePrefix = (namespace: string, conversationId: string) => `${namespace}:${JSON.stringify([conversationId]).slice(0, -1)},`;

function metaFromRecord(record: StoredArtifactRecord): StoredArtifactMeta {
  const encoding = record.encoding;
  const mimeType = record.mimeType ?? artifactMimeOf(record.filename, encoding);
  if ("blob" in record && record.blob instanceof Blob) {
    return {
      filename: record.filename,
      encoding: "base64",
      mimeType,
      bytes: record.bytes ?? record.blob.size,
      chars: record.chars ?? Math.ceil(record.blob.size / 3) * 4,
      ...(record.shown !== undefined ? { shown: record.shown } : {}),
      ...(record.thumbnail ? { thumbnail: record.thumbnail } : {}),
    };
  }
  const text = "content" in record && typeof record.content === "string" ? record.content : "";
  const bytes = record.bytes ?? (encoding === "base64" ? base64ByteLength(text) : new TextEncoder().encode(text).length);
  const chars = record.chars ?? text.length;
  const lines = "lines" in record && record.lines !== undefined ? record.lines : (encoding === "base64" ? 0 : textLines(text));

  return {
    filename: record.filename,
    ...(encoding ? { encoding } : {}),
    mimeType,
    bytes,
    chars,
    lines,
    ...(record.shown !== undefined ? { shown: record.shown } : {}),
    ...(record.thumbnail ? { thumbnail: record.thumbnail } : {}),
  };
}

export async function readArtifactMeta(conversationId: string, filename: string): Promise<StoredArtifactMeta | undefined> {
  return durableTransaction(false, async store => {
    const meta = await readRequest<StoredArtifactMeta | undefined>(store.get(artifactMetaKey(conversationId, filename)));
    if (meta && typeof meta.filename === "string") return meta;
    const legacy = await readRequest<StoredArtifactRecord | undefined>(store.get(artifactKey(conversationId, filename)));

    return legacy ? metaFromRecord(legacy) : undefined;
  });
}

export async function readArtifactBlob(conversationId: string, filename: string): Promise<StoredArtifactBlob | undefined> {
  const record = await durableTransaction(false, store => readRequest<StoredArtifactRecord | undefined>(store.get(artifactKey(conversationId, filename))));
  if (!record) return undefined;
  const mimeType = record.mimeType ?? artifactMimeOf(record.filename, record.encoding);
  if ("blob" in record && record.blob instanceof Blob) {
    return {
      filename: record.filename,
      blob: record.blob,
      mimeType,
      encoding: "base64",
      bytes: record.bytes ?? record.blob.size,
      ...(record.shown !== undefined ? { shown: record.shown } : {}),
      ...(record.thumbnail ? { thumbnail: record.thumbnail } : {}),
    };
  }
  const content = "content" in record && typeof record.content === "string" ? record.content : "";
  const blob = record.encoding === "base64"
    ? base64ToBlob(content, mimeType)
    : new Blob([content], { type: `${mimeType};charset=utf-8` });

  return {
    filename: record.filename,
    blob,
    mimeType,
    ...(record.encoding ? { encoding: record.encoding } : {}),
    bytes: record.bytes ?? blob.size,
    ...(record.shown !== undefined ? { shown: record.shown } : {}),
    ...(record.thumbnail ? { thumbnail: record.thumbnail } : {}),
  };
}

export async function readArtifact(conversationId: string, filename: string): Promise<StoredArtifact | undefined> {
  const record = await durableTransaction(false, store => readRequest<StoredArtifactRecord | undefined>(store.get(artifactKey(conversationId, filename))));
  if (!record) return undefined;
  const meta = metaFromRecord(record);
  if ("blob" in record && record.blob instanceof Blob) {
    const content = await blobToBase64(record.blob);

    return { ...meta, content, encoding: "base64" };
  }

  return { ...meta, content: "content" in record && typeof record.content === "string" ? record.content : "" };
}

export async function writeArtifact(
  conversationId: string,
  item: { filename: string; content: string; encoding?: "base64"; mimeType?: string; shown?: boolean; thumbnail?: string },
): Promise<StoredArtifactMeta> {
  const mimeType = item.mimeType ?? artifactMimeOf(item.filename, item.encoding);
  const chars = item.content.length;
  let record: StoredArtifactRecord;
  let meta: StoredArtifactMeta;

  if (item.encoding === "base64") {
    const blob = base64ToBlob(item.content, mimeType);
    const bytes = blob.size || base64ByteLength(item.content);
    const thumbnail = item.thumbnail ?? await makeImageThumbnail(blob);
    meta = {
      filename: item.filename,
      encoding: "base64",
      mimeType,
      bytes,
      chars,
      lines: 0,
      ...(item.shown !== undefined ? { shown: item.shown } : {}),
      ...(thumbnail ? { thumbnail } : {}),
    };
    record = {
      filename: item.filename,
      blob,
      encoding: "base64",
      mimeType,
      bytes,
      chars,
      ...(item.shown !== undefined ? { shown: item.shown } : {}),
      ...(thumbnail ? { thumbnail } : {}),
    };
  } else {
    const bytes = new TextEncoder().encode(item.content).length;
    const lines = textLines(item.content);
    meta = {
      filename: item.filename,
      mimeType,
      bytes,
      chars,
      lines,
      ...(item.shown !== undefined ? { shown: item.shown } : {}),
    };
    record = { ...meta, content: item.content };
  }

  await durableTransaction(true, async store => {
    await readRequest(store.put(record, artifactKey(conversationId, item.filename)));
    await readRequest(store.put(meta, artifactMetaKey(conversationId, item.filename)));
  });

  return meta;
}

export function deleteArtifact(conversationId: string, filename: string): Promise<void> {
  return durableTransaction(true, async store => {
    await readRequest(store.delete(artifactKey(conversationId, filename)));
    await readRequest(store.delete(artifactMetaKey(conversationId, filename)));
  });
}

// WHY: 打开会话时只扫轻量的 artifact-meta 索引（零多 MB Blob 读取）；旧版未建索引的记录按 key 差集兼容补读一次。
export async function listArtifactMeta(conversationId: string): Promise<StoredArtifactMeta[]> {
  const metaPrefix = scopePrefix("artifact-meta", conversationId);
  const dataPrefix = scopePrefix("artifact", conversationId);

  return durableTransaction(false, async store => {
    const metas = await readRequest<StoredArtifactMeta[]>(store.getAll(IDBKeyRange.bound(metaPrefix, metaPrefix + "\uffff")));
    const byName = new Map<string, StoredArtifactMeta>();
    for (const meta of metas) if (meta && typeof meta.filename === "string") byName.set(meta.filename, meta);

    const dataKeys = await readRequest<IDBValidKey[]>(store.getAllKeys(IDBKeyRange.bound(dataPrefix, dataPrefix + "\uffff")));
    for (const rawKey of dataKeys) {
      if (typeof rawKey !== "string") continue;
      let filename: string | undefined;
      try {
        const parsed = JSON.parse(rawKey.slice("artifact:".length)) as unknown;
        if (Array.isArray(parsed) && typeof parsed[1] === "string") filename = parsed[1];
      } catch { continue; }
      if (!filename || byName.has(filename)) continue;
      const legacy = await readRequest<StoredArtifactRecord | undefined>(store.get(rawKey));
      if (legacy) byName.set(legacy.filename, metaFromRecord(legacy));
    }

    return [...byName.values()];
  });
}

export async function listArtifacts(conversationId: string): Promise<StoredArtifact[]> {
  const dataPrefix = scopePrefix("artifact", conversationId);
  const records = await durableTransaction(false, store => readRequest<StoredArtifactRecord[]>(store.getAll(IDBKeyRange.bound(dataPrefix, dataPrefix + "\uffff"))));

  return Promise.all(records.map(async record => {
    const meta = metaFromRecord(record);
    if ("blob" in record && record.blob instanceof Blob) {
      return { ...meta, content: await blobToBase64(record.blob), encoding: "base64" as const };
    }

    return { ...meta, content: "content" in record && typeof record.content === "string" ? record.content : "" };
  }));
}

export async function writeUserAttachmentBlob(
  conversationId: string,
  item: { id: string; mimeType: string; blob?: Blob; dataBase64?: string; thumbnail?: string },
): Promise<{ bytes: number; thumbnail?: string }> {
  const blob = item.blob ?? (item.dataBase64 ? base64ToBlob(item.dataBase64, item.mimeType) : new Blob([], { type: item.mimeType }));
  const thumbnail = item.thumbnail ?? await makeImageThumbnail(blob);
  const record: StoredAttachmentBlob = {
    id: item.id,
    mimeType: item.mimeType,
    blob,
    bytes: blob.size,
    ...(thumbnail ? { thumbnail } : {}),
  };

  await durableTransaction(true, async store => {
    await readRequest(store.put(record, attachmentBlobKey(conversationId, item.id)));
  });

  return { bytes: record.bytes, ...(thumbnail ? { thumbnail } : {}) };
}

export async function readUserAttachmentBlob(conversationId: string, id: string): Promise<StoredAttachmentBlob | undefined> {
  const record = await durableTransaction(false, store => readRequest<StoredAttachmentBlob | undefined>(store.get(attachmentBlobKey(conversationId, id))));
  if (!record || !(record.blob instanceof Blob)) return undefined;

  return record;
}

export async function deleteUserAttachmentBlob(conversationId: string, id: string): Promise<void> {
  await durableTransaction(true, async store => {
    await readRequest(store.delete(attachmentBlobKey(conversationId, id)));
  });
}

export async function writeToolImageBlob(conversationId: string, key: string, image: { data: string; mimeType: string }): Promise<void> {
  const blob = base64ToBlob(image.data, image.mimeType);
  await durableTransaction(true, async store => {
    await readRequest(store.put({ blob, mimeType: image.mimeType } satisfies StoredToolImageRecord, toolImageKey(conversationId, key)));
  });
}

export async function readToolImageBlob(conversationId: string, key: string): Promise<{ data: string; mimeType: string } | null> {
  const record = await durableTransaction(false, store => readRequest<StoredToolImageRecord | undefined>(store.get(toolImageKey(conversationId, key))));
  if (!record) return null;
  if ("blob" in record && record.blob instanceof Blob) {
    return { data: await blobToBase64(record.blob), mimeType: record.mimeType || record.blob.type || "image/png" };
  }
  if ("data" in record && typeof record.data === "string") {
    return { data: record.data, mimeType: record.mimeType || "image/png" };
  }

  return null;
}

export async function deleteToolImageBlob(conversationId: string, key: string): Promise<void> {
  await durableTransaction(true, async store => {
    await readRequest(store.delete(toolImageKey(conversationId, key)));
  });
}

export async function deleteArtifacts(conversationId: string): Promise<void> {
  const prefixes = ["artifact", "artifact-meta", "attachment-blob", "tool-image"].map(ns => scopePrefix(ns, conversationId));

  await durableTransaction(true, async store => {
    for (const prefix of prefixes) {
      const keys = await readRequest(store.getAllKeys(IDBKeyRange.bound(prefix, prefix + "\uffff")));
      for (const key of keys) await readRequest(store.delete(key));
    }
  });
}

export const durableDirName = (conversationId: string) => conversationId.replace(/[^a-zA-Z0-9_-]/g, "_") || "default";

let sessionDataEpoch = 0;

export function sessionDataCacheEpoch(): number {
  return sessionDataEpoch;
}

export function invalidateSessionDataCache(): void { sessionDataEpoch += 1; }

export async function clearAllSessionData(): Promise<void> {
  invalidateSessionDataCache();
  await durableTransaction(true, store => readRequest(store.clear()));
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
