import type { ClientMessage, ServerMessage } from "../../../shared/protocol.js";
import { advanceRun, CONNECTOR_ENABLE_MESSAGE, CONNECTOR_ENABLED_KEY, CONNECTOR_HOST_NAME, CONNECTOR_REOPEN_KEY, type ConnectorEnableReply, type ConnectorReopenTarget, initialRunState, parseConnectorInbound, type ConnectorOutbound, type ConnectorRunState } from "../../../shared/connector.js";

const RETRY_ALARM = "connector-retry";

const CONNECTOR_TASKS_KEY = "connectorTasks";

const TITLE_MAX = 40;

const RELOAD_DELAY_MS = 300;

interface ConnectorDeps {
  ready?: () => Promise<boolean>;
  send: (message: ClientMessage) => boolean;
  show: (conversationId: string) => void;
  run: (conversationId: string, text: string) => Promise<boolean>;
  stop: (conversationId: string) => void;
  busy: () => boolean;
}

interface TaskRecord { taskId: string; conversationId: string; state: ConnectorRunState; signature: string }

function signature(state: ConnectorRunState): string {
  return `${state.status}\u0000${state.answer}\u0000${state.waiting ?? ""}\u0000${state.ended}`;
}

function isRunState(value: unknown): value is ConnectorRunState {
  if (!value || typeof value !== "object") return false;
  const s = value as Record<string, unknown>;
  const validStatus = s.status === "running" || s.status === "needs_user" || s.status === "done" || s.status === "failed" || s.status === "cancelled";
  return typeof s.started === "boolean"
    && validStatus
    && typeof s.answer === "string"
    && typeof s.streamed === "string"
    && (s.waiting === undefined || typeof s.waiting === "string")
    && (s.error === undefined || typeof s.error === "string")
    && typeof s.stopped === "boolean"
    && typeof s.heldForPay === "boolean"
    && typeof s.ended === "boolean";
}

function isTaskRecord(value: unknown): value is TaskRecord {
  if (!value || typeof value !== "object") return false;
  const r = value as Record<string, unknown>;
  return typeof r.taskId === "string"
    && r.taskId.length > 0
    && typeof r.conversationId === "string"
    && r.conversationId.length > 0
    && typeof r.signature === "string"
    && isRunState(r.state);
}

