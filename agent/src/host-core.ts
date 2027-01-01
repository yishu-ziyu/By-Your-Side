import { DEFAULT_CONVERSATION_ID, PROTOCOL_VERSION, type ClientMessage, type ServerMessage } from "../../shared/protocol.js";
import type { ConversationPersistence } from "./conversation-persistence.js";
import { ConversationManager } from "./conversation-manager.js";
import type { MemoryStore } from "./memory-store.js";
import type { TaskHistoryStore } from "./task-history.js";
import type { LearnedOperationStore } from "./learned-operations.js";
import type { SiteNotesStore } from "./site-notes.js";
import type { BrowserAgentSession } from "./session.js";
import { VoiceService } from "./voice-service.js";
import { readVoicePage } from "./voice-page-reader.js";
import type { TaskRecordStore } from './task-record-store.js';

export interface ClientConn {
  send(msg: ServerMessage): void;
  close(): void;
}

export interface HostCoreOptions {
  taskRecords?: TaskRecordStore;
  continuationEnabled?: () => boolean;
  createRuntime: ConstructorParameters<typeof ConversationManager>[0];
  store?: ConversationPersistence;
  memoryStore?: MemoryStore;
  taskHistory?: TaskHistoryStore;
  learnedOperations?: LearnedOperationStore;
  siteNotes?: SiteNotesStore;
  voiceKey: ConstructorParameters<typeof VoiceService>[2];
  voiceSession?: ConstructorParameters<typeof VoiceService>[3];
  observe?: (msg: ServerMessage) => void;
  onVoiceCommand?: (msg: Extract<ClientMessage, { type: "voice" }>, conversationId: string) => boolean;
  voiceDiagnostic?: (event: string, fields: Record<string, unknown>) => void;
  log: (message: string) => void;
}

export interface HostCore {
  session: BrowserAgentSession;
  conversations: ConversationManager;
  adoptClient(conn: ClientConn): void;
  onClientGone(conn: ClientConn): boolean;
  handleMessage(msg: ClientMessage): void;
  sendHelloOk(conn: ClientConn): void;
  prepareSleep(): Promise<boolean>;
  disposeAll(): void;
}

function userFacingError(message: string): string {
  return message.startsWith("CONVERSATION_NOT_FOUND") ? "这个会话在助手这边已经找不到了（助手可能刚重启过），这条没有发出去。请点右上角「＋」新建会话后再发。" : message;
}

export async function startHostCore(options: HostCoreOptions): Promise<HostCore> {
  let handling = 0;
  let current: ClientConn | null = null;
  let voice: VoiceService | null = null;

  const toClient = (msg: ServerMessage): void => {
    options.observe?.(msg);
    current?.send(msg);
  };

  const conversations = new ConversationManager(
    options.createRuntime,
    (msg) => { voice?.observe(msg); toClient(msg); },
    options.store,
    options.memoryStore,
  );

  conversations.taskHistory = options.taskHistory;
  if (options.taskRecords) conversations.taskRecords = options.taskRecords;
  conversations.continuationEnabled = options.continuationEnabled ?? (() => false);
  conversations.learnedOperations = options.learnedOperations;
  conversations.siteNotes = options.siteNotes;

  await conversations.ensureDefault();
  const activeSession = () => {
    const entry = conversations.get(DEFAULT_CONVERSATION_ID) ?? conversations.firstOpen();
    if (!entry) throw new Error("没有可用的会话运行时");
    return entry.runtime.session;
  };

  voice = new VoiceService(
    id => conversations.getTaskProgress(id),
    toClient,
    options.voiceKey,
    options.voiceSession,
    (id, text, stillCurrent, context) => conversations.routeVoiceInput(id, text, stillCurrent, context),
    (event, fields) => { options.log(`[voice] ${event} ${JSON.stringify(fields)}`); options.voiceDiagnostic?.(event, fields); },
    () => conversations.voiceTargets(),
    (id, deliveryId, status) => conversations.markDeliveryPlayback(id, deliveryId, status),
    (origin, target) => conversations.isVoiceTask(origin, target),
    async (id, input) => {
      const runtime = (await conversations.ensureOpen(id))?.runtime;

      if (!runtime) throw new Error("会话已关闭，未读取页面。");

      return readVoicePage(runtime.rpc, input);
    },
    async (request, stillCurrent) => {
      const receipt = await conversations.dispatchTaskAction(request, stillCurrent);

      return { ok: ["queued", "accepted", "applied"].includes(receipt.status), status: receipt.status, message: receipt.message, receipt };
    },
    (id, call, input, signal) => conversations.executeRealtimeBrowserTool(id, call, input, signal),
  );

  return {
    get session() { return activeSession(); },
    conversations,
    adoptClient(conn) {
      if (current && current !== conn) { voice?.close("client_replaced"); current.close(); }

      current = conn;
      conversations.reconnect();
    },
    onClientGone(conn) {
      if (conn !== current) return false;
      current = null;
      voice?.close("client_disconnected");
      conversations.disconnect();

      return true;
    },
    handleMessage(msg) {
      if (msg.type === "voice") {
        const conversationId = msg.conversationId ?? "default";

        if (options.onVoiceCommand?.(msg, conversationId)) return;
        handling++;
        void voice.handle(conversationId, msg).finally(() => { handling--; });

        return;
      }

      handling++;
      void conversations.handleMessage(msg).catch((err) => current?.send({
        type: "agent_event", conversationId: msg.conversationId,
        event: { kind: "error", message: userFacingError(err instanceof Error ? err.message : String(err)) },
      })).finally(() => { handling--; });
    },
    async prepareSleep() {
      if (handling || voice?.busy) return false;
      return await conversations.prepareSleep() && !handling && !voice?.busy;
    },
    sendHelloOk(conn) {
      const entry = conversations.get(DEFAULT_CONVERSATION_ID) ?? conversations.firstOpen();
      const ready = entry ? Promise.resolve(entry) : conversations.ensureDefault();
      void ready.then(async (current) => {
        const models = await current.runtime.session.availableModels();
        conn.send({ type: "hello_ok", version: PROTOCOL_VERSION, model: current.runtime.session.modelName(), models });
        conn.send({ type: "conversation_list", conversations: conversations.catalog() });
        conversations.replayState((msg) => conn.send(msg), models);
      });
    },
    disposeAll() {
      voice?.close();
      conversations.dispose();
    },
  };
}
