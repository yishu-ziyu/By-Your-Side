import type { ConversationPersistence, QueuedTask } from "@sideagent/agent/browser-core";
import { isConversationSummary, validConversationId, type ConversationSummary } from "../../../shared/protocol.js";
import { isReadingTranscript, type ReadingTranscript } from "../../../shared/reading.js";
import { clearAllSessionData, clearConversationsDb, clearDurableStorage, conversationsDb, deleteArtifacts, readRequest } from "../shared/durable-store.js";
import { isBlankHome } from "../shared/conversation-sync.js";
import { deleteSessionLines } from "./pi-session-keys.js";

const INDEX_KEY = "index";

const READINGS_KEY = "readings";

const QUEUE_KEY = "queue";

const FOLLOW_UP_KEY = 'text-followups-v1';
const QUEUE_LIMIT = 200;

const ENDED: ReadonlyArray<QueuedTask["state"]> = ["completed", "cancelled", "failed"];

function trimQueue(jobs: QueuedTask[]): QueuedTask[] {
  const ended = jobs.filter((job) => ENDED.includes(job.state));
  const keep = new Set(ended.slice(-QUEUE_LIMIT));

  return jobs.filter((job) => !ENDED.includes(job.state) || keep.has(job));
}

type StoredValue = ConversationSummary[] | QueuedTask[];

// WHY: Older builds store all handoffs under one key. Keep the format, but never retain the whole document in the host.
async function readReadings(store: IDBObjectStore): Promise<Record<string, unknown>> {
  const value = await readRequest<unknown>(store.get(READINGS_KEY));
  if (value === undefined) return {};
  if (!value || typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype) throw new Error("划词记录无法读取，原记录已保留。");
  return value as Record<string, unknown>;
}

export function validSummaries(value: ConversationSummary[] | undefined): ConversationSummary[] {
  if (!Array.isArray(value)) return [];

  return value.filter(isConversationSummary).map((entry) => ({
    ...entry,
    mode: "act",
    state: "idle",
    waiting: undefined,
  }));
}

export async function openConversationStore(log: (message: string) => void): Promise<ConversationPersistence> {
  // WHY: after a failed read nothing is written, or an empty list would replace the conversations still stored.
  let usable = false;
  let summaries: ConversationSummary[] = [];
  let queue: readonly unknown[] = [];
  let readingBatch: Promise<Record<string, unknown>> | undefined;
  let followUps: unknown;
  let queueWrite: Promise<void> = Promise.resolve();

  try {
    const [index, queued, pending] = await conversationsDb(false, store => Promise.all([readRequest<ConversationSummary[] | undefined>(store.get(INDEX_KEY)), readRequest<unknown>(store.get(QUEUE_KEY)), readRequest<unknown>(store.get(FOLLOW_UP_KEY))]));
    followUps = pending;
    usable = true;
    summaries = validSummaries(index);
    if (Array.isArray(queued)) queue = queued;
  } catch (error) {
    log(`会话目录读取失败：${error instanceof Error ? error.message : String(error)}`);
  }

  const updateReading = async (id: string, transcript?: ReadingTranscript) => {
    if (!usable) throw new Error("存储不可用");
    readingBatch = undefined;
    // WHY: A newly opened host and its predecessor can overlap. Read and update inside one strict transaction.
    await conversationsDb(true, async store => {
      const records = await readReadings(store);
      if (transcript) Object.defineProperty(records, id, { value: transcript, enumerable: true, configurable: true, writable: true });
      else if (Object.hasOwn(records, id)) delete records[id];
      else return;
      await readRequest(store.put(records, READINGS_KEY));
    });
  };

  const put = async (key: string, value: StoredValue): Promise<void> => {
    if (!usable) throw new Error("存储不可用");
    const copy = structuredClone(value);
    await conversationsDb(true, store => readRequest(store.put(copy, key)));
  };

  const write = (key: string, value: StoredValue) => {
    if (usable) void put(key, value).catch(error => log(`会话目录写入失败：${error instanceof Error ? error.message : String(error)}`));
  };

  return {
    load: () => summaries,
    save(next) {
      summaries = next.filter(summary => !isBlankHome(summary));
      write(INDEX_KEY, summaries);
    },
    saveReading(id, transcript) {
      if (!validConversationId(id) || !isReadingTranscript(transcript)) throw new Error("Invalid reading handoff");
      return updateReading(id, structuredClone(transcript));
    },
    async readingFor(id) {
      if (!validConversationId(id)) return undefined;
      // WHY: Overlapping restores share the read, but a settled snapshot would retain all transcripts.
      const batch = readingBatch ??= conversationsDb(false, readReadings);
      try {
        const records = await batch;
        const transcript = Object.hasOwn(records, id) ? records[id] : undefined;
        return isReadingTranscript(transcript) ? transcript : undefined;
      } finally {
        if (readingBatch === batch) readingBatch = undefined;
      }
    },
    forgetReading: id => updateReading(id),
    async clear() {
      summaries = [];
      readingBatch = undefined;
      queue = [];
      await queueWrite.catch(() => {});
      await clearConversationsDb();
      followUps = undefined;
      usable = true;
      await clearAllSessionData();
      await clearDurableStorage();
    },
    // WHY: 一个会话在磁盘上有六份数据：目录条目、划词记录、排队任务、聊天记录、生成文件、持久化目录。都在这里删，别处不再碰。
    async forget(id) {
      summaries = summaries.filter(summary => summary.id !== id);
      await queueWrite.catch(() => {});
      const kept = (queue as QueuedTask[]).filter(job => job.request?.conversationId !== id);
      queue = kept;
      await Promise.all([put(INDEX_KEY, summaries), updateReading(id), put(QUEUE_KEY, kept)]);
      await deleteSessionLines(id);
      await deleteArtifacts(id);
      if (typeof globalThis.navigator?.storage?.getDirectory === "function") {
        const { deleteDurableStorage } = await import("./durable-storage.js");
        await deleteDurableStorage(id);
      }
    },
    followUps: {
      load() {
        if (!usable) throw new Error('追问存档不可用。');
        return followUps;
      },
      async commit(next, expectedVersion) {
        if (!usable) throw new Error('追问存档不可用。');
        // WHY: Read and compare inside the same strict transaction. A stale background must not overwrite another writer.
        await conversationsDb(true, async store => {
          const current = await readRequest<unknown>(store.get(FOLLOW_UP_KEY));
          if (current === undefined ? expectedVersion !== 0
            : !current || typeof current !== 'object' || !('version' in current) || current.version !== expectedVersion) {
            throw new Error('追问存档版本已变化，未覆盖。');
          }
          await readRequest(store.put(next, FOLLOW_UP_KEY));
        });
        followUps = structuredClone(next);
      },
    },
    taskQueue: {
      load: () => queue,
      save: jobs => {
        const next = structuredClone(trimQueue(jobs));
        // WHY: one failed save must not hold back every later one.
        queueWrite = queueWrite.catch(() => {}).then(async () => { await put(QUEUE_KEY, next); queue = next; });
        void queueWrite.catch(() => {});
      },
      flush: () => queueWrite,
    },
  };
}
