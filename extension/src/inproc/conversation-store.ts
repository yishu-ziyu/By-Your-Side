import type { ConversationPersistence, QueuedTask } from "@sideagent/agent/browser-core";
import { isConversationSummary, validConversationId, type ConversationSummary } from "../../../shared/protocol.js";
import { isReadingTranscript, type ReadingTranscript } from "../../../shared/reading.js";
import { clearAllSessionData, clearConversationsDb, clearDurableStorage, conversationsDb, readRequest } from "../shared/durable-store.js";

const INDEX_KEY = "index";

const READINGS_KEY = "readings";

const QUEUE_KEY = "queue";

const QUEUE_LIMIT = 200;

const ENDED: ReadonlyArray<QueuedTask["state"]> = ["completed", "cancelled", "failed"];

function trimQueue(jobs: QueuedTask[]): QueuedTask[] {
  const ended = jobs.filter((job) => ENDED.includes(job.state));
  const keep = new Set(ended.slice(-QUEUE_LIMIT));

  return jobs.filter((job) => !ENDED.includes(job.state) || keep.has(job));
}

type StoredValue = ConversationSummary[] | Record<string, ReadingTranscript> | QueuedTask[];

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
  let busy = new Set<string>();
  let queue: readonly unknown[] = [];
  const readings = new Map<string, ReadingTranscript>();
  let queueWrite: Promise<void> = Promise.resolve();

  try {
    const [index, stored, queued] = await conversationsDb(false, store => Promise.all([readRequest<ConversationSummary[] | undefined>(store.get(INDEX_KEY)), readRequest<Record<string, ReadingTranscript> | undefined>(store.get(READINGS_KEY)), readRequest<unknown>(store.get(QUEUE_KEY))]));
    usable = true;
    summaries = validSummaries(index);
    if (Array.isArray(index)) busy = new Set(index.filter(isConversationSummary).filter(item => item.state !== "idle").map(item => item.id));
    if (Array.isArray(queued)) queue = queued;

    for (const [id, transcript] of Object.entries(stored ?? {})) {
      if (validConversationId(id) && isReadingTranscript(transcript)) readings.set(id, transcript);
    }
  } catch (error) {
    log(`会话目录读取失败：${error instanceof Error ? error.message : String(error)}`);
  }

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
    wasBusy: id => busy.has(id),
    save(next) {
      summaries = next;
      write(INDEX_KEY, next);
    },
    saveReading(id, transcript) {
      if (!validConversationId(id) || !isReadingTranscript(transcript)) throw new Error("Invalid reading handoff");
      readings.set(id, transcript);
      write(READINGS_KEY, Object.fromEntries(readings));
    },
    readingFor: (id) => readings.get(id),
    async forgetReading(id) {
      const prior = readings.get(id);
      if (!prior) return;
      readings.delete(id);
      try { await put(READINGS_KEY, Object.fromEntries(readings)); }
      catch (error) { readings.set(id, prior); throw error; }
    },
    async clear() {
      summaries = [];
      readings.clear();
      queue = [];
      await queueWrite.catch(() => {});
      await clearConversationsDb();
      usable = true;
      await clearAllSessionData();
      await clearDurableStorage();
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
