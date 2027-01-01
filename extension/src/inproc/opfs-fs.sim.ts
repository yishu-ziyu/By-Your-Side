import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createOpfsFileSystem, OPFS_RELEASE_TARGET } from "./opfs-fs.js";
import { createOpfsWorkerHandler, type OpfsWorkerEvent, type OpfsWorkerRequest, type SyncHandle } from "./opfs-worker.js";

class MockOpfsStorage {
  readonly files = new Map<string, Uint8Array>();
  readonly dirs = new Set<string>([""]);
  readonly openLocks = new Set<string>();
  openCount = 0;
  dirLookupCount = 0;
  flushCount = 0;
  closeCount = 0;
  staleDirGen = 0;

  private norm(path: string): string {
    return `/${path.split("/").filter(Boolean).join("/")}`;
  }

  private hasLockUnder(target: string): boolean {
    for (const locked of this.openLocks) {
      if (target === "/" || locked === target || locked.startsWith(`${target}/`)) return true;
    }
    return false;
  }

  private dirHandle(dirPath: string, gen = this.staleDirGen): FileSystemDirectoryHandle {
    const checkStale = () => {
      if (dirPath !== "" && (!this.dirs.has(dirPath) || gen !== this.staleDirGen)) {
        const err = new Error(`stale dir: ${dirPath}`);
        err.name = "NotFoundError";
        throw err;
      }
    };
    const self = this;
    return {
      kind: "directory",
      name: dirPath.split("/").filter(Boolean).at(-1) ?? "",
      async getDirectoryHandle(name: string, opts?: { create?: boolean }) {
        checkStale();
        self.dirLookupCount += 1;
        const child = dirPath ? `${dirPath}/${name}` : `/${name}`;
        if (!self.dirs.has(child)) {
          if (!opts?.create) {
            const err = new Error(`not found: ${child}`);
            err.name = "NotFoundError";
            throw err;
          }
          self.dirs.add(child);
        }
        return self.dirHandle(child, self.staleDirGen);
      },
      async getFileHandle(name: string, opts?: { create?: boolean }) {
        checkStale();
        const filePath = dirPath ? `${dirPath}/${name}` : `/${name}`;
        if (!self.files.has(filePath)) {
          if (!opts?.create) {
            const err = new Error(`not found: ${filePath}`);
            err.name = "NotFoundError";
            throw err;
          }
          self.files.set(filePath, new Uint8Array(0));
        }
        return self.fileHandle(filePath);
      },
      async removeEntry(name: string, opts?: { recursive?: boolean }) {
        checkStale();
        const target = dirPath ? `${dirPath}/${name}` : `/${name}`;
        if (self.hasLockUnder(target)) {
          const err = new Error(`locked: ${target}`);
          err.name = "NoModificationAllowedError";
          throw err;
        }
        if (self.files.has(target)) {
          self.files.delete(target);
          return;
        }
        if (self.dirs.has(target)) {
          const prefix = `${target}/`;
          const hasChildren = [...self.files.keys()].some((k) => k.startsWith(prefix)) || [...self.dirs].some((d) => d.startsWith(prefix));
          if (hasChildren && !opts?.recursive) {
            const err = new Error("InvalidModificationError");
            err.name = "InvalidModificationError";
            throw err;
          }
          for (const k of [...self.files.keys()]) if (k.startsWith(prefix)) self.files.delete(k);
          for (const d of [...self.dirs]) if (d === target || d.startsWith(prefix)) self.dirs.delete(d);
          self.staleDirGen += 1;
          return;
        }
        const err = new Error(`not found: ${target}`);
        err.name = "NotFoundError";
        throw err;
      },
    } as unknown as FileSystemDirectoryHandle;
  }

