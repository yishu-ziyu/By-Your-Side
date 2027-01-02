import { InProcessLock, type DocumentPersistence } from "@sideagent/agent/browser-core";
import { readRequest } from "../shared/durable-store.js";
import { MEMORY_DB_NAME, MEMORY_BACKUP_DIRTY, MEMORY_CHANGED, MEMORY_RESTORE_JOURNAL, isBackupDocumentKey, memoryDb } from "../shared/memory-backup.js";

const MEMORY_RESTORED_MESSAGE = "memory_backup_restored";
let externalDocEpoch = 0;
const registeredMessageTargets = new WeakSet<object>();

type ChromeRuntimeLike = {
  onMessage?: { addListener?: (fn: (raw: unknown) => void) => void };
  sendMessage?: (msg: unknown) => Promise<unknown> | undefined;
};

function chromeRuntime(): ChromeRuntimeLike | undefined {
  return (globalThis as { chrome?: { runtime?: ChromeRuntimeLike } }).chrome?.runtime;
}

function ensureExternalDocInvalidation(): void {
  const onMessage = chromeRuntime()?.onMessage;
  if (!onMessage || typeof onMessage.addListener !== "function" || registeredMessageTargets.has(onMessage)) return;
  registeredMessageTargets.add(onMessage);
  onMessage.addListener((raw: unknown) => {
    const type = raw && typeof raw === "object" && "type" in raw ? (raw as { type?: unknown }).type : undefined;
    if (type === MEMORY_CHANGED || type === MEMORY_RESTORED_MESSAGE) externalDocEpoch += 1;
  });
}

export class IdbDocument implements DocumentPersistence {
  private readonly lock = new InProcessLock();
  private readonly backedUp: boolean;
  private cached: { epoch: number; text: string | null } | undefined;
  private inFlight: { epoch: number; promise: Promise<string | null> } | null = null;
  private inExclusive = 0;

  constructor(private readonly key: string) {
    this.backedUp = isBackupDocumentKey(key);
    ensureExternalDocInvalidation();
  }

  private async assertNotRestoring(store: IDBObjectStore): Promise<void> {
    if (this.backedUp && await readRequest<unknown>(store.get(MEMORY_RESTORE_JOURNAL)) !== undefined) throw new Error("记忆恢复尚未完成，请稍后重试。");
  }

  read(): Promise<string | null> {
    // WHY: cache unchanged IDB documents across per-turn and post-navigation reads while bypassing cache inside exclusive() locks and invalidating on cross-page MEMORY_CHANGED / backup restore events.
    if (this.inExclusive === 0) {
      if (this.cached && this.cached.epoch === externalDocEpoch) return Promise.resolve(this.cached.text);
      if (this.inFlight && this.inFlight.epoch === externalDocEpoch) return this.inFlight.promise;
    }
    const epoch = externalDocEpoch;
    const promise = memoryDb(false, async store => {
      await this.assertNotRestoring(store);
      const text = await readRequest<unknown>(store.get(this.key));

      return typeof text === "string" ? text : null;
    }).then(text => {
      if (this.inExclusive === 0 && epoch === externalDocEpoch) this.cached = { epoch, text };
      return text;
    }).finally(() => {
      if (this.inFlight?.promise === promise) this.inFlight = null;
    });
    if (this.inExclusive === 0) this.inFlight = { epoch, promise };
    return promise;
  }

  exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const locks = (globalThis.navigator as Navigator | undefined)?.locks;
    const run = async () => {
      this.inExclusive += 1;
      this.cached = undefined;
      this.inFlight = null;
      try {
        return await fn();
      } finally {
        this.inExclusive -= 1;
      }
    };

    return this.lock.run(() => locks ? locks.request(`${MEMORY_DB_NAME}:${this.key}`, run) : run());
  }

  async write(text: string, commitGuard?: () => boolean): Promise<void> {
    this.cached = undefined;
    this.inFlight = null;
    const epoch = externalDocEpoch;
    await memoryDb(true, async store => {
      await this.assertNotRestoring(store);

      if (commitGuard && !commitGuard()) throw new Error("Memory save is no longer authorized");
      await readRequest(store.put(text, this.key));

      if (this.backedUp) await readRequest(store.put(crypto.randomUUID(), MEMORY_BACKUP_DIRTY));
    });
    if (epoch === externalDocEpoch) this.cached = { epoch, text };

    if (this.backedUp) void chromeRuntime()?.sendMessage?.({ type: MEMORY_CHANGED })?.catch(() => {});
  }
}
