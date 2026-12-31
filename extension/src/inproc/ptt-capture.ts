import {
  POINT_DICTATION_END,
  POINT_DICTATION_LEVEL,
  POINT_DICTATION_TARGET,
  PTT_LEVEL,
  PTT_TARGET,
  type PointDictationCommand,
  type PointDictationLevelMessage,
  type PointDictationReply,
  type PttCommand,
  type PttLevelMessage,
  type PttReply,
} from "../shared/ptt.js";
import { startPointRecording } from "./point-recording.js";
import { createDictation, type Dictation, type DictationSocket } from "./ptt-dictation.js";

function openSocket(url: string): DictationSocket {
  const ws = new WebSocket(url);
  const socket: DictationSocket = { send: data => ws.send(data), close: () => ws.close(), onopen: null, onmessage: null, onclose: null, onerror: null };
  ws.onopen = () => socket.onopen?.();
  ws.onmessage = event => socket.onmessage?.(String(event.data));
  ws.onclose = () => socket.onclose?.();
  ws.onerror = () => socket.onerror?.();

  return socket;
}

type Recording = { dictation: Dictation; mic: { phase: "opening" } | { phase: "recording"; release(): void } };

const STANDBY_MS = 5 * 60_000;

const LEVEL_EVERY_MS = 80;

const levelOf = (rms: number) => Math.min(1, rms * 5);

async function openMicrophone(onFrame: (frame: ArrayBuffer) => void, onLevel: (level: number) => void): Promise<() => void> {
  const context = new AudioContext({ sampleRate: 24_000 });
  let stream: MediaStream;

  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  } catch (error) {
    await context.close();
    throw error;
  }

  let worklet: AudioWorkletNode;

  try {
    await context.audioWorklet.addModule(chrome.runtime.getURL("voice-worklet.js"));
    worklet = new AudioWorkletNode(context, "voice-capture");
  } catch (error) {
    stream.getTracks().forEach(track => track.stop());
    await context.close();
    throw error;
  }
  let peak = 0;
  let reportedAt = 0;
  worklet.port.onmessage = ({ data }) => {
    const frame = data as { pcm: ArrayBuffer; rms: number };
    onFrame(frame.pcm);
    peak = Math.max(peak, frame.rms);

    if (performance.now() - reportedAt < LEVEL_EVERY_MS) return;
    onLevel(levelOf(peak));
    peak = 0;
    reportedAt = performance.now();
  };
  context.createMediaStreamSource(stream).connect(worklet);

  return () => {
    stream.getTracks().forEach(track => track.stop());
    worklet.port.onmessage = null;
    void context.close();
  };
}

