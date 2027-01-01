import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createAssistantMessageEventStream, type Api, type AssistantMessage, type ImageContent, type Message, type Model, type TextContent, type ToolResultMessage } from "@earendil-works/pi-ai";
import { openNodeJsonlStorage } from "@earendil-works/pi-durable/storage/jsonl/node";
import { Type } from "typebox";
import { assistantReply, fixtureModel, makeLoop, makeModels, type SessionModule } from "../../scripts/acceptance/fixtures/agent-session.js";
import { loadBundled } from "../../scripts/checks/bundled.js";
import { createReadAttachmentTool } from "./attached-files.js";
import { ContextFit, earlierResultContent, RUN_CONTEXT_HEADER } from "./context-fit.js";
import { runStartIndex, seenThisRun } from "./fact-check.js";
import { GoalLedger } from "./goal-ledger.js";
import {
  base64DecodedBytes,
  collectToolImageKeys,
  EXTERNAL_TOOL_IMAGE_MIN_CHARS,
  externalizeToolImages,
  formatToolImageRef,
  hydrateContentParts,
  hydrateToolImages,
  isToolImageRefPart,
  parseToolImageRef,
  type ToolImageBlob,
  type ToolImageStore,
} from "./tool-image-ref.js";

function createMemoryToolImageStore() {
  const blobs = new Map<string, ToolImageBlob>();
  const puts: string[] = [];
  const gets: string[] = [];
  const deletes: string[] = [];
  const store: ToolImageStore = {
    async put(key, image) {
      puts.push(key);
      blobs.set(key, { ...image });
    },
    async get(key) {
      gets.push(key);
      return blobs.get(key) ?? null;
    },
    async delete(key) {
      deletes.push(key);
      blobs.delete(key);
    },
  };
  return { store, blobs, puts, gets, deletes };
}

function makeFakePngBase64(tag: string, chars = 48_000): string {
  const seed = Buffer.from(`PNG-${tag}-`).toString("base64").replace(/=+$/g, "");
  return seed.repeat(Math.ceil(chars / seed.length)).slice(0, chars);
}

function streamOne(reply: AssistantMessage) {
  const stream = createAssistantMessageEventStream();
  queueMicrotask(() => {
    stream.push({ type: "start", partial: { ...reply, content: [] } });
    stream.push({ type: "done", reason: reply.stopReason === "toolUse" ? "toolUse" : "stop", message: reply });
    stream.end();
  });
  return stream;
}

function toolCallReply(model: Model<Api>, toolCallId: string, name: string, args: Record<string, number> = {}): AssistantMessage {
  return {
    ...assistantReply(""),
    api: model.api,
    provider: model.provider,
    model: model.id,
    stopReason: "toolUse",
    content: [{ type: "toolCall", id: toolCallId, name, arguments: args }],
  };
}

test("tool-image-ref: 仅外置超阈值大图、内容哈希去重、写入失败安全回退与缺失 Blob 优雅降级", async () => {
  const { store, blobs, puts, gets } = createMemoryToolImageStore();
  const smallImg: ImageContent = { type: "image", data: "aW1hZ2U=", mimeType: "image/png" };
  const bigData = makeFakePngBase64("hero", EXTERNAL_TOOL_IMAGE_MIN_CHARS + 4096);
  const bigImg: ImageContent = { type: "image", data: bigData, mimeType: "image/png" };
  const label: TextContent = { type: "text", text: "截图完成" };

  const out = await externalizeToolImages([label, smallImg, bigImg, bigImg], store);
  assert.equal(out[0], label);
  assert.equal(out[1], smallImg, "小图保持内联不外置");
  const refA = parseToolImageRef(out[2]);
  const refB = parseToolImageRef(out[3]);
  assert.ok(refA && refB);
  assert.equal(refA.key, refB.key, "同内容图片应去重为同一个外置 key");
  assert.equal(refA.bytes, base64DecodedBytes(bigData));
  assert.equal(blobs.size, 1);
  assert.equal(puts.length, 2);

  const hydrated = await hydrateContentParts(out, store);
  assert.equal(gets.length, 1, "同一次水合内重复 key 只读一次存储");
  assert.deepEqual(hydrated[2], bigImg);
  assert.deepEqual(hydrated[3], bigImg);

  blobs.delete(refA.key);
  const missing = await hydrateContentParts(out, store);
  assert.equal(missing[2]?.type, "text", "缺失 Blob 必须退化为可读文本而非非法 ImageContent");
  assert.match((missing[2] as TextContent).text, /no longer available/);

  const failingStore: ToolImageStore = {
    put: async () => { throw new Error("quota exceeded"); },
    get: async () => null,
  };
  const fallback = await externalizeToolImages([bigImg], failingStore);
  assert.deepEqual(fallback, [bigImg], "存储写入失败时安全退回内联不丢图");

  assert.equal(parseToolImageRef({ type: "text", text: "[tool-image-ref:not-json]" }), null);
  assert.equal(parseToolImageRef({ type: "text", text: '[tool-image-ref:{"uri":"http://evil","key":"0123456789abcdef","mimeType":"image/png","bytes":1}]' }), null);
  assert.equal(parseToolImageRef({ type: "text", text: '[tool-image-ref:{"uri":"artifact://tool-image/zz","key":"zz","mimeType":"image/png","bytes":1}]' }), null);
  assert.equal(isToolImageRefPart(formatToolImageRef(refA)), true);
});

