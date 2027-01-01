import assert from "node:assert/strict";
import { test } from "node:test";
import type { AgentUiEvent, ToolName } from "../../shared/protocol.js";
import { createArtifactStore, createArtifactsTool } from "./artifacts-tool.js";
import { runBrowserProgram } from "./browser-program.js";

const SAMPLE_PNG_BASE64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

test("ArtifactStore.saveImage supports named .png with deliver control and names screenshots by time", () => {
  const events: AgentUiEvent[] = [];
  const store = createArtifactStore(event => events.push(event));

  const shot = store.saveImage(SAMPLE_PNG_BASE64);
  assert.match(shot.filename, /^截图-\d{8}-\d{6}\.png$/);
  assert.equal(store.isImage(shot.filename), true);
  assert.equal(events.length, 1);

  const hidden = store.saveImage(SAMPLE_PNG_BASE64, { filename: "card-01.png", deliver: false });
  assert.deepEqual(hidden, { filename: "card-01.png", overwritten: false, shown: false });
  assert.equal(store.isImage("card-01.png"), true);
  assert.equal(events.length, 1);

  const delivered = store.saveImage(SAMPLE_PNG_BASE64, { filename: "card-01.png", deliver: true });
  assert.deepEqual(delivered, { filename: "card-01.png", overwritten: true, shown: true });
  assert.equal(events.length, 2);
  assert.equal(events[1]?.kind, "artifact");
  if (events[1]?.kind === "artifact") {
    assert.equal(events[1].filename, "card-01.png");
    assert.equal(events[1].encoding, "base64");
  }

  assert.throws(() => {
    (store.saveImage as unknown as (b: string, o: { filename: string }) => unknown)(SAMPLE_PNG_BASE64, { filename: "card-01.jpg" });
  }, /\.png/);
});

test("artifacts command=render rasterizes HTML/SVG or existing source file and gates image return on modelSeesImages", async () => {
  const events: AgentUiEvent[] = [];
  const store = createArtifactStore(event => events.push(event));
  let seesImages = true;
  const seenRequests: Array<{ content: string; width?: number; height?: number; scale?: number }> = [];

  const tool = createArtifactsTool({
    store,
    renderImage: async (req: { content: string; width?: number; height?: number; scale?: number }) => {
      seenRequests.push(req);
      return { base64: SAMPLE_PNG_BASE64, width: req.width ?? 1080, height: req.height ?? 1350, bytes: 68 };
    },
    modelSeesImages: () => seesImages,
  } as Parameters<typeof createArtifactsTool>[0]);

  const r1 = await tool.execute("c1", {
    command: "render",
    filename: "card-01.png",
    content: "<div>Confused Deputy & Powerbox</div>",
    width: 1080,
    height: 1350,
    deliver: true,
  } as never, undefined, undefined, undefined as never);

  assert.equal(seenRequests.length, 1);
  assert.equal(store.isImage("card-01.png"), true);
  assert.equal(r1.content.length, 2);
  assert.equal(r1.content[1]?.type, "image");

  store.save("card-02.html", "<div>Jensen & Meckling</div>", false);
  seesImages = false;
  const r2 = await tool.execute("c2", {
    command: "render",
    filename: "card-02.png",
    source: "card-02.html",
    deliver: true,
  } as never, undefined, undefined, undefined as never);

  assert.equal(seenRequests.length, 2);
  assert.equal(seenRequests[1]?.content, "<div>Jensen & Meckling</div>");
  assert.equal(r2.content.length, 1);
  assert.equal(r2.content[0]?.type, "text");
});

test("browser_run supports browser.renderImage in a template loop without returning base64 to QuickJS", async () => {
  const rendered: Array<{ filename: string; content: string; width?: number; height?: number; deliver?: boolean }> = [];
  const res = await runBrowserProgram({
    code: `
      const cards = [
        { file: "card-01.png", title: "困惑代理人" },
        { file: "card-02.png", title: "Jensen & Meckling" },
      ];
      const out = [];
      for (const c of cards) {
        out.push(await browser.renderImage({
          filename: c.file,
          content: \`<section><h1>\${c.title}</h1></section>\`,
          width: 1080,
          height: 1350,
          deliver: true,
        }));
      }
      return out;
    `,
    call: async (_name: ToolName) => ({ ok: true }),
    renderImage: async (params: { filename: string; content: string; width?: number; height?: number; deliver?: boolean }) => {
      rendered.push(params);
      return { filename: params.filename, width: params.width ?? 1080, height: params.height ?? 1350, bytes: 1200, overwritten: false, shown: params.deliver === true };
    },
  } as Parameters<typeof runBrowserProgram>[0]);

  assert.equal(rendered.length, 2);
  assert.deepEqual(res.value, [
    { filename: "card-01.png", width: 1080, height: 1350, bytes: 1200, overwritten: false, shown: true },
    { filename: "card-02.png", width: 1080, height: 1350, bytes: 1200, overwritten: false, shown: true },
  ]);
  assert.equal(JSON.stringify(res.value).includes(SAMPLE_PNG_BASE64), false);
});