export function installPushToTalk(): () => boolean {
  let current: Recording | null = null;
  let standby: { dictation: Dictation; expire: ReturnType<typeof setTimeout> } | null = null;

  const connect = () => {
    const dictation = createDictation({ open: openSocket });
    dictation.start();

    return dictation;
  };

  const warm = () => {
    if (standby?.dictation.alive()) return;
    const dictation = connect();
    const expire = setTimeout(() => {
      if (standby?.dictation !== dictation) return;
      standby = null;
      dictation.cancel();
    }, STANDBY_MS);
    standby = { dictation, expire };
  };

  const take = (): Dictation => {
    const ready = standby;
    standby = null;

    if (!ready) return connect();
    clearTimeout(ready.expire);

    if (ready.dictation.alive()) return ready.dictation;
    ready.dictation.cancel();

    return connect();
  };

  const releaseMic = (recording: Recording | null) => {
    if (recording?.mic.phase === "recording") recording.mic.release();
  };

  const start = async (): Promise<PttReply> => {
    current?.dictation.cancel();
    releaseMic(current);
    const dictation = take();
    const recording: Recording = { dictation, mic: { phase: "opening" } };
    current = recording;

    try {
      const release = await openMicrophone(frame => dictation.push(frame), level => {
        if (current === recording) void chrome.runtime.sendMessage({ type: PTT_LEVEL, level } satisfies PttLevelMessage).catch(() => {});
      });
      recording.mic = { phase: "recording", release };
    } catch (error) {
      dictation.cancel();

      if (current === recording) current = null;

      return error instanceof DOMException && error.name === "NotAllowedError" ? { ok: false, reason: "permission" } : { ok: false, reason: "device", message: error instanceof Error ? error.message : String(error) };
    }

    if (current !== recording) releaseMic(recording);

    return { ok: true };
  };

  const stop = async (): Promise<PttReply> => {
    const recording = current;
    current = null;

    if (!recording) return { ok: false, reason: "cancelled" };
    releaseMic(recording);
    const result = recording.dictation.stop();
    warm();

    return result;
  };

  type PointCapture = { id: string; abort: AbortController; ready?: ReturnType<typeof startPointRecording>; opening?: boolean; stopping?: boolean };
  let pointCapture: PointCapture | null = null;
  const cancelled = (): PointDictationReply => ({ ok: false, reason: "cancelled", message: "已取消" });

  const cancelPointCapture = (id?: string) => {
    if (!pointCapture || (id !== undefined && pointCapture.id !== id)) return;
    const active = pointCapture;
    pointCapture = null;
    active.abort.abort();
  };

  const startPointDictation = async (id: string): Promise<PointDictationReply> => {
    cancelPointCapture();
    const capture: PointCapture = { id, abort: new AbortController() };
    pointCapture = capture;
    const level = (value: number) => {
      if (pointCapture !== capture) return;
      void chrome.runtime.sendMessage({ type: POINT_DICTATION_LEVEL, id, level: value } satisfies PointDictationLevelMessage).catch(() => {});
    };
    const interrupted = (message: string) => {
      if (pointCapture !== capture) return;
      cancelPointCapture(id);
      void chrome.runtime.sendMessage({ type: POINT_DICTATION_END, id, message }).catch(() => {});
    };
    try {
      capture.ready = startPointRecording(id, capture.abort.signal, level, interrupted, () => { capture.opening = true; });
      await capture.ready;
      return pointCapture === capture ? { ok: true } : cancelled();
    } catch (error) {
      if (pointCapture !== capture) return cancelled();
      cancelPointCapture(id);
      if (error instanceof DOMException && error.name === "NotAllowedError") return { ok: false, reason: "permission", message: "麦克风还没授权，已打开授权页。" };
      return { ok: false, reason: "failed", message: error instanceof Error ? error.message : "听写启动失败" };
    }
  };

  const stopPointDictation = async (id: string): Promise<PointDictationReply> => {
    const capture = pointCapture;
    if (!capture || capture.id !== id) return cancelled();
    if (!capture.opening) { cancelPointCapture(id); return cancelled(); }
    if (!capture.ready || capture.stopping) return cancelled();
    capture.stopping = true;
    try {
      const finish = await capture.ready;
      if (pointCapture !== capture) return cancelled();
      const text = (await finish()).trim();
      if (pointCapture !== capture) return cancelled();
      if (!text) return { ok: false, reason: "empty", message: "没有听到声音，再试一次。" };
      return { ok: true, text };
    } catch (error) {
      if (pointCapture !== capture) return cancelled();
      return { ok: false, reason: "failed", message: error instanceof Error ? error.message : "听写失败，请重试。" };
    } finally {
      if (pointCapture === capture) cancelPointCapture(id);
    }
  };

  chrome.runtime.onMessage.addListener((command: Partial<PttCommand | PointDictationCommand> | undefined, sender, sendResponse) => {
    if (sender.id !== chrome.runtime.id) return;

    if (command?.target === POINT_DICTATION_TARGET) {
      if (sender.tab || !command.id) return;
      const cmd = command as PointDictationCommand;
      if (cmd.phase === "cancel") { cancelPointCapture(cmd.id); sendResponse({ ok: true } satisfies PointDictationReply); return; }
      void (cmd.phase === "start" ? startPointDictation(cmd.id) : stopPointDictation(cmd.id)).then(sendResponse);
      return true;
    }

    if (command?.target !== PTT_TARGET) return;

    if (command.phase === "cancel") {
      current?.dictation.cancel();
      releaseMic(current);
      current = null;
      warm();
      sendResponse({ ok: true });

      return;
    }

    if (command.phase === "warm") {
      warm();
      sendResponse({ ok: true });

      return;
    }

    void (command.phase === "start" ? start() : stop()).then(sendResponse);

    return true;
  });
  return () => !!current || !!pointCapture;
}