test("DurableAgentLoop + JsonlStorage: 工具大图外置瘦身 main.jsonl、当前轮水合、归档旧轮 0 水合、重启与旧内联历史兼容、删消息清理孤立 Blob", async () => {
  const { DurableAgentLoop } = await loadBundled<typeof import("./durable-loop.js")>("agent/src/durable-loop.ts");
  const dir = mkdtempSync(path.join(tmpdir(), "bys-tool-img-"));
  const { store, blobs, gets, deletes } = createMemoryToolImageStore();
  const img1 = makeFakePngBase64("shot1", 120_000);
  const img2 = makeFakePngBase64("shot2", 120_000);
  let activeImg = img1;
  let activeText = `第1轮正文:${"甲".repeat(26_000)}`;

  try {
    const model = { ...fixtureModel, input: ["text", "image"] as ("text" | "image")[], contextWindow: 1_000_000 };
    const seenRequests: Message[][] = [];
    let turnStep = 0;

    const makeLoopModels = () => makeModels(model, (_m: Model<Api>, context: { messages: Message[] }) => {
      seenRequests.push(context.messages.map(m => structuredClone(m)));
      turnStep += 1;
      if (turnStep === 1) return streamOne(toolCallReply(model, "call-shot-1", "take_shot", { n: 1 }));
      if (turnStep === 2) return streamOne({ ...assistantReply("第1轮看图结论"), api: model.api, provider: model.provider, model: model.id });
      if (turnStep === 3) return streamOne(toolCallReply(model, "call-shot-2", "take_shot", { n: 2 }));
      if (turnStep === 4) return streamOne({ ...assistantReply("第2轮看图结论"), api: model.api, provider: model.provider, model: model.id });
      return streamOne({ ...assistantReply("第3轮汇总结论"), api: model.api, provider: model.provider, model: model.id });
    });

    const shotTool = {
      name: "take_shot",
      label: "Take shot",
      description: "Capture synthetic screenshot",
      parameters: Type.Object({ n: Type.Number() }),
      execute: async () => ({
        content: [
          { type: "text" as const, text: activeText },
          { type: "image" as const, data: activeImg, mimeType: "image/png" },
        ],
        details: {},
      }),
    };

    const runCtx = (id: number) => ({
      beforeAgentStart: async () => ({
        systemPrompt: "sys",
        context: [JSON.stringify({ task: { runId: `shot-run-${id}`, goal: `看图${id}` } })],
      }),
    });

    let runNo = 0;
    const openLoop = async (storageDir: string, imageStore: ToolImageStore | undefined, legacyMessages?: Message[]) => DurableAgentLoop.open({
      sessionId: "img-conv",
      models: makeLoopModels(),
      model,
      tools: [shotTool],
      systemPrompt: "sys",
      appendPrompt: () => [],
      cwd: "/",
      extensionFactories: [api => {
        api.on("before_agent_start", async () => {
          runNo += 1;
          const content = (await runCtx(runNo).beforeAgentStart()).context[0]!;
          return { message: { customType: "run-context", content, display: false } };
        });
      }],
      openStorage: () => openNodeJsonlStorage(storageDir, BACKGROUND_CONTEXT),
      toolImageStore: imageStore,
      messages: legacyMessages,
    });

    const loop = await openLoop(dir, store);
    await loop.prompt("先截第一张图");

    const mainJsonlPath = path.join(dir, "main.jsonl");
    const mainJsonlAfterTurn1 = readFileSync(mainJsonlPath, "utf8");
    assert.ok(!mainJsonlAfterTurn1.includes(img1.slice(0, 64)), "main.jsonl 不得落盘 120KB 原始 base64 截图");
    assert.ok(mainJsonlAfterTurn1.includes("artifact://tool-image/"), "main.jsonl 应仅保存轻量外置图片引用");
    assert.ok(mainJsonlAfterTurn1.length < 70_000, `main.jsonl 应显著瘦身，实际 ${mainJsonlAfterTurn1.length} bytes`);
    assert.equal(blobs.size, 1);

    const turn1Memory = JSON.stringify(loop.agent.state.messages);
    assert.ok(!turn1Memory.includes(img1.slice(0, 64)), "DurableAgentLoop 内存消息不得常驻多 MB base64");
    const [key1] = [...collectToolImageKeys(loop.agent.state.messages)];
    assert.ok(key1);

    const reqAfterTool1 = seenRequests[1]!;
    const tr1 = reqAfterTool1.find((m): m is ToolResultMessage => m.role === "toolResult" && m.toolCallId === "call-shot-1");
    assert.ok(tr1?.content.some(part => part.type === "image" && part.data === img1), "当前活跃轮次发给模型前必须按需水合真实 ImageContent");

    const earlierRead = createReadAttachmentTool(
      () => [],
      undefined,
      () => true,
      async name => {
        const content = earlierResultContent(loop.agent.state.messages, name);
        return content ? hydrateContentParts(content, store) : content;
      },
    );
    const recoveredEarlier = await earlierRead.execute("r1", { name: "earlier:call-shot-1" }, undefined, undefined, undefined as never);
    assert.ok(recoveredEarlier.content.some(part => part.type === "image" && part.data === img1), "earlier:* 按需回读必须透明水合外置原图");

    const ledger = new GoalLedger();
    ledger.restore(loop.agent.state.messages);
    const seen = seenThisRun(await hydrateToolImages(loop.agent.state.messages.slice(runStartIndex(loop.agent.state.messages, "先截第一张图")) as Message[], store), "先截第一张图");
    assert.equal(seen.images.length, 1);
    assert.equal(seen.images[0]!.image.data, img1);
    assert.ok(!seen.text.includes("[tool-image-ref:"), "fact_check 文本切片不得夹带外置占位符");

    gets.length = 0;
    activeImg = img2;
    activeText = `第2轮正文:${"乙".repeat(26_000)}`;
    await loop.prompt("再截第二张图");

    const [key2] = [...collectToolImageKeys(loop.agent.state.messages)].filter(k => k !== key1);
    assert.ok(key2);
    assert.equal(blobs.size, 2);

    gets.length = 0;
    await loop.prompt("汇总前两轮结论");
    assert.ok(!gets.includes(key1), "真实 DurableAgentLoop 第 3 轮归档第 1 轮后，第 1 轮外置截图 0 次 store.get 水合");
    const reqTurn3 = seenRequests.at(-1)!;
    const tr1OnTurn3 = reqTurn3.find((m): m is ToolResultMessage => m.role === "toolResult" && m.toolCallId === "call-shot-1");
    assert.ok(tr1OnTurn3 && !tr1OnTurn3.content.some(part => part.type === "image"), "归档后的第 1 轮只发文本占位不带图像");

    loop.dispose();
    const reopened = await openLoop(dir, store);
    const reopenedKeys = collectToolImageKeys(reopened.agent.state.messages);
    assert.ok(reopenedKeys.has(key1) && reopenedKeys.has(key2), "重启恢复后外置引用保持完整且仍可回读");

    await reopened.replaceHistory([], { role: "user", text: "再截第二张图", fromEnd: 1 });
    assert.ok(deletes.includes(key2) && !blobs.has(key2), "局部删消息只删除失去引用的孤立外置图片 Blob");
    assert.ok(!deletes.includes(key1) && blobs.has(key1), "仍被保留历史引用的外置图片 Blob 不得误删");

    await reopened.replaceHistory([]);
    assert.ok(deletes.includes(key1), "清空会话历史时同步清理剩余外置图片 Blob");
    assert.equal(blobs.size, 0);
    reopened.dispose();

    const legacyDir = mkdtempSync(path.join(tmpdir(), "bys-tool-img-legacy-"));
    try {
      const legacyStore = createMemoryToolImageStore();
      const legacyImg = makeFakePngBase64("legacy", 60_000);
      const legacyHistory: Message[] = [
        { role: "user", timestamp: 1, content: "旧版提问" },
        { role: "toolResult", toolCallId: "old-1", toolName: "screenshot", isError: false, timestamp: 2, content: [{ type: "text", text: "旧截图" }, { type: "image", data: legacyImg, mimeType: "image/png" }] },
        { ...assistantReply("旧回答"), timestamp: 3 },
      ];
      const migrated = await openLoop(legacyDir, legacyStore.store, legacyHistory);
      const migratedJsonl = readFileSync(path.join(legacyDir, "main.jsonl"), "utf8");
      assert.ok(!migratedJsonl.includes(legacyImg.slice(0, 64)), "旧版 SessionLog 迁移进 OPFS 时同步外置大图");
      assert.equal(legacyStore.blobs.size, 1);
      const hydratedLegacy = await hydrateToolImages(migrated.agent.state.messages as Message[], legacyStore.store);
      const oldTr = hydratedLegacy.find((m): m is ToolResultMessage => m.role === "toolResult" && m.toolCallId === "old-1");
      assert.ok(oldTr?.content.some(part => part.type === "image" && part.data === legacyImg), "迁移后的旧图按需水合无损还原");
      migrated.dispose();

      const inlineDir = mkdtempSync(path.join(tmpdir(), "bys-tool-img-inline-"));
      try {
        const seedInline = await openLoop(inlineDir, undefined, legacyHistory);
        seedInline.dispose();
        const compatLoop = await openLoop(inlineDir, legacyStore.store);
        const compatHydrated = await hydrateToolImages(compatLoop.agent.state.messages as Message[], legacyStore.store);
        const compatTr = compatHydrated.find((m): m is ToolResultMessage => m.role === "toolResult" && m.toolCallId === "old-1");
        assert.ok(compatTr?.content.some(part => part.type === "image" && part.data === legacyImg), "已有旧版内联 base64 的 main.jsonl 保持 100% 向前兼容可读");
        compatLoop.dispose();
      } finally {
        rmSync(inlineDir, { recursive: true, force: true });
      }
    } finally {
      rmSync(legacyDir, { recursive: true, force: true });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("ContextFit 将外置工具图片与内联图片等同计重、截断保留引用并在归档时收拢为 earlier:*", () => {
  const model = { contextWindow: 1_000_000 } as Model<Api>;
  const ref = formatToolImageRef({
    uri: "artifact://tool-image/0123456789abcdef0123456789abcdef",
    key: "0123456789abcdef0123456789abcdef",
    mimeType: "image/png",
    bytes: 500_000,
  });
  const longToolResult: ToolResultMessage = {
    role: "toolResult",
    toolCallId: "clip-1",
    toolName: "fetch",
    isError: false,
    timestamp: 12,
    content: [{ type: "text", text: "正".repeat(20_000) }, ref],
  };
  const view = new ContextFit().fit([
    { role: "user", timestamp: 10, content: `${RUN_CONTEXT_HEADER}\n\n${JSON.stringify({ task: { runId: "r1", goal: "看图" } })}` },
    { role: "user", timestamp: 11, content: "帮我看图" },
    longToolResult,
  ], model, 0);
  const clipped = view[2] as ToolResultMessage;
  assert.ok(clipped.content.some(part => isToolImageRefPart(part)), "截断长文本工具结果时保留外置图片引用");
  assert.ok(!((clipped.content[0] as TextContent).text.includes("[tool-image-ref:")), "截断后的文本体不含外置图片占位符");
});

test("noteSavedFile 兼容无 content 的元数据 artifact 事件并仅在 deleted 时移除记录", async () => {
  type SessionInternals = {
    noteSavedFile(event: Record<string, unknown>, runId?: string | null): void;
    savedFiles: Map<string, { runId: string | null; chars: number; lines: number; savedAt: number }>;
  };
  const { BrowserAgentSession } = await loadBundled<SessionModule<SessionInternals>>("agent/src/session.ts");
  const session = new BrowserAgentSession(makeLoop(), null, { emit() {}, setStatus() {} }, makeModels(), 100, null, null);
  session.noteSavedFile({ kind: "artifact", action: "saved", filename: "shot.png", encoding: "base64", chars: 4096, lines: 0 }, "r1");
  assert.deepEqual(session.savedFiles.get("shot.png")?.chars, 4096);
  session.noteSavedFile({ kind: "artifact", action: "deleted", filename: "shot.png" }, "r1");
  assert.equal(session.savedFiles.has("shot.png"), false);
});
