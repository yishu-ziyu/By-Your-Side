import assert from "node:assert/strict";
import { test } from "node:test";
import { NUDGE_PANEL_KEY, NUDGE_RESULTS_KEY, type StoredNudgeOffer } from "../shared/nudge.js";

type UpdatedListener = (tabId: number, change: { url?: string; status?: string; pinned?: boolean }, tab: MockTab) => void;
type ActivatedListener = (info: { tabId: number }) => void;
type TabIdListener = (tabId: number) => void;

interface MockTab {
  id: number;
  windowId: number;
  index: number;
  url: string;
  pendingUrl?: string;
  active: boolean;
  pinned: boolean;
  status: string;
}

interface Deferred<T = void> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

function deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

function makeOffer(id: string, tabId: number, links: Array<{ title: string; url: string }>): StoredNudgeOffer {
  const url = `https://repo.example/${id}`;
  return {
    conversationId: "conv-1",
    at: 1_700_000_000_000,
    requestedAt: 1_700_000_000_000,
    prompt: "准备卡上列出的入口。",
    url,
    tabId,
    card: {
      id,
      sentence: `这页的 ${links.length} 个阅读入口`,
      evidence: `README ${id}`,
      source: id,
      actionLabel: "准备",
      url,
      preparation: {
        memory: { id: `mem_${id}`, version: 1, text: "打开源码和文档" },
        links,
      },
    },
  };
}

function makeReceipt(
  id: string,
  tabs: Array<{ tabId: number; url?: string; actualUrl?: string; canUndo?: boolean; loaded?: boolean; closed?: boolean }>,
  state: "opening" | "opened" | "stopped" | "undone" = "opened",
): StoredNudgeOffer {
  const links = tabs.map((tab, idx) => ({ title: `Link ${idx}`, url: tab.url ?? `https://docs.example/${id}/${idx}` }));
  const offer = makeOffer(id, 100, links);
  return {
    ...offer,
    result: {
      state,
      message: state === "undone" ? "已收起新入口" : "已打开入口",
      clickedAt: 1_700_000_000_000,
      completedAt: state === "opening" ? undefined : 1_700_000_000_500,
      reused: [],
      opened: tabs.map((tab, idx) => ({
        title: `Link ${idx}`,
        url: tab.url ?? `https://docs.example/${id}/${idx}`,
        actualUrl: tab.actualUrl ?? tab.url ?? `https://docs.example/${id}/${idx}`,
        tabId: tab.tabId,
        windowId: 1,
        canUndo: tab.canUndo ?? true,
        loaded: tab.loaded ?? true,
        ...(tab.closed ? { closed: true } : {}),
      })),
    },
  };
}

interface HarnessOptions {
  initialReceipts?: StoredNudgeOffer[];
  initialPanel?: StoredNudgeOffer;
  initialTabs?: MockTab[];
  readyGate?: Promise<void>;
  writeGate?: Promise<void>;
  onCreateTab?: (created: MockTab, emit: HarnessEmit) => Promise<void> | void;
  onGetTab?: (tabId: number, tab: MockTab | undefined, emit: HarnessEmit) => Promise<void> | void;
}

interface HarnessEmit {
  activated: (tabId: number) => void;
  moved: (tabId: number) => void;
  detached: (tabId: number) => void;
  removed: (tabId: number) => void;
  updated: (tabId: number, change: { url?: string; status?: string; pinned?: boolean }, tab?: Partial<MockTab>) => void;
}