  private fileHandle(filePath: string): FileSystemFileHandle {
    const self = this;
    return {
      kind: "file",
      name: filePath.split("/").filter(Boolean).at(-1) ?? "",
      async getFile() {
        const data = self.files.get(filePath);
        if (!data) {
          const err = new Error(`not found: ${filePath}`);
          err.name = "NotFoundError";
          throw err;
        }
        return {
          size: data.byteLength,
          lastModified: Date.now(),
          async arrayBuffer() { return data.slice().buffer; },
          async text() { return new TextDecoder().decode(data); },
          slice(start?: number) {
            const part = data.slice(start ?? 0);
            return { async arrayBuffer() { return part.buffer; } };
          },
        };
      },
      async move(destDir: FileSystemDirectoryHandle, newName: string) {
        const destPath = self.norm(`${(destDir as unknown as { __path?: string }).__path ?? ""}/${newName}`);
        const resolvedDest = destPath;
        if (self.hasLockUnder(filePath) || self.hasLockUnder(resolvedDest)) {
          const err = new Error(`locked move: ${filePath} -> ${resolvedDest}`);
          err.name = "NoModificationAllowedError";
          throw err;
        }
        const bytes = self.files.get(filePath);
        if (!bytes) {
          const err = new Error(`not found: ${filePath}`);
          err.name = "NotFoundError";
          throw err;
        }
        self.files.delete(filePath);
        self.files.set(resolvedDest, bytes);
      },
      async createSyncAccessHandle(): Promise<SyncHandle> {
        if (self.openLocks.has(filePath)) {
          const err = new Error(`already locked: ${filePath}`);
          err.name = "NoModificationAllowedError";
          throw err;
        }
        self.openCount += 1;
        self.openLocks.add(filePath);
        let closed = false;
        return {
          getSize() {
            if (closed) throw new Error("handle closed");
            return self.files.get(filePath)?.byteLength ?? 0;
          },
          write(buffer: Uint8Array, opts: { at: number }) {
            if (closed) throw new Error("handle closed");
            const prev = self.files.get(filePath) ?? new Uint8Array(0);
            const end = opts.at + buffer.byteLength;
            const next = new Uint8Array(Math.max(prev.byteLength, end));
            next.set(prev);
            next.set(buffer, opts.at);
            self.files.set(filePath, next);
            return buffer.byteLength;
          },
          truncate(size: number) {
            if (closed) throw new Error("handle closed");
            const prev = self.files.get(filePath) ?? new Uint8Array(0);
            const next = new Uint8Array(size);
            next.set(prev.subarray(0, Math.min(prev.byteLength, size)));
            self.files.set(filePath, next);
          },
          flush() {
            if (closed) throw new Error("handle closed");
            self.flushCount += 1;
          },
          close() {
            if (closed) return;
            closed = true;
            self.closeCount += 1;
            self.openLocks.delete(filePath);
          },
        };
      },
    } as unknown as FileSystemFileHandle;
  }

  root(): FileSystemDirectoryHandle {
    const self = this;
    const wrap = (dirPath: string, gen = this.staleDirGen): FileSystemDirectoryHandle => {
      const base = self.dirHandle(dirPath, gen);
      const origGetDir = base.getDirectoryHandle.bind(base);
      return Object.assign(base, {
        __path: dirPath,
        async getDirectoryHandle(name: string, opts?: { create?: boolean }) {
          const child = dirPath ? `${dirPath}/${name}` : `/${name}`;
          await origGetDir(name, opts);
          return wrap(child, self.staleDirGen);
        },
      });
    };
    return wrap("", this.staleDirGen);
  }
}

function makeMockWorker(storage: MockOpfsStorage, opts: { maxHandles?: number; idleCloseMs?: number; crashAfterOffset?: boolean } = {}) {
  const listeners = { onmessage: null as ((ev: MessageEvent<OpfsWorkerEvent>) => void) | null, onerror: null as ((ev: { message: string }) => void) | null };
  let terminated = false;
  let handler!: ReturnType<typeof createOpfsWorkerHandler>;
  handler = createOpfsWorkerHandler(
    (event) => {
      if (terminated) return;
      if (opts.crashAfterOffset && "appendOffset" in event) {
        queueMicrotask(() => {
          listeners.onmessage?.({ data: event } as MessageEvent<OpfsWorkerEvent>);
        });
        return;
      }
      if (opts.crashAfterOffset && !("appendOffset" in event)) {
        queueMicrotask(() => {
          listeners.onerror?.({ message: "simulated crash after write" });
        });
        return;
      }
      queueMicrotask(() => listeners.onmessage?.({ data: event } as MessageEvent<OpfsWorkerEvent>));
    },
    { maxHandles: opts.maxHandles ?? 4, idleCloseMs: opts.idleCloseMs ?? 50, getRoot: async () => storage.root() },
  );
  const worker = {
    get onmessage() { return listeners.onmessage; },
    set onmessage(fn) { listeners.onmessage = fn; },
    get onerror() { return listeners.onerror; },
    set onerror(fn) { listeners.onerror = fn; },
    postMessage(req: OpfsWorkerRequest) {
      if (terminated) return;
      void handler.dispatch(req);
    },
    terminate() {
      terminated = true;
      handler.closeAllHandles();
    },
  } as unknown as Worker;
  return { worker, handler };
}

