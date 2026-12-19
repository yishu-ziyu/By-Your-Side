import { SessionLog } from '@sideagent/agent/browser-core';
import { durableTransaction, readRequest } from '../shared/durable-store.js';

type Item = { text: string; directory: boolean; modifiedAt: number };

const DIRECTORY = 'pi:/sessions/----';
const LINE_PREFIX = 'pi:line:';

const put = (store: IDBObjectStore, key: string, item: Item) => readRequest(store.put(item, key));
const lineRange = (key: string) => IDBKeyRange.bound(`${LINE_PREFIX}${key}:`, `${LINE_PREFIX}${key}:\uffff`);

const appendLine = (key: string) => {
  let seq = 0;

  return (line: string) => {
    const lineKey = `${LINE_PREFIX}${key}:${String(++seq).padStart(12, '0')}`;

    return durableTransaction(true, async store => { await readRequest(store.put(line, lineKey)); });
  };
};

export async function openPiSession(conversationId: string): Promise<SessionLog> {
  const started = performance.now();
  const found = await durableTransaction(false, async store => {
    const range = IDBKeyRange.bound(`${DIRECTORY}/`, `${DIRECTORY}/\uffff`);
    const keys = await readRequest(store.getAllKeys(range));
    const candidates = keys.map(String)
      .filter(key => !key.slice(DIRECTORY.length + 1).includes('/') && key.endsWith(`_${conversationId}.jsonl`));
    const matches = (await Promise.all(candidates.map(async key => ({ key, item: await readRequest<Item>(store.get(key)) }))))
      .filter(({ item }) => !item.directory);
    const latest = matches.sort((left, right) => right.item.modifiedAt - left.item.modifiedAt)[0];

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
      });
    }

    return log;
  }

  const createdAt = Date.now();
  const key = `${DIRECTORY}/${new Date(createdAt).toISOString().replace(/[:.]/g, '-')}_${conversationId}.jsonl`;
  const header = SessionLog.header(conversationId, createdAt);

  await durableTransaction(true, async store => {
    await put(store, key, { text: header, directory: false, modifiedAt: createdAt });
  });

  return SessionLog.load(header, appendLine(key)).log;
}
