import type { ConversationSummary, ServerMessage } from "../../../shared/protocol.js";
import type { TaskActionRequest, TaskReceipt } from "../../../shared/task-actions.js";
import type { TaskProgressSnapshot } from "../../../shared/voice.js";
import { ConversationManager } from "../../../agent/src/conversation-manager.js";
import type { ConversationPersistence } from "../../../agent/src/conversation-persistence.js";
import type { QueuedTask, TaskQueue } from "../../../agent/src/task-queue.js";
import { TaskRecordStore } from "../../../agent/src/task-record-store.js";
import { createUserDelivery } from "../../../agent/src/user-delivery.js";
import type { TaskRecord } from "../../../shared/task-record.js";
import { TaskActionRejected } from "../../../agent/src/task-dispatcher.js";
import { idleSession } from "./agent-session.js";

type FollowUpSnapshot = import('../../../agent/src/follow-up-journal.js').FollowUpSnapshot;
export type SavedWorld = { followUps?: FollowUpSnapshot; summaries: ConversationSummary[]; jobs: QueuedTask[]; snapshots: Record<string, TaskProgressSnapshot>; records: string | null };

type Session = { streaming: boolean; held: boolean; started: string[]; steered: string[]; emit: (message: ServerMessage) => void };

type Hooks = { saveFollowUps?: (next: FollowUpSnapshot) => Promise<void>; saveQueue?: (jobs: QueuedTask[]) => Promise<void>; persistAccepted?: (id: string, snapshot: TaskProgressSnapshot) => void | Promise<void>; startTask?: (id: string, text: string) => void; beforeCreate?: (id: string) => Promise<void>; slowHandover?: () => Promise<void>; rejectSteer?: () => boolean; writeRecords?: (text: string) => void; route?: (text: string, tasks: readonly TaskRecord[]) => Array<{ action: string; text: string }> };

export const settle = async (): Promise<void> => { for (let i = 0; i < 10; i += 1) await new Promise((done) => setTimeout(done, 1)); };

