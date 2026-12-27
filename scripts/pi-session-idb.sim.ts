import test from "node:test";
import { installFakeIndexedDb } from "./acceptance/fixtures/fake-indexed-db.js";
import assert from "node:assert/strict";
import { loadBundled } from "./checks/bundled.js";

test("openPiSession appends lines incrementally without rewriting full session history on each turn", async () => {
  const { stats, dbs } = installFakeIndexedDb();
  const { openPiSession } = await loadBundled<typeof import("../extension/src/inproc/pi-session-idb.js")>(
    "extension/src/inproc/pi-session-idb.ts",
  );

  const session = await openPiSession("incremental-conv");
  stats.gets = 0;
  stats.puts = 0;
  stats.bytesWritten = 0;
  stats.putKeys = [];

  const payload = "x".repeat(2000);
  for (let i = 0; i < 40; i++) {
    await session.appendCustomEntry("turn-note", { index: i, payload });
  }

  assert.equal(stats.gets, 0, "追加单条会话记录时不应读取整份历史文本");
  assert.ok(stats.putKeys.every((k) => k.startsWith("pi:")), "所有写入键必须保持 pi: 前缀以兼容检查点故障注入");
  assert.ok(
    stats.bytesWritten < 180_000,
    `40 条 2KB 记录应线性写入（实际写入 ${stats.bytesWritten} 字节）`,
  );

  const reopened = await openPiSession("incremental-conv");
  const branch = await reopened.findEntriesOnBranch({ order: "oldestFirst" });
  assert.equal(branch.length, 40, "重开会话后应完整恢复全部 40 条记录");
  assert.deepEqual(
    branch.map((entry) => (entry.data as { index: number }).index),
    Array.from({ length: 40 }, (_, i) => i),
  );

  const itemsStore = dbs.get("sideagent-session-data")!.get("items")!;
  const sessionFiles = [...itemsStore.entries()].filter(([k]) => k.startsWith("pi:/sessions/----/"));
  assert.equal(sessionFiles.length, 1);
  const compacted = sessionFiles[0]![1] as { text: string };
  assert.ok(compacted.text.includes('"index":39'), "重开会话后应将增量行归并回主记录以便完整读取");
});

test("openPiSession uses pi:idx pointer and directory cache to avoid O(N^2) getAllKeys scans and invalidates on clear", async () => {
  const { dbs } = installFakeIndexedDb();
  let getAllKeysCalls = 0;
  const origOpen = globalThis.indexedDB.open.bind(globalThis.indexedDB);
  globalThis.indexedDB.open = ((name: string, version?: number) => {
    const req = origOpen(name, version);
    const db = req.result as unknown as {
      transaction: (s: string, m?: IDBTransactionMode, o?: IDBTransactionOptions) => IDBTransaction;
      __wrapped?: boolean;
    };
    if (db && !db.__wrapped) {
      db.__wrapped = true;
      const origTx = db.transaction.bind(db);
      db.transaction = (storeName, mode, opts) => {
        const tx = origTx(storeName, mode, opts);
        const origObjStore = tx.objectStore.bind(tx);
        tx.objectStore = (s: string) => {
          const store = origObjStore(s);
          const origGetAllKeys = store.getAllKeys.bind(store);
          store.getAllKeys = ((range?: IDBKeyRange) => {
            getAllKeysCalls += 1;
            return origGetAllKeys(range);
          }) as typeof store.getAllKeys;
          return store;
        };
        return tx;
      };
    }
    return req;
  }) as typeof globalThis.indexedDB.open;

  const { openPiSession } = await loadBundled<typeof import("../extension/src/inproc/pi-session-idb.js")>(
    "extension/src/inproc/pi-session-idb.ts",
  );
  const { SessionLog } = await loadBundled<typeof import("../agent/src/session-log.js")>("agent/src/session-log.ts");

  await openPiSession("seed-trigger");
  const items = dbs.get("sideagent-session-data")!.get("items")!;
  for (let i = 0; i < 30; i += 1) {
    const cid = `legacy-${i}`;
    const entryLine = `${JSON.stringify({ kind: "entry", lane: "main", type: "custom", customType: "marker", id: `m-${i}`, parentId: null, seq: 1, timestamp: 1_000 + i, data: { cid } })}\n`;
    items.set(`pi:/sessions/----/2026-01-01T00-00-${String(i).padStart(2, "0")}_${cid}.jsonl`, {
      text: SessionLog.header(cid, 1_000 + i) + entryLine,
      directory: false,
      modifiedAt: 1_000 + i,
    });
  }

  getAllKeysCalls = 0;
  for (let i = 0; i < 10; i += 1) {
    const log = await openPiSession(`legacy-${i}`);
    const entries = await log.findEntriesOnBranch({ order: "oldestFirst" });
    assert.equal((entries[0]?.data as { cid?: string } | undefined)?.cid, `legacy-${i}`);
  }
  assert.equal(getAllKeysCalls, 1, "连续打开 10 个无索引旧档会话只应扫描目录 1 次");

  const indexed = await openPiSession("fresh-indexed");
  await indexed.appendCustomEntry("note", { ok: true });
  getAllKeysCalls = 0;
  const reopened = await openPiSession("fresh-indexed");
  assert.equal(getAllKeysCalls, 0, "已有 pi:idx 指针时重开会话不应触发 getAllKeys");
  assert.equal((await reopened.findEntriesOnBranch({ order: "oldestFirst" })).length, 1);

  items.clear();
  const afterClear = await openPiSession("fresh-indexed");
  assert.equal((await afterClear.findEntriesOnBranch({ order: "oldestFirst" })).length, 0);
});

