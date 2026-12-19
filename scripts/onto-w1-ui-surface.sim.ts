import assert from "node:assert/strict";
import { test } from "node:test";
import { RESUME_UNCONFIRMED } from "../shared/handoff-choice.js";
import type { TaskReceipt } from "../shared/task-actions.js";
import { toolEndForUi } from "../shared/user-facing.js";
import { receiptCopy } from "../extension/src/sidepanel/receipt-copy.js";
import * as tableChart from "../extension/src/shared/table-chart.js";

test("B5: hideTabIdText preserves bare business numbers colliding with openTabIds while stripping tab-context IDs", async () => {
  const prevChrome = (globalThis as { chrome?: unknown }).chrome;
  Object.defineProperty(globalThis, "chrome", {
    value: {
      tabs: {
        query: async () => [{ id: 12345678 }],
        onCreated: { addListener() {} },
        onRemoved: { addListener() {} },
      },
    },
    configurable: true,
  });

  try {
    const mod = await import("../extension/src/sidepanel/tab-id-text.js");
    await Promise.resolve();
    await Promise.resolve();

    assert.equal(mod.hideTabIdText("订单号 12345678，金额 12345678 元"), "订单号 12345678，金额 12345678 元");
    assert.equal(mod.hideTabIdText("12345678"), "12345678");
    assert.equal(mod.hideTabIdText("标题 (tab: 12345678)"), "标题");
    assert.equal(mod.hideTabIdText("标题 · tab 12345678"), "标题");
    assert.equal(mod.hideTabIdText("标签页 12345678 已打开"), "标签页已打开");
    assert.equal(mod.hideTabIdText("标题 (12345678)"), "标题");
    assert.equal(mod.hideTabIdText("标题 (87654321)"), "标题 (87654321)");
    assert.equal(TAB_HEADER_CHECK(mod), true);
  } finally {
    Object.defineProperty(globalThis, "chrome", { value: prevChrome, configurable: true });
  }
});

function TAB_HEADER_CHECK(mod: { hideTabIdText: (text: string, ids?: ReadonlySet<string>) => string }): boolean {
  return mod.hideTabIdText("订单 12345678", new Set(["12345678"])) === "订单 12345678";
}

test("parseTableRows handles embedded newlines and tabs without splitting cells across rows or columns", () => {
  const parseRows = (tableChart as Record<string, unknown>).parseTableRows as
    | ((rows: readonly (readonly string[])[]) => tableChart.SelectionTable | null)
    | undefined;

  assert.equal(typeof parseRows, "function", "应导出 parseTableRows");

  const parsed = parseRows!([
    ["项目", "数量"],
    ["甲\n（备注\tA）", "10"],
    ["乙", "20"],
  ]);

  assert.ok(parsed);
  assert.deepEqual(parsed.labels, ["甲 （备注 A）", "乙"]);
  assert.deepEqual(parsed.series[0]?.values, [10, 20]);

  const tsv = "季度\t2024财年\t2025财年\n北区\t10\t15\n南区\t20\t25\n合计\t30\t40";
  assert.deepEqual(
    parseRows!(tsv.split("\n").map((line) => line.split("\t"))),
    tableChart.parseSelectionTable(tsv),
  );
});

function makeReceipt(overrides: Partial<TaskReceipt>): TaskReceipt {
  return {
    requestId: "r1",
    conversationId: "c1",
    source: "text",
    action: "steer",
    runId: "run1",
    text: "改一下条件",
    targetTitle: "当前任务",
    status: "accepted",
    message: "已保存",
    updatedAt: 1,
    ...overrides,
  };
}

