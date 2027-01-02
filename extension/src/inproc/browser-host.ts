import { loadFileRead } from "../shared/file-read.js";
import { createConversationRuntime, GptLiveSession, LearnedOperationStore, MemoryStore, RealtimeVoiceSession, SiteExperienceStore, SiteNotesStore, TaskHistoryStore, startHostCore, useMemoryHabits, usePausedMemory, usePendingMemoryJudgments, useStyleSignals, type ArtifactPersistence, type ClientConn, type DocumentPersistence, type HostCore } from "@sideagent/agent/browser-core";
import type { SessionLogPort } from "@sideagent/agent/browser-core";
import { isLeadSession, PROTOCOL_VERSION, type ClientMessage, type ServerMessage } from "../../../shared/protocol.js";
import { NO_MODEL_TEXT, describeModelError } from "../../../shared/user-facing.js";
import type { TaskActionRequest, TaskReceipt } from "../../../shared/task-actions.js";
import { PROBE_TIMEOUT_MS, probeModel, type createModelRuntime, type ModelRuntime } from "./model-runtime.js";
import { GPT_LIVE_MODEL } from "../../../shared/voice.js";
import type { LiveModel } from "./live-models.js";
import { CUSTOM_ENDPOINT_ENV, CUSTOM_PROVIDER_ID, INPROC_KEEPALIVE_MS, INPROC_PORT_NAME, modelCredential, resolveVoiceModel, type InprocModelConfig, type StoredCredentials } from "./shared.js";
import { BrowserSocket } from "./voice/browser-socket.js";
import { VoiceCaptureRecorder } from "../../../shared/voice-capture-core.js";
import { createVoiceCaptureSink } from "../shared/trace-store.js";
import { openConversationStore } from "./conversation-store.js";
import { base64Bytes } from "../../../shared/bytes.js";
import { listArtifactMeta, readArtifact, writeArtifact, deleteArtifact, writeToolImageBlob, readToolImageBlob, deleteToolImageBlob, clearAllSessionData, clearConversationsDb, clearDurableStorage } from "../shared/durable-store.js";
import { openPiSession } from "./pi-session-idb.js";
import { openDurableStorage } from "./durable-storage.js";
import { IdbDocument } from "./document-idb.js";
import { TaskRecordStore } from '@sideagent/agent/browser-core';
import { pushedMiniApps, pushedSelfUse, pushedTranslationStyle, pushedPlugins, pushedContinuation, receiveCoreSettings } from "../shared/core-settings.js";
import { credentialContents, modelConfig } from "../shared/connections.js";
import { servedConfig } from "../../../shared/retired-models.js";
import { renderMarkupToPng } from "./render-image.js";
import { clearModelImageCache } from "./model-image-payload.js";

const LIVE_MODELS_TIMEOUT_MS = 15_000;
const IDLE_QUIET_MS = 15_000;
// WHY: SW probes sleep once its own 15s clock elapses; allow 1s of IPC skew so a just-delivered message does not miss the fast-sleep window.
const SLEEP_PROBE_QUIET_MS = 14_000;

type Inbound = ClientMessage
  | { type: "inproc_config"; config: InprocModelConfig | null; fast?: InprocModelConfig | null; backup?: InprocModelConfig | null; connections?: unknown; credentials: StoredCredentials; codexCatalog?: unknown; customCatalog?: unknown; opendesignCatalog?: unknown; antigravityCatalog?: unknown; liveModels?: unknown }
  | { type: "inproc_catalog"; codexCatalog?: unknown; customCatalog?: unknown; opendesignCatalog?: unknown; antigravityCatalog?: unknown; liveModels?: unknown }
  | { type: "inproc_list_models"; requestId: string; providers: string[] }
  | { type: "inproc_settings"; values: unknown }
  | { type: "inproc_voice"; configured: boolean; model?: unknown }
  | { type: "inproc_key_save_result"; requestId: string; ok: boolean }
  | { type: "inproc_sleep_check" };

interface InprocHostDeps {
  busy(): boolean;
  createRuntime: typeof createModelRuntime;
  onConnect: (listener: (port: chrome.runtime.Port) => void) => void;
}

