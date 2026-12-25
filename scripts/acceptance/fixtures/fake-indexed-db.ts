type FakeRange = { lower: string; upper: string };

export function installFakeIndexedDb() {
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