test("opfs-fs: 句柄缓存复用、LRU 驱逐、rename/remove 释放互斥锁与空闲自动关闭", async () => {
  const storage = new MockOpfsStorage();
  const fs = createOpfsFileSystem({
    getRoot: async () => storage.root(),
    createWorker: () => makeMockWorker(storage, { maxHandles: 4, idleCloseMs: 60 }).worker,
    registerMessageListener: false,
  });

  for (let i = 0; i < 100; i += 1) {
    const res = await fs.appendFile("/pi-durable/c1/main.jsonl", `line-${i}\n`, BACKGROUND_CONTEXT);
    assert.equal(res.ok, true);
  }
  assert.equal(storage.openCount, 1, "100 appends on same path should open SyncAccessHandle once");
  assert.equal(storage.dirLookupCount, 2, "directory segments should be cached");

  const writeTmp = await fs.writeFile("/pi-durable/c1/doc-1.jsonl.reclaim", "fresh-base\n", BACKGROUND_CONTEXT);
  assert.equal(writeTmp.ok, true);
  const writeDst = await fs.appendFile("/pi-durable/c1/doc-1.jsonl", "old-base\n", BACKGROUND_CONTEXT);
  assert.equal(writeDst.ok, true);
  assert.equal(storage.openLocks.has("/pi-durable/c1/doc-1.jsonl.reclaim"), true);
  assert.equal(storage.openLocks.has("/pi-durable/c1/doc-1.jsonl"), true);

  const renamed = await fs.renameFile("/pi-durable/c1/doc-1.jsonl.reclaim", "/pi-durable/c1/doc-1.jsonl", BACKGROUND_CONTEXT);
  assert.equal(renamed.ok, true, "renameFile must flush+close both source and destination handles");
  const readAfterRename = await fs.readTextFile("/pi-durable/c1/doc-1.jsonl", BACKGROUND_CONTEXT);
  assert.equal(readAfterRename.ok && readAfterRename.value, "fresh-base\n");

  for (let i = 0; i < 6; i += 1) {
    const res = await fs.writeFile(`/pi-durable/c1/side-${i}.jsonl`, `s${i}`, BACKGROUND_CONTEXT);
    assert.equal(res.ok, true);
  }
  assert.ok(storage.openLocks.size <= 4, "LRU cap must limit concurrently open handles");

  const removedDir = await fs.remove("/pi-durable/c1", { recursive: true }, BACKGROUND_CONTEXT);
  assert.equal(removedDir.ok, true, "recursive remove must release all subtree handles");
  assert.equal(storage.openLocks.size, 0);

  const afterRemove = await fs.appendFile("/pi-durable/c1/main.jsonl", "reborn\n", BACKGROUND_CONTEXT);
  assert.equal(afterRemove.ok, true, "stale dirCache must recover after directory removal");
  assert.equal(storage.openLocks.size, 1);

  await new Promise((r) => setTimeout(r, 120));
  assert.equal(storage.openLocks.size, 0, "idle timer must flush and close cached handles");
});

test("opfs-fs: worker 中断后 confirmsAppend 精确恢复 + 外部 release_all 允许清空 pi-durable", async () => {
  const storage = new MockOpfsStorage();
  const messageListeners: Array<(raw: unknown, sender: { id: string }, respond: (r: unknown) => void) => boolean | void> = [];
  const prevChrome = (globalThis as Record<string, unknown>).chrome;
  (globalThis as Record<string, unknown>).chrome = {
    runtime: {
      id: "ext-test",
      onMessage: { addListener: (fn: (raw: unknown, sender: { id: string }, respond: (r: unknown) => void) => boolean | void) => messageListeners.push(fn) },
    },
  };

  try {
    let workerStarts = 0;
    const fs = createOpfsFileSystem({
      getRoot: async () => storage.root(),
      createWorker: () => {
        workerStarts += 1;
        return makeMockWorker(storage, { maxHandles: 4, idleCloseMs: 5_000, crashAfterOffset: workerStarts === 1 }).worker;
      },
      registerMessageListener: true,
    });

    const first = await fs.appendFile("/pi-durable/c2/main.jsonl", "commit-1\n", BACKGROUND_CONTEXT);
    assert.equal(first.ok, true, "confirmsAppend must confirm append that landed before worker crash");

    const second = await fs.appendFile("/pi-durable/c2/main.jsonl", "commit-2\n", BACKGROUND_CONTEXT);
    assert.equal(second.ok, true, "next append must transparently restart worker");
    assert.equal(workerStarts, 2);
    assert.equal(storage.openLocks.size, 1);

    const released = await new Promise<unknown>((resolve) => {
      for (const fn of messageListeners) {
        fn({ target: OPFS_RELEASE_TARGET, op: "release_all" }, { id: "ext-test" }, resolve);
      }
    });
    assert.deepEqual(released, { ok: true });
    assert.equal(storage.openLocks.size, 0);

    await storage.root().removeEntry("pi-durable", { recursive: true });
    const text = await fs.readTextFile("/pi-durable/c2/main.jsonl", BACKGROUND_CONTEXT);
    assert.equal(text.ok, false);
  } finally {
    if (prevChrome === undefined) delete (globalThis as Record<string, unknown>).chrome;
    else (globalThis as Record<string, unknown>).chrome = prevChrome;
  }
});