export function conversationWorld(saved?: SavedWorld, hooks: Hooks = {}) {
  const state: SavedWorld = structuredClone(saved ?? { summaries: [], jobs: [], snapshots: {}, records: null });
  const sessions = new Map<string, Session>();
  const sent: ServerMessage[] = [];

  let queueWrite = Promise.resolve();
  const persistence: ConversationPersistence = {
    load: () => structuredClone(state.summaries),
    save: (next) => { state.summaries = structuredClone(next); },
    saveReading: () => {},
    followUps: {
      load: () => structuredClone(state.followUps),
      async commit(next, expected) {
        await hooks.saveFollowUps?.(structuredClone(next));
        if ((state.followUps?.version ?? 0) !== expected) throw Error('stale');
        state.followUps = structuredClone(next);
      },
    },
    async clear(){ state.followUps=undefined;state.summaries=[];state.jobs=[];state.snapshots={}; },
    taskQueue: {
      load: () => structuredClone(state.jobs),
      save(jobs) {
        const copy = structuredClone(jobs);
        if (!hooks.saveQueue) { state.jobs = copy; return; }
        queueWrite = queueWrite.catch(() => {}).then(async () => {
          await hooks.saveQueue!(copy);
          state.jobs = copy;
        });
        void queueWrite.catch(() => {});
      },
      flush: () => queueWrite,
    },
  };

  const manager: ConversationManager = new ConversationManager(async (id, emit) => {
    await hooks.beforeCreate?.(id);
    const session: Session = { streaming: false, held: false, started: [], steered: [], emit };
    sessions.set(id, session);
    const keep = (snapshot: TaskProgressSnapshot) => { state.snapshots[id] = structuredClone(snapshot); };

    return {
      session: {
        ...idleSession,
        modelName: () => "custom/fixture", thinkingInfo: () => null, availableModels: async () => [],
        available: true,
        isStreaming: () => session.streaming,
        isHeld: () => session.held,
        abort: () => { session.streaming = false; },
        settleAnswerGate: () => {},
        queueSteerForResume: () => {},
        recoveryContext: async (_snapshot: unknown, context: unknown) => context,
        resumeInterruptedTask: async () => {
          session.streaming = true;
          emit({type:"agent_event",event:{kind:"agent_start"}});
          emit({type:"status",state:"running"});
        },
        steerCurrentTask: async (text: string) => { if (hooks.rejectSteer?.()) throw new TaskActionRejected("补充未送达", "none"); session.steered.push(text); },
        readPersistedTaskResults: () => structuredClone(state.snapshots[id] ?? null),
        persistTaskResults: keep,
        persistAcceptedTask: async (snapshot: TaskProgressSnapshot) => { await hooks.persistAccepted?.(id, snapshot); keep(snapshot); },
        routeTaskInput: async (text: string, tasks: readonly TaskRecord[]) => hooks.route?.(text, tasks) ?? [{ action: "start", text }],
        startTask: (text: string) => {
          hooks.startTask?.(id, text);
          session.started.push(text);
          session.streaming = true;
          emit({ type: "status", state: "running" });
          emit({ type: "agent_event", event: { kind: "agent_start" } });
        },
        dispose: () => {},
      },
      rpc: { rejectAll: () => {} },
      control: { teamView: () => null, setTabCoordinator: () => {}, setIdleOwnerCheck: () => {}, isGroupHeld: () => session.held, abortTeam: () => {} },
      onHandToUser: () => {},
      onWaitForCondition: () => {},
      handleMessage: (message: { type: string }) => {
        if (message.type !== "abort") return;
        session.streaming = false;
        session.held = false;
        emit({ type: "status", state: "idle" });
      },
      dispose: () => {},
    } as never;
  }, (message) => {
    sent.push(message);
    if (message.type !== "task_control" || !message.conversationId) return;
    const { conversationId, requestId, action, runId } = message;
    void (async () => {
      await settle();
      if (action === "abort") await manager.handleMessage({ type: "abort", conversationId, taskRequestId: requestId });
      await manager.handleMessage({ type: "task_control_result", conversationId, requestId, action, runId, ok: true });
    })();
  }, persistence);

  manager.taskRecords = new TaskRecordStore({ read: async () => state.records, write: async (text) => { hooks.writeRecords?.(text); state.records = text; }, exclusive: async (run) => run() });

  const inner = manager as unknown as { taskQueue: TaskQueue; fulfillOwedDelivery(id: string): Promise<void> };
  const queue = inner.taskQueue;

  if (hooks.slowHandover) {
    const handOver = inner.fulfillOwedDelivery.bind(manager);
    inner.fulfillOwedDelivery = async (id) => { await hooks.slowHandover!(); await handOver(id); };
  }

  const panelRun = (id: string): string | null => {
    let run = manager.catalog().find((item) => item.id === id)?.runId ?? null;
    for (const message of sent) if (message.type === "conversation_updated" && message.conversation.id === id) run = message.conversation.runId ?? null;

    return run;
  };

  async function send(id: string, request: Partial<TaskActionRequest> & { text?: string }): Promise<TaskActionRequest> {
    const full: TaskActionRequest = { requestId: crypto.randomUUID(), conversationId: id, source: "text", action: "start", expectedRunId: panelRun(id), ...request };
    await manager.handleMessage({ type: "task_action", conversationId: id, request: full });
    await settle();

    return full;
  }

  const receipts = (id: string, requestId?: string): TaskReceipt[] => sent.flatMap((message) => (message.type === "agent_event" && message.conversationId === id && message.event.kind === "notice" && message.event.receipt && (!requestId || message.event.receipt.requestId === requestId) ? [message.event.receipt] : []));

  async function finish(id: string, text?: string): Promise<void> {
    const session = sessions.get(id)!;
    const runId = manager.getTaskProgress(id)?.runId ?? null;
    if (text) session.emit({ type: "agent_event", event: { kind: "user_delivery", delivery: createUserDelivery({ conversationId: id, runId, kind: "reply", text }) } });
    session.streaming = false;
    session.emit({ type: "agent_event", event: { kind: "agent_end" } });
    session.emit({ type: "status", state: "idle" });
    await settle();
  }

  async function queued(text: string): Promise<string> {
    await manager.ensureDefault();
    if (!sessions.get("default")?.streaming) await send("default", { text: "先做第一件" });
    const before = new Set(queue.list().map((job) => job.request.conversationId));
    await send("default", { text });

    return queue.list().find((job) => !before.has(job.request.conversationId))!.request.conversationId;
  }

  return {
    manager, queue, sent, sessions, send, receipts, finish, queued, panelRun,
    last: (id: string, request: TaskActionRequest) => receipts(id, request.requestId).at(-1),
    steered: (id: string) => sessions.get(id)?.steered ?? [],
    started: (id: string) => sessions.get(id)?.started ?? [],
    job: (id: string) => queue.get(id),
    records: () => manager.taskRecords.list("default"),
    saved: (): SavedWorld => structuredClone(state),
  };
}