async function setup(options: HarnessOptions = {}) {
  const session: Record<string, unknown> = {};
  if (options.initialReceipts) session[NUDGE_RESULTS_KEY] = structuredClone(options.initialReceipts);
  if (options.initialPanel) session[NUDGE_PANEL_KEY] = structuredClone(options.initialPanel);

  const tabs = new Map<number, MockTab>();
  for (const tab of options.initialTabs ?? []) tabs.set(tab.id, { ...tab });
  let nextTabId = 500;
  const removedTabIds: number[] = [];

  const updatedListeners: UpdatedListener[] = [];
  const activatedListeners: ActivatedListener[] = [];
  const movedListeners: TabIdListener[] = [];
  const detachedListeners: TabIdListener[] = [];
  const removedListeners: TabIdListener[] = [];

  const emit: HarnessEmit = {
    activated(tabId) { for (const fn of activatedListeners) fn({ tabId }); },
    moved(tabId) { for (const fn of movedListeners) fn(tabId); },
    detached(tabId) { for (const fn of detachedListeners) fn(tabId); },
    removed(tabId) { tabs.delete(tabId); for (const fn of removedListeners) fn(tabId); },
    updated(tabId, change, partial = {}) {
      const existing = tabs.get(tabId);
      const snapshot: MockTab = {
        id: tabId,
        windowId: existing?.windowId ?? 1,
        index: existing?.index ?? 0,
        url: change.url ?? existing?.url ?? "https://page.example/",
        active: existing?.active ?? false,
        pinned: change.pinned ?? existing?.pinned ?? false,
        status: change.status ?? existing?.status ?? "complete",
        ...partial,
      };
      if (existing) tabs.set(tabId, snapshot);
      for (const fn of updatedListeners) fn(tabId, change, snapshot);
    },
  };

  let resultsGets = 0;
  let resultsSets = 0;
  let readyGatePending = options.readyGate;
  let pageLinksByTab = new Map<number, { url: string; links: Array<{ title: string; url: string }>; documentId: string }>();

  Object.assign(globalThis, {
    chrome: {
      storage: {
        session: {
          async get(key: string | string[]) {
            const keys = Array.isArray(key) ? key : [key];
            if (keys.includes(NUDGE_RESULTS_KEY)) {
              resultsGets += 1;
              if (readyGatePending) {
                const gate = readyGatePending;
                readyGatePending = undefined;
                await gate;
              }
            }
            return Object.fromEntries(keys.map(k => [k, session[k] === undefined ? undefined : structuredClone(session[k])]));
          },
          async set(values: Record<string, unknown>) {
            if (Object.hasOwn(values, NUDGE_RESULTS_KEY)) {
              resultsSets += 1;
              if (options.writeGate) await options.writeGate;
            }
            for (const [k, v] of Object.entries(values)) session[k] = structuredClone(v);
          },
          async remove(key: string) { delete session[key]; },
        },
      },
      tabs: {
        onActivated: { addListener(fn: ActivatedListener) { activatedListeners.push(fn); } },
        onMoved: { addListener(fn: TabIdListener) { movedListeners.push(fn); } },
        onDetached: { addListener(fn: TabIdListener) { detachedListeners.push(fn); } },
        onRemoved: { addListener(fn: TabIdListener) { removedListeners.push(fn); } },
        onUpdated: { addListener(fn: UpdatedListener) { updatedListeners.push(fn); } },
        async query() { return [...tabs.values()].map(tab => ({ ...tab })); },
        async get(tabId: number) {
          const tab = tabs.get(tabId);
          if (options.onGetTab) await options.onGetTab(tabId, tab, emit);
          const fresh = tabs.get(tabId);
          if (!fresh) throw new Error(`missing tab ${tabId}`);
          return { ...fresh };
        },
        async create(props: { url: string; active?: boolean; windowId?: number; index?: number }) {
          const created: MockTab = {
            id: nextTabId++,
            windowId: props.windowId ?? 1,
            index: props.index ?? 1,
            url: props.url,
            pendingUrl: props.url,
            active: props.active ?? false,
            pinned: false,
            status: "loading",
          };
          tabs.set(created.id, created);
          if (options.onCreateTab) await options.onCreateTab(created, emit);
          return { ...created };
        },
        async remove(tabId: number) {
          if (!tabs.has(tabId)) throw new Error(`missing tab ${tabId}`);
          removedTabIds.push(tabId);
          tabs.delete(tabId);
          for (const fn of removedListeners) fn(tabId);
        },
      },
      scripting: {
        async executeScript(args: { target: { tabId: number } }) {
          const page = pageLinksByTab.get(args.target.tabId);
          return page ? [{ result: { url: page.url, links: page.links }, documentId: page.documentId }] : [];
        },
      },
    },
  });

  const { installNudgePreparation } = await import("./nudge-preparation.js");
  const prep = installNudgePreparation();
  const settle = async () => {
    for (let i = 0; i < 20; i += 1) await new Promise(resolve => setImmediate(resolve));
  };
  const counters = () => ({ gets: resultsGets, sets: resultsSets });
  const resetCounters = () => { resultsGets = 0; resultsSets = 0; };

  return { prep, session, tabs, emit, removedTabIds, pageLinksByTab, settle, counters, resetCounters };
}