test("receiptCopy prefers structured queued status and taskState over legacy Chinese wording", () => {
  assert.equal(
    receiptCopy(makeReceipt({ status: "queued", message: "saved" }), "c1").summary,
    "修改已保存，点「交还」后生效",
  );
  assert.equal(
    receiptCopy(makeReceipt({ status: "accepted", taskState: "paused", message: "saved" }), "c1").summary,
    "修改已保存，点「交还」后生效",
  );
  assert.equal(
    receiptCopy(makeReceipt({ status: "accepted", taskState: "queued", message: "saved" }), "c1").summary,
    "修改已保存，点「交还」后生效",
  );
  assert.equal(
    receiptCopy(makeReceipt({ status: "accepted", taskState: "running", message: "修改已送达当前任务" }), "c1").summary,
    "修改已送达当前任务",
  );
  assert.equal(
    receiptCopy(makeReceipt({ status: "accepted", message: "修改已保存，继续后生效：改一下条件" }), "c1").summary,
    "修改已保存，点「交还」后生效",
  );
  const unconfirmed = receiptCopy(makeReceipt({ status: "accepted", taskState: "paused", message: `${RESUME_UNCONFIRMED}：超时` }), "c1");
  assert.equal(unconfirmed.collapsed, false);
  assert.equal(unconfirmed.summary, `${RESUME_UNCONFIRMED}：超时`);
});

test("toolEndForUi prefers structured pageTitle over regex scraping resultText", () => {
  const result = toolEndForUi({
    kind: "tool_end",
    name: "navigate",
    isError: false,
    pageTitle: "结构化标题",
    resultText: "Navigation result: https://a.b — 正则标题; document: x",
  } as Parameters<typeof toolEndForUi>[0] & { pageTitle?: string });

  assert.equal(result.pageTitle, "结构化标题");
  assert.equal(
    toolEndForUi({
      kind: "tool_end",
      name: "navigate",
      isError: false,
      resultText: "Navigation result: https://a.b — 差旅制度; document: x",
    }).pageTitle,
    "差旅制度",
  );
});

