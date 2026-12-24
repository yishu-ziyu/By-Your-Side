import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { build } = createRequire(path.join(root, "extension/package.json"))("esbuild") as typeof import("esbuild");

async function loadBundledModule<T>(entryRel: string): Promise<T> {
  const pi = path.join(root, "node_modules/@earendil-works");
  const shims = path.join(root, "extension/src/inproc/shims");
  const out = await build({
    absWorkingDir: path.join(root, "extension"),
    entryPoints: [path.join(root, entryRel)],
    bundle: true,
    write: false,
    format: "esm",
    platform: "browser",
    target: "chrome120",
    define: { "process.env": "{}" },
    alias: {
      "@earendil-works/pi-ai": path.join(pi, "pi-ai/dist"),
      "@earendil-works/pi-agent-core": path.join(pi, "pi-agent-core/dist"),
      ws: path.join(shims, "ws.ts"),
      "node:crypto": path.join(shims, "node-crypto.ts"),
      "node:fs": path.join(shims, "node-fs.ts"),
      "node:fs/promises": path.join(shims, "node-fs.ts"),
      fs: path.join(shims, "node-fs.ts"),
      "fs/promises": path.join(shims, "node-fs.ts"),
      "node:path": path.join(shims, "node-path.ts"),
      "node:os": path.join(shims, "node-os.ts"),
      "node:http": path.join(shims, "node-http.ts"),
    },
  });
  const encoded = Buffer.from(out.outputFiles[0]!.text, "utf8").toString("base64");
  return import(`data:text/javascript;base64,${encoded}`) as Promise<T>;
}

type FakeRange = { lower: string; upper: string };

function installFakeIndexedDb() {
  const dbs = new Map<string, Map<string, Map<string, unknown>>>();
  const stats = { gets: 0, puts: 0, bytesWritten: 0, putKeys: [] as string[] };

  const makeReq = <T>(compute: () => T) => {
    const req: { result?: T; error?: Error; onsuccess?: () => void; onerror?: () => void } = {};
    queueMicrotask(() => {
      try {
        req.result = compute();
        req.onsuccess?.();
      } catch (err) {
        req.error = err instanceof Error ? err : new Error(String(err));
        req.onerror?.();
      }
    });
    return req;
  };

  const IDBKeyRangeFake = {
    bound(lower: string, upper: string): FakeRange {
      return { lower: String(lower), upper: String(upper) };
    },
  };

  const indexedDBFake = {
    open(name: string) {
      let stores = dbs.get(name);
      const isNew = !stores;
      if (!stores) {
        stores = new Map();
        dbs.set(name, stores);
      }
      const db = {
        name,
        objectStoreNames: { contains: (s: string) => stores!.has(s) },
        createObjectStore(s: string) {
          if (!stores!.has(s)) stores!.set(s, new Map());
          return {};
        },
        close() {},
        transaction(storeName: string) {
          const data = stores!.get(storeName)!;
          const tx: { error?: Error; oncomplete?: () => void; onabort?: () => void; onerror?: () => void; abort: () => void; objectStore: (s: string) => unknown } = {
            abort() {
              queueMicrotask(() => tx.onabort?.());
            },
            objectStore() {
              return {
                get(key: string) {
                  stats.gets += 1;
                  return makeReq(() => structuredClone(data.get(String(key))));
                },
                getAllKeys(range?: FakeRange) {
                  return makeReq(() => {
                    const keys = [...data.keys()].sort();
                    return range ? keys.filter((k) => k >= range.lower && k <= range.upper) : keys;
                  });
                },
                getAll(range?: FakeRange) {
                  return makeReq(() => {
                    const keys = [...data.keys()].sort();
                    const matched = range ? keys.filter((k) => k >= range.lower && k <= range.upper) : keys;
                    return matched.map((k) => structuredClone(data.get(k)));
                  });
                },
                put(value: unknown, key: string) {
                  const k = String(key);
                  stats.puts += 1;
                  stats.putKeys.push(k);
                  stats.bytesWritten += JSON.stringify(value).length;
                  return makeReq(() => {
                    data.set(k, structuredClone(value));
                    return k;
                  });
                },
                delete(keyOrRange: string | FakeRange) {
                  return makeReq(() => {
                    if (typeof keyOrRange === "string") {
                      data.delete(keyOrRange);
                    } else {
                      for (const k of [...data.keys()]) {
                        if (k >= keyOrRange.lower && k <= keyOrRange.upper) data.delete(k);
                      }
                    }
                    return undefined;
                  });
                },
                clear() {
                  return makeReq(() => {
                    data.clear();
                    return undefined;
                  });
                },
              };
            },
          };
          setTimeout(() => tx.oncomplete?.(), 0);
          return tx;
        },
      };
      const req: { result: typeof db; error?: Error; onupgradeneeded?: () => void; onsuccess?: () => void; onerror?: () => void } = { result: db };
      queueMicrotask(() => {
        if (isNew) req.onupgradeneeded?.();
        req.onsuccess?.();
      });
      return req;
    },
  };

  Object.assign(globalThis, { indexedDB: indexedDBFake, IDBKeyRange: IDBKeyRangeFake });
  return { stats, dbs };
}

test("openPiSession appends lines incrementally without rewriting full session history on each turn", async () => {
  const { stats, dbs } = installFakeIndexedDb();
  const { openPiSession } = await loadBundledModule<typeof import("../extension/src/inproc/pi-session-idb.js")>(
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

test("installQuietTabs registers chrome.tabs listeners once across repeated invocations", async () => {
  const listeners = { updated: 0, activated: 0, removed: 0 };
  Object.assign(globalThis, {
    chrome: {
      storage: {
        local: {
          get: async () => ({}),
          set: async () => {},
        },
      },
      tabs: {
        query: async () => [],
        get: async () => null,
        update: async () => ({}),
        onUpdated: { addListener: () => { listeners.updated += 1; } },
        onActivated: { addListener: () => { listeners.activated += 1; } },
        onRemoved: { addListener: () => { listeners.removed += 1; } },
      },
    },
  });

  const { installQuietTabs } = await import("../extension/src/background/quiet-tabs.js");
  listeners.updated = 0;
  listeners.activated = 0;
  listeners.removed = 0;
  installQuietTabs();
  installQuietTabs();
  installQuietTabs();

  assert.equal(listeners.updated, 1, "onUpdated 只能注册 1 次");
  assert.equal(listeners.activated, 1, "onActivated 只能注册 1 次");
  assert.equal(listeners.removed, 1, "onRemoved 只能注册 1 次");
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
  const { BrowserAgentSession } = await loadBundledModule<typeof import("../agent/src/session.js")>("agent/src/session.ts");
  const { SessionLog } = await loadBundledModule<typeof import("../agent/src/session-log.js")>("agent/src/session-log.ts");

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
  const { BrowserAgentSession } = await loadBundledModule<typeof import("../agent/src/session.js")>("agent/src/session.ts");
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
  const { BrowserAgentSession } = await loadBundledModule<typeof import("../agent/src/session.js")>("agent/src/session.ts");
  const { SessionLog } = await loadBundledModule<typeof import("../agent/src/session-log.js")>("agent/src/session-log.ts");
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
