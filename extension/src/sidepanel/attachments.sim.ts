import assert from "node:assert/strict";
import { test } from "node:test";

class DomStub {
  readonly tagName: string;
  className = "";
  textContent = "";
  title = "";
  alt = "";
  src = "";
  type = "";
  value = "";
  hidden = false;
  scrollWidth = 0;
  scrollTop = 0;
  offsetTop = 0;
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  classList = { add() {}, remove() {}, toggle() {} };
  children: DomStub[] = [];
  constructor(tag: string) { this.tagName = tag.toUpperCase(); }
  setAttribute() {}
  addEventListener() {}
  contains() { return false; }
  append(...items: DomStub[]) { this.children.push(...items); }
  appendChild(item: DomStub) { this.children.push(item); return item; }
  replaceChildren(...items: DomStub[]) { this.children = [...items]; }
  remove() {}
  scrollTo() {}
  focus() {}
  querySelector() { return null; }
  querySelectorAll() { return []; }
}

test("AttachmentsManager：草稿图片按 ObjectURL/缩略图预览不留重复 dataUrl，切 10 个会话 LRU 淘汰并 revokeObjectURL", async t => {
  const created: string[] = [];
  const revoked: string[] = [];
  let seq = 0;
  const realUrl = globalThis.URL;
  const prev = new Map(["document", "location", "URL", "requestAnimationFrame"].map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));

  Object.defineProperty(globalThis, "location", { configurable: true, value: { search: "" } });
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: {
      activeElement: null,
      createElement: (tag: string) => new DomStub(tag),
      createElementNS: (_ns: string, tag: string) => new DomStub(tag),
      addEventListener() {},
    },
  });
  Object.defineProperty(globalThis, "requestAnimationFrame", { configurable: true, value: () => 1 });
  Object.defineProperty(globalThis, "URL", {
    configurable: true,
    value: Object.assign(realUrl, {
      createObjectURL: () => { const url = `blob:att-${++seq}`; created.push(url); return url; },
      revokeObjectURL: (url: string) => { revoked.push(url); },
    }),
  });
  t.after(() => {
    for (const [k, d] of prev) if (d) Object.defineProperty(globalThis, k, d); else Reflect.deleteProperty(globalThis, k);
  });

  const { AttachmentsManager } = await import("./attachments.js");
  const mgr = new AttachmentsManager({
    composerEl: new DomStub("div") as never,
    stripEl: new DomStub("div") as never,
    quoteStripEl: new DomStub("div") as never,
    onQuoteOpen() {},
    onQuoteKeydown() {},
    inputEl: new DomStub("textarea") as never,
    attachBtn: new DomStub("button") as never,
    menuEl: new DomStub("div") as never,
    fileInputEl: new DomStub("input") as never,
  });

  const pngBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  const dataUrl = `data:image/png;base64,${pngBase64}`;

  for (let i = 1; i <= 10; i += 1) {
    const scope = `conv-${i}`;
    mgr.restore([], scope);
    await mgr.addFromDataUrl(dataUrl, `shot-${i}.png`, scope);
    const snap = mgr.snapshot(scope);
    assert.equal(snap.length, 1);
    assert.ok(snap[0]!.imageUrl?.startsWith("blob:att-"), "未生成微缩图时使用可回收 ObjectURL 而非重复 data: URL");
  }

  assert.equal(created.length, 10);
  assert.deepEqual(revoked, ["blob:att-1", "blob:att-2"], "切 10 个带图草稿会话时 LRU 淘汰最旧 2 个并立刻 revokeObjectURL");
  assert.equal(mgr.getAttachments("conv-1").length, 0);
  assert.equal(mgr.getAttachments("conv-2").length, 0);
  assert.equal(mgr.getAttachments("conv-10").length, 1);

  mgr.clear();
  assert.ok(revoked.includes("blob:att-10"), "clear 时释放当前会话图片 ObjectURL");

  mgr.resetAll("conv-fresh");
  assert.equal(revoked.length, 10, "resetAll 释放全部残留 ObjectURL，0 泄漏");
});
