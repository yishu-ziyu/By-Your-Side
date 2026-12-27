import { durableTransaction, readRequest, invalidateSessionDataCache } from '../shared/durable-store.js';

// WHY: 聊天记录的键格式两处要用：写会话的 pi-session-idb 和删会话的 conversation-store。放一起，改格式只改这里。
export const DIRECTORY = 'pi:/sessions/----';
export const LINE_PREFIX = 'pi:line:';

export const indexKey = (conversationId: string) => `pi:idx:${conversationId}`;

export function parseSessionConversationId(key: string): string | null {
  const prefix = `${DIRECTORY}/`;
  if (!key.startsWith(prefix) || !key.endsWith('.jsonl')) return null;
  const filename = key.slice(prefix.length);
  if (filename.includes('/')) return null;
  const sep = filename.indexOf('_');
  if (sep < 0) return null;
  const id = filename.slice(sep + 1, -'.jsonl'.length);
  return id || null;
}

export const lineRange = (key: string) => IDBKeyRange.bound(`${LINE_PREFIX}${key}:`, `${LINE_PREFIX}${key}:\uffff`);

// WHY: 会话的聊天记录分两处存：目录条目放合并后的正文，行键放还没合并的追加行，删会话要两处一起删
export async function deleteSessionLines(conversationId: string): Promise<void> {
  await durableTransaction(true, async store => {
    const range = IDBKeyRange.bound(`${DIRECTORY}/`, `${DIRECTORY}/\uffff`);
    const keys = (await readRequest(store.getAllKeys(range))).map(String)
      .filter(key => parseSessionConversationId(key) === conversationId);

    await readRequest(store.delete(indexKey(conversationId)));
    for (const key of keys) {
      for (const line of await readRequest(store.getAllKeys(lineRange(key)))) await readRequest(store.delete(line));
      await readRequest(store.delete(key));
    }
  });
  invalidateSessionDataCache();
}