async function openSession(Session: typeof import("../agent/src/session.js").BrowserAgentSession, log: import("../agent/src/session-log.js").SessionLog) {
  const demoModel = {
    id: "model",
    name: "model",
    provider: "demo",
    api: "openai-completions" as const,
    baseUrl: "https://example.invalid/v1",
    reasoning: false,
    input: ["text" as const],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128_000,
    maxTokens: 4096,
  };
  const models = {
    pi: {
      getModel: () => demoModel,
      getModels: () => [demoModel],
    },
    getModel: () => demoModel,
    availableModels: async () => [],
    streamSimple: (() => { throw new Error("unused"); }) as never,
    complete: (async () => { throw new Error("unused"); }) as never,
  };

  return Session.create({} as never, { emit() {}, setStatus() {} }, {
    conversationId: "default",
    modelPattern: "demo/model",
    customTools: [],
    loop: { cwd: "/", session: log, models: models as never },
  });
}

test("BrowserAgentSession.persistTaskResults deduplicates identical in-flight checkpoint writes", async () => {
  const { BrowserAgentSession } = await loadBundled<typeof import("../agent/src/session.js")>("agent/src/session.ts");
  const { SessionLog } = await loadBundled<typeof import("../agent/src/session-log.js")>("agent/src/session-log.ts");

  let releaseWrite!: () => void;
  const writeGate = new Promise<void>((resolve) => { releaseWrite = resolve; });
  let checkpointWrites = 0;

  const { log } = SessionLog.load(SessionLog.header("default", 1), async (line) => {
    if (line.includes("sideagent-task-results-v1")) {
      checkpointWrites += 1;
      if (checkpointWrites === 1) await writeGate;
    }
  });
  const session = await openSession(BrowserAgentSession, log);
  assert.equal(session.available, true);

  const snapshot = {
    conversationId: "default",
    observedAt: 100,
    state: "running" as const,
    goal: "测试目标",
    startedAt: 100,
    runId: "run-1",
    active: [],
    lastAction: null,
    successVerified: false as const,
    conversationContext: { recentTurns: [], latestResult: null, latestDelivery: null },
    results: [],
    executionState: "satisfied" as const,
    resultState: "satisfied" as const,
  };

  const writes = Array.from({ length: 10 }, (_, i) =>
    Promise.resolve(session.persistTaskResults({ ...snapshot, observedAt: 100 + i })),
  );
  await new Promise((done) => setTimeout(done, 10));
  releaseWrite();
  await Promise.all(writes);
  await session.flushPersistence();

  assert.equal(checkpointWrites, 1, "首个检查点尚在落盘时重复传入等价快照只应写入 1 次");
  session.dispose();
});

test("没有可用模型时，提示用户去设置里连接，不叫人运行命令或重启已经不存在的进程", async () => {
  const { BrowserAgentSession } = await loadBundled<typeof import("../agent/src/session.js")>("agent/src/session.ts");
  const shown: string[] = [];
  const session = await BrowserAgentSession.create({} as never, {
    emit: (event) => { if (event.kind === "error") shown.push(event.message); },
    setStatus: () => {},
  });

  session.sendUserMessage("帮我总结这页");

  assert.equal(shown.length, 1);
  assert.match(shown[0]!, /模型与语音/);
  assert.doesNotMatch(shown[0]!, /npx|API_KEY|login|进程|初始化错误/);
});

test("已停止和出错的任务：旧存档能打开，新存档仍写旧词，退回旧版也能打开", async () => {
  const { BrowserAgentSession } = await loadBundled<typeof import("../agent/src/session.js")>("agent/src/session.ts");
  const { SessionLog } = await loadBundled<typeof import("../agent/src/session-log.js")>("agent/src/session-log.ts");
  const task = {
    conversationId: "default", observedAt: 0, goal: "比价", startedAt: 1, runId: "run-1", active: [], lastAction: null,
    successVerified: false as const, results: [],
  };

  for (const [live, stored] of [["cancelled", "aborted"], ["failed", "error"], ["idle", "idle"]] as const) {
    const old = SessionLog.load(SessionLog.header("default", 1), async () => {}).log;
    await old.appendCustomEntry("sideagent-task-results-v1", { ...task, state: stored });
    const reopened = await openSession(BrowserAgentSession, old);
    assert.equal(reopened.readPersistedTaskResults()?.state, live, `旧存档的 ${stored}`);
    reopened.dispose();

    const lines: string[] = [];
    const fresh = await openSession(BrowserAgentSession, SessionLog.load(SessionLog.header("default", 1), async (line) => { lines.push(line); }).log);
    await fresh.persistTaskResults({ ...task, state: live });
    await fresh.persistAcceptedTask({ ...task, state: live });
    await fresh.flushPersistence();
    const written = lines.map((line) => JSON.parse(line) as { customType?: string; data?: { state?: string; snapshot?: { state?: string } } });
    assert.equal(written.find((line) => line.customType === "sideagent-task-results-v1")?.data?.state, stored);
    assert.equal(written.find((line) => line.customType === "sideagent-task-acceptance-v1")?.data?.snapshot?.state, stored);
    assert.equal(fresh.readPersistedTaskResults()?.state, live);
    fresh.dispose();
  }
});