export function installConnector(deps: ConnectorDeps): { receive: (msg: ServerMessage) => void; busy: () => boolean } {
  let port: chrome.runtime.Port | null = null;
  let isHydrated = false;
  const pending = new Map<string, { taskId: string; text: string; timer: ReturnType<typeof setTimeout> }>();
  const finishPending = (id: string) => {
    const request = pending.get(id);
    if (!request) return;
    clearTimeout(request.timer);
    pending.delete(id);
    return request;
  };
  const tasks = new Map<string, TaskRecord>();
  const byConversation = new Map<string, string>();
  const receiveQueue: ServerMessage[] = [];

  const detach = (owner: chrome.runtime.Port, retry: boolean) => {
    if (port !== owner) return;
    port = null;
    for (const id of pending.keys()) finishPending(id);
    if (retry) void chrome.alarms.create(RETRY_ALARM, { delayInMinutes: 1 });
  };

  const post = (message: ConnectorOutbound) => {
    const owner = port;
    if (!owner) return false;
    try { owner.postMessage(message); return true; }
    catch {
      detach(owner, true);
      owner.disconnect();
      return false;
    }
  };

  const persist = () => {
    if (tasks.size === 0) {
      void chrome.storage.session.remove(CONNECTOR_TASKS_KEY).catch(() => {});
      return;
    }
    void chrome.storage.session.set({ [CONNECTOR_TASKS_KEY]: [...tasks.values()] }).catch(() => {});
  };

  const enabled = async () => {
    const granted = await chrome.permissions.contains({ permissions: ["nativeMessaging"] }).catch(() => false);

    if (!granted) return false;

    return (await chrome.storage.local.get(CONNECTOR_ENABLED_KEY))[CONNECTOR_ENABLED_KEY] === true;
  };

  const forget = (record: TaskRecord) => {
    tasks.delete(record.taskId);
    byConversation.delete(record.conversationId);
    persist();
  };

  const start = async (owner: chrome.runtime.Port, taskId: string, text: string) => {
    if (port !== owner) return;
    if (tasks.has(taskId) || [...pending.values()].some(p => p.taskId === taskId)) return;
    // WHY: after a reconnect the same task ID can arrive again while the original creation reply is still in flight.
    const requestId = `connector-${crypto.randomUUID()}`;
    const timer = setTimeout(() => {
      if (finishPending(requestId)) post({ type: "rejected", taskId, reason: "会话创建超时，请重试。" });
    }, 15_000);
    const request = { taskId, text, timer };
    pending.set(requestId, request);
    const ready = !deps.ready || await deps.ready().catch(() => false);
    const permitted = !deps.ready || await enabled().catch(() => false);
    if (port !== owner || pending.get(requestId) !== request) return;
    if (!permitted) { finishPending(requestId); return; }
    if (!ready || !deps.send({ type: "conversation_create", requestId, title: text.slice(0, TITLE_MAX) })) {
      finishPending(requestId);
      post({ type: "rejected", taskId, reason: "By Your Side 还没准备好，请稍后再试" });
    }
  };

  const created = async (taskId: string, text: string, conversationId: string) => {
    const record: TaskRecord = { taskId, conversationId, state: initialRunState(), signature: "" };
    tasks.set(taskId, record);
    byConversation.set(conversationId, taskId);
    persist();
    deps.show(conversationId);
    if (!post({ type: "accepted", taskId, conversationId })) { forget(record); return; }

    if (await deps.run(conversationId, text)) return;
    forget(record);
    post({ type: "rejected", taskId, reason: "任务没能交给 By Your Side，请稍后再试" });
  };

  const applyReceive = (msg: ServerMessage) => {
    if (msg.type === "conversation_created" && msg.requestId && pending.has(msg.requestId)) {
      const request = finishPending(msg.requestId)!;
      void created(request.taskId, request.text, msg.conversation.id);

      return;
    }
    const taskId = msg.conversationId ? byConversation.get(msg.conversationId) : undefined;
    const record = taskId ? tasks.get(taskId) : undefined;

    if (!record) return;
    const previous = record.state;
    record.state = advanceRun(record.state, msg);
    const next = signature(record.state);

    if (next !== record.signature) {
      record.signature = next;
      const { status, answer, waiting, error } = record.state;
      post({ type: "update", taskId: record.taskId, status, answer, ...(waiting ? { waiting } : {}), ...(error ? { error } : {}), ...(record.state.ended ? { ended: true as const } : {}) });
    }

    if (record.state.ended) forget(record);
    else if (record.state !== previous) persist();
  };

  const hydrated = (async () => {
    try {
      const stored = (await chrome.storage.session.get(CONNECTOR_TASKS_KEY))[CONNECTOR_TASKS_KEY];
      if (Array.isArray(stored)) {
        for (const item of stored) {
          if (!isTaskRecord(item) || item.state.ended) continue;
          tasks.set(item.taskId, item);
          byConversation.set(item.conversationId, item.taskId);
        }
      }
    } catch {
    } finally {
      isHydrated = true;
      const queued = receiveQueue.splice(0, receiveQueue.length);
      for (const msg of queued) applyReceive(msg);
    }
  })();

  const inbound = (owner: chrome.runtime.Port, value: unknown) => {
    if (port !== owner) return;
    const message = parseConnectorInbound(value);

    if (!message) return;

    if (message.type === "run") {
      if (isHydrated) void start(owner, message.taskId, message.text);
      else void hydrated.then(() => start(owner, message.taskId, message.text));
      return;
    }

    const cancel = () => {
      if (port !== owner) return;
      const record = tasks.get(message.taskId);
      if (record) {
        // WHY: 停止控制器可能同步发送空闲通知，先记住取消意图才能正确结束这次派发。
        record.state = { ...record.state, stopped: true };
        persist();
        deps.stop(record.conversationId);
        return;
      }
      const waiting = [...pending].find(([, request]) => request.taskId === message.taskId);
      if (!waiting) return;
      finishPending(waiting[0]);
      post({ type: "update", taskId: message.taskId, status: "cancelled", answer: "", ended: true });
    };
    if (isHydrated) cancel();
    else void hydrated.then(cancel);
  };

  const connect = () => {
    if (port || typeof chrome.runtime.connectNative !== "function") return;

    try { port = chrome.runtime.connectNative(CONNECTOR_HOST_NAME); } catch { port = null;

 return; }
    const current = port;
    current.onMessage.addListener(value => inbound(current, value));
    current.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;

      detach(current, true);
    });
    post({ type: "hello", extensionVersion: chrome.runtime.getManifest().version });
  };

  let syncVersion = 0;
  const sync = async () => {
    const version = ++syncVersion;
    const allowed = await enabled().catch(() => false);
    if (version !== syncVersion) return;
    if (allowed) {
      connect();
      if (!port) void chrome.alarms.create(RETRY_ALARM, { delayInMinutes: 1 });
      return;
    }

    void chrome.alarms.clear?.(RETRY_ALARM);
    if (!port) return;
    const current = port;
    detach(current, false);
    current.disconnect();
  };

  const enable = async (target: ConnectorReopenTarget): Promise<ConnectorEnableReply> => {
    if (typeof chrome.runtime.connectNative === "function") { await sync();

 return { state: "connected" }; }

    if (deps.busy()) return { state: "busy" };
    await chrome.storage.local.set({ [CONNECTOR_REOPEN_KEY]: target });
    setTimeout(() => chrome.runtime.reload(), RELOAD_DELAY_MS);

    return { state: "restarting" };
  };

  chrome.runtime.onMessage.addListener((raw: { type?: unknown; target?: unknown } | undefined, sender, respond) => {
    if (raw?.type !== CONNECTOR_ENABLE_MESSAGE || sender.id !== chrome.runtime.id || !sender.url?.startsWith(chrome.runtime.getURL(""))) return false;
    const target: ConnectorReopenTarget = raw.target === "antigravity" ? "antigravity" : "labs";
    void enable(target).then(respond, () => respond({ state: "busy" }));

    return true;
  });
  void chrome.storage.local.get(CONNECTOR_REOPEN_KEY).then(async stored => {
    const target = stored[CONNECTOR_REOPEN_KEY];
    if (target !== true && target !== "labs" && target !== "antigravity") return;
    await chrome.storage.local.remove(CONNECTOR_REOPEN_KEY);
    const path = target === "antigravity" ? "settings.html?connect=antigravity#models" : "settings.html#labs";
    await chrome.tabs.create({ url: chrome.runtime.getURL(path) });
  }).catch(() => {});

  chrome.storage.onChanged.addListener((changes, area) => { if (area === "local" && CONNECTOR_ENABLED_KEY in changes) void sync(); });
  chrome.permissions.onAdded.addListener(() => void sync());
  chrome.permissions.onRemoved.addListener(() => void sync());
  chrome.alarms.onAlarm.addListener(alarm => { if (alarm.name === RETRY_ALARM) void sync(); });
  void chrome.alarms.clear?.(RETRY_ALARM);
  void sync();

  return {
    busy: () => !!pending.size || !!tasks.size,
    receive(msg) {
      if (isHydrated) applyReceive(msg);
      else receiveQueue.push(msg);
    },
  };
}
