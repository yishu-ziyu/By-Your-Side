import { answerMarkdown } from "../../../shared/answer-cards.js";
import type { PagePick, PickRect } from "../../../shared/page-pick.js";
import { isPointAsk, PAGE_POINT_PORT, pickedUrl, type PagePointEvent, type PointFromBackground, type PointImage, type PointTab, type PointToBackground } from "../../../shared/page-point.js";
import { tabFileKind } from "../../../shared/tab-icon.js";
import type { Attachment, ClientMessage, PageContext, ServerMessage } from "../../../shared/protocol.js";
import type { ReadingTranscript } from "../../../shared/reading.js";
import { resolveRealFaviconDataUrl } from "../shared/favicon-cache.js";
import { INPROC_DOCUMENT } from "../inproc/shared.js";
import type { PageSession } from "./page-session.js";
import { providePointSetup } from "./point-voice.js";
import { POINT_DICTATION_END, POINT_SETUP_PORT, POINT_DICTATION_LEVEL, POINT_DICTATION_TARGET, type PointDictationCommand, type PointDictationLevelMessage, type PointDictationReply } from "../shared/ptt.js";

const IMAGE_SIDE_MAX = 1400;
const CAPTURE_RETRY_MS = 600;
const SETTLE_MS = 800;
const ANSWER_MAX = 6000;

interface Dependencies {
  ready?: () => Promise<boolean>;
  send(message: ClientMessage): boolean;
  sessionForPoint(windowId: number, cancelled: () => boolean): Promise<PageSession>;
  act(conversationId: string, text: string, context: PageContext, attachments: Attachment[]): Promise<boolean>;
  heldByUser(conversationId: string): Promise<boolean>;
  openConversation(windowId: number): Promise<string | null>;
  note(conversationId: string, exchange: { text: string; answer: string; attachments: Attachment[]; transcript?: ReadingTranscript }): Promise<void>;
  stopTask(conversationId: string): void;
}

interface AgentRun { port: chrome.runtime.Port; requestId: string; sourceTabId: number; windowId: number; saw: boolean; deliveries: string[]; text: string; tabId?: number; settle?: ReturnType<typeof setTimeout> }

async function resolvePointTab(tabId: number | undefined, sourceTabId: number, windowId: number): Promise<PointTab | undefined> {
  if (typeof tabId !== "number" || !Number.isSafeInteger(tabId) || tabId <= 0 || tabId === sourceTabId) return undefined;
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  const url = tab?.url || tab?.pendingUrl;

  if (!tab?.id || !url || !/^https?:/.test(url) || (tab.active && tab.windowId === windowId)) return undefined;
  let host = url;

  try { host = new URL(url).host.replace(/^www\./, ""); } catch { }
  const title = (tab.title || host).trim().slice(0, 80);
  const fileKind = tabFileKind(url, tab.title);

  if (fileKind) return { id: tab.id, title, host, fileKind };
  const iconDataUrl = await resolveRealFaviconDataUrl(url, tab.favIconUrl);

  return { id: tab.id, title, host, ...(iconDataUrl ? { iconDataUrl } : {}) };
}

async function capture(windowId: number, rect: PickRect, viewport: { width: number; height: number }): Promise<string> {
  const shoot = () => chrome.tabs.captureVisibleTab(windowId, { format: "png" });
  // WHY: Chrome allows two captures a second, so quick picks in a row need one spaced retry.
  const shot = await shoot().catch(() => new Promise<string>((done, fail) => setTimeout(() => shoot().then(done, fail), CAPTURE_RETRY_MS)));
  const bitmap = await createImageBitmap(await (await fetch(shot)).blob());

  try {
    const sx = bitmap.width / viewport.width, sy = bitmap.height / viewport.height;
    const width = Math.round(rect.width * sx), height = Math.round(rect.height * sy);

    if (width < 2 || height < 2) throw new Error("这一块不在画面里");
    const scale = Math.min(1, IMAGE_SIDE_MAX / Math.max(width, height));
    const canvas = new OffscreenCanvas(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
    const ctx = canvas.getContext("2d");

    if (!ctx) throw new Error("画面没截出来");
    ctx.drawImage(bitmap, Math.round(rect.x * sx), Math.round(rect.y * sy), width, height, 0, 0, canvas.width, canvas.height);
    const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: "image/jpeg", quality: 0.88 })).arrayBuffer());
    let binary = "";
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));

    return `data:image/jpeg;base64,${btoa(binary)}`;
  } finally { bitmap.close(); }
}