function readOnlyWhileSelfUse(doc: DocumentPersistence): DocumentPersistence {
  return {
    read: () => doc.read(),
    exclusive: fn => doc.exclusive(fn),
    write: async (text, commitGuard) => { if (!pushedSelfUse()) await doc.write(text, commitGuard); },
  };
}

export function startInprocHost(deps: InprocHostDeps): void {

  let client: { phase: "attached" | "greeted"; port: chrome.runtime.Port; connection: ClientConn } | null = null;
  type Runtime = { phase: "idle" } | { phase: "starting"; pending: Promise<HostCore> } | { phase: "ready"; core: HostCore };
  let runtime: Runtime = { phase: "idle" };
  const activeCore = () => runtime.phase === "ready" ? runtime.core : null;
  let liveModels: unknown;
  let selected: InprocModelConfig | null = null;
  let fastSelected: InprocModelConfig | null = null;
  let backupSelected: InprocModelConfig | null = null;
  let storedCredentials: StoredCredentials = {};
  let storedConnections: Record<string, InprocModelConfig> = {};
  const pendingKeySaves = new Map<string, { conversationId: string; roles: string; connection: string; provider: string; before: string; after: string }>();
  const cancelledKeySaves = new Set<string>();
  const savedKeyTransactions = new Map<string, { requestId: string; runId: string; target: string; roles: string; connection: string; credential: string }>();
  const keySaveReplies = new Map<string, (ok: boolean) => void>();
  const cancelKeySave = (id: string) => { cancelledKeySaves.add(id); try { client?.port.postMessage({ type: "inproc_key_cancel", requestId: id }); } catch {  } };
  let voiceConfigured = false;
  let voiceModel: unknown;
  let pendingClientModel: string | null = null;
  const deferredCreates: ClientMessage[] = [];

  const log = (message: string) => console.debug("[sideagent]", message);
  const voiceCapture = new VoiceCaptureRecorder(createVoiceCaptureSink(log), log);

  const models: ModelRuntime = deps.createRuntime((providerId, credential) => {
    client?.port.postMessage({ type: "inproc_credential", providerId, credential: credential ?? null });
  });
  void models.loadProviderModels().catch((error: unknown) => log(`provider model list unavailable: ${String(error)}`));

  const taskRecords = new TaskRecordStore(new IdbDocument("task-records"));

  async function ensureCore(): Promise<HostCore> {
    if (runtime.phase === "ready") return runtime.core;

    if (!selected) throw new Error(NO_MODEL_TEXT);

    if (runtime.phase === "starting") return runtime.pending;

    const modelPort = models.createCoreModels(() => selected, () => fastSelected, () => backupSelected);
    let pattern = "";

    const currentPattern = () => {
      if (selected) {
        const model = models.resolveModel(selected);
        pattern = `${model.provider}/${model.id}`;
      }

      return pattern;
    };

    currentPattern();
    const document = (name: string) => new IdbDocument(name);
    const personal = (name: string) => readOnlyWhileSelfUse(document(name));
    const memoryStore = usePausedMemory(useStyleSignals(useMemoryHabits(usePendingMemoryJudgments(new MemoryStore(personal("memories")), personal("pending-memory")), personal("habits")), personal("style-signals")), pushedSelfUse);
    const taskHistory = new TaskHistoryStore(personal("tasks"), pushedSelfUse);
    const siteDocument = document("site-notes");
    const siteNotes = new SiteNotesStore(siteDocument);
    const experiences = new SiteExperienceStore(siteDocument, pushedSelfUse);
    const learnedOperations = new LearnedOperationStore(document("learned-operations"));
    const pending = openConversationStore(log).then(store => startHostCore({
      taskRecords,
      continuationEnabled: pushedContinuation,
      siteNotes,
      store,
      memoryStore,
      taskHistory,
      learnedOperations,
      createRuntime: async (id, emit, summary) => {
        const session = await openPiSession(id);
        const files: ArtifactPersistence = {
          load: () => listArtifactMeta(id),
          read: filename => readArtifact(id, filename),
          save: item => writeArtifact(id, item),
          delete: filename => deleteArtifact(id, filename),
        };
        const toolImageStore = {
          put: (key: string, image: { data: string; mimeType: string }) => writeToolImageBlob(id, key, image),
          get: (key: string) => readToolImageBlob(id, key),
          delete: (key: string) => deleteToolImageBlob(id, key),
        };

        const modelPattern = summary?.model ?? currentPattern();
        const slash = modelPattern.indexOf("/");
        if (slash > 0) await models.ensureProvider(modelPattern.slice(0, slash));

        return createConversationRuntime(id, emit, modelPattern, {
        loop: { models: modelPort, cwd: "/", session, openStorage: openDurableStorage, toolImageStore },
        artifactPersistence: files,
        memoryStore,
        taskHistory,
        learnedOperations,
        experiences,
        miniApps: async () => pushedMiniApps(),
        continuationEnabled: pushedContinuation,
        translationStyle: () => pushedTranslationStyle(),
        plugins: pushedPlugins,
        renderImage: renderMarkupToPng,
        readDownloadedFile: async input => {
          const read = await loadFileRead();
          const file = new File([new Uint8Array(base64Bytes(input.dataBase64))], input.name, { type: input.mimeType });

          return read.readAttachmentFile(file, input.id);
        },
        });
      },
      voiceKey: async () => {
        if (resolveVoiceModel(voiceModel) === GPT_LIVE_MODEL) return chatgptAccess();

        if (!voiceConfigured) throw new Error("还没有语音密钥。打开「更多 → 模型与语音」，在「语音对话」里填阶跃星辰密钥。");

        return "injected-by-extension";
      },
      voiceSession: voiceDeps => {
        const model = resolveVoiceModel(voiceModel);

        if (model === GPT_LIVE_MODEL) return new GptLiveSession(voiceDeps);

        return new RealtimeVoiceSession({
          ...voiceDeps,
          model,
          connect: () => new BrowserSocket(model) as never,
        });
      },
      observe: msg => {
        if (msg.type === "voice" && msg.event.kind === "diag") voiceCapture.record(msg.voiceId, msg.conversationId ?? "default", msg.event.record);
        if (msg.type === "agent_event" && (msg.event.kind === "agent_end" || msg.event.kind === "error") && isLeadSession(msg.sessionId)) clearModelImageCache();
        if (msg.type === "model_info" && msg.model && msg.model === pendingClientModel) {
          pendingClientModel = null;
          commitSelectedMainModel(msg.model);
        }
      },
      onVoiceCommand: (msg, conversationId) => {
        if (msg.command.kind === "capture") {
          voiceCapture.command(msg.voiceId, conversationId, msg.command);

          return true;
        }

        if (msg.command.kind === "timing") {
          voiceCapture.timing(msg.voiceId, conversationId, msg.command);

          return true;
        }

        if (msg.command.kind === "start") voiceCapture.begin(msg.voiceId);

        return false;
      },
      voiceDiagnostic: (event, fields) => voiceCapture.host(event, fields),
      log,
    })).then(value => {
      runtime = { phase: "ready", core: value };
      if (client) value.adoptClient(client.connection);

      return value;
    }).catch((error: unknown) => { if (runtime.phase === "starting") runtime = { phase: "idle" }; throw error; });
    runtime = { phase: "starting", pending };
    return pending;
  }

  async function chatgptAccess(): Promise<string> {
    const missing = "GPT-Live 要先在设置里用 ChatGPT 登录：打开右上角「更多 → 模型与语音」登录后再开启语音。";

    if ((await models.credentials.read("openai-codex"))?.type !== "oauth") throw new Error(missing);
    const access = await models.models.getAuth("openai-codex").then(result => result?.auth.apiKey, () => undefined);

    if (!access) throw new Error(missing);

    return access;
  }

  function sendUnavailable(message: ClientMessage): void {
    if (message.type === "hello") {
      client?.connection.send({ type: "hello_ok", version: PROTOCOL_VERSION, models: [] });
      client?.connection.send({ type: "conversation_list", conversations: [] });

      return;
    }

    if (message.type === "conversation_list") {
      client?.connection.send({ type: "conversation_list", requestId: message.requestId, conversations: [] });

      return;
    }

    if (message.type === "conversation_create") {
      if (message.reading) deferredCreates.push(message);

      return;
    }

    if (message.type === "task_action") {
      const request: TaskActionRequest = message.request;
      const detail = NO_MODEL_TEXT;

      const receipt: TaskReceipt = {
        requestId: request.requestId, conversationId: request.conversationId, source: request.source,
        action: request.action, runId: null, text: request.text ?? "", targetTitle: request.context?.title ?? "",
        status: "rejected", recovery: "none", message: detail, updatedAt: Date.now(), needsModel: true,
      };

      client?.connection.send({ type: "agent_event", conversationId: request.conversationId, event: { kind: "notice", message: detail, receipt } });

      return;
    }

    if (message.type === "page_point_request") {
      client?.connection.send({ type: "page_point_event", requestId: message.requestId, state: "needs_model", text: "" });
      return;
    }
    if (message.type === "warm_up" || message.type === "page_point_cancel") return;

    if (message.type === "nudge_request") {
      client?.connection.send({ type: "nudge_result", requestId: message.requestId, nudge: null });

      return;
    }

    if (message.type === "browse_habit_ask") return;

    if (message.type === "browse_habit_request") {
      client?.connection.send({ type: "browse_habit_result", requestId: message.requestId, habits: [] });

      return;
    }

    if (message.type === "task_history_list") {
      client?.connection.send({ type: "task_history_result", requestId: message.requestId, ok: true, tasks: [] });

      return;
    }

    if (message.type !== "task_view_query") {
      client?.connection.send({ type: "agent_event", conversationId: message.conversationId, event: { kind: "error", message: "先在「模型与语音」里连接模型。" } });
    }
  }

  async function clearConversations(message: Extract<ClientMessage, { type: "conversations_clear" }>): Promise<void> {
    clearModelImageCache();
    if (runtime.phase === "starting") await runtime.pending.catch(() => {});
    const core = activeCore();

    if (core) {
      core.handleMessage(message);

      return;
    }

    deferredCreates.length = 0;

    try {
      await taskRecords.clear();
      await clearConversationsDb();
      await clearAllSessionData();
      await clearDurableStorage();
      client?.connection.send({ type: "conversations_cleared", requestId: message.requestId, ok: true, conversations: [] });
      client?.connection.send({ type: "conversation_list", conversations: [] });
    } catch (error) {
      client?.connection.send({
        type: "conversations_cleared",
        requestId: message.requestId,
        ok: false,
        conversations: [],
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  function applyLiveModels(value: unknown): void {
    liveModels = value;
    models.applyLiveModels(value);
  }

  async function listModels(requestId: string, providers: readonly string[]): Promise<void> {
    const port = client?.port;
    const results = await Promise.all(providers.map(async (id): Promise<[string, LiveModel[] | null | undefined]> => {
      try { return [id, await models.fetchLiveModels(id, AbortSignal.timeout(LIVE_MODELS_TIMEOUT_MS))]; }
      catch (error) {
        log(`model list unavailable: ${id}: ${error instanceof Error ? error.message : String(error)}`);

        return [id, null];
      }
    }));

    try { port?.postMessage({ type: "inproc_model_list", requestId, results: Object.fromEntries(results.filter(([, live]) => live !== undefined)) }); } catch {  }
  }

  async function applyInprocCatalog(message: Extract<Inbound, { type: "inproc_catalog" }>): Promise<void> {
    await models.applyCodexCatalog(message.codexCatalog);
    models.applyCustomCatalog(message.customCatalog);
    models.applyOpenDesignCatalog(message.opendesignCatalog);
    models.applyAntigravityCatalog(message.antigravityCatalog);
    applyLiveModels(message.liveModels);
    const core = activeCore();
    if (core) {
      await core.conversations.refreshCatalogModels();
      if (client) client.connection.send({ type: "model_info", models: await core.session.availableModels() });
    }
  }

  async function prepareSelectedMainModel(rawModel: string): Promise<void> {
    const slash = rawModel.indexOf("/");
    if (slash <= 0 || slash === rawModel.length - 1) return;
    pendingClientModel = rawModel;
    await models.ensureProvider(rawModel.slice(0, slash));
  }

  function commitSelectedMainModel(rawModel: string): void {
    const slash = rawModel.indexOf("/");
    if (slash <= 0 || slash === rawModel.length - 1) return;
    const provider = rawModel.slice(0, slash);
    const modelId = rawModel.slice(slash + 1);
    const target = models.models.getModel(provider, modelId);
    if (!target) return;
    // WHY: 仅在会话确认切换成功后才更新内存主模型并写回存储，避免故障自动回退或无效模型污染持久配置，同时保证新开会话与休眠唤醒保持新选模型。
    const next = modelConfig({
      provider,
      modelId,
      ...(provider === CUSTOM_PROVIDER_ID
        ? { baseUrl: target.baseUrl || selected?.baseUrl || storedConnections[CUSTOM_PROVIDER_ID]?.baseUrl }
        : {}),
    });
    if (next && JSON.stringify(selected) !== JSON.stringify(next)) {
      selected = next;
      try { client?.port.postMessage({ type: "inproc_main_model", config: next }); } catch {  }
    }
  }

  async function handle(message: Inbound): Promise<void> {
    if (message.type === "inproc_key_save_result" || message.type === "inproc_sleep_check") return;
    if (message.type === "inproc_list_models") { void listModels(message.requestId, message.providers); return; }
    if (message.type === "inproc_catalog") { await applyInprocCatalog(message); return; }
    if (message.type === "inproc_voice") {
      voiceConfigured = message.configured;
      voiceModel = message.model;

      return;
    }

    if (message.type === "inproc_settings") {
      receiveCoreSettings(message.values);

      return;
    }

    if (message.type === "inproc_config") {
      const main = servedConfig(message.config);
      const mainChanged = JSON.stringify(selected) !== JSON.stringify(main);
      selected = main;
      fastSelected = servedConfig(message.fast);
      backupSelected = servedConfig(message.backup);
      storedConnections = readConnectionMap(message.connections);
      storedCredentials = message.credentials ?? {};
      await models.credentials.load(storedCredentials);
      await models.ensureProviders([selected?.provider, fastSelected?.provider, backupSelected?.provider, ...Object.keys(storedConnections)].filter((id): id is string => Boolean(id)));
      await models.applyCodexCatalog(message.codexCatalog);
      models.applyCustomCatalog(message.customCatalog);
      models.applyOpenDesignCatalog(message.opendesignCatalog);
      models.applyAntigravityCatalog(message.antigravityCatalog);
      applyLiveModels(message.liveModels);

      if (!selected) return;
      const model = models.resolveModel(selected);

      const core = activeCore();
      if (core) {
        if (mainChanged) {
          const nextModel = `${model.provider}/${model.id}`;
          for (const conversation of core.conversations.list()) {
            await core.conversations.handleMessage({ type: "set_model", conversationId: conversation.id, model: nextModel });
          }
          core.conversations.setUnopenedModel(nextModel);
        }
      } else {
        const coreStarted = performance.now();
        const started = await ensureCore();
        performance.measure('sideagent.startup.core', { start: coreStarted });

        if (client?.phase === "greeted") started.sendHelloOk(client.connection);

        for (const create of deferredCreates.splice(0)) started.handleMessage(create);
      }

      return;
    }

    if (message.type === "voice" && message.command.kind === "start") {
      try {
        resolveVoiceModel(voiceModel);

        if ((message.command.model ?? null) !== (typeof voiceModel === "string" ? voiceModel : null)) throw new Error("语音模型设置刚改过，还没生效：请再开一次语音。");

        if (message.command.diagnostic && voiceModel === GPT_LIVE_MODEL) throw new Error("GPT-Live 不支持诊断录音：先在「模型与语音」换回阶跃星辰语音。");
      }
      catch (error) {
        client?.connection.send({ type: "voice", voiceId: message.voiceId, conversationId: message.conversationId,
          event: { kind: "state", state: "error", detail: error instanceof Error ? error.message : String(error) } });

        return;
      }
    }

    if (message.type === "model_key_test") { void testKey(message);

 return; }

    if (message.type === "model_key_save") { void saveKey(message); return; }

    if (message.type === "retry_after_error" && message.target) {
      const config = configuredTarget(message.target);
      const conversationId = message.conversationId ?? "default";
      const saved = savedKeyTransactions.get(conversationId);
      savedKeyTransactions.delete(conversationId);
      const matchesSaved = saved && saved.requestId === message.keySaveRequestId && saved.runId === message.expectedRunId
        && saved.target === JSON.stringify(modelConfig(config)) && saved.roles === JSON.stringify([selected, fastSelected, backupSelected].map(modelConfig))
        && saved.connection === JSON.stringify(storedConnections[message.target.provider] ?? null)
        && saved.credential === credentialContents(storedCredentials[message.target.provider]);
      if (!matchesSaved || !config || !sameErrorTask(message.conversationId, message.expectedRunId) || !activeCore()?.conversations.get(conversationId)?.runtime.session.matchesModelConnection(config)) {
        client?.connection.send({ type: "agent_event", conversationId: message.conversationId, event: { kind: "error", message: "原模型连接已变化，没有继续。请重新检查连接。" } });
        return;
      }
    }

    if (message.type === "conversations_clear") return clearConversations(message);

    if (message.type === "hello" && client) client.phase = "greeted";

    if (!selected) { sendUnavailable(message);

 return; }

    const core = activeCore() ?? await ensureCore();

    if (message.type === "set_model") await prepareSelectedMainModel(message.model);

    if (message.type === "hello") { if (client) core.sendHelloOk(client.connection); }
    else core.handleMessage(message);
  }

  function sameErrorTask(conversationId: string | undefined, runId: string | undefined): boolean {
    const task = activeCore()?.conversations.getTaskProgress(conversationId ?? "default");
    return !!runId && task?.runId === runId && task.state === "failed";
  }

  function readConnectionMap(value: unknown): Record<string, InprocModelConfig> {
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    const result: Record<string, InprocModelConfig> = {};
    for (const [provider, raw] of Object.entries(value)) { const config = modelConfig(raw); if (config?.provider === provider) result[provider] = config; }
    return result;
  }

  function configuredTarget(requested: { provider: string; modelId: string; baseUrl?: string } | undefined): InprocModelConfig | null {
    if (!requested) return null;
    const target = servedConfig(requested);
    const credential = storedCredentials[target.provider];
    const boundEndpoint = credential?.type === "api_key" ? credential.env?.[CUSTOM_ENDPOINT_ENV] : undefined;
    if (target.provider === "custom" && boundEndpoint && boundEndpoint !== target.baseUrl) return null;
    const matches = [selected, fastSelected, backupSelected].filter(config => config && config.provider === target.provider && config.modelId === target.modelId && config.baseUrl === target.baseUrl);
    if (matches[0]) return matches[0];
    const connection = storedConnections[target.provider];
    if (connection && connection.baseUrl === target.baseUrl) return { ...connection, modelId: target.modelId };
    if (target.provider !== "custom" && target.baseUrl === undefined && storedCredentials[target.provider]) return { provider: target.provider, modelId: target.modelId };
    return null;
  }

  async function saveKey(message: Extract<ClientMessage, { type: "model_key_save" }>): Promise<void> {
    const reply = (ok: boolean) => client?.connection.send({ type: "model_key_save_result", conversationId: message.conversationId, requestId: message.requestId, ok });
    try {
      const config = configuredTarget(message.target);
      if (cancelledKeySaves.has(message.requestId) || !config || !sameErrorTask(message.conversationId, message.expectedRunId) || !activeCore()?.conversations.get(message.conversationId ?? "default")?.runtime.session.matchesModelConnection(config) || !client) { reply(false); return; }
      const ok = await new Promise<boolean>(resolve => {
        const timer = setTimeout(() => { keySaveReplies.delete(message.requestId); cancelKeySave(message.requestId); resolve(false); }, 9_000);
        keySaveReplies.set(message.requestId, value => { clearTimeout(timer); resolve(value); });
        client?.port.postMessage({ ...message, type: "inproc_key_save" });
      });
      const stillCurrent = !cancelledKeySaves.has(message.requestId) && sameErrorTask(message.conversationId, message.expectedRunId) && activeCore()?.conversations.get(message.conversationId ?? "default")?.runtime.session.matchesModelConnection(config) === true;
      log(`key-save: ${JSON.stringify({ stored: ok, cancelled: cancelledKeySaves.has(message.requestId), sameTask: sameErrorTask(message.conversationId, message.expectedRunId), sameModel: activeCore()?.conversations.get(message.conversationId ?? "default")?.runtime.session.matchesModelConnection(config) === true })}`);
      if (ok && stillCurrent) savedKeyTransactions.set(message.conversationId ?? "default", { requestId: message.requestId, runId: message.expectedRunId, target: JSON.stringify(modelConfig(config)), roles: message.roles, connection: message.connection, credential: credentialContents(modelCredential(config, message.key)) });
      reply(ok && stillCurrent);
    } catch (error) { log(`key-save: storage failure: ${(error instanceof Error ? error.name : "unknown")}`); reply(false); }
    finally { pendingKeySaves.delete(message.requestId); cancelledKeySaves.delete(message.requestId); }
  }

  async function testKey(message: Extract<ClientMessage, { type: "model_key_test" }>): Promise<void> {
    const reply = (result: { ok: boolean; ms?: number; reason?: string; detail?: string }) =>
      client?.connection.send({ type: "model_key_test_result", conversationId: message.conversationId, requestId: message.requestId, ...result });

    const config = configuredTarget(message.target);
    if (!config || !sameErrorTask(message.conversationId, message.expectedRunId) || !activeCore()?.conversations.get(message.conversationId ?? "default")?.runtime.session.matchesModelConnection(config)) return reply({ ok: false, reason: "原连接已变化，请重新打开并核对。" });
    const binding = JSON.stringify([selected, fastSelected, backupSelected, storedConnections[config.provider], storedCredentials[config.provider]]);
    const started = performance.now();
    const probe = deps.createRuntime(() => undefined);
    const timeout = AbortSignal.timeout(PROBE_TIMEOUT_MS);

    try {
      await probe.credentials.load({ ...storedCredentials, [config.provider]: modelCredential(config, message.key) });
      probe.applyLiveModels(liveModels);
      await probeModel(probe, config, timeout);
      if (binding !== JSON.stringify([selected, fastSelected, backupSelected, storedConnections[config.provider], storedCredentials[config.provider]]) || !configuredTarget(message.target) || !sameErrorTask(message.conversationId, message.expectedRunId) || !activeCore()?.conversations.get(message.conversationId ?? "default")?.runtime.session.matchesModelConnection(config)) return reply({ ok: false, reason: "测试期间连接已变化，请重新打开并核对。" });
      reply({ ok: true, ms: Math.round(performance.now() - started) });
    } catch (error) {
      if (binding !== JSON.stringify([selected, fastSelected, backupSelected, storedConnections[config.provider], storedCredentials[config.provider]]) || !configuredTarget(message.target) || !sameErrorTask(message.conversationId, message.expectedRunId) || !activeCore()?.conversations.get(message.conversationId ?? "default")?.runtime.session.matchesModelConnection(config)) return reply({ ok: false, reason: "测试期间连接已变化，请重新打开并核对。" });
      const raw = (error instanceof Error ? error.message : String(error)).split(message.key).join("[密钥已隐藏]");
      const copy = describeModelError(`模型请求最终失败：${raw}`);

      const reason = timeout.aborted ? `${PROBE_TIMEOUT_MS / 1000} 秒内没有回复，服务商可能正忙，可以再试一次。`
        : copy?.kind === "auth" ? "这个密钥也不能用。服务商不接受它，或它不能用这个模型。" : `${copy?.title ?? "连接失败"}。`;

      reply({ ok: false, reason, detail: raw.slice(0, 2000) });
    }
  }

  let lastMessage = Date.now();
  let queued = 0;
  let sleepCheckInFlight = false;
  const quiet = (minIdleMs = IDLE_QUIET_MS) => !queued && !deps.busy() && !pendingKeySaves.size && !deferredCreates.length
    && runtime.phase !== "starting" && Date.now() - lastMessage >= minIdleMs;
  const sendKeepalive = (owner: NonNullable<typeof client>, minIdleMs = IDLE_QUIET_MS) => {
    const beat = (idle: boolean) => {
      if (idle) clearModelImageCache();
      if (owner === client) owner.port.postMessage({ type: "inproc_keepalive", idle });
    };
    if (!quiet(minIdleMs)) { beat(false); return; }
    const core = activeCore();
    if (!core) { beat(true); return; }
    if (sleepCheckInFlight) return;
    sleepCheckInFlight = true;
    void core.prepareSleep().then(
      ok => beat(ok && quiet(minIdleMs)),
      () => beat(false),
    ).finally(() => { sleepCheckInFlight = false; });
  };
  setInterval(() => {
    const owner = client;
    if (!owner) return;
    sendKeepalive(owner);
  }, INPROC_KEEPALIVE_MS);

  deps.onConnect(next => {
    if (next.name !== INPROC_PORT_NAME) return;

    const conn: ClientConn = {
      send: (frame: ServerMessage) => next.postMessage(frame),
      close: () => next.disconnect(),
    };

    client = { phase: "attached", port: next, connection: conn };
    activeCore()?.adoptClient(conn);
    let queue = Promise.resolve();
    next.onMessage.addListener((raw: Inbound) => {
      if (raw.type === "inproc_sleep_check") {
        const owner = client;
        if (owner?.port === next) sendKeepalive(owner, SLEEP_PROBE_QUIET_MS);
        return;
      }
      lastMessage = Date.now();
      if (raw.type === "inproc_key_save_result") {
        if (typeof raw.requestId === "string" && typeof raw.ok === "boolean") { keySaveReplies.get(raw.requestId)?.(raw.ok); keySaveReplies.delete(raw.requestId); }
        return;
      }
      if (raw.type === "model_key_cancel") {
        log("key-save: panel cancelled");
        cancelKeySave(raw.requestId);
        if (!pendingKeySaves.has(raw.requestId)) setTimeout(() => cancelledKeySaves.delete(raw.requestId), 30_000);
        return;
      }
      if (raw.type === "model_key_save") pendingKeySaves.set(raw.requestId, { conversationId: raw.conversationId ?? "default", roles: raw.roles, connection: raw.connection, provider: raw.target.provider, before: credentialContents(storedCredentials[raw.target.provider]), after: credentialContents(modelCredential(raw.target, raw.key)) });
      else if (raw.type === "inproc_config") {
        const roles = JSON.stringify([modelConfig(raw.config), modelConfig(raw.fast), modelConfig(raw.backup)]);
        for (const [id, pending] of pendingKeySaves) {
          const credential = credentialContents(raw.credentials?.[pending.provider]);
          const connection = JSON.stringify(readConnectionMap(raw.connections)[pending.provider] ?? null);
          if (roles !== pending.roles || connection !== pending.connection || credential !== pending.before && credential !== pending.after) { log(`key-save: config invalidated ${JSON.stringify({ roles: roles === pending.roles, connection: connection === pending.connection, before: credential === pending.before, after: credential === pending.after })}`); cancelKeySave(id); }
        }
      } else if (raw.type === "set_model" || raw.type === "user_message" || raw.type === "steer" || raw.type === "abort" || raw.type === "task_action") {
        const conversationId = raw.type === "task_action" ? raw.request.conversationId : raw.conversationId ?? "default";
        savedKeyTransactions.delete(conversationId);
        for (const [id, pending] of pendingKeySaves) if (pending.conversationId === conversationId) cancelKeySave(id);
      }
      queued++;
      queue = queue.then(() => handle(raw)).finally(() => { queued--; }).catch(error => {
        conn.send({ type: "agent_event", event: { kind: "error", message: error instanceof Error ? error.message : String(error) } });
      });
    });
    next.onDisconnect.addListener(() => {
      if (client?.port !== next) return;
      client = null;
      clearModelImageCache();
      savedKeyTransactions.clear();
      for (const id of pendingKeySaves.keys()) cancelKeySave(id);
      activeCore()?.onClientGone(conn);
    });
  });
}