test("无关标签页事件与已定型标签页零 session 读取，仍追踪关闭状态", async () => {
  const rec = makeReceipt("r1", [
    { tabId: 201, canUndo: true, loaded: true },
    { tabId: 202, canUndo: false, loaded: true },
  ]);
  const { prep, emit, settle, counters, resetCounters } = await setup({ initialReceipts: [rec] });
  await settle();
  resetCounters();

  for (let i = 0; i < 40; i += 1) {
    const unrelated = 900 + i;
    emit.updated(unrelated, { status: i % 2 === 0 ? "loading" : "complete", url: `https://other.example/${i}` });
    emit.activated(unrelated);
    emit.moved(unrelated);
    emit.detached(unrelated);
    emit.removed(unrelated);
  }
  emit.updated(202, { status: "loading", url: "https://docs.example/r1/next" });
  emit.activated(202);
  emit.moved(202);
  await settle();
  assert.deepEqual(counters(), { gets: 0, sets: 0 }, "无关标签与已定型标签不触发任何 session 读取");

  emit.removed(202);
  await settle();
  assert.deepEqual(counters(), { gets: 1, sets: 1 });
  const afterClose = await prep.receipt("r1");
  assert.equal(afterClose?.result.opened[1]?.closed, true);

  resetCounters();
  emit.updated(202, { status: "complete" });
  emit.removed(202);
  await settle();
  assert.deepEqual(counters(), { gets: 0, sets: 0 }, "关闭后的标签不再触发 session 读取");
});

test("MV3 SW 重启 ready 未落定前早到事件排队不丢失，落定后门控生效", async () => {
  const gate = deferred();
  const interrupted = makeReceipt("opening-old", [{ tabId: 301, canUndo: true, loaded: true }], "opening");
  const active = makeReceipt("active-old", [
    { tabId: 302, canUndo: true, loaded: true },
    { tabId: 303, canUndo: true, loaded: false },
    { tabId: 304, canUndo: true, loaded: true },
  ]);

  const { prep, emit, settle, counters, resetCounters } = await setup({
    initialReceipts: [interrupted, active],
    readyGate: gate.promise,
  });

  emit.activated(302);
  emit.updated(303, { status: "loading", url: "https://redirect.example/final" });
  emit.updated(303, { status: "complete" });
  emit.removed(304);
  emit.activated(999);

  gate.resolve();
  await settle();

  const recovered = await prep.receipt("opening-old");
  const updated = await prep.receipt("active-old");
  assert.equal(recovered?.result.state, "stopped", "重启恢复应把 opening 置为 stopped");
  assert.equal(updated?.result.opened[0]?.canUndo, false, "ready 前早到的 onActivated 生效");
  assert.equal(updated?.result.opened[1]?.actualUrl, "https://redirect.example/final", "ready 前早到的重定向 URL 生效");
  assert.equal(updated?.result.opened[1]?.loaded, true, "ready 前早到的 complete 生效");
  assert.equal(updated?.result.opened[1]?.canUndo, true);
  assert.equal(updated?.result.opened[2]?.closed, true, "ready 前早到的 onRemoved 生效");
  assert.equal(updated?.result.opened[2]?.canUndo, false);

  resetCounters();
  emit.activated(999);
  emit.updated(999, { status: "complete", url: "https://unrelated.example/after" });
  await settle();
  assert.deepEqual(counters(), { gets: 0, sets: 0 }, "ready 落定后无关事件零存储读取");
});

