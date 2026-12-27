import {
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
import { readDictationSettings, readVoiceDictationKey, type CloudDictationProvider } from "../shared/dictation-config.js";
import { openRealtimeDictation, type RealtimeDictation } from "../shared/dictation-realtime.js";
import { recordDictation, transcribeDictation, type DictationRecording } from "../shared/dictation-service.js";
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

export function installPushToTalk(): void {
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

  type PointCapture = {
    id: string;
    cloud: { provider: CloudDictationProvider; key: string } | null;
    abort: AbortController;
    recording: DictationRecording | null;
    realtime: RealtimeDictation | null;
  };
  let pointCapture: PointCapture | null = null;

  const cancelPointCapture = (id?: string) => {
    if (!pointCapture || (id && pointCapture.id !== id)) return;
    const active = pointCapture;
    pointCapture = null;
    active.abort.abort();
    active.recording?.cancel();
    active.realtime?.cancel();
  };

  const startPointDictation = async (id: string): Promise<PointDictationReply> => {
    cancelPointCapture();
    const abort = new AbortController();
    const capture: PointCapture = { id, abort, cloud: null, recording: null, realtime: null };
    pointCapture = capture;

    try {
      const settings = await readDictationSettings();
      abort.signal.throwIfAborted();
      const provider = settings.provider === "chrome" ? "stepfun-realtime" : settings.provider;
      const key = settings.provider === "chrome" ? (await readVoiceDictationKey()).key : settings.key;
      abort.signal.throwIfAborted();
      if (!key) {
        pointCapture = null;
        return { ok: false, reason: "unconfigured", message: settings.provider === "chrome"
          ? "网页语音输入请先在设置中配置云端听写服务（MiniMax / 阶跃 / 硅基流动）。"
          : "请先在设置中完成听写密钥配置。" };
      }
      const emitLevel = (level: number) => {
        if (pointCapture === capture) {
          void chrome.runtime.sendMessage({ type: POINT_DICTATION_LEVEL, id, level } satisfies PointDictationLevelMessage).catch(() => {});
        }
      };
      const onLimit = () => { if (pointCapture === capture) cancelPointCapture(id); };
      if (provider === "stepfun-realtime") {
        const realtime = await openRealtimeDictation(key, abort.signal, () => {}, () => {});
        if (pointCapture !== capture) { realtime.cancel(); return { ok: false, reason: "cancelled", message: "已取消" }; }
        capture.realtime = realtime;
        capture.recording = await recordDictation(abort.signal, emitLevel, onLimit, { push: pcm => realtime.push(pcm), retain: false });
      } else {
        capture.cloud = { provider, key };
        capture.recording = await recordDictation(abort.signal, emitLevel, onLimit);
      }
      if (pointCapture !== capture) { capture.recording?.cancel(); capture.realtime?.cancel(); return { ok: false, reason: "cancelled", message: "已取消" }; }
      return { ok: true };
    } catch (error) {
      if (pointCapture !== capture) return { ok: false, reason: "cancelled", message: "已取消" };
      cancelPointCapture(id);
      if (error instanceof DOMException && error.name === "NotAllowedError") return { ok: false, reason: "permission", message: "麦克风还没授权，已打开授权页。" };
      if (error instanceof DOMException && error.name === "AbortError") return { ok: false, reason: "cancelled", message: "已取消" };
      return { ok: false, reason: "failed", message: error instanceof Error ? error.message : "听写启动失败" };
    }
  };

  const stopPointDictation = async (id: string): Promise<PointDictationReply> => {
    const capture = pointCapture;
    if (!capture || capture.id !== id) return { ok: false, reason: "cancelled", message: "已取消" };
    if (!capture.recording) {
      cancelPointCapture(id);
      return { ok: false, reason: "cancelled", message: "已取消" };
    }
    pointCapture = null;
    try {
      let text = "";
      if (!capture.cloud) {
        capture.recording.stop();
        text = capture.realtime ? await capture.realtime.finish() : "";
      } else {
        const wav = capture.recording.stop();
        if (!wav) return { ok: false, reason: "empty", message: "没有听到声音，再试一次。" };
        text = await transcribeDictation(capture.cloud.provider, capture.cloud.key, wav, capture.abort.signal);
      }
      const clean = text.trim();
      if (!clean) return { ok: false, reason: "empty", message: "没有听到声音，再试一次。" };
      return { ok: true, text: clean };
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return { ok: false, reason: "cancelled", message: "已取消" };
      return { ok: false, reason: "failed", message: error instanceof Error ? error.message : "听写失败，请重试。" };
    }
  };

  chrome.runtime.onMessage.addListener((command: Partial<PttCommand | PointDictationCommand> | undefined, sender, sendResponse) => {
    if (sender.id !== chrome.runtime.id) return;

    if (command?.target === POINT_DICTATION_TARGET) {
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
}