test("answer-cards uses explicit fresh-mount tokens, stable slot keys, and structured submitted form state", async () => {
  const prevChrome = (globalThis as { chrome?: unknown }).chrome;
  const prevResizeObserver = (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
  const prevAddEventListener = (globalThis as { addEventListener?: unknown }).addEventListener;
  const prevPerformance = (globalThis as { performance?: unknown }).performance;
  const prevLocation = (globalThis as { location?: unknown }).location;
  const prevDocument = (globalThis as { document?: unknown }).document;
  const prevMutationObserver = (globalThis as { MutationObserver?: unknown }).MutationObserver;

  let now = 1000;
  const store = new Map<string, unknown>([["sideagent_mini_apps", false]]);
  Object.defineProperty(globalThis, "location", { value: { search: "", href: "chrome-extension://test/sidepanel.html" }, configurable: true });
  Object.defineProperty(globalThis, "document", {
    value: {
      querySelectorAll: () => [],
      createElement: (tag: string) => ({
        tagName: tag.toUpperCase(),
        className: "",
        textContent: "",
        dataset: {},
        style: {},
        hidden: false,
        title: "",
        children: [] as unknown[],
        setAttribute() {},
        replaceChildren(...nodes: unknown[]) { this.children = nodes; },
        addEventListener() {},
      }),
      createElementNS: () => ({}),
    },
    configurable: true,
  });
  Object.defineProperty(globalThis, "performance", { value: { now: () => now }, configurable: true });
  Object.defineProperty(globalThis, "ResizeObserver", { value: class { observe() {} unobserve() {} disconnect() {} }, configurable: true });
  Object.defineProperty(globalThis, "MutationObserver", { value: class { observe() {} disconnect() {} }, configurable: true });
  Object.defineProperty(globalThis, "addEventListener", { value: () => {}, configurable: true });
  Object.defineProperty(globalThis, "chrome", {
    value: {
      tabs: { onActivated: { addListener() {} }, onUpdated: { addListener() {} }, query: async () => [] },
      storage: {
        local: {
          get: async (keys: string | string[]) => {
            const list = Array.isArray(keys) ? keys : [keys];
            return Object.fromEntries(list.filter((k) => store.has(k)).map((k) => [k, store.get(k)]));
          },
          set: async (obj: Record<string, unknown>) => {
            for (const [k, v] of Object.entries(obj)) store.set(k, v);
          },
          getKeys: async () => [...store.keys()],
          remove: async (keys: string | string[]) => {
            for (const k of Array.isArray(keys) ? keys : [keys]) store.delete(k);
          },
        },
        onChanged: { addListener() {} },
      },
      runtime: { getURL: (p: string) => p },
    },
    configurable: true,
  });

  try {
    const cards = await import("../extension/src/sidepanel/answer-cards.js") as Record<string, unknown>;
    const consumeFreshApp = cards.consumeFreshApp as ((box: HTMLElement) => boolean) | undefined;
    const markFreshApp = cards.markFreshApp as (target?: HTMLElement) => void;
    const renderAnswerHtml = cards.renderAnswerHtml as (text: string, renderProse: (md: string) => string) => string;
    const slotKeysFor = cards.slotKeysFor as ((card: HTMLElement, conversationId?: string) => string[]) | undefined;
    const readCardState = cards.readCardState as ((card: HTMLElement, conversationId?: string) => Promise<Record<string, unknown> | undefined>) | undefined;
    const mountApp = cards.mountApp as ((box: HTMLElement, say: (text: string) => boolean | void) => Promise<void>) | undefined;
    const isCardState = cards.isCardState as ((v: unknown) => boolean) | undefined;
    const answeredFrom = cards.answeredFrom as ((card: HTMLElement, submitted?: Record<string, string>) => Map<string, string> | null) | undefined;

    assert.equal(typeof consumeFreshApp, "function", "应导出 consumeFreshApp");
    assert.equal(typeof slotKeysFor, "function", "应导出 slotKeysFor");
    assert.equal(typeof readCardState, "function", "应导出 readCardState");
    assert.equal(typeof mountApp, "function", "应导出 mountApp");
    assert.equal(typeof isCardState, "function", "应导出 isCardState");
    assert.equal(typeof answeredFrom, "function", "应导出 answeredFrom");

    const boxA = { dataset: {} } as unknown as HTMLElement;
    const boxB = { dataset: {} } as unknown as HTMLElement;
    markFreshApp(boxA);
    now += 60_000;
    assert.equal(consumeFreshApp!(boxB), false);
    assert.equal(consumeFreshApp!(boxA), true);
    assert.equal(consumeFreshApp!(boxA), false);

    markFreshApp();
    const freshHtml = renderAnswerHtml('<app title="工具"><div>hi</div></app>', (md) => md);
    const replayHtml = renderAnswerHtml('<app title="工具"><div>hi</div></app>', (md) => md);
    const nonce = /data-app-fresh="([^"]+)"/.exec(freshHtml)?.[1];
    assert.ok(nonce, "markFreshApp() 后首次渲染的闭合 <app> 应携带不可伪造的挂载令牌");
    assert.equal(/data-app-fresh=/.test(replayHtml), false, "紧随其后的历史卡片不应继承 fresh 标记");
    now += 60_000;
    const forged = { dataset: { appFresh: "forged-token" } } as unknown as HTMLElement;
    const live = { dataset: { appFresh: nonce } } as unknown as HTMLElement;
    assert.equal(consumeFreshApp!(forged), false);
    assert.equal(consumeFreshApp!(live), true);
    assert.equal(consumeFreshApp!(live), false);

    const userMsg = { matches: (sel: string) => sel === ".msg.user", textContent: "查订阅" };
    const msg = {
      dataset: { deliveryId: "dlv-42", historySeqs: "9,10" },
      previousElementSibling: userMsg,
    };
    const cardEl = {
      dataset: { gcCard: "k1" },
      closest: () => msg,
    } as unknown as HTMLElement;
    const keys = slotKeysFor!(cardEl, "conv1");
    assert.ok(Array.isArray(keys), "slotKeysFor 应返回按优先级排列的候选键数组");
    assert.equal(keys[0], "conv1:k1:d:dlv-42");
    assert.equal(keys[1], "conv1:k1:h:9");
    assert.ok(keys[2]?.startsWith("conv1:k1:") && keys[2] !== keys[0] && keys[2] !== keys[1]);

    store.set("answerCard:default:k1:h:9", { at: 42, submitted: { 备注: "流式已保存" }, app: "state-1" });
    const upgraded = await readCardState!(cardEl, "default");
    assert.equal((upgraded?.submitted as Record<string, string> | undefined)?.备注, "流式已保存");
    assert.equal(upgraded?.app, "state-1");

    const offCard = {
      dataset: { gcCard: "off-card" },
      closest: () => ({ dataset: { deliveryId: "dlv-off" }, previousElementSibling: null }),
      querySelectorAll: () => [],
    } as unknown as HTMLElement;
    const offHolder = { children: [] as unknown[], replaceChildren(...nodes: unknown[]) { this.children = nodes; } };
    const offBox = {
      isConnected: true,
      dataset: { appTitle: "历史工具" },
      closest: () => offCard,
      querySelector: () => offHolder,
    } as unknown as HTMLElement;
    await mountApp!(offBox, () => true);
    assert.equal(store.has("answerCard:default:off-card:d:dlv-off"), true, "开关关闭时遇到历史 <app> 也应登记槽位");
    assert.equal((offHolder.children[0] as { className?: string } | undefined)?.className, "gc-app-off", "开关关闭时应渲染关闭提示");

    assert.equal(isCardState!({ at: 1, submitted: { 备注: "甲：乙；丙" } }), true);
    assert.equal(isCardState!({ at: 1, submitted: { 备注: 123 } }), false);

    const fieldCard = {
      querySelectorAll: () => [{ dataset: { gcLabel: "备注" } }],
      closest: () => ({
        nextElementSibling: {
          matches: (sel: string) => sel === ".msg.user",
          querySelector: () => ({ textContent: "备注：旧文本" }),
          nextElementSibling: null,
        },
      }),
    } as unknown as HTMLElement;
    const structured = answeredFrom!(fieldCard, { 备注: "甲：乙；丙" });
    assert.equal(structured?.get("备注"), "甲：乙；丙");
    const legacy = answeredFrom!(fieldCard);
    assert.equal(legacy?.get("备注"), "旧文本");
  } finally {
    Object.defineProperty(globalThis, "chrome", { value: prevChrome, configurable: true });
    Object.defineProperty(globalThis, "ResizeObserver", { value: prevResizeObserver, configurable: true });
    Object.defineProperty(globalThis, "addEventListener", { value: prevAddEventListener, configurable: true });
    Object.defineProperty(globalThis, "performance", { value: prevPerformance, configurable: true });
    Object.defineProperty(globalThis, "location", { value: prevLocation, configurable: true });
    Object.defineProperty(globalThis, "document", { value: prevDocument, configurable: true });
    Object.defineProperty(globalThis, "MutationObserver", { value: prevMutationObserver, configurable: true });
  }
});