test("chrome.tabs.create 创建中与 tabs.get 期间瞬间激活、移动和关闭竞态全部受保护", async () => {
  const links = [
    { title: "One", url: "https://target.example/1" },
    { title: "Two", url: "https://target.example/2" },
    { title: "Three", url: "https://target.example/3" },
  ];
  const offer = makeOffer("race-open", 10, links);
  const originTab: MockTab = { id: 10, windowId: 1, index: 0, url: offer.url, active: true, pinned: false, status: "complete" };
  let createIdx = 0;

  const { prep, tabs, pageLinksByTab, emit, settle, counters, resetCounters } = await setup({
    initialPanel: offer,
    initialTabs: [originTab],
    onCreateTab(created, hEmit) {
      createIdx += 1;
      if (createIdx === 1) {
        hEmit.activated(created.id);
        hEmit.activated(888);
      }
    },
    onGetTab(tabId, _tab, hEmit) {
      if (tabId === 501) hEmit.moved(tabId);
      if (tabId === 502) hEmit.removed(tabId);
    },
  });
  pageLinksByTab.set(10, { url: offer.url, links, documentId: "doc-1" });

  await prep.open(offer, async () => null, 1_700_000_001_000);
  await settle();

  const rec = await prep.receipt("race-open");
  assert.equal(rec?.result.state, "opened");
  assert.equal(rec?.result.opened[0]?.canUndo, false, "tabs.create 返回前激活必须禁止撤回");
  assert.equal(rec?.result.opened[1]?.canUndo, false, "tabs.get 期间移动必须禁止撤回");
  assert.equal(rec?.result.opened[2]?.closed, true, "tabs.get 期间关闭必须标记 closed");
  assert.equal(rec?.result.opened[2]?.canUndo, false);
  assert.ok(tabs.has(500) && tabs.has(501) && !tabs.has(502));

  resetCounters();
  emit.activated(888);
  emit.updated(888, { status: "complete", url: "https://unrelated.example/888" });
  await settle();
  assert.deepEqual(counters(), { gets: 0, sets: 0 }, "open 期间顺带激活的无关标签不残留追踪");
});

test("慢网络重定向、背靠背 complete→loading 重载与非 HTTP 跳转状态一致且无冗余存储读取", async () => {
  const rec = makeReceipt("slow", [
    { tabId: 401, canUndo: true, loaded: false },
    { tabId: 402, canUndo: true, loaded: false },
  ]);
  const { prep, emit, settle, counters, resetCounters } = await setup({ initialReceipts: [rec] });
  await settle();
  resetCounters();

  for (let i = 0; i < 10; i += 1) emit.updated(401, { status: "loading" });
  await settle();
  assert.deepEqual(counters(), { gets: 0, sets: 0 }, "未加载完成且无 URL 的 loading 心跳零存储读取");

  emit.updated(401, { status: "loading", url: "https://sso.example/step1" });
  emit.updated(401, { status: "loading", url: "https://sso.example/step1" });
  emit.updated(401, { status: "loading", url: "https://final.example/landing" });
  await settle();
  assert.equal(counters().sets, 2, "相同重定向 URL 不重复写入 session");

  emit.updated(401, { status: "complete" });
  emit.updated(401, { status: "loading" });
  await settle();

  emit.updated(402, { status: "loading", url: "chrome://settings" });
  await settle();

  const updated = await prep.receipt("slow");
  assert.equal(updated?.result.opened[0]?.actualUrl, "https://final.example/landing");
  assert.equal(updated?.result.opened[0]?.loaded, true);
  assert.equal(updated?.result.opened[0]?.canUndo, false, "背靠背 complete→loading 重载必须清除 canUndo");
  assert.equal(updated?.result.opened[1]?.canUndo, false, "非 HTTP 跳转必须清除 canUndo");

  resetCounters();
  for (let i = 0; i < 20; i += 1) emit.updated(401, { status: "loading", url: `https://final.example/nav/${i}` });
  await settle();
  assert.deepEqual(counters(), { gets: 0, sets: 0 }, "定型后的后续导航零存储读取");
});

