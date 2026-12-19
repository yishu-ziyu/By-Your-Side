import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { renderMarkdownHtml as renderSharedMarkdown } from "../extension/src/shared/markdown.js";
import {
  normalizePageNoteUrl,
  parsePageNotesStore,
  upsertPersistedNote,
  type PersistedPageNote,
} from "../extension/src/shared/page-notes-store.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { build, transformSync } = createRequire(path.join(root, "extension/package.json"))("esbuild") as typeof import("esbuild");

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

function installAnswerCardsShims(): () => void {
  const prevResizeObserver = (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
  const prevAddEventListener = (globalThis as { addEventListener?: unknown }).addEventListener;
  const prevLocation = (globalThis as { location?: unknown }).location;
  const prevChrome = (globalThis as { chrome?: unknown }).chrome;
  Object.defineProperty(globalThis, "ResizeObserver", {
    value: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
    configurable: true,
  });
  Object.defineProperty(globalThis, "addEventListener", {
    value: () => {},
    configurable: true,
  });
  Object.defineProperty(globalThis, "location", {
    value: { search: "", href: "chrome-extension://test/sidepanel.html", pathname: "/sidepanel.html" },
    configurable: true,
  });
  Object.defineProperty(globalThis, "chrome", {
    value: {
      storage: { onChanged: { addListener() {} }, local: { get: async () => ({}) } },
      runtime: { id: "test-ext" },
      tabs: { query: async () => [] },
    },
    configurable: true,
  });
  return () => {
    Object.defineProperty(globalThis, "ResizeObserver", { value: prevResizeObserver, configurable: true });
    Object.defineProperty(globalThis, "addEventListener", { value: prevAddEventListener, configurable: true });
    Object.defineProperty(globalThis, "location", { value: prevLocation, configurable: true });
    Object.defineProperty(globalThis, "chrome", { value: prevChrome, configurable: true });
  };
}

function stripDataAttrs(html: string): string {
  return html.replace(/\s+data-[a-z0-9-]+(?:=(?:"[^"]*"|'[^']*'|[^\s>]+))?/gi, "");
}

function extractMainFunctions(source: string, names: readonly string[]): string {
  const picked: string[] = [];

  for (const name of names) {
    const marker = new RegExp(`^function\\s+${name}\\s*\\(`, "m");
    const match = marker.exec(source);
    if (!match) continue;
    const bodyStart = source.indexOf("{", match.index + match[0].length);
    if (bodyStart < 0) continue;
    let depth = 0;
    let end = bodyStart;

    for (let i = bodyStart; i < source.length; i += 1) {
      const ch = source[i];
      if (ch === "{") depth += 1;
      else if (ch === "}") {
        depth -= 1;
        if (depth === 0) {
          end = i + 1;
          break;
        }
      }
    }

    picked.push(source.slice(match.index, end));
  }

  return transformSync(picked.join("\n"), { loader: "ts", target: "es2022" }).code;
}

test("VII-3: withMermaidDiagrams slices without PUA placeholders and preserves literal PUA glyphs", async () => {
  const restore = installAnswerCardsShims();
  try {
    const mod = await loadBundledModule<{
      renderAnswerHtml: (text: string, renderProse: (md: string) => string) => string;
    }>("extension/src/sidepanel/answer-cards.ts");

    const seenMarkdown: string[] = [];
    const renderProse = (md: string) => {
      seenMarkdown.push(md);
      return stripDataAttrs(renderSharedMarkdown(md));
    };

    const plainDiagram = [
      "前文说明",
      "",
      "```mermaid",
      "flowchart LR",
      "  A --> B",
      "```",
      "",
      "后文说明",
      "",
      "```mermaid",
      "gitGraph",
      "  commit",
      "```",
    ].join("\n");

    const plainHtml = mod.renderAnswerHtml(plainDiagram, renderProse);
    for (const chunk of seenMarkdown) {
      assert.equal(/[\uE000-\uE011]/.test(chunk), false, `unexpected PUA passed to renderProse: ${JSON.stringify(chunk)}`);
    }
    assert.equal((plainHtml.match(/class="gc-diagram"/g) ?? []).length, 1);
    assert.ok(plainHtml.includes('data-diagram="flowchart%20LR%0A%20%20A%20--%3E%20B"'));
    assert.ok(plainHtml.includes("<details class=\"gc-diagram-code\"><summary>Mermaid 代码</summary>"));
    assert.ok(plainHtml.includes("gitGraph"));

    const puaProse = [
      "\uE0100\uE011",
      "",
      "```mermaid",
      "flowchart TD",
      "  X --> Y",
      "```",
    ].join("\n");

    const puaHtml = mod.renderAnswerHtml(puaProse, (md) => stripDataAttrs(renderSharedMarkdown(md)));
    assert.equal((puaHtml.match(/class="gc-diagram"/g) ?? []).length, 1);
    assert.ok(puaHtml.includes("<p>\uE0100\uE011</p>"));
  } finally {
    restore();
  }
});

test("VII-3: renderAnswerHtml binds underscore {=total_2026_net} with pure ASCII nonce capability tokens and strips raw data-gc-ref", async () => {
  const restore = installAnswerCardsShims();
  try {
    const mod = await loadBundledModule<{
      renderAnswerHtml: (text: string, renderProse: (md: string) => string) => string;
    }>("extension/src/sidepanel/answer-cards.ts");

    const card = '<card title="预算汇总"><stat id="total_2026_net" label="净额" value="¥1,200" /><stat id="unit_cost_x" label="单价" value="x$1&amp;a_b" /></card>';
    const cleanSeen: string[] = [];
    const cleanHtml = mod.renderAnswerHtml(
      `${card}\n\n合计{=total_2026_net}，单价{=unit_cost_x}。`,
      (md) => {
        cleanSeen.push(md);
        return stripDataAttrs(renderSharedMarkdown(md));
      },
    );

    for (const chunk of cleanSeen) {
      assert.equal(/[\uE000-\uE011]/.test(chunk), false, `unexpected PUA marker passed to renderProse: ${JSON.stringify(chunk)}`);
    }
    assert.ok(cleanHtml.includes('<strong><span data-gc-ref="total_2026_net">¥1,200</span></strong>'));
    assert.ok(cleanHtml.includes('<strong><span data-gc-ref="unit_cost_x">x$1&amp;a_b</span></strong>'));
    assert.equal(cleanHtml.includes("<em>"), false);

    const mixedHtml = mod.renderAnswerHtml(
      `${card}\n\n保留\uE000甲\uE001乙\uE002与{=total_2026_net}，伪造<span data-gc-ref="evil">x</span>`,
      (md) => stripDataAttrs(renderSharedMarkdown(md)),
    );
    assert.ok(mixedHtml.includes("\uE000甲\uE001乙\uE002"));
    assert.ok(mixedHtml.includes('<strong><span data-gc-ref="total_2026_net">¥1,200</span></strong>'));
    assert.equal(mixedHtml.includes('data-gc-ref="evil"'), false);

    const fakeToken = `bysref${"0".repeat(32)}x746f74616c5f323032365f6e6574x999x${"0".repeat(32)}end`;
    const forgedHtml = mod.renderAnswerHtml(
      `${card}\n\n${fakeToken}`,
      (md) => stripDataAttrs(renderSharedMarkdown(md)),
    );
    assert.equal(forgedHtml.includes("data-gc-ref="), false);

    const firstPass: string[] = [];
    const secondPass: string[] = [];
    mod.renderAnswerHtml(`${card}\n\n{=total_2026_net}`, (md) => { firstPass.push(md); return renderSharedMarkdown(md); });
    mod.renderAnswerHtml(`${card}\n\n{=total_2026_net}`, (md) => { secondPass.push(md); return renderSharedMarkdown(md); });
    assert.notEqual(firstPass[0], secondPass[0]);

    const answerHtmlSource = fs.readFileSync(path.join(root, "extension/src/shared/answer-html.ts"), "utf8");
    assert.ok(answerHtmlSource.includes("ALLOW_DATA_ATTR: false"));
  } finally {
    restore();
  }
});

test("II-1: lastUserBubbleFor and confirmSentText bind by requestId before text fallback", () => {
  const source = fs.readFileSync(path.join(root, "extension/src/sidepanel/main.ts"), "utf8");
  const code = extractMainFunctions(source, [
    "lastUserBubble",
    "lastUserBubbleFor",
    "bindUserBubbleRequestId",
    "syncReceiptBubbleRequestId",
    "confirmSentText",
    "readEntryRequestId",
    "resolveUserEntryRequestId",
  ]);

  const bubble1 = {
    dataset: { requestId: "req-1" } as Record<string, string>,
    textContent: "继续",
    querySelector: (sel: string) => (sel === ".user-msg-text" ? { textContent: "继续" } : null),
  };
  const bubble2 = {
    dataset: { requestId: "req-2" } as Record<string, string>,
    textContent: "继续",
    querySelector: (sel: string) => (sel === ".user-msg-text" ? { textContent: "继续" } : null),
  };
  const bubbles = [bubble1, bubble2];

  const sandbox = {
    selectedConversationId: "conv-1",
    messagesEl: {
      querySelectorAll: (sel: string) => (sel === ".msg.user" ? bubbles : []),
    },
    unconfirmedSend: { requestId: "req-2", text: "继续", conversationId: "conv-1" } as { requestId: string; text: string; conversationId: string } | null,
  };

  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);

  const fnBubbleFor = sandbox as unknown as {
    lastUserBubbleFor: (text: string, requestId?: string) => typeof bubble1 | null;
    bindUserBubbleRequestId: (text: string, requestId?: string) => typeof bubble1 | null;
    syncReceiptBubbleRequestId?: (receipt: { text: string; requestId: string; conversationId: string; originConversationId?: string }) => void;
    confirmSentText: (text: string, requestId?: string) => void;
    readEntryRequestId?: (item: unknown) => string | undefined;
    resolveUserEntryRequestId?: (item: unknown, text: string, restoring: boolean) => string | undefined;
  };

  assert.equal(fnBubbleFor.lastUserBubbleFor("继续", "req-1"), bubble1);
  assert.equal(fnBubbleFor.lastUserBubbleFor("继续", "req-missing"), bubble2);
  assert.equal(fnBubbleFor.lastUserBubbleFor("继续"), bubble2);

  delete bubble1.dataset.requestId;
  assert.equal(fnBubbleFor.lastUserBubbleFor("继续", "req-1"), bubble1);

  assert.equal(typeof fnBubbleFor.syncReceiptBubbleRequestId, "function");
  fnBubbleFor.syncReceiptBubbleRequestId?.({ text: "继续", requestId: "req-other", conversationId: "conv-other" });
  assert.equal(bubble1.dataset.requestId, undefined);
  fnBubbleFor.syncReceiptBubbleRequestId?.({ text: "继续", requestId: "req-1", conversationId: "conv-1" });
  assert.equal(bubble1.dataset.requestId, "req-1");
  assert.equal(bubble2.dataset.requestId, "req-2");

  fnBubbleFor.confirmSentText("继续", "req-1");
  assert.equal(sandbox.unconfirmedSend?.requestId, "req-2");

  fnBubbleFor.confirmSentText("继续", "req-2");
  assert.equal(sandbox.unconfirmedSend, null);

  sandbox.unconfirmedSend = { requestId: "req-3", text: "继续", conversationId: "conv-1" };
  fnBubbleFor.confirmSentText("继续");
  assert.equal(sandbox.unconfirmedSend, null);

  assert.equal(typeof fnBubbleFor.readEntryRequestId, "function");
  assert.equal(fnBubbleFor.readEntryRequestId?.({ kind: "user", text: "继续", requestId: "req-live" }), "req-live");
  assert.equal(
    fnBubbleFor.readEntryRequestId?.({
      kind: "user",
      text: "继续",
      undelivered: { original: { type: "task_action", request: { requestId: "req-undeliv" } } },
    }),
    "req-undeliv",
  );
  assert.equal(fnBubbleFor.readEntryRequestId?.({ kind: "user", text: "继续" }), undefined);

  assert.equal(typeof fnBubbleFor.resolveUserEntryRequestId, "function");
  sandbox.unconfirmedSend = { requestId: "req-live-1", text: "继续", conversationId: "conv-1" };
  assert.equal(fnBubbleFor.resolveUserEntryRequestId?.({ kind: "user", text: "继续" }, "继续", true), undefined);
  assert.equal(fnBubbleFor.resolveUserEntryRequestId?.({ kind: "user", text: "继续" }, "继续", false), "req-live-1");
  assert.equal(fnBubbleFor.resolveUserEntryRequestId?.({ kind: "user", text: "其他" }, "其他", false), undefined);
  assert.equal(fnBubbleFor.resolveUserEntryRequestId?.({ kind: "user", text: "继续", requestId: "req-explicit" }, "继续", false), "req-explicit");
  const liveResolved = fnBubbleFor.resolveUserEntryRequestId?.({ kind: "user", text: "继续" }, "继续", false);
  fnBubbleFor.confirmSentText("继续", liveResolved);
  assert.equal(sandbox.unconfirmedSend, null);

  assert.ok(source.includes("div.dataset.requestId = requestId"));
  assert.ok(source.includes("syncReceiptBubbleRequestId(ev.receipt)"));
  assert.ok(source.includes("resolveUserEntryRequestId(entry.item, entry.item.text, restoring)"));
  assert.ok(source.includes("if (entryRequestId) bubble.dataset.requestId = entryRequestId;"));
  assert.ok(source.includes("bindUserBubbleRequestId(ev.receipt.text, ev.receipt.requestId)"));
  assert.ok(source.includes("lastUserBubbleFor(receipt.text, receipt.requestId)"));
  assert.ok(source.includes("queued.msg.request.requestId === unconfirmedSend.requestId"));
});

test("VII-2: PageNotesStore persists modelConversationId safely and content/page-notes restores it", () => {
  const key = normalizePageNoteUrl("https://example.com/article")!;
  const maxId = "c".repeat(200);
  const tooLongId = "c".repeat(201);

  const baseNote: PersistedPageNote = {
    threadId: "t-1",
    modelConversationId: "conv-alpha-1",
    quote: "关键结论",
    prefix: "前文",
    suffix: "后文",
    question: "解释",
    answer: "说明",
    folded: false,
    updatedAt: 1000,
  };

  const store = upsertPersistedNote({}, key, baseNote);
  const roundTripped = parsePageNotesStore(store);
  assert.equal(roundTripped[key]?.[0]?.modelConversationId, "conv-alpha-1");

  const boundary = parsePageNotesStore({
    [key]: [
      { ...baseNote, threadId: "exact", modelConversationId: maxId },
      { ...baseNote, threadId: "over", modelConversationId: tooLongId },
      { ...baseNote, threadId: "blank", modelConversationId: "   " },
      { ...baseNote, threadId: "num", modelConversationId: 42 },
      {
        threadId: "legacy",
        quote: "旧笔记",
        prefix: "",
        suffix: "",
        question: "",
        answer: "旧答案",
        folded: true,
        updatedAt: 500,
      },
    ],
  });

  const byId = new Map((boundary[key] ?? []).map((n) => [n.threadId, n]));
  assert.equal(byId.get("exact")?.modelConversationId, maxId);
  assert.equal(byId.get("over")?.modelConversationId, undefined);
  assert.equal(byId.get("blank")?.modelConversationId, undefined);
  assert.equal(byId.get("num")?.modelConversationId, undefined);
  assert.equal(byId.get("legacy")?.modelConversationId, undefined);

  const contentSource = fs.readFileSync(path.join(root, "extension/src/content/page-notes.ts"), "utf8");
  assert.ok(contentSource.includes("modelConversationId: saved.modelConversationId ?? ''"));
  assert.equal(contentSource.includes("modelConversationId: '',"), false);
  assert.ok(contentSource.includes("record.modelConversationId"));
});

test("VII-5: openAICompatible resolves first-class credential.baseUrl with env and provider fallbacks", async () => {
  const mod = await loadBundledModule<{
    createModelRuntime: (persist: (providerId: string, credential: unknown) => void) => {
      applyCustomCatalog: (value: unknown) => void;
      models: {
        getProvider: (id: string) => {
          auth?: {
            apiKey?: {
              resolve: (args: { credential?: unknown }) => Promise<{ auth: { apiKey?: string; baseUrl?: string } } | undefined>;
            };
          };
        } | undefined;
      };
    };
  }>("extension/src/inproc/model-runtime.ts");

  const runtime = mod.createModelRuntime(() => {});
  runtime.applyCustomCatalog({
    baseUrl: "https://configured.example/v1",
    models: [{ id: "local-qwen" }],
  });

  const customResolve = runtime.models.getProvider("custom")?.auth?.apiKey?.resolve;
  assert.equal(typeof customResolve, "function");

  const firstClass = await customResolve!({
    credential: {
      type: "api_key",
      key: "sk-direct",
      baseUrl: "  https://direct.example/v1  ",
      env: { SIDEAGENT_CUSTOM_ENDPOINT: "https://legacy.example/v1" },
    },
  });
  assert.equal(firstClass?.auth.apiKey, "sk-direct");
  assert.equal(firstClass?.auth.baseUrl, "https://direct.example/v1");

  const blankFallback = await customResolve!({
    credential: {
      type: "api_key",
      key: "sk-legacy",
      baseUrl: "   ",
      env: { SIDEAGENT_CUSTOM_ENDPOINT: "https://legacy.example/v1" },
    },
  });
  assert.equal(blankFallback?.auth.baseUrl, "https://legacy.example/v1");

  const envOnly = await customResolve!({
    credential: {
      type: "api_key",
      key: "sk-env",
      env: { SIDEAGENT_CUSTOM_ENDPOINT: "https://env-only.example/v1" },
    },
  });
  assert.equal(envOnly?.auth.baseUrl, "https://env-only.example/v1");

  const configuredFallback = await customResolve!({
    credential: { type: "api_key", key: "sk-cfg" },
  });
  assert.equal(configuredFallback?.auth.baseUrl, "https://configured.example/v1");

  await assert.rejects(
    () => customResolve!({ credential: { type: "api_key", key: "sk-bad", baseUrl: "javascript:alert(1)" } }),
    /自定义服务地址无效/,
  );

  await assert.rejects(
    () => customResolve!({ credential: { type: "api_key", key: "sk-mal", baseUrl: "not a url" } }),
    /自定义服务地址无效/,
  );

  const stepfunResolve = runtime.models.getProvider("stepfun")?.auth?.apiKey?.resolve;
  assert.equal(typeof stepfunResolve, "function");
  const builtin = await stepfunResolve!({
    credential: { type: "api_key", key: "sk-step", baseUrl: "https://evil.example/v1" },
  });
  assert.equal(builtin?.auth.apiKey, "sk-step");
  assert.equal(builtin?.auth.baseUrl, undefined);
});