test("改文件时，新内容里的美元符号原样存下", async () => {
  const store = createArtifactStore(() => {});
  const run = (args: Record<string, unknown>) => createArtifactsTool({ store }).execute("c", args as never, undefined, undefined, undefined as never);
  await run({ command: "create", filename: "a.sh", content: "PRICE\nrest" });
  await run({ command: "update", filename: "a.sh", old_str: "PRICE", new_str: "echo $$ and $& and $'" });
  const saved = await run({ command: "get", filename: "a.sh" });
  assert.deepEqual(saved.content, [{ type: "text", text: "echo $$ and $& and $'\nrest" }]);
});

test("有一次没存上：说出来一次，之后存储好了就补存，也不再拦着别的操作", async () => {
  const saved: string[] = [], events: string[] = [];
  let broken = true;
  const store = createArtifactStore(event => { if (event.kind === "artifact") events.push(event.filename); }, {
    save: async (item: { filename: string }) => { if (broken) throw new Error("空间不够"); saved.push(item.filename); },
    delete: async () => {},
  } as never);
  store.save("a.txt", "甲", true);
  await assert.rejects(store.flush!(), /空间不够/);
  await store.flush!();
  store.save("b.txt", "乙", true);
  await assert.rejects(store.flush!(), /空间不够/);
  broken = false;
  await store.flush!();
  assert.deepEqual(saved.sort(), ["a.txt", "b.txt"]);
  assert.deepEqual(events.sort(), ["a.txt", "b.txt"]);
  store.save("c.txt", "丙", true);
  await store.flush!();
  assert.ok(saved.includes("c.txt"));
});

test("上一轮没存上的文件，下一轮补存时仍记在上一轮名下", async () => {
  const owners: unknown[] = [];
  let broken = true, run = "run-1";
  const store = createArtifactStore((_event, runId) => owners.push(runId), {
    save: async () => { if (broken) throw new Error("空间不够"); },
    delete: async () => {},
  } as never, [], () => run);
  store.save("a.txt", "甲", true);
  await assert.rejects(store.flush!(), /空间不够/);
  broken = false;
  run = "run-2";
  await store.flush!();
  assert.deepEqual(owners, ["run-1"]);
});

test("恢复对话后，工作文件仍然不显示，旧版已交付文件仍然可见", async () => {
  const saved: import("./artifacts-tool.js").ArtifactData[] = [];
  const store = createArtifactStore(() => {}, {
    load: async () => saved, save: async item => {saved.push(item);}, delete: async () => {},
  });
  store.save("scratch.txt", "A", false);
  store.save("public.txt", "A", true);
  await store.flush!();
  const visible: string[] = [];
  const restored = createArtifactStore(event => { if(event.kind==="artifact") visible.push(event.filename); },
    undefined, [...saved, {filename:"legacy.txt", content:"C"}]);
  for (const filename of restored.names()) restored.save(filename, "B");
  assert.deepEqual(visible, ["public.txt", "legacy.txt"]);
});

const TOTAL_MAX = 128_000_000;
const IMAGE_MAX = 8_000_000;
const FILES_MAX = 500;

test("会话里的文件有总量上限：满了明确拒绝，已有文件都不变，腾出地方后能继续存", async () => {
  const disk = new Map<string, string>();
  const store = createArtifactStore(() => {}, {
    load: async () => [],
    save: async item => { disk.set(item.filename, item.content); },
    delete: async filename => { disk.delete(filename); },
  });
  const full = "A".repeat(IMAGE_MAX);
  store.saveImage(full, { filename: "交付.png", deliver: true });
  for (let n = 1; n < TOTAL_MAX / IMAGE_MAX; n += 1) store.saveImage(full, { filename: `草稿-${n}.png`, deliver: false });
  const tool = createArtifactsTool({ store });
  const run = (args: Record<string, unknown>) => tool.execute("c", args as never, undefined, undefined, undefined as never);

  await assert.rejects(run({ command: "create", filename: "多出来.md", content: "x" }), (error: Error) => {
    assert.match(error.message, /多出来\.md 没有保存/);
    assert.match(error.message, /上限 128000000/);
    assert.match(error.message, /草稿-1\.png/);
    assert.doesNotMatch(error.message, /交付\.png/);
    return true;
  });
  assert.throws(() => store.saveImage(full), /没有保存/);
  await store.flush?.();
  assert.equal(store.get("多出来.md"), undefined);
  assert.equal(store.get("交付.png"), full);
  assert.equal(disk.size, 16);

  store.saveImage("BB", { filename: "草稿-1.png", deliver: false });
  await run({ command: "create", filename: "多出来.md", content: "x" });
  await run({ command: "delete", filename: "草稿-2.png" });
  store.saveImage(full, { filename: "新图.png", deliver: true });
  await store.flush?.();
  assert.equal(disk.get("多出来.md"), "x");
  assert.equal(disk.get("新图.png"), full);
});