test("undo 只收起未触碰入口、保留途中被触碰的标签页，dismiss 清理记录与跟踪索引", async () => {
  const url1 = "https://docs.example/u/0";
  const url2 = "https://docs.example/u/1";
  const url3 = "https://docs.example/u/2";
  const rec = makeReceipt("undo-case", [
    { tabId: 601, url: url1, actualUrl: url1, canUndo: true, loaded: true },
    { tabId: 602, url: url2, actualUrl: url2, canUndo: false, loaded: true },
    { tabId: 603, url: url3, actualUrl: url3, canUndo: true, loaded: true },
  ]);
  const initialTabs: MockTab[] = [
    { id: 601, windowId: 1, index: 1, url: url1, active: false, pinned: false, status: "complete" },
    { id: 602, windowId: 1, index: 2, url: url2, active: false, pinned: false, status: "complete" },
    { id: 603, windowId: 1, index: 3, url: url3, active: false, pinned: false, status: "complete" },
  ];

  const { prep, emit, removedTabIds, settle, counters, resetCounters } = await setup({
    initialReceipts: [rec],
    initialTabs,
    onGetTab(tabId, _tab, hEmit) {
      if (tabId === 603) hEmit.moved(603);
    },
  });
  await settle();

  assert.equal(await prep.undo("undo-case"), true);
  assert.equal(await prep.undo("undo-case"), false, "已撤销记录不能重复撤销");
  assert.deepEqual(removedTabIds, [601], "仅关闭未触碰的 601，保留已用 602 与撤销途中被移动的 603");

  const afterUndo = await prep.receipt("undo-case");
  assert.equal(afterUndo?.result.state, "undone");
  assert.equal(afterUndo?.result.opened[0]?.closed, true);
  assert.equal(afterUndo?.result.opened[1]?.closed, undefined);
  assert.equal(afterUndo?.result.opened[2]?.closed, undefined);

  resetCounters();
  emit.updated(602, { status: "complete", url: "https://docs.example/u/1/more" });
  await settle();
  assert.deepEqual(counters(), { gets: 0, sets: 0 });

  await prep.dismiss("undo-case");
  assert.equal(await prep.receipt("undo-case"), null);
  resetCounters();
  await prep.dismiss("undo-case");
  assert.equal(counters().sets, 0, "dismiss 不存在的 id 不重复写 session");

  resetCounters();
  emit.removed(602);
  emit.removed(603);
  await settle();
  assert.deepEqual(counters(), { gets: 0, sets: 0 }, "dismiss 后释放所有关联 tabId 追踪");
});

