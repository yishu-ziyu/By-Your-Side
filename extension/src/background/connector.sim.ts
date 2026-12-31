import assert from "node:assert/strict";
import { test } from "node:test";
import { CONNECTOR_ENABLED_KEY } from "../../../shared/connector.js";

function createConnectorHarness() {
  const sessionStore: Record<string, unknown> = {};
  const localStore: Record<string, unknown> = { [CONNECTOR_ENABLED_KEY]: true };
  let activePort: {
    sent: unknown[];
    drop: () => void;
    emit: (msg: unknown) => void;
  } | null = null;

  (globalThis as unknown as { chrome: unknown }).chrome = {
    runtime: {
      id: "ext-test-id",
      lastError: undefined,
      getManifest: () => ({ version: "1.0.0" }),
      getURL: (p: string) => `chrome-extension://ext-test-id/${p}`,
      onMessage: { addListener: () => {} },
      connectNative: () => {
        const msgListeners: Array<(msg: unknown) => void> = [];
        const discListeners: Array<() => void> = [];
        const sent: unknown[] = [];
        activePort = {
          sent,
          drop: () => { for (const fn of discListeners) fn(); },
          emit: (msg: unknown) => { for (const fn of msgListeners) fn(msg); },
        };
        return {
          onMessage: { addListener: (fn: (msg: unknown) => void) => { msgListeners.push(fn); } },
          onDisconnect: { addListener: (fn: () => void) => { discListeners.push(fn); } },
          postMessage: (msg: unknown) => { sent.push(msg); },
          disconnect: () => { for (const fn of discListeners) fn(); },
        };
      },
    },
    permissions: {
      contains: async () => true,
      onAdded: { addListener: () => {} },
      onRemoved: { addListener: () => {} },
    },
    storage: {
      local: {
        get: async (key: string) => ({ [key]: localStore[key] }),
        set: async (obj: Record<string, unknown>) => { Object.assign(localStore, obj); },
        remove: async (key: string) => { delete localStore[key]; },
      },
      session: {
        get: async (key: string) => ({ [key]: sessionStore[key] !== undefined ? structuredClone(sessionStore[key]) : undefined }),
        set: async (obj: Record<string, unknown>) => { Object.assign(sessionStore, structuredClone(obj)); },
        remove: async (key: string) => { delete sessionStore[key]; },
      },
      onChanged: { addListener: () => {} },
    },
    alarms: {
      onAlarm: { addListener: () => {} },
      create: async () => {},
    },
    tabs: {
      create: async () => ({}),
    },
  };

  return {
    sessionStore, localStore,
    getPort: () => activePort!,
  };
}

test("connector 将活跃任务绑定持久化到 chrome.storage.session 并在重启后恢复关联", async () => {
  const harness = createConnectorHarness();
  const { installConnector } = await import("./connector.js");
  const stopped: string[] = [];

  let requested = "";
  const first = installConnector({
    send: msg => { if (msg.type === "conversation_create") requested = msg.requestId; return true; },
    show: () => {},
    run: async () => true,
    stop: id => { stopped.push(id); },
    busy: () => false,
  });

  for (let i = 0; i < 10; i++) await Promise.resolve();
  harness.getPort().emit({ type: "run", taskId: "task_12345678", text: "帮我查价格" });
  first.receive({
    type: "conversation_created",
    requestId: requested,
    conversation: { id: "conv-1", title: "帮我查价格", createdAt: 1, updatedAt: 1, state: "idle", mode: "act" },
  });
  for (let i = 0; i < 10; i++) await Promise.resolve();

  first.receive({ type: "status", conversationId: "conv-1", state: "running" });
  for (let i = 0; i < 10; i++) await Promise.resolve();
  assert.ok(Object.keys(harness.sessionStore).length > 0, "活跃任务应写入 chrome.storage.session");

  const second = installConnector({
    send: () => true,
    show: () => {},
    run: async () => true,
    stop: id => { stopped.push(id); },
    busy: () => false,
  });
  for (let i = 0; i < 10; i++) await Promise.resolve();

  second.receive({ type: "agent_event", conversationId: "conv-1", event: { kind: "text_delta", delta: "结果是 99 元" } });
  second.receive({ type: "status", conversationId: "conv-1", state: "idle" });
  for (let i = 0; i < 10; i++) await Promise.resolve();

  const updates = harness.getPort().sent.filter((m): m is { type: string; taskId?: string; answer?: string; ended?: boolean } =>
    !!m && typeof m === "object" && (m as { type?: string }).type === "update");
  assert.ok(updates.some(u => u.taskId === "task_12345678" && u.answer === "结果是 99 元" && u.ended === true), "重启后应继续向本机连接器回报任务结果");
  assert.equal(Object.keys(harness.sessionStore).length, 0, "任务结束后应清理 session 持久化记录");
});