const attachmentsOf = (picks: readonly PagePick[], images: readonly PointImage[], tabId: number): Attachment[] => picks.map((pick, index): Attachment => {
  const image = images.find(item => item.number === index + 1);

  const part = { id: `pick_${pick.id}`, name: `${index + 1}. ${pick.title}`, pick: { ...pick, tabId } };
  return image?.dataBase64 ? { ...part, type: "image", mimeType: image.mimeType, dataBase64: image.dataBase64 }
    : { ...part, type: "pick" };
});

export function installPagePoint(deps: Dependencies) {
  const asks = new Map<string, chrome.runtime.Port>();
  const runs = new Map<string, AgentRun>();
  const waitingForModel = new Map<chrome.runtime.Port, string>();
  const offered = new Map<chrome.runtime.Port, Set<number>>();
  const dictating = new Map<string, chrome.runtime.Port>();
  const post = (port: chrome.runtime.Port, message: PointFromBackground) => { try { port.postMessage(message); } catch { } };
  const notifyGone = (tabId: number, closed: boolean) => {
    for (const [port, ids] of offered) {
      if (ids.delete(tabId)) post(port, { type: "tab_gone", tabId, ...(closed ? { closed: true } : {}) });
    }
  };

  chrome.runtime.onMessage?.addListener((raw: Partial<PointDictationLevelMessage> | undefined, sender) => {
    if (sender.id !== chrome.runtime.id || raw?.type !== POINT_DICTATION_LEVEL || typeof raw.id !== "string" || typeof raw.level !== "number") return;
    const owner = dictating.get(raw.id);
    if (owner) post(owner, { type: "dictated", id: raw.id, phase: "level", level: raw.level });
  });

  chrome.runtime.onMessage?.addListener((raw, sender) => {
    if (raw?.type !== POINT_DICTATION_END || typeof raw.id !== "string" || typeof raw.message !== "string") return;
    if (sender.id !== chrome.runtime.id || sender.tab || sender.url !== chrome.runtime.getURL(INPROC_DOCUMENT)) return;
    const owner = dictating.get(raw.id);
    if (!owner) return;
    dictating.delete(raw.id);
    post(owner, { type: "dictated", id: raw.id, phase: "error", error: raw.message });
  });

  chrome.tabs.onRemoved.addListener(tabId => notifyGone(tabId, true));
  chrome.tabs.onActivated.addListener(info => notifyGone(info.tabId, false));

  chrome.runtime.onConnect.addListener(port => {
    if (port.name.startsWith(POINT_SETUP_PORT)) {
      providePointSetup(port, () => dictating.has(port.name.slice(POINT_SETUP_PORT.length)));
      return;
    }
    const tab = port.sender?.tab;

    if (port.name !== PAGE_POINT_PORT || port.sender?.id !== chrome.runtime.id || tab?.id === undefined || port.sender.frameId !== 0) return;
    const tabId = tab.id, windowId = tab.windowId;
    const stopped = new Set<string>();
    let disconnected = false;
    let binding: { requestId: string; id: string } | undefined;
    offered.set(port, new Set());
    const context = (): PageContext => ({ tabId, title: port.sender?.tab?.title ?? tab.title ?? "", url: port.sender?.url ?? tab.url ?? "" });

    let starting: { id: string; done: Promise<void> } | undefined;
    const handleDictate = async (message: Extract<PointToBackground, { type: "dictate" }>) => {
      const command: PointDictationCommand = { target: POINT_DICTATION_TARGET, id: message.id, phase: message.phase };
      if (message.phase === "start") {
        for (const [id, owner] of dictating) {
          dictating.delete(id);
          // WHY: the replacement can be cancelled while waking, before it ever reaches the recorder.
          void chrome.runtime.sendMessage({ target: POINT_DICTATION_TARGET, id, phase: "cancel" } satisfies PointDictationCommand).catch(() => {});
          post(owner, { type: "dictated", id, phase: "error", error: "已在其他位置开始听写。" });
        }
        dictating.set(message.id, port);
      } else if (dictating.get(message.id) !== port) return;
      else if (message.phase === "cancel") dictating.delete(message.id);
      else if (message.phase === "stop") post(port, { type: "dictated", id: message.id, phase: "transcribing" });

      if (message.phase === "start" && deps.ready) {
        const ready = await deps.ready();
        if (disconnected || dictating.get(message.id) !== port) return;
        if (!ready) {
          dictating.delete(message.id);
          post(port, { type: "dictated", id: message.id, phase: "error", error: "听写服务还没就绪，请稍后再试。" });
          return;
        }
      }
      const reply = await (chrome.runtime.sendMessage(command) as Promise<PointDictationReply | undefined>).catch(() => undefined);

      if (disconnected || message.phase === "cancel" || dictating.get(message.id) !== port) return;

      if (!reply) {
        dictating.delete(message.id);
        post(port, { type: "dictated", id: message.id, phase: "error", error: "听写服务还没就绪，请稍后再试。" });
        return;
      }

      if (!reply.ok) {
        dictating.delete(message.id);
        if (reply.reason === "permission") void chrome.tabs.create({ url: chrome.runtime.getURL("voice-permission.html") });
        if (reply.reason === "cancelled") post(port, { type: "dictated", id: message.id, phase: "done", text: "" });
        else post(port, { type: "dictated", id: message.id, phase: "error", error: reply.message });
        return;
      }

      if (message.phase === "start") {
        post(port, { type: "dictated", id: message.id, phase: "listening" });
      } else if (message.phase === "stop") {
        dictating.delete(message.id);
        post(port, { type: "dictated", id: message.id, phase: "done", text: reply.text ?? "" });
      }
    };

    const handleGuide = async (message: Extract<PointToBackground, { type: "guide" }>, conversationId: string) => {
      asks.delete(message.requestId);
      if (disconnected || stopped.has(message.requestId)) return;
      const target = await deps.heldByUser(conversationId) ? await deps.openConversation(windowId) : conversationId;

      if (disconnected || stopped.has(message.requestId)) return;
      if (!target) { post(port, { type: "result", requestId: message.requestId, text: "", error: "没能启动页面指路。在侧栏新建一个会话再试。" }); return; }
      const instruction = `教我一步一步操作这一页，我自己来做、不要替我点：${message.shown}`;

      if (!await deps.act(target, instruction, context(), attachmentsOf(message.ask.picks, message.ask.images, tabId))) {
        post(port, { type: "result", requestId: message.requestId, text: "", error: "没能启动页面指路。" });
        return;
      }

      post(port, { type: "result", requestId: message.requestId, text: "" });
    };

    const begin = async (message: Extract<PointToBackground, { type: "ask" }>) => {
      const { requestId, question, title, url, picks, slots, images, history } = message;
      if (asks.has(requestId)) return;
      waitingForModel.delete(port);
      asks.set(requestId, port);
      const cancelled = () => disconnected || stopped.has(requestId) || asks.get(requestId) !== port;
      const session = await deps.sessionForPoint(windowId, cancelled).catch(() => ({ kind: "unavailable" as const }));
      if (cancelled()) return;
      if (session.kind === "needs_model") {
        asks.delete(requestId);
        waitingForModel.set(port, requestId);
        post(port, { type: "reply", requestId, state: "needs_model", text: "" });
        return;
      }
      if (session.kind === "ready") {
        binding = { requestId, id: session.id };
        if (deps.send({ type: "page_point_request", requestId, conversationId: session.id, question, title, url, picks, slots, images, history })) return;
      }
      asks.delete(requestId);
      post(port, { type: "reply", requestId, state: "error", text: "", error: "暂时连不上会话，问题还在。" });
    };

    const receive = async (message: PointToBackground) => {
      if (message.type === "capture") {
        const [shown] = await chrome.tabs.query({ active: true, windowId });
        const dataUrl = shown?.id === tabId ? await capture(windowId, message.rect, message.viewport).catch(() => null) : null;
        post(port, { type: "captured", id: message.id, dataUrl });

        return;
      }

      if (message.type === "switch_tab") {
        const allowed = offered.get(port);

        if (!allowed?.has(message.tabId)) return;
        allowed.delete(message.tabId);
        const target = await chrome.tabs.get(message.tabId).catch(() => null);

        if (!target) { post(port, { type: "tab_gone", tabId: message.tabId, closed: true }); return; }
        await chrome.tabs.update(message.tabId, { active: true }).catch(() => undefined);
        if (target.windowId !== windowId) await chrome.windows.update(target.windowId, { focused: true }).catch(() => undefined);
        post(port, { type: "tab_gone", tabId: message.tabId });

        return;
      }

      if (message.type === "dictate") {
        // WHY: a quick stop can arrive before microphone startup. Cancellation must still bypass the wait.
        if (message.phase === "start") {
          const pending = { id: message.id, done: handleDictate(message) };
          starting = pending;
          try { await pending.done; }
          finally { if (starting === pending) starting = undefined; }
        } else {
          if (message.phase === "stop" && starting?.id === message.id) await starting.done;
          if (!disconnected) await handleDictate(message);
        }
        return;
      }

      if (message.type === "stop") {
        stopped.add(message.requestId);
        if (stopped.size > 64) stopped.delete(stopped.values().next().value!);
        if (waitingForModel.get(port) === message.requestId) waitingForModel.delete(port);
        if (asks.get(message.requestId) === port && asks.delete(message.requestId)) deps.send({ type: "page_point_cancel", requestId: message.requestId });
        for (const [conversationId, run] of runs) if (run.requestId === message.requestId) { clearTimeout(run.settle); runs.delete(conversationId); deps.stopTask(conversationId); }

        return;
      }

      if (message.type === "connect_model") {
        if (waitingForModel.get(port) !== message.requestId) return;
        await chrome.runtime.openOptionsPage().catch(() => post(port, { type: "reply", requestId: message.requestId, state: "error", text: "", error: "设置页没能打开，请从侧栏打开「模型与语音」。" }));
        return;
      }
      if (message.type === "ask") {
        const { requestId } = message;
        if (!isPointAsk(message)) { post(port, { type: "result", requestId, text: "", error: "选的内容太多。去掉几处再试。" }); return; }
        await begin(message);
        return;
      }

      // WHY: 生成期间切换侧栏，原文、回答和交给助手的动作仍然属于发问时的会话。
      if (!binding || binding.requestId !== message.requestId || stopped.has(message.requestId)) return;
      const conversationId = binding.id;

      if (message.type === "exchange") {
        const transcript: ReadingTranscript = { threadId: crypto.randomUUID(), source: { text: message.picks.map((pick, i) => `[${i + 1}] ${pick.title}\n${pick.text}`).join("\n\n").slice(0, 6000) || "网页选取", surrounding: "", truncated: false, ...context() }, turns: [{ question: message.shown.slice(0, 2000), answer: message.answer.slice(0, ANSWER_MAX), state: "done" }] };
        await deps.note(conversationId, { text: message.shown, answer: message.answer, attachments: attachmentsOf(message.picks, message.images, tabId), transcript });

        return;
      }

      const ask = message.ask;

      if (!isPointAsk(ask)) { post(port, { type: "result", requestId: message.requestId, text: "", error: "选的内容太多。去掉几处再试。" }); return; }

      if (message.type === "open") {
        asks.delete(message.requestId);
        if (disconnected || stopped.has(message.requestId)) return;
        const url = pickedUrl(ask, message.url);

        if (!url) { post(port, { type: "result", requestId: message.requestId, text: "", error: "没找到可打开的网页地址。" }); return; }

        try {
          const source = await chrome.tabs.get(tabId);
          if (disconnected || stopped.has(message.requestId)) return;
          await chrome.tabs.create({ url, active: true, windowId: source.windowId, index: source.index + 1, openerTabId: tabId });
        } catch {
          post(port, { type: "result", requestId: message.requestId, text: "", error: "没能打开这个网页。" });

          return;
        }

        post(port, { type: "result", requestId: message.requestId, text: `已打开 ${url}` });
        void deps.note(conversationId, { text: message.shown, answer: `已打开 ${url}`, attachments: attachmentsOf(ask.picks, ask.images, tabId) }).catch(error => console.warn("[page-point]", error));

        return;
      }

      if (deps.ready) {
        const ready = await deps.ready();
        if (disconnected || stopped.has(message.requestId) || binding?.requestId !== message.requestId) return;
        if (!ready) { post(port, { type: "result", requestId: message.requestId, text: "", error: "助手暂时无法连接，请重试。" }); return; }
      }
      if (message.type === "guide") { await handleGuide(message, conversationId); return; }

      // WHY: a conversation that is waiting for the user only stores new requests, so work handed to it would never start.
      const target = await deps.heldByUser(conversationId) ? await deps.openConversation(windowId) : conversationId;

      if (disconnected || stopped.has(message.requestId)) return;
      if (!target) { post(port, { type: "result", requestId: message.requestId, text: "", error: "没能交给助手。在侧栏新建一个会话再试。" }); return; }
      const previous = runs.get(target);
      if (previous) clearTimeout(previous.settle);
      const current: AgentRun = { port, requestId: message.requestId, sourceTabId: tabId, windowId, saw: false, deliveries: [], text: "" };
      runs.set(target, current);

      if (!await deps.act(target, message.shown, context(), attachmentsOf(ask.picks, ask.images, tabId))) {
        if (runs.get(target) !== current) return;
        clearTimeout(current.settle);
        runs.delete(target);
        post(port, { type: "result", requestId: message.requestId, text: "", error: "这次没能交给助手。" });
      }
    };

    port.onMessage.addListener((message: PointToBackground) => { void receive(message).catch(error => console.warn("[page-point]", error)); });
    port.onDisconnect.addListener(() => {
      disconnected = true;
      waitingForModel.delete(port);
      offered.delete(port);
      for (const [id, owner] of dictating) if (owner === port) { dictating.delete(id); void chrome.runtime.sendMessage({ target: POINT_DICTATION_TARGET, id, phase: "cancel" } satisfies PointDictationCommand).catch(() => {}); }
      for (const [requestId, owner] of asks) if (owner === port) { asks.delete(requestId); deps.send({ type: "page_point_cancel", requestId }); }
      for (const [conversationId, run] of runs) if (run.port === port) { clearTimeout(run.settle); runs.delete(conversationId); }
    });
  });

  return {
    modelReady(): void {
      for (const [port, requestId] of waitingForModel) post(port, { type: "model_ready", requestId });
      waitingForModel.clear();
    },
    awaitingModel: () => waitingForModel.size > 0,
    busy: () => !!asks.size || !!runs.size || !!dictating.size,
    disconnected(): void {
      for (const [requestId, port] of asks) post(port, { type: "reply", requestId, state: "error", text: "", error: "助手断线了，这次没答完。稍等再问一次。" });
      asks.clear();
      for (const run of runs.values()) {
        clearTimeout(run.settle);
        // WHY: not sent as an error, because the card answers an error with "press Enter to retry", and this work may already be done.
        post(run.port, { type: "result", requestId: run.requestId, text: "助手断线了。在侧栏看做到哪了，没做完就点「继续原任务」。" });
      }
      runs.clear();
    },
    receive(event: PagePointEvent): void {
      const port = asks.get(event.requestId);

      if (!port) return;
      if (event.state === "needs_model") waitingForModel.set(port, event.requestId);
      if (event.state === "done" || event.state === "error" || event.state === "needs_model") asks.delete(event.requestId);
      post(port, { type: "reply", requestId: event.requestId, state: event.state, text: event.text, ...(event.error ? { error: event.error } : {}) });
    },
    server(msg: ServerMessage): void {
      const conversationId = msg.type === "task_view" ? msg.view.conversationId : msg.type === "agent_event" ? msg.conversationId : undefined;
      const run = conversationId ? runs.get(conversationId) : undefined;

      if (!conversationId || !run) return;

      if (msg.type === "agent_event") {
        const event = msg.event;

        if (event.kind === "user_delivery" && event.delivery.kind !== "ack") {
          run.deliveries.push(answerMarkdown(event.delivery.text));
          if (typeof event.delivery.tabId === "number") run.tabId = event.delivery.tabId;
        } else if (event.kind === "text_delta") run.text += event.delta;
        else if (event.kind === "tool_start") run.text = "";

        return;
      }

      if (msg.type !== "task_view") return;
      const { view } = msg;
      clearTimeout(run.settle);

      if (view.state === "running") {
        run.saw = true;
        post(run.port, { type: "step", requestId: run.requestId, text: (view.active.at(-1)?.action ?? view.lastAction?.action ?? "正在处理").slice(0, 120) });
      } else if (view.state === "paused") post(run.port, { type: "step", requestId: run.requestId, text: "等你操作。做完在侧栏点「交还」" });
      else if (run.saw) run.settle = setTimeout(() => {
        if (runs.get(conversationId) !== run) return;
        runs.delete(conversationId);
        const text = (run.deliveries.join("\n\n") || answerMarkdown(run.text)).slice(0, ANSWER_MAX);
        const failed = view.state === "failed" || !text.trim();
        void resolvePointTab(run.tabId, run.sourceTabId, run.windowId).then(tab => {
          if (tab) offered.get(run.port)?.add(tab.id);
          post(run.port, { type: "result", requestId: run.requestId, text, ...(tab ? { tab } : {}), ...(failed && !text.trim() ? { error: view.state === "cancelled" ? "已中止。" : "没做完。在侧栏看过程。" } : {}) });
        });
      }, SETTLE_MS);
    },
  };
}
