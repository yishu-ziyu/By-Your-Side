export type SyncHandle = {
  getSize(): number;
  write(buffer: Uint8Array, options: { at: number }): number;
  truncate(size: number): void;
  flush?(): void;
  close(): void;
};

export type OpfsWorkerRequest =
  | { id: number; op: "write"; path: string; data: Uint8Array }
  | { id: number; op: "append"; path: string; data: Uint8Array; reportAppendOffset?: true }
  | { id: number; op: "truncate"; path: string; size: number }
  | { id: number; op: "flush"; path: string }
  | { id: number; op: "release"; path?: string; paths?: string[]; all?: true };

export type OpfsWorkerResponse = { id: number; error?: { name: string; message: string } };
export type OpfsWorkerEvent = OpfsWorkerResponse | { id: number; appendOffset: number };

const DEFAULT_MAX_OPEN_HANDLES = 16;
const DEFAULT_IDLE_CLOSE_MS = 250;

function normalizePath(path: string): string {
  return `/${path.split("/").filter(Boolean).join("/")}`;
}

function matchesTarget(entryPath: string, target: string): boolean {
  return target === "/" || entryPath === target || entryPath.startsWith(`${target}/`);
}

function writeAll(handle: SyncHandle, data: Uint8Array, at: number): void {
  for (let done = 0; done < data.length;) {
    const n = handle.write(data.subarray(done), { at: at + done });
    if (n <= 0) throw new Error(`short write at ${at + done}`);
    done += n;
  }
}

export function createOpfsWorkerHandler(
  post: (event: OpfsWorkerEvent) => void,
  options: { maxHandles?: number; idleCloseMs?: number; getRoot?: () => Promise<FileSystemDirectoryHandle> } = {},
) {
  const maxHandles = options.maxHandles ?? DEFAULT_MAX_OPEN_HANDLES;
  const idleCloseMs = options.idleCloseMs ?? DEFAULT_IDLE_CLOSE_MS;
  const getRoot = options.getRoot ?? (() => navigator.storage.getDirectory());
  const dirCache = new Map<string, FileSystemDirectoryHandle>();
  const handleCache = new Map<string, SyncHandle>();
  let rootPromise: Promise<FileSystemDirectoryHandle> | null = null;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let inFlight = 0;
  let tail: Promise<void> = Promise.resolve();

  const clearIdleTimer = () => {
    if (idleTimer !== undefined) {
      clearTimeout(idleTimer);
      idleTimer = undefined;
    }
  };

  const closeHandle = (path: string) => {
    const handle = handleCache.get(path);
    if (!handle) return;
    handleCache.delete(path);
    try { handle.flush?.(); } catch { }
    try { handle.close(); } catch { }
  };

  const closeAllHandles = () => {
    clearIdleTimer();
    for (const path of [...handleCache.keys()]) closeHandle(path);
    dirCache.clear();
    rootPromise = null;
  };

  const scheduleIdleClose = () => {
    clearIdleTimer();
    if (idleCloseMs <= 0) {
      closeAllHandles();
      return;
    }
    idleTimer = setTimeout(() => {
      idleTimer = undefined;
      if (inFlight === 0) closeAllHandles();
    }, idleCloseMs);
  };

  const releasePaths = (paths: readonly string[]) => {
    const targets = paths.map(normalizePath);
    for (const cachedPath of [...handleCache.keys()]) {
      if (targets.some((target) => matchesTarget(cachedPath, target))) closeHandle(cachedPath);
    }
    for (const dirPath of [...dirCache.keys()]) {
      if (targets.some((target) => matchesTarget(dirPath, target))) dirCache.delete(dirPath);
    }
    if (targets.includes("/")) rootPromise = null;
  };

  const getDir = async (segments: readonly string[]): Promise<FileSystemDirectoryHandle> => {
    let dir = await (rootPromise ??= getRoot());
    let current = "";
    for (const segment of segments) {
      current = `${current}/${segment}`;
      let next = dirCache.get(current);
      if (!next) {
        next = await dir.getDirectoryHandle(segment, { create: true });
        dirCache.set(current, next);
      }
      dir = next;
    }
    return dir;
  };

  const openCached = async (path: string): Promise<SyncHandle> => {
    const cached = handleCache.get(path);
    if (cached) {
      handleCache.delete(path);
      handleCache.set(path, cached);
      return cached;
    }

    while (handleCache.size >= maxHandles) {
      const oldest = handleCache.keys().next().value;
      if (oldest === undefined) break;
      closeHandle(oldest);
    }

    const segments = path.split("/").filter(Boolean);
    const name = segments.pop()!;
    let file: FileSystemFileHandle;
    try {
      file = await (await getDir(segments)).getFileHandle(name, { create: true });
    } catch {
      // WHY: external directory removal invalidates cached handles; rebuild from OPFS root once.
      dirCache.clear();
      rootPromise = null;
      file = await (await getDir(segments)).getFileHandle(name, { create: true });
    }

    for (let waited = 0; ; waited += 50) {
      try {
        const handle = await (file as unknown as { createSyncAccessHandle(): Promise<SyncHandle> }).createSyncAccessHandle();
        handleCache.set(path, handle);
        return handle;
      } catch (error) {
        if ((error as { name?: string })?.name !== "NoModificationAllowedError" || waited >= 3000) throw error;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }
  };

  const run = async (req: OpfsWorkerRequest): Promise<void> => {
    if (req.op === "release") {
      if (req.all) closeAllHandles();
      else if (req.paths?.length) releasePaths(req.paths);
      else if (req.path) releasePaths([req.path]);
      return;
    }

    const path = normalizePath(req.path);
    if (req.op === "flush") {
      handleCache.get(path)?.flush?.();
      return;
    }

    const handle = await openCached(path);
    try {
      if (req.op === "write") {
        handle.truncate(0);
        writeAll(handle, req.data, 0);
      } else if (req.op === "append") {
        const appendOffset = handle.getSize();
        if (req.reportAppendOffset) post({ id: req.id, appendOffset } satisfies OpfsWorkerEvent);
        writeAll(handle, req.data, appendOffset);
      } else {
        handle.truncate(req.size);
      }
    } catch (error) {
      // WHY: an errored SyncAccessHandle may be invalidated or partially locked, so evict it before reporting failure.
      closeHandle(path);
      throw error;
    }
  };

  const dispatch = (req: OpfsWorkerRequest): Promise<void> => {
    inFlight += 1;
    clearIdleTimer();
    const next = tail.then(async () => {
      const response: OpfsWorkerResponse = { id: req.id };
      try {
        await run(req);
      } catch (error) {
        const e = error as { name?: string; message?: string };
        response.error = { name: e?.name ?? "Error", message: e?.message ?? String(error) };
      }
      post(response);
    }).finally(() => {
      inFlight -= 1;
      if (inFlight === 0 && (handleCache.size > 0 || dirCache.size > 0)) scheduleIdleClose();
    });
    tail = next.catch(() => {});
    return next;
  };

  return {
    dispatch,
    closeAllHandles,
    openHandleCount: () => handleCache.size,
    cachedDirCount: () => dirCache.size,
  };
}

if (typeof self !== "undefined" && typeof self.postMessage === "function") {
  const worker = createOpfsWorkerHandler((event) => self.postMessage(event));
  self.onmessage = (event: MessageEvent<OpfsWorkerRequest>) => {
    void worker.dispatch(event.data);
  };
}
