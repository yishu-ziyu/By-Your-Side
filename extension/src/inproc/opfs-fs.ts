import type { Context } from "@earendil-works/chord/context";
import { err, FileError, ok, type FileInfo, type FileSystem, type Result } from "@earendil-works/pi-durable/env";
import type { OpfsWorkerEvent, OpfsWorkerRequest, OpfsWorkerResponse } from "./opfs-worker.js";

export const OPFS_RELEASE_TARGET = "bys-opfs";

type R<T> = Promise<Result<T, FileError>>;
type WriteOutcome = OpfsWorkerResponse & { interrupted?: true; appendOffset?: number };
type AppendFingerprint = { byteLength: number; sha256: Uint8Array };
type WritePayload =
  | { op: "write"; data: Uint8Array; transfer?: boolean }
  | { op: "append"; data: Uint8Array; transfer?: boolean }
  | { op: "truncate"; size: number };
type WorkerPayload =
  | ({ path: string } & WritePayload)
  | { op: "flush"; path: string }
  | { op: "release"; paths?: string[]; all?: true };

export interface OpfsFileSystemOptions {
  createWorker?: () => Worker;
  getRoot?: () => Promise<FileSystemDirectoryHandle>;
  timeoutMs?: number;
  registerMessageListener?: boolean;
}

const textEncoder = new TextEncoder();
const parts = (path: string) => path.split("/").filter(Boolean);
const normPath = (path: string) => `/${parts(path).join("/")}`;
const pathsOverlap = (a: string, b: string) => a === "/" || b === "/" || a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
const fail = <T>(code: FileError["code"], message: string, path?: string): Result<T, FileError> => err(new FileError(code, message, path));

function transferableBuffer(data: Uint8Array): ArrayBuffer | null {
  if (!(data.buffer instanceof ArrayBuffer)) return null;
  if (data.byteLength <= 0 || data.byteOffset !== 0 || data.byteLength !== data.buffer.byteLength) return null;
  return data.buffer;
}

async function fingerprintBytes(data: Uint8Array): Promise<AppendFingerprint> {
  const source = transferableBuffer(data) ?? data.slice().buffer;
  const digest = await crypto.subtle.digest("SHA-256", source);
  return { byteLength: data.byteLength, sha256: new Uint8Array(digest) };
}

function fromDom<T>(error: unknown, path: string): Result<T, FileError> {
  const name = (error as { name?: string })?.name;
  if (name === "NotFoundError") return fail("not_found", `not found: ${path}`, path);
  if (name === "TypeMismatchError") return fail("not_directory", `type mismatch: ${path}`, path);
  return fail("unknown", String(error), path);
}

