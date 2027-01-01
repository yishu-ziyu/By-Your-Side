import assert from "node:assert/strict";
import { test } from "node:test";
import { writeArtifact } from "../shared/durable-store.js";

class StubEl {
  readonly tagName: string;
  className = "";
  textContent = "";
  title = "";
  alt = "";
  src = "";
  type = "";
  hidden = false;
  disabled = false;
  dataset: Record<string, string> = {};
  attrs: Record<string, string> = {};
  classList = { add() {}, remove() {}, toggle() {} };
  style = { setProperty() {} };
  children: StubEl[] = [];
  private listeners = new Map<string, Array<() => void>>();

  constructor(tag: string) { this.tagName = tag.toUpperCase(); }
  setAttribute(k: string, v: string) { this.attrs[k] = v; }
  removeAttribute(k: string) { if (k === "src") this.src = ""; delete this.attrs[k]; }
  append(...nodes: StubEl[]) { this.children.push(...nodes); }
  prepend(...nodes: StubEl[]) { this.children.unshift(...nodes); }
  replaceChildren(...nodes: StubEl[]) { this.children = [...nodes]; }
  remove() {}
  addEventListener(type: string, fn: () => void) { this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]); }
  click() { for (const fn of this.listeners.get("click") ?? []) fn(); }
  querySelectorAll(): StubEl[] { return []; }
  querySelector(selector: string): StubEl | null {
    const cls = selector.startsWith(".") ? selector.slice(1) : "";
    for (const child of this.children) {
      if (cls && child.className === cls) return child;
      const hit = child.querySelector(selector);
      if (hit) return hit;
    }
    return null;
  }
}

function setupHarness(t: { after(fn: () => void): void }) {
  const data = new Map<string, unknown>();
  const idbReads: string[] = [];
  const createdUrls: string[] = [];
  const revokedUrls: string[] = [];
  const sessionWrites: Record<string, unknown> = {};
  const openedTabs: string[] = [];

  const later = (value: unknown) => {
    const req: { result?: unknown; onsuccess?: () => void } = {};
    queueMicrotask(() => { req.result = value; req.onsuccess?.(); });
    return req;
  };
  const objectStore = {
    get: (key: string) => { idbReads.push(key); return later(data.get(key)); },
    put: (value: unknown, key: string) => { data.set(key, value); return later(key); },
    delete: (key: string) => { data.delete(key); return later(undefined); },
  };
  const db = {
    onclose: null as null | (() => void),
    transaction() {
      const tx: { oncomplete?: () => void; abort(): void; objectStore(): unknown } = { abort() {}, objectStore: () => objectStore };
      setImmediate(() => tx.oncomplete?.());
      return tx;
    },
  };

  const prev = new Map(["document", "chrome", "indexedDB", "IDBKeyRange", "URL"].map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  const realUrl = globalThis.URL;
  let seq = 0;
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: {
      createElement: (tag: string) => new StubEl(tag),
      createElementNS: (_ns: string, tag: string) => new StubEl(tag),
    },
  });
  Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: { open: () => later(db) } });
  Object.defineProperty(globalThis, "IDBKeyRange", { configurable: true, value: { bound: (lower: string, upper: string) => ({ lower, upper }) } });
  Object.defineProperty(globalThis, "chrome", {
    configurable: true,
    value: {
      runtime: { getURL: (p: string) => `chrome-extension://test/${p}` },
      storage: { session: { set: async (obj: Record<string, unknown>) => { Object.assign(sessionWrites, obj); }, remove: async (k: string) => { delete sessionWrites[k]; } } },
      tabs: { create: async (opts: { url: string }) => { openedTabs.push(opts.url); } },
    },
  });
  Object.defineProperty(globalThis, "URL", {
    configurable: true,
    value: Object.assign(realUrl, {
      createObjectURL: () => { const url = `blob:sim-${++seq}`; createdUrls.push(url); return url; },
      revokeObjectURL: (url: string) => { revokedUrls.push(url); },
    }),
  });
  t.after(() => {
    for (const [k, d] of prev) if (d) Object.defineProperty(globalThis, k, d); else Reflect.deleteProperty(globalThis, k);
  });

  return { data, idbReads, createdUrls, revokedUrls, sessionWrites, openedTabs };
}

test("ArtifactCards：折叠态用微缩略图零原图解码，展开按需建 ObjectURL，收起/切会话立即 revoke，打开只传轻量指针", async t => {
  const env = setupHarness(t);
  const { ArtifactCards } = await import("./artifact-card.js");
  const pngBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  const thumb = "data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=";

  await writeArtifact("conv-1", { filename: "shot-1.png", content: pngBase64, encoding: "base64", shown: true, thumbnail: thumb });
  env.idbReads.length = 0;

  const mounted: StubEl[] = [];
  const cards = new ArtifactCards(el => mounted.push(el as unknown as StubEl), () => "conv-1");
  cards.apply({ kind: "artifact", action: "saved", filename: "shot-1.png", encoding: "base64", bytes: 2_300_000, chars: 3_066_668, thumbnail: thumb });

  assert.equal(mounted.length, 1);
  const root = mounted[0]!;
  const img = root.querySelector(".artifact-preview")!;
  assert.equal(img.src, thumb, "折叠态直接渲染 144px 微缩略图");
  assert.equal(env.idbReads.length, 0, "带元数据与缩略图的广播在折叠态零 IDB 读取");
  assert.equal(env.createdUrls.length, 0, "折叠态不建原图 ObjectURL");

  const toggle = root.querySelector(".artifact-preview-toggle")!;
  toggle.click();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(env.createdUrls, ["blob:sim-1"]);
  assert.equal(img.src, "blob:sim-1", "展开后按需从 IDB Blob 建 ObjectURL 显示原图");

  toggle.click();
  assert.deepEqual(env.revokedUrls, ["blob:sim-1"], "收起立刻 revokeObjectURL");
  assert.equal(img.src, thumb, "收起后恢复微缩略图");

  toggle.click();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(env.createdUrls.length, 2);

  const openBtn = root.querySelector(".artifact-open")!;
  openBtn.click();
  await new Promise(resolve => setTimeout(resolve, 10));
  const storedValues = Object.values(env.sessionWrites);
  assert.equal(storedValues.length, 1);
  assert.equal(JSON.stringify(storedValues[0]).includes(pngBase64), false, "chrome.storage.session 只存轻量指针，不拷贝原图 Base64");
  assert.match(env.openedTabs[0]!, /conv=conv-1&name=shot-1\.png/);

  cards.reset();
  assert.deepEqual(env.revokedUrls, ["blob:sim-1", "blob:sim-2"], "切会话 reset 时立刻 revoke 展开态 ObjectURL");
});