test("历史已完结 receipts 超过 30 条时按时间裁剪最旧项，绝不裁掉 opening 或仍有 canUndo 的条目", async () => {
  const oldestProtected = makeReceipt("keep-oldest-undoable", [{ tabId: 700, canUndo: true, loaded: true }], "opened");
  const finished = Array.from({ length: 40 }, (_, i) =>
    makeReceipt(`old-${i}`, [{ tabId: 800 + i, canUndo: false, loaded: true, closed: i % 2 === 0 }], i % 2 === 0 ? "undone" : "opened"),
  );
  const newestProtected = makeReceipt("keep-newest-undoable", [{ tabId: 701, canUndo: true, loaded: true }], "opened");
  const links = [{ title: "Docs", url: "https://target.example/docs" }];
  const openingOffer = makeOffer("keep-opening", 10, links);
  const originTab: MockTab = { id: 10, windowId: 1, index: 0, url: openingOffer.url, active: true, pinned: false, status: "complete" };
  const pauseGuard = deferred<string | null>();

  const { session, pageLinksByTab, settle, prep } = await setup({
    initialReceipts: [oldestProtected, ...finished, newestProtected],
    initialPanel: openingOffer,
    initialTabs: [originTab],
  });
  pageLinksByTab.set(10, { url: openingOffer.url, links, documentId: "doc-prune" });
  await settle();

  const stored = session[NUDGE_RESULTS_KEY] as StoredNudgeOffer[];
  assert.equal(stored.length, 30, "总条数安全裁剪至上限 30");
  assert.equal(stored[0]?.card.id, "keep-oldest-undoable", "最旧但仍有 canUndo 的条目绝不被裁掉");
  assert.equal(stored.at(-1)?.card.id, "keep-newest-undoable");
  assert.equal(await prep.receipt("old-0"), null, "最旧的已完结条目应被优先裁剪");
  assert.ok(await prep.receipt("old-39"), "较新的已完结条目保留");

  const openingTask = prep.open(openingOffer, () => pauseGuard.promise, 1_700_000_002_000);
  await settle();
  const duringOpen = session[NUDGE_RESULTS_KEY] as StoredNudgeOffer[];
  assert.equal(duringOpen.length, 30, "新开准备时继续维持 30 条上限");
  assert.equal(duringOpen.some(item => item.card.id === "keep-opening" && item.result?.state === "opening"), true, "opening 条目绝不被裁掉");
  assert.equal(duringOpen.some(item => item.card.id === "keep-oldest-undoable"), true, "旧 canUndo 条目仍受保护");
  pauseGuard.resolve("测试收尾");
  await openingTask;
});

test("刷新撤销资格尚未写入时，撤销也不能关掉用户移动过的后台标签", async () => {
  const gate = deferred();
  const url = "https://docs.example/used";
  const { prep, settle, emit, removedTabIds } = await setup({
    initialReceipts: [makeReceipt("moving", [{ tabId: 711, url }])],
    initialTabs: [{ id: 711, windowId: 1, index: 1, url, active: false, pinned: false, status: "complete" }],
    writeGate: gate.promise,
    onGetTab: () => gate.resolve(),
  });
  await settle();
  emit.updated(711, { status: "loading" });
  emit.moved(711);
  assert.equal(await prep.undo("moving"), true);
  assert.deepEqual(removedTabIds, []);
});

test("点建议只执行用户看见的内容，暂停时不打断原任务", async () => {
  const offer = makeOffer("read", 22, []);
  delete offer.card.preparation;
  offer.card.actionLabel="整理";
  offer.card.sentence="这页摘要";
  offer.prompt="与卡片无关的隐藏任务";
  await setup({initialPanel:offer});
  let onMessage!: (msg: unknown, sender: unknown, reply: (res: unknown) => void) => void;
  Object.assign(chrome, {runtime:{id:"demo",onMessage:{addListener(fn:typeof onMessage){onMessage=fn;}}}});
  Object.assign(chrome.storage, {onChanged:{addListener(){}}});
  const { installNudge } = await import("./nudge.js");
  const performed: string[]=[];
  const nudge = installNudge({send:()=>true, selected:()=>offer.conversationId, panelOpen:async()=>true, act:async (_id,text)=>{performed.push(text);return true;}});
  const click = () => new Promise(resolve => onMessage({type:"NUDGE_ACT",id:offer.card.id},{id:"demo",url:"chrome-extension://demo/sidepanel.html"},resolve));
  nudge.view({conversationId:offer.conversationId,state:"paused"} as never);
  assert.deepEqual(await click(),{ok:false,reason:"busy"});
  nudge.view({conversationId:offer.conversationId,state:"idle"} as never);
  assert.deepEqual(await click(),{ok:true});
  assert.equal(performed.length,1);
  assert.match(performed[0]!,/整理这页摘要/);
  assert.ok(!performed[0]!.includes(offer.prompt));
});