export function createOpfsFileSystem(options: OpfsFileSystemOptions = {}): FileSystem {
  const getRoot = options.getRoot ?? (() => navigator.storage.getDirectory());
  const createWorker = options.createWorker ?? (() => new Worker(chrome.runtime.getURL("opfs-worker.js"), { type: "module" }));
  const timeoutMs = options.timeoutMs ?? 15_000;
  const queues = new Map<string, Promise<unknown>>();

  const serialPaths = <T>(rawPaths: readonly string[], run: () => Promise<T>): Promise<T> => {
    const keys = [...new Set(rawPaths.map(normPath))];
    const waitFor: Promise<unknown>[] = [];
    for (const [existingKey, pending] of queues) {
      if (keys.some((key) => pathsOverlap(existingKey, key))) waitFor.push(pending);
    }
    const next = (waitFor.length ? Promise.allSettled(waitFor) : Promise.resolve()).then(run);
    const settled = next.catch(() => {});
    for (const key of keys) queues.set(key, settled);
    void settled.finally(() => {
      for (const key of keys) {
        if (queues.get(key) === settled) queues.delete(key);
      }
    });
    return next;
  };
  const serial = <T>(path: string, run: () => Promise<T>): Promise<T> => serialPaths([path], run);

  const dir = async (segments: string[], create: boolean) => {
    let handle = await getRoot();
    for (const segment of segments) handle = await handle.getDirectoryHandle(segment, { create });
    return handle;
  };
  const file = async (path: string, create: boolean) => {
    const segments = parts(path);
    const name = segments.pop()!;
    return (await dir(segments, create)).getFileHandle(name, { create });
  };
  const confirmsAppend = async (path: string, offset: number, expected: AppendFingerprint): Promise<boolean> => {
    try {
      const saved = await (await file(path, false)).getFile();
      if (saved.size !== offset + expected.byteLength) return false;
      const suffix = new Uint8Array(await saved.slice(offset).arrayBuffer());
      if (suffix.byteLength !== expected.byteLength) return false;
      const actual = new Uint8Array(await crypto.subtle.digest("SHA-256", suffix.buffer));

      return actual.length === expected.sha256.length && actual.every((byte, i) => byte === expected.sha256[i]);
    } catch {
      return false;
    }
  };

  let worker: Worker | undefined;
  let nextId = 0;
  const pending = new Map<number, { resolve: (response: WriteOutcome) => void; timer: ReturnType<typeof setTimeout>; appendOffset?: number }>();
  const receive = (response: OpfsWorkerEvent) => {
    const entry = pending.get(response.id);
    if (!entry) return;
    if ("appendOffset" in response) {
      entry.appendOffset = response.appendOffset;
      return;
    }
    clearTimeout(entry.timer);
    pending.delete(response.id);
    entry.resolve(response);
  };
  const failAllPending = (message: string) => {
    const active = [...pending.entries()];
    pending.clear();
    worker?.terminate();
    worker = undefined;
    for (const [entryId, entry] of active) {
      clearTimeout(entry.timer);
      entry.resolve({ id: entryId, interrupted: true, appendOffset: entry.appendOffset, error: { name: "Error", message } });
    }
  };
  const postToWorker = (request: WorkerPayload, labelPath: string): Promise<WriteOutcome> => {
    if (!worker) {
      const started = createWorker();
      worker = started;
      started.onmessage = (event: MessageEvent<OpfsWorkerEvent>) => { if (worker === started) receive(event.data); };
      started.onerror = (event) => { if (worker === started) failAllPending(`opfs worker: ${event.message}`); };
    }
    const id = ++nextId;
    return new Promise<WriteOutcome>((resolve) => {
      const timer = setTimeout(() => {
        if (pending.has(id)) failAllPending(`opfs worker: no reply to ${request.op} ${labelPath}`);
      }, timeoutMs);
      pending.set(id, { resolve, timer });
      let msg: OpfsWorkerRequest;
      let transfer: Transferable[] | undefined;
      if (request.op === "append") {
        const { transfer: canTransfer, ...rest } = request;
        msg = { id, ...rest, reportAppendOffset: true };
        const buf = canTransfer ? transferableBuffer(request.data) : null;
        if (buf) transfer = [buf];
      } else if (request.op === "write") {
        const { transfer: canTransfer, ...rest } = request;
        msg = { id, ...rest };
        const buf = canTransfer ? transferableBuffer(request.data) : null;
        if (buf) transfer = [buf];
      } else {
        msg = { id, ...request };
      }
      if (transfer) worker!.postMessage(msg, transfer);
      else worker!.postMessage(msg);
    });
  };
  const releaseWorker = async (paths?: string[], all?: true): Promise<void> => {
    if (!worker) return;
    // WHY: OPFS move() and removeEntry() reject with NoModificationAllowedError if any SyncAccessHandle stays open on the path or its subtree.
    await postToWorker(all ? { op: "release", all: true } : { op: "release", paths }, paths?.[0] ?? "/");
  };
  const write = (path: string, request: WritePayload): R<void> => {
    const normalized = normPath(path);
    return serial(normalized, async () => {
      // WHY: transferring the append buffer detaches it in this thread, so hash the bytes beforehand for crash recovery verification.
      const expected = request.op === "append" ? await fingerprintBytes(request.data) : undefined;
      const response = await postToWorker({ ...request, path: normalized }, normalized);
      if (!response.error) return ok(undefined);
      if (response.interrupted) {
        if (expected && response.appendOffset !== undefined
          && await confirmsAppend(normalized, response.appendOffset, expected)) return ok(undefined);

        return fail("unknown", `OPFS write outcome unknown: ${path}. Reopen and verify before retrying.`, path);
      }
      console.error("[sideagent] opfs", request.op, path, response.error.name, response.error.message);
      return fromDom(response.error, path);
    });
  };
  const unsupported = async () => fail<never>("not_supported", "not supported by the OPFS experiment file system");

  if (options.registerMessageListener !== false && typeof chrome !== "undefined" && chrome.runtime?.onMessage?.addListener) {
    chrome.runtime.onMessage.addListener((raw: unknown, sender, sendResponse) => {
      const msg = raw as { target?: unknown; op?: unknown } | null;
      if (sender.id !== chrome.runtime.id || msg?.target !== OPFS_RELEASE_TARGET || msg.op !== "release_all") return;
      void serialPaths(["/"], () => releaseWorker(undefined, true)).then(
        () => sendResponse({ ok: true }),
        () => sendResponse({ ok: false }),
      );
      return true;
    });
  }

  return {
    id: "opfs",
    cwd: "/",
    absolutePath: async (path: string) => ok(path.startsWith("/") ? path : `/${path}`),
    joinPath: async (list: string[]) => ok(`/${list.flatMap(parts).join("/")}`),
    async createDir(path: string) {
      try { await dir(parts(path), true); return ok(undefined); } catch (error) { return fromDom(error, path); }
    },
    async listDir(path: string): R<FileInfo[]> {
      try {
        const handle = await dir(parts(path), false);
        const out: FileInfo[] = [];
        for await (const [name, entry] of (handle as unknown as AsyncIterable<[string, FileSystemHandle]>)) {
          const child = `${path.replace(/\/$/, "")}/${name}`;
          if (entry.kind === "file") {
            const f = await (entry as FileSystemFileHandle).getFile();
            out.push({ name, path: child, kind: "file", size: f.size, mtimeMs: f.lastModified });
          } else out.push({ name, path: child, kind: "directory", size: 0, mtimeMs: 0 });
        }
        return ok(out);
      } catch (error) { return fromDom(error, path); }
    },
    readBinaryFile: (path: string): R<Uint8Array> => serial(path, async () => {
      try { return ok(new Uint8Array(await (await (await file(path, false)).getFile()).arrayBuffer())); } catch (error) { return fromDom(error, path); }
    }),
    readTextFile: (path: string): R<string> => serial(path, async () => {
      try { return ok(await (await (await file(path, false)).getFile()).text()); } catch (error) { return fromDom(error, path); }
    }),
    // WHY: only transfer freshly allocated buffers owned by opfs-fs so a caller's shared or reused Uint8Array is never detached.
    writeFile: (path: string, content: string | Uint8Array) =>
      typeof content === "string"
        ? write(path, { op: "write", data: textEncoder.encode(content), transfer: true })
        : write(path, { op: "write", data: content }),
    appendFile: (path: string, content: string | Uint8Array) =>
      write(path, { op: "append", data: typeof content === "string" ? textEncoder.encode(content) : content.slice(), transfer: true }),
    truncateFile: (path: string, size: number) => write(path, { op: "truncate", size }),
    flushFile: (path: string): R<void> => serial(path, async () => {
      if (!worker) return ok(undefined);
      const response = await postToWorker({ op: "flush", path: normPath(path) }, path);
      return response.error ? fromDom(response.error, path) : ok(undefined);
    }),
    flushDir: async () => ok(undefined),
    renameFile: (source: string, destination: string): R<void> => {
      const src = normPath(source);
      const dst = normPath(destination);
      return serialPaths([src, dst], async () => {
        await releaseWorker([src, dst]);
        try {
          const handle = await file(src, false);
          const target = parts(dst);
          const name = target.pop()!;
          await (handle as unknown as { move(d: FileSystemDirectoryHandle, n: string): Promise<void> }).move(await dir(target, true), name);
          return ok(undefined);
        } catch (error) { return fromDom(error, source); }
      });
    },
    remove: (path: string, options?: { recursive?: boolean; force?: boolean }): R<void> => {
      const target = normPath(path);
      return serialPaths([target], async () => {
        await releaseWorker([target]);
        const segments = parts(target);
        const name = segments.pop()!;
        try { await (await dir(segments, false)).removeEntry(name, { recursive: !!options?.recursive }); return ok(undefined); } catch (error) {
          const result = fromDom<void>(error, path);
          return !result.ok && result.error.code === "not_found" && options?.force ? ok(undefined) : result;
        }
      });
    },
    async exists(path: string) {
      try { await file(path, false); return ok(true); } catch { try { await dir(parts(path), false); return ok(true); } catch { return ok(false); } }
    },
    fileInfo: (path: string): R<FileInfo> => serial(path, async () => {
      try {
        const f = await (await file(path, false)).getFile();
        return ok({ name: parts(path).at(-1)!, path, kind: "file", size: f.size, mtimeMs: f.lastModified });
      } catch (error) { return fromDom(error, path); }
    }),
    canonicalPath: async (path: string) => ok(path),
    openTextLineReader: unsupported,
    readTextLines: unsupported,
    openBinaryReader: unsupported,
    openDirReader: unsupported,
    watch: unsupported,
    createTempDir: unsupported,
    createTempFile: unsupported,
    cleanup: async (_context: Context) => {
      await serialPaths(["/"], () => releaseWorker(undefined, true));
    },
  } as FileSystem;
}