test("会话里的文件有个数上限，满了仍可覆盖已有文件", () => {
  const store = createArtifactStore(() => {});
  for (let n = 0; n < FILES_MAX; n += 1) store.save(`${n}.txt`, "x");

  assert.throws(() => store.save("多一个.txt", "x"), /多一个\.txt 没有保存.*上限 500/);
  assert.equal(store.save("0.txt", "第二版").overwritten, true);
  assert.equal(store.names().length, FILES_MAX);
});

test("以前存下的文件超过总量也全部能读能删，只是不再增加", () => {
  const full = "A".repeat(IMAGE_MAX);
  const saved = Array.from({ length: 20 }, (_, n) => ({ filename: `旧图-${n}.png`, content: full, encoding: "base64" as const }));
  const store = createArtifactStore(() => {}, undefined, saved);

  assert.equal(store.names().length, 20);
  for (const item of saved) assert.equal(store.get(item.filename), full);
  assert.throws(() => store.save("新的.md", "x"), /新的\.md 没有保存/);
  assert.equal(store.saveImage(full, { filename: "旧图-0.png" }).overwritten, true);
  assert.equal(store.delete("旧图-1.png"), true);
  assert.equal(store.names().length, 19);
});

test("元数据索引模式：开会话零正文常驻、存图落盘即释放且广播不带 content、按需 read 回读", async () => {
  const disk = new Map<string, { content: string; encoding?: "base64"; shown?: boolean; thumbnail?: string }>();
  const events: AgentUiEvent[] = [];
  const fakeThumb = "data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=";

  const persistence: import("./artifacts-tool.js").ArtifactPersistence = {
    load: async () => [...disk.entries()].map(([filename, item]) => ({
      filename,
      encoding: item.encoding,
      bytes: item.content.length,
      chars: item.content.length,
      shown: item.shown,
      thumbnail: item.thumbnail,
    })),
    read: async filename => {
      const hit = disk.get(filename);
      return hit ? { filename, content: hit.content, encoding: hit.encoding, shown: hit.shown, thumbnail: hit.thumbnail } : undefined;
    },
    save: async item => {
      const thumbnail = item.encoding === "base64" ? fakeThumb : undefined;
      disk.set(item.filename, { content: item.content, encoding: item.encoding, shown: item.shown, thumbnail });
      return { filename: item.filename, encoding: item.encoding, bytes: item.bytes ?? item.content.length, chars: item.content.length, shown: item.shown, thumbnail };
    },
    delete: async filename => { disk.delete(filename); },
  };

  disk.set("history.png", { content: "H".repeat(2_000_000), encoding: "base64", shown: true, thumbnail: fakeThumb });
  const initialMeta = await persistence.load();
  const store = createArtifactStore(ev => events.push(ev), persistence, initialMeta);

  assert.equal(store.has?.("history.png"), true);
  assert.equal(store.isImage("history.png"), true);
  assert.equal(store.get("history.png"), undefined, "开会话时不把历史 2MB 图片塞进内存 Map");
  assert.equal(await store.read?.("history.png"), "H".repeat(2_000_000), "按需 read 从持久化层回读");
  assert.equal(store.get("history.png"), undefined, "回读图片后同样不常驻内存");

  const shotPayload = "S".repeat(1_500_000);
  for (let i = 1; i <= 3; i += 1) {
    store.saveImage(shotPayload, { filename: `shot-${i}.png`, deliver: true });
  }
  await store.flush?.();

  for (let i = 1; i <= 3; i += 1) {
    assert.equal(store.get(`shot-${i}.png`), undefined, "3 连截落盘后堆内存立刻释放 Base64");
    assert.equal(await store.read?.(`shot-${i}.png`), shotPayload);
  }
  assert.equal(events.length, 3);
  for (const ev of events) {
    assert.equal(ev.kind, "artifact");
    if (ev.kind === "artifact") {
      assert.equal(ev.content, undefined, "广播事件不再携带数 MB content");
      assert.equal(ev.thumbnail, fakeThumb);
      assert.ok((ev.bytes ?? 0) > 0);
    }
  }

  for (let i = 0; i < 12; i += 1) store.save(`note-${i}.txt`, `body-${i}`, true);
  await store.flush?.();
  assert.equal(store.get("note-0.txt"), undefined, "文本缓存受 LRU 上限裁剪");
  assert.equal(await store.read?.("note-0.txt"), "body-0", "被 LRU 淘汰的旧文本仍可按需回读");

  const tool = createArtifactsTool({
    store,
    renderImage: async () => ({ base64: SAMPLE_PNG_BASE64, width: 100, height: 100, bytes: 68 }),
    modelSeesImages: () => true,
  });
  const got = await tool.execute("g1", { command: "get", filename: "note-0.txt" } as never, undefined, undefined, undefined as never);
  assert.deepEqual(got.content, [{ type: "text", text: "body-0" }]);

  const rendered = await tool.execute("r1", { command: "render", filename: "out.png", content: "<div>hi</div>", deliver: true } as never, undefined, undefined, undefined as never);
  assert.equal(rendered.content.length, 2);
  assert.equal(rendered.content[1]?.type, "image");
  assert.equal(store.get("out.png"), undefined, "render 后即使返回图片给模型，堆内也不常驻");
});
