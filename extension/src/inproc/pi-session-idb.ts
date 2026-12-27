import { SessionLog } from '@sideagent/agent/browser-core';
import { durableTransaction, readRequest, sessionDataCacheEpoch } from '../shared/durable-store.js';

type Item = { text: string; directory: boolean; modifiedAt: number };

const DIRECTORY = 'pi:/sessions/----';
const LINE_PREFIX = 'pi:line:';
// WHY: pi: prefix preserves checkpoint fault injection and avoids colliding with pi:/sessions/----/ file listing expectations.
const INDEX_PREFIX = 'pi:idx:';

const put = (store: IDBObjectStore, key: string, item: Item) => readRequest(store.put(item, key));
const lineRange = (key: string) => IDBKeyRange.bound(`${LINE_PREFIX}${key}:`, `${LINE_PREFIX}${key}:\uffff`);
const indexKey = (conversationId: string) => `${INDEX_PREFIX}${conversationId}`;

let cachedIndexedDb: unknown = null;
let cachedEpoch = -1;
const dirKeysByConv = new Map<string, string[]>();

function syncDirectoryCache(): void {
  const epoch = sessionDataCacheEpoch();
  if (cachedIndexedDb !== globalThis.indexedDB || cachedEpoch !== epoch) {
    dirKeysByConv.clear();
    cachedIndexedDb = globalThis.indexedDB;
    cachedEpoch = epoch;
  }
}

function recordDirectoryKey(conversationId: string, key: string): void {
  const existing = dirKeysByConv.get(conversationId);
  if (!existing) dirKeysByConv.set(conversationId, [key]);
  else if (!existing.includes(key)) existing.push(key);
}

function parseSessionConversationId(key: string): string | null {
  const prefix = `${DIRECTORY}/`;
  if (!key.startsWith(prefix) || !key.endsWith('.jsonl')) return null;
  const filename = key.slice(prefix.length);
  if (filename.includes('/')) return null;
  const sep = filename.indexOf('_');
  if (sep < 0) return null;
  const id = filename.slice(sep + 1, -'.jsonl'.length);
  return id || null;
}

const appendLine = (key: string) => {
  let seq = 0;

  return (line: string) => {
    const lineKey = `${LINE_PREFIX}${key}:${String(++seq).padStart(12, '0')}`;

    return durableTransaction(true, async store => { await readRequest(store.put(line, lineKey)); });
  };
};

async function findLatestMatch(store: IDBObjectStore, keys: readonly string[]): Promise<{ key: string; item: Item } | undefined> {
  const matches = (await Promise.all(keys.map(async key => ({ key, item: await readRequest<Item | undefined>(store.get(key)) }))))
    .filter((entry): entry is { key: string; item: Item } => !!entry.item && !entry.item.directory);
  return matches.sort((left, right) => right.item.modifiedAt - left.item.modifiedAt)[0];
}

async function resolveSessionKey(store: IDBObjectStore, conversationId: string): Promise<{ key: string; item: Item; indexed: boolean } | undefined> {
  syncDirectoryCache();

  const pointer = await readRequest<unknown>(store.get(indexKey(conversationId)));
  if (typeof pointer === 'string' && pointer.startsWith(`${DIRECTORY}/`) && pointer.endsWith(`_${conversationId}.jsonl`)) {
    const item = await readRequest<Item | undefined>(store.get(pointer));
    if (item && !item.directory) {
      recordDirectoryKey(conversationId, pointer);
      return { key: pointer, item, indexed: true };
    }
  }

  const cached = dirKeysByConv.get(conversationId);
  if (cached?.length) {
    const hit = await findLatestMatch(store, cached);
    if (hit) return { ...hit, indexed: false };
    dirKeysByConv.clear();
  }

  const range = IDBKeyRange.bound(`${DIRECTORY}/`, `${DIRECTORY}/\uffff`);
  const keys = (await readRequest(store.getAllKeys(range))).map(String);
  dirKeysByConv.clear();
  const candidates: string[] = [];
  for (const key of keys) {
    const parsedId = parseSessionConversationId(key);
    if (parsedId) recordDirectoryKey(parsedId, key);
    if (!key.slice(DIRECTORY.length + 1).includes('/') && key.endsWith(`_${conversationId}.jsonl`)) candidates.push(key);
  }
  const latest = await findLatestMatch(store, candidates);
  return latest ? { ...latest, indexed: false } : undefined;
}

export async function openPiSession(conversationId: string): Promise<SessionLog> {
  const started = performance.now();
  const found = await durableTransaction(false, async store => {
    const latest = await resolveSessionKey(store, conversationId);
    if (!latest) return undefined;
    const rawLines = await readRequest<unknown[]>(store.getAll(lineRange(latest.key)));
    const extra = rawLines.filter((entry): entry is string => typeof entry === 'string').join('');

    return { ...latest, extra, hasLines: rawLines.length > 0 };
  });

  performance.measure('sideagent.startup.session-read', { start: started });

  if (found) {
    const base = found.item.text.endsWith('\n') || !found.extra ? found.item.text : `${found.item.text}\n`;
    const combined = base + found.extra;
    const { log, repaired } = SessionLog.load(combined, appendLine(found.key));

    if (repaired !== undefined || found.hasLines) {
      await durableTransaction(true, async store => {
        if (found.hasLines) await readRequest(store.delete(lineRange(found.key)));
        await put(store, found.key, { text: repaired ?? combined, directory: false, modifiedAt: Date.now() });
        if (!found.indexed) await readRequest(store.put(found.key, indexKey(conversationId)));
      });
    }

    return log;
  }

  const createdAt = Date.now();
  const key = `${DIRECTORY}/${new Date(createdAt).toISOString().replace(/[:.]/g, '-')}_${conversationId}.jsonl`;
  const header = SessionLog.header(conversationId, createdAt);

  await durableTransaction(true, async store => {
    await put(store, key, { text: header, directory: false, modifiedAt: createdAt });
    await readRequest(store.put(key, indexKey(conversationId)));
  });
  syncDirectoryCache();
  recordDirectoryKey(conversationId, key);

  return SessionLog.load(header, appendLine(key)).log;
}
