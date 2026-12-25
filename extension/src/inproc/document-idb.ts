import { InProcessLock, type DocumentPersistence } from "@sideagent/agent/browser-core";
import { readRequest } from "../shared/durable-store.js";
import { MEMORY_DB_NAME, MEMORY_BACKUP_DIRTY, MEMORY_CHANGED, MEMORY_RESTORE_JOURNAL, isBackupDocumentKey, memoryDb } from "../shared/memory-backup.js";

export class IdbDocument implements DocumentPersistence {
  private readonly lock = new InProcessLock();
  private readonly backedUp: boolean;

  constructor(private readonly key: string) { this.backedUp = isBackupDocumentKey(key); }

  private async assertNotRestoring(store: IDBObjectStore): Promise<void> {
    if (this.backedUp && await readRequest<unknown>(store.get(MEMORY_RESTORE_JOURNAL)) !== undefined) throw new Error("记忆恢复尚未完成，请稍后重试。");
  }

  read(): Promise<string | null> {
    return memoryDb(false, async store => {
      await this.assertNotRestoring(store);
      const text = await readRequest<unknown>(store.get(this.key));

      return typeof text === "string" ? text : null;
    });
  }

  exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const locks = (globalThis.navigator as Navigator | undefined)?.locks;

    return this.lock.run(() => locks ? locks.request(`${MEMORY_DB_NAME}:${this.key}`, fn) : fn());
  }

  async write(text: string, commitGuard?: () => boolean): Promise<void> {
    await memoryDb(true, async store => {
      await this.assertNotRestoring(store);

      if (commitGuard && !commitGuard()) throw new Error("Memory save is no longer authorized");
      await readRequest(store.put(text, this.key));

      if (this.backedUp) await readRequest(store.put(crypto.randomUUID(), MEMORY_BACKUP_DIRTY));
    });

    if (this.backedUp) void globalThis.chrome?.runtime?.sendMessage?.({ type: MEMORY_CHANGED })?.catch(() => {});
  }
}