test("opfs-fs: 独立 buffer 走 Transferable 零拷贝、不 detach 调用方共享 buffer、detach 后中断恢复与未写入拒绝", async () => {
  const storage = new MockOpfsStorage();
  const transfers: number[] = [];
  let mode: "ok" | "crash-after-write" | "crash-before-write" = "ok";

  const makeTransferWorker = () => {
    const listeners = { onmessage: null as ((ev: MessageEvent<OpfsWorkerEvent>) => void) | null, onerror: null as ((ev: { message: string }) => void) | null };
    let terminated = false;
    const handler = createOpfsWorkerHandler(
      (event) => {
        if (terminated) return;
        if (mode === "crash-after-write" && "appendOffset" in event) {
          queueMicrotask(() => listeners.onmessage?.({ data: event } as MessageEvent<OpfsWorkerEvent>));
          return;
        }
        if (mode === "crash-after-write" && !("appendOffset" in event)) {
          queueMicrotask(() => listeners.onerror?.({ message: "crash after write" }));
          return;
        }
        queueMicrotask(() => listeners.onmessage?.({ data: event } as MessageEvent<OpfsWorkerEvent>));
      },
      { maxHandles: 4, idleCloseMs: 5_000, getRoot: async () => storage.root() },
    );
    return {
      get onmessage() { return listeners.onmessage; },
      set onmessage(fn) { listeners.onmessage = fn; },
      get onerror() { return listeners.onerror; },
      set onerror(fn) { listeners.onerror = fn; },
      postMessage(req: OpfsWorkerRequest, transfer?: Transferable[]) {
        if (terminated) return;
        transfers.push(transfer?.length ?? 0);
        // WHY: structuredClone with transfer detaches the sender's ArrayBuffer just like a real browser Worker.
        const delivered = transfer?.length ? structuredClone(req, { transfer }) : structuredClone(req);
        if (mode === "crash-before-write" && delivered.op === "append") {
          const offset = storage.files.get(delivered.path)?.byteLength ?? 0;
          queueMicrotask(() => {
            listeners.onmessage?.({ data: { id: delivered.id, appendOffset: offset } } as MessageEvent<OpfsWorkerEvent>);
            listeners.onerror?.({ message: "crash before write" });
          });
          return;
        }
        void handler.dispatch(delivered);
      },
      terminate() {
        terminated = true;
        handler.closeAllHandles();
      },
    } as unknown as Worker;
  };

  const fs = createOpfsFileSystem({
    getRoot: async () => storage.root(),
    createWorker: makeTransferWorker,
    registerMessageListener: false,
  });

  const wStr = await fs.writeFile("/pi-durable/t1/a.jsonl", "hello-str\n", BACKGROUND_CONTEXT);
  assert.equal(wStr.ok, true);
  assert.equal(transfers.at(-1), 1, "writeFile(string) must transfer its owned ArrayBuffer");

  const shared = new Uint8Array([1, 2, 3, 4, 5, 6]);
  const sliceView = shared.subarray(1, 5);
  const wBin = await fs.writeFile("/pi-durable/t1/b.bin", sliceView, BACKGROUND_CONTEXT);
  assert.equal(wBin.ok, true);
  assert.equal(transfers.at(-1), 0, "writeFile(Uint8Array) must not transfer caller-owned buffer");
  assert.deepEqual([...shared], [1, 2, 3, 4, 5, 6], "caller buffer must stay attached and intact");

  const appendBin = new Uint8Array([65, 66, 67, 10]);
  const aBin = await fs.appendFile("/pi-durable/t1/a.jsonl", appendBin, BACKGROUND_CONTEXT);
  assert.equal(aBin.ok, true);
  assert.equal(transfers.at(-1), 1, "appendFile(Uint8Array) slices an owned copy and transfers it");
  assert.deepEqual([...appendBin], [65, 66, 67, 10], "caller append Uint8Array must stay intact");

  mode = "crash-after-write";
  const recovered = await fs.appendFile("/pi-durable/t1/a.jsonl", "detached-ok\n", BACKGROUND_CONTEXT);
  assert.equal(recovered.ok, true, "confirmsAppend must recover via hash even after transfer detached sender buffer");
  assert.equal(transfers.at(-1), 1);

  mode = "crash-before-write";
  const lost = await fs.appendFile("/pi-durable/t1/a.jsonl", "never-landed\n", BACKGROUND_CONTEXT);
  assert.equal(lost.ok, false, "confirmsAppend must reject when worker crashed before writing bytes");
});