test("mountApp blocks historical <app> auto-read after h:<seq> upgrades to d:<deliveryId>", async () => {
  const prevChrome = (globalThis as { chrome?: unknown }).chrome;
  const prevResizeObserver = (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
  const prevAddEventListener = (globalThis as { addEventListener?: unknown }).addEventListener;
  const prevLocation = (globalThis as { location?: unknown }).location;
  const prevDocument = (globalThis as { document?: unknown }).document;
  const prevMutationObserver = (globalThis as { MutationObserver?: unknown }).MutationObserver;
  const prevWindow = (globalThis as { window?: unknown }).window;

  const store = new Map<string, unknown>([
    ["sideagent_mini_apps", true],
    ["answerCard:default:app-1:h:9", { at: 100 }],
  ]);
  const windowListeners = new Map<string, Array<(ev: unknown) => void>>();
  let sendMessageCalls = 0;
  const barNotes: string[] = [];
  const replies: unknown[] = [];
  const fakeWindow = {
    innerHeight: 800,
    addEventListener(type: string, fn: (ev: unknown) => void) {
      const list = windowListeners.get(type) ?? [];
      list.push(fn);
      windowListeners.set(type, list);
    },
    removeEventListener() {},
  };
  const makeEl = (tag: string) => ({
    tagName: tag.toUpperCase(),
    className: "",
    textContent: "",
    dataset: {} as Record<string, string>,
    style: {} as Record<string, string>,
    hidden: false,
    title: "",
    src: "",
    contentWindow: { postMessage(msg: unknown) { replies.push(msg); } },
    children: [] as Array<{ textContent?: string }>,
    setAttribute() {},
    removeAttribute() {},
    addEventListener() {},
    append(...nodes: Array<{ textContent?: string }>) { this.children.push(...nodes); },
    replaceChildren(...nodes: Array<{ textContent?: string }>) {
      this.children = nodes;
      if (this === bar) barNotes.push(nodes.map((n) => n.textContent ?? "").join(""));
    },
    querySelectorAll: () => [],
  });
  const bar = makeEl("div");
  const holder = makeEl("div");
  Object.defineProperty(globalThis, "window", { value: fakeWindow, configurable: true });
  Object.defineProperty(globalThis, "location", { value: { search: "", href: "chrome-extension://test/sidepanel.html" }, configurable: true });
  Object.defineProperty(globalThis, "document", { value: { querySelectorAll: () => [], createElement: makeEl, createElementNS: () => ({}) }, configurable: true });
  Object.defineProperty(globalThis, "ResizeObserver", { value: class { observe() {} unobserve() {} disconnect() {} }, configurable: true });
  Object.defineProperty(globalThis, "MutationObserver", { value: class { observe() {} disconnect() {} }, configurable: true });
  Object.defineProperty(globalThis, "addEventListener", { value: () => {}, configurable: true });
  Object.defineProperty(globalThis, "chrome", {
    value: {
      tabs: {
        onActivated: { addListener() {} },
        onUpdated: { addListener() {} },
        query: async () => [{ id: 7, url: "https://example.com/article" }],
      },
      scripting: {
        executeScript: async () => [{ documentId: "doc-1", result: "https://example.com/article" }],
      },
      storage: {
        local: {
          get: async (keys: string | string[]) => {
            const list = Array.isArray(keys) ? keys : [keys];
            return Object.fromEntries(list.filter((k) => store.has(k)).map((k) => [k, store.get(k)]));
          },
          set: async (obj: Record<string, unknown>) => {
            for (const [k, v] of Object.entries(obj)) store.set(k, v);
          },
          getKeys: async () => [...store.keys()],
          remove: async () => {},
        },
        onChanged: { addListener() {} },
      },
      runtime: {
        getURL: (p: string) => p,
        sendMessage: async () => { sendMessageCalls += 1; return { ok: true, value: { title: "secret", text: "secret", sections: [] } }; },
      },
    },
    configurable: true,
  });

  try {
    const cards = await import("../extension/src/sidepanel/answer-cards.js?replay=1") as {
      mountApp: (box: HTMLElement, say: (text: string) => boolean | void) => Promise<void>;
    };
    const msg = { dataset: { deliveryId: "dlv-9", historySeqs: "9,10" }, previousElementSibling: null };
    const card = { dataset: { gcCard: "app-1" }, closest: () => msg, querySelectorAll: () => [] } as unknown as HTMLElement;
    const box = {
      isConnected: true,
      dataset: { appTitle: "文章助手", app: encodeURIComponent("<script></script>") },
      hasAttribute: () => false,
      closest: () => card,
      querySelector: (sel: string) => (sel === ":scope > .gc-app-frame" ? holder : sel === ":scope > .gc-app-bar" ? bar : null),
    } as unknown as HTMLElement;

    await cards.mountApp(box, () => true);
    const frame = holder.children[0] as { contentWindow: unknown };
    const listener = windowListeners.get("message")?.[0];
    assert.ok(listener, "mountApp 应注册 message 监听器");
    listener({ source: frame.contentWindow, data: { miniApp: "page", op: "read", id: 1 } });
    await new Promise((resolve) => setTimeout(resolve, 20));

    assert.equal(sendMessageCalls, 0, "升级后的历史 <app> 不应绕过门禁自动读当前页");
    assert.ok(barNotes.some((t) => t.includes("这个工具要读当前页面。")), `应弹出读取确认条，实际：${JSON.stringify(barNotes)}`);
    assert.deepEqual(replies[0], { miniAppReply: 1, ok: false, error: "等你点「读取」" });
  } finally {
    Object.defineProperty(globalThis, "chrome", { value: prevChrome, configurable: true });
    Object.defineProperty(globalThis, "ResizeObserver", { value: prevResizeObserver, configurable: true });
    Object.defineProperty(globalThis, "addEventListener", { value: prevAddEventListener, configurable: true });
    Object.defineProperty(globalThis, "location", { value: prevLocation, configurable: true });
    Object.defineProperty(globalThis, "document", { value: prevDocument, configurable: true });
    Object.defineProperty(globalThis, "window", { value: prevWindow, configurable: true });
    Object.defineProperty(globalThis, "MutationObserver", { value: prevMutationObserver, configurable: true });
  }
});
