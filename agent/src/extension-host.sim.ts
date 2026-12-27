import assert from "node:assert/strict";
import { test } from "node:test";
import type { ImageContent } from "@earendil-works/pi-ai";
import { memoryDocument } from "../../scripts/acceptance/fixtures/memory-document.js";
import { RUN_CONTEXT_HEADER } from "./context-fit.js";
import { ExtensionHost, type HookMessage } from "./extension-host.js";
import { MemoryRuntime } from "./memory-runtime.js";
import { MemoryStore } from "./memory-store.js";
import { ProductContext } from "./product-context.js";
import { TaskProgress } from "./task-progress.js";

test("ExtensionHost.context 保持未改动消息与 ImageContent 对象引用身份，使下游 WeakMap 100% 命中", async () => {
  const progress = new TaskProgress("conv-identity");
  progress.request("核对多张截图");
  const productCtx = new ProductContext();
  productCtx.bind(() => progress.snapshot());

  const store = new MemoryStore(memoryDocument());
  const saved = (await store.applyDecision({
    action: "save",
    text: "回复保持简洁中文",
    evidence: "回复保持简洁中文",
    scope: { kind: "all" },
    targets: [],
    taskRequested: false,
    about: { longTerm: true, date: null, onlyThisTask: false, explicitRequest: true, dateIsTheTask: false },
  }, "回复保持简洁中文", "prev", () => true))[0]!;

  const runtime = new MemoryRuntime(store, "conv-identity", () => {});
  const host = new ExtensionHost({
    factories: [productCtx.extension(), runtime.extension()],
    allTools: () => [],
    activeToolNames: () => [],
    abort: () => {},
    onError: (_event, message) => { throw new Error(message); },
  });

  runtime.beginUserTurn("看一下这两张图", { tabId: 1, title: "Demo", url: "https://demo.example/" });
  const started = await host.beforeAgentStart("看一下这两张图", "base");

  const imgA: ImageContent = { type: "image", data: "aW1hZ2UtYQ==", mimeType: "image/png" };
  const imgB: ImageContent = { type: "image", data: "aW1hZ2UtYg==", mimeType: "image/png" };
  const runContextMsg: HookMessage = { role: "user", content: `${RUN_CONTEXT_HEADER}\n\n${started.context.join("\n\n")}` };
  const userImgMsg: HookMessage = { role: "user", content: [{ type: "text", text: "图一" }, imgA, imgB] as never };
  const input: readonly HookMessage[] = [runContextMsg, userImgMsg];

  const imageCache = new WeakMap<ImageContent, string>();
  const messageCache = new WeakMap<HookMessage, number>();
  imageCache.set(imgA, "hash-a");
  imageCache.set(imgB, "hash-b");
  messageCache.set(runContextMsg, 1);
  messageCache.set(userImgMsg, 2);

  for (let round = 0; round < 5; round += 1) {
    const out = await host.context(input);
    const outRunCtx = out.find(m => m.role === "user" && typeof m.content === "string" && m.content.startsWith(RUN_CONTEXT_HEADER));
    const outImgMsg = out.find(m => m.role === "user" && Array.isArray(m.content));
    assert.equal(outRunCtx, runContextMsg, "未撤回记忆时 run-context 消息对象身份必须保持一致");
    assert.equal(outImgMsg, userImgMsg, "用户带图消息对象身份必须保持一致");
    assert.equal(messageCache.get(outRunCtx!), 1);
    assert.equal(messageCache.get(outImgMsg!), 2);
    const parts = outImgMsg!.content as unknown as Array<{ type: string }>;
    assert.equal(parts[1], imgA, "ImageContent 引用身份不可被 structuredClone 破坏");
    assert.equal(parts[2], imgB);
    assert.equal(imageCache.get(parts[1] as ImageContent), "hash-a");
    assert.equal(imageCache.get(parts[2] as ImageContent), "hash-b");
  }

  await store.forget({ id: saved.id, expectedVersion: saved.version });
  const afterForget = await host.context(input);
  const scrubbedCtx = afterForget.find(m => m.role === "user" && typeof m.content === "string" && m.content.startsWith(RUN_CONTEXT_HEADER))!;
  const untouchedImgMsg = afterForget.find(m => m.role === "user" && Array.isArray(m.content))!;
  assert.notEqual(scrubbedCtx, runContextMsg, "记忆被忘掉后仅受影响消息按 copy-on-write 替换");
  assert.ok(!String(scrubbedCtx.content).includes(saved.text));
  assert.ok(String(runContextMsg.content).includes(saved.text), "原消息不得被原地篡改");
  assert.equal(untouchedImgMsg, userImgMsg, "未受影响的带图消息仍保持对象身份");
  assert.equal((untouchedImgMsg.content as unknown as Array<unknown>)[1], imgA);
  runtime.invalidateUserTurn();
});

test("ExtensionHost.context 保护输入外层数组不被钩子直接变更", async () => {
  const input: HookMessage[] = [{ role: "user", content: "原始消息" }];
  const host = new ExtensionHost({
    factories: [pi => {
      pi.on("context", event => ({
        messages: [...event.messages, { role: "user", content: "追加消息", timestamp: 2 }],
      }));
    }],
    allTools: () => [],
    activeToolNames: () => [],
    abort: () => {},
  });
  const out = await host.context(input);
  assert.equal(input.length, 1);
  assert.equal(out.length, 2);
  assert.equal(out[0], input[0]);
});