test("会话还没建好时取消派来的任务：真的取消，迟到的会话不再启动它", async () => {
  const harness = createConnectorHarness();
  const { installConnector } = await import(`./connector.js?cancel=${Object.keys(harness).length}`) as typeof import("./connector.js");
  const ran: string[] = [];
  let requested = "";
  const connector = installConnector({ send: msg => { if (msg.type === "conversation_create") requested = msg.requestId; return true; }, show: () => {}, run: async (id) => { ran.push(id); return true; }, stop: () => {}, busy: () => false });
  const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
  await settle();
  harness.getPort().emit({ type: "run", taskId: "task_late0001", text: "看一下" });
  await settle();
  harness.getPort().emit({ type: "cancel", taskId: "task_late0001" });
  connector.receive({ type: "conversation_created", requestId: requested, conversation: { id: "conv-9" } } as never);
  await settle();
  assert.deepEqual(ran, []);
  assert.ok(harness.getPort().sent.some((m) => (m as { status?: string; taskId?: string }).status === "cancelled" && (m as { taskId?: string }).taskId === "task_late0001"));
});

test("取消已开始的派发，空闲先于停止事件也不能拿开场白当答案", async () => {
  const harness = createConnectorHarness();
  const { installConnector } = await import("./connector.js");
  const taskId = "task_cancel123";
  let requested = "";
  const connector = installConnector({
    send: msg => { if (msg.type === "conversation_create") requested = msg.requestId; return true; }, show: () => {}, run: async () => true, busy: () => false,
    stop: conversationId => connector.receive({ type: "status", conversationId, state: "idle" }),
  });
  for (let i = 0; i < 10; i++) await Promise.resolve();
  harness.getPort().emit({ type: "run", taskId, text: "查一下" });
  connector.receive({ type: "conversation_created", requestId: requested, conversation: { id: "turn", title: "查一下", createdAt: 1, updatedAt: 1, state: "idle", mode: "act" } });
  for (let i = 0; i < 10; i++) await Promise.resolve();
  connector.receive({ type: "status", conversationId: "turn", state: "running" });
  connector.receive({ type: "agent_event", conversationId: "turn", event: { kind: "text_delta", delta: "我来看看。" } });
  harness.getPort().emit({ type: "cancel", taskId });
  const updates = harness.getPort().sent.filter(m => (m as { ended?: boolean }).ended) as Array<{ status: string; answer: string }>;
  assert.deepEqual(updates.map(u => [u.status,u.answer]), [["cancelled", ""]]);
});

test("唤醒期间取消的连接器请求不会补发", async () => {
  const harness = createConnectorHarness();
  const { installConnector } = await import("./connector.js");
  const calls: unknown[] = [];
  let wake!: (ready: boolean) => void;
  const connector = installConnector({
    ready: () => new Promise(resolve => { wake = resolve; }),
    send: message => { calls.push(message); return true; },
    show: () => {}, run: async () => true, stop: () => {}, busy: () => false,
  });
  for (let i = 0; i < 20; i++) await Promise.resolve();
  harness.getPort().emit({ type: "run", taskId: "task_cold0001", text: "汇总" });
  assert.ok(connector.busy());
  harness.getPort().emit({ type: "cancel", taskId: "task_cold0001" });
  wake(true);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(connector.busy(), false);
  assert.equal(calls.length, 0);
});

test("唤醒过程中关闭连接器或断开原端口，不能在稍后创建会话", async () => {
  const { installConnector } = await import("./connector.js");
  for (const mode of ["disconnect", "disable"]) {
    const h = createConnectorHarness();
    const sent: unknown[] = [];
    let wake!: (ready: boolean) => void;
    const connector = installConnector({
      ready: () => new Promise(resolve => { wake = resolve; }),
      send: msg => { sent.push(msg); return true; },
      show() {}, run: async () => true, stop() {}, busy: () => false,
    });
    for (let i = 0; i < 20; i++) await Promise.resolve();
    h.getPort().emit({ type: "run", taskId: "task_cold0002", text: "汇总" });
    if (mode === "disconnect") h.getPort().drop();
    else h.localStore[CONNECTOR_ENABLED_KEY] = false;
    wake(true);
    for (let i = 0; i < 20; i++) await Promise.resolve();
    assert.deepEqual(sent, [], mode);
    assert.equal(connector.busy(), false);
  }
});

test("连接器创建会话无应答时释放占用并忽略迟到的会话", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = createConnectorHarness();
  const { installConnector } = await import("./connector.js");
  let requested = "", ran = false;
  const connector = installConnector({
    send: msg => { if (msg.type === "conversation_create") requested = msg.requestId; return true; },
    show() {}, run: async () => { ran = true; return true; }, stop() {}, busy: () => false,
  });
  for (let i = 0; i < 20; i++) await Promise.resolve();
  h.getPort().emit({ type: "run", taskId: "task_cold0003", text: "汇总" });
  assert.ok(requested && connector.busy());
  t.mock.timers.tick(15_001);
  assert.equal(connector.busy(), false);
  assert.ok(h.getPort().sent.some(msg => (msg as {type:string}).type === "rejected"));
  connector.receive({ type:"conversation_created", requestId:requested, conversation:{id:"late"} } as never);
  assert.equal(ran,false);
});
