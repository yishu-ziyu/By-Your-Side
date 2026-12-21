import { openRealtimeDictation, type RealtimeDictation } from "../shared/dictation-realtime.js";
import { DICTATION_PROVIDERS, readDictationSettings, type DictationProvider } from "../shared/dictation-config.js";
import { recordDictation, transcribeDictation, type DictationRecording } from "../shared/dictation-service.js";
import { microphonePermissionState } from "./voice-permission.js";
import { bindMotionIcon, setMotionActive } from "./motion-icon.js";
import { plainError } from "../../../shared/user-facing.js";
import { mountDictationSetup } from "./dictation-setup.js";

type Engine = DictationProvider;

interface SpeechResultList { length: number; [index: number]: { isFinal: boolean; 0: { transcript: string } } }
interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: { results: SpeechResultList }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}
type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

const UNREACHABLE = new Set(["network", "service-not-allowed", "language-not-supported"]);

const MAX_EMPTY_RESTARTS = 3;

const STEP_MS = 60;
const BAR = 3;
const GAP = 2;

const MIC_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="2" width="6" height="13" rx="3"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><path d="M12 19v3"/></svg>';
const CHECK_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12l5 5 9-10"/></svg>';
const CLOSE_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';

export function mountDictation(opts: {
  composer: HTMLElement;
  inputEl: HTMLTextAreaElement;
  before: HTMLElement;
  notice: (text: string) => void;
  conversation: () => string;
  voiceBusy: () => boolean;
  app: HTMLElement;
  mountCard: (el: HTMLElement) => void;
  scrollToEnd: () => void;
}): { busy: () => boolean; cancel: () => void } {
  const { composer, inputEl } = opts;
  const button = document.createElement("button");
  button.type = "button";
  button.id = "dictate-btn";
  button.className = "composer-icon-btn";
  button.title = "说话输入：说完确认再发";
  button.setAttribute("aria-label", "说话输入");
  button.innerHTML = MIC_ICON;
  bindMotionIcon(button, "mic");
  opts.before.before(button);

  const live = document.createElement("div");
  live.id = "dictation-text";
  live.hidden = true;
  live.setAttribute("role", "status");
  live.setAttribute("aria-live", "polite");
  inputEl.after(live);

  const row = document.createElement("div");
  row.id = "dictation-row";
  row.hidden = true;
  const canvas = document.createElement("canvas");
  canvas.className = "dictation-wave";
  canvas.setAttribute("aria-hidden", "true");
  const clock = document.createElement("span");
  clock.className = "dictation-time";
  const hint = document.createElement("span");
  hint.className = "dictation-hint";
  const cancelBtn = document.createElement("button");
  cancelBtn.type = "button";
  cancelBtn.className = "dictation-cancel";
  cancelBtn.title = "不要了（Esc）";
  cancelBtn.setAttribute("aria-label", "不要这次说的");
  cancelBtn.innerHTML = CLOSE_ICON;
  const okBtn = document.createElement("button");
  okBtn.type = "button";
  okBtn.className = "dictation-ok";
  okBtn.title = "说完了（回车）";
  okBtn.setAttribute("aria-label", "说完了，放进输入框");
  okBtn.innerHTML = CHECK_ICON;
  row.append(canvas, hint, clock, cancelBtn, okBtn);
  composer.querySelector("#composer-bar")!.after(row);

  let phase: "idle" | "starting" | "recording" | "transcribing" = "idle";
  let session = 0;
  let engine: Engine = "chrome";
  let before = "";
  let carried = "";
  let finalText = "";
  let interim = "";
  let conversationAtStart = "";
  let startedAt = 0;
  let raf = 0;
  let lastPush = 0;
  let level = 0;
  let emptyRestarts = 0;
  const bars: number[] = [];
  let rec: SpeechRecognitionLike | null = null;
  let stream: MediaStream | null = null;
  let audio: AudioContext | null = null;
  let analyser: AnalyserNode | null = null;
  let recording: DictationRecording | null = null;
  let realtime: RealtimeDictation | null = null;
  let releaseLock: (() => void) | null = null;
  let cloudRequest: AbortController | null = null;
  let serviceKey = "";
  let setup!: ReturnType<typeof mountDictationSetup>;

  const spoken = (): string => carried + finalText + interim;

  const render = (): void => {
    live.replaceChildren();
    if (before) live.append(document.createTextNode(before));
    const fin = document.createElement("span");
    fin.className = "dictation-final";
    fin.textContent = carried + finalText;
    const mid = document.createElement("span");
    mid.className = "dictation-interim";
    mid.textContent = interim;
    const caret = document.createElement("span");
    caret.className = "dictation-caret";
    live.append(fin, mid, caret);
    if (!before && !spoken()) live.dataset.empty = "true";
    else delete live.dataset.empty;
    live.scrollTop = live.scrollHeight;
  };

  const readLevel = (): number => {
    if (!analyser) return level;
    const buf = new Float32Array(analyser.fftSize);
    analyser.getFloatTimeDomainData(buf);
    let sum = 0;
    for (const v of buf) sum += v * v;

    return Math.min(1, Math.sqrt(sum / buf.length) * 5);
  };

  const draw = (now: number): void => {
    if (phase !== "recording") return;
    if (now - lastPush >= STEP_MS) {
      bars.push(readLevel());
      lastPush = now;
      if (bars.length > 240) bars.shift();
    }
    const dpr = devicePixelRatio || 1;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (canvas.width !== Math.round(w * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
    const g = canvas.getContext("2d");
    if (g) {
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, w, h);
      const css = getComputedStyle(canvas);
      g.fillStyle = css.getPropertyValue("--wave-base").trim() || "#e3e1da";
      g.fillRect(0, h / 2 - 0.5, w, 1);
      const frac = Math.min(1, (now - lastPush) / STEP_MS);
      for (let k = 0; k < bars.length; k++) {
        const x = w - (k + frac) * (BAR + GAP) - BAR;
        if (x < 0) break;
        const v = bars[bars.length - 1 - k]!;
        if (v < 0.03) continue;
        const bh = Math.max(2, v * (h - 4));
        g.globalAlpha = Math.min(1, x / 40);
        g.fillStyle = css.getPropertyValue(k < 6 && v > 0.1 ? "--wave-hot" : "--wave").trim() || "#b9b6ad";
        g.beginPath();
        g.roundRect(x, h / 2 - bh / 2, BAR, bh, 1.5);
        g.fill();
      }
      g.globalAlpha = 1;
    }
    const s = Math.floor((now - startedAt) / 1000);
    clock.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
    raf = requestAnimationFrame(draw);
  };

  const releaseMic = (): void => {
    stream?.getTracks().forEach((track) => track.stop());
    stream = null;
    void audio?.close();
    audio = null;
    analyser = null;
  };

  const openWaveMic = async (mine: number): Promise<void> => {
    try {
      const media = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      if (phase !== "recording" || session !== mine || engine !== "chrome") { media.getTracks().forEach((track) => track.stop()); return; }
      stream = media;
      audio = new AudioContext();
      analyser = audio.createAnalyser();
      analyser.fftSize = 1024;
      audio.createMediaStreamSource(media).connect(analyser);
    } catch {
      releaseMic();
    }
  };

  const stopRecognition = (abort: boolean): void => {
    const r = rec;
    rec = null;
    if (!r) return;
    r.onresult = null;
    r.onerror = null;
    r.onend = null;
    try { abort ? r.abort() : r.stop(); } catch {  }
  };

  const recognitionFailed = (): void => {
    stop(true);
    void setup.showChromeUnavailable();
  };

  const unlock = () => { releaseLock?.(); releaseLock = null; };
  const acquireLock = (): Promise<(() => void) | null> => new Promise((resolve, reject) => {
    void navigator.locks.request("sideagent-dictation", { ifAvailable: true }, lock => {
      if (!lock) { resolve(null); return; }
      return new Promise<void>(release => resolve(release));
    }).catch(reject);
  });

  const startCloud = async (mine: number): Promise<void> => {
    const controller = new AbortController();
    cloudRequest = controller;
    const openingTimer = setTimeout(() => {
      if (phase !== "recording" || session !== mine) return;
      stop(false);
      opts.notice("麦克风启动超时，请检查浏览器的麦克风权限后重试。");
    }, 25_000);
    try {
      if (engine === "stepfun-realtime") {
        hint.textContent = "正在连接 Realtime 3…";
        const connection = await openRealtimeDictation(serviceKey, controller.signal, text => {
          if (session !== mine || phase !== "recording") return;
          interim = text; render();
        }, message => {
          if (session !== mine || phase !== "recording") return;
          const recognized = spoken();
          stop(false);
          if (recognized && opts.conversation() === conversationAtStart) {
            inputEl.value += recognized; inputEl.dispatchEvent(new Event("input", { bubbles: true }));
          }
          opts.notice(message);
        });
        if (session !== mine || phase !== "recording") { connection.cancel(); return; }
        realtime = connection;
      }
      const capture = await recordDictation(controller.signal, value => { if (session === mine) level = value; }, () => stop(true), engine === "stepfun-realtime" ? frame => realtime?.push(frame) : undefined);
      if (phase !== "recording" || session !== mine) { capture.cancel(); return; }
      recording = capture;
      hint.textContent = engine === "stepfun-realtime" ? "实时转文字" : `${DICTATION_PROVIDERS[engine].name} · 说完出字`;
    } catch (error) {
      if (controller.signal.aborted || session !== mine) return;
      stop(false);
      if (error instanceof DOMException && error.name === "NotAllowedError") {
        await chrome.tabs.create({ url: chrome.runtime.getURL("voice-permission.html") });
        opts.notice("麦克风还没授权，已打开授权页。");
      } else opts.notice(plainError(error, "麦克风没能启动，检查设备后重试。"));
    } finally { clearTimeout(openingTimer); }
  };

  const startChrome = (mine: number): void => {
    const ctor = ((window as unknown as { SpeechRecognition?: SpeechRecognitionCtor }).SpeechRecognition
      ?? (window as unknown as { webkitSpeechRecognition?: SpeechRecognitionCtor }).webkitSpeechRecognition);
    if (!ctor) { recognitionFailed(); return; }
    void openWaveMic(mine);
    const r = new ctor();
    r.lang = "zh-CN";
    r.continuous = true;
    r.interimResults = true;
    r.onresult = (event) => {
      if (rec !== r) return;
      let fin = "";
      let mid = "";
      for (let i = 0; i < event.results.length; i++) {
        const item = event.results[i]!;
        if (item.isFinal) fin += item[0].transcript;
        else mid += item[0].transcript;
      }
      emptyRestarts = 0;
      finalText = fin;
      interim = mid;
      render();
    };
    r.onerror = (event) => {
      if (rec !== r) return;
      if (UNREACHABLE.has(event.error)) { recognitionFailed(); return; }
      if (event.error === "audio-capture") { stop(false); opts.notice("没找到麦克风。连上麦克风后再试。"); return; }
      if (event.error === "not-allowed") {
        stop(false);
        void chrome.tabs.create({ url: chrome.runtime.getURL("voice-permission.html") });
        opts.notice("麦克风还没授权，已打开授权页。");
      }
    };
    r.onend = () => {
      if (phase !== "recording" || rec !== r) return;
      const had = finalText + interim;
      emptyRestarts = had ? 0 : emptyRestarts + 1;
      if (emptyRestarts > MAX_EMPTY_RESTARTS) { stop(true); opts.notice("一直没听到声音，说话输入先停了。"); return; }
      carried = carried + had;
      finalText = "";
      interim = "";
      try { r.start(); } catch { recognitionFailed(); }
    };
    rec = r;
    try { r.start(); } catch { recognitionFailed(); }
  };

  const start = async (): Promise<void> => {
    if (phase !== "idle" || setup.sheetOpen()) return;
    if (opts.voiceBusy()) { opts.notice("语音对话正在用麦克风。先结束语音对话，再用说话输入。"); return; }
    setup.clearCard();
    phase = "starting";
    const mine = ++session;
    try {
      const lock = await acquireLock();
      if (session !== mine) { lock?.(); return; }
      if (!lock) { opts.notice("另一个窗口正在听写，请先结束那边的听写。"); return; }
      releaseLock = lock;
      const settings = await readDictationSettings();
      if (session !== mine) return;
      if (settings.provider !== "chrome" && !settings.key) {
        setup.showMissingKey(settings.provider, settings.keySource);
        return;
      }
      if (await microphonePermissionState() === "denied") {
        await chrome.tabs.create({ url: chrome.runtime.getURL("voice-permission.html") });
        opts.notice("麦克风还没授权，已打开授权页。");
        return;
      }
      if (session !== mine || opts.voiceBusy()) return;
      phase = "recording";
      engine = settings.provider;
      serviceKey = settings.key;
      conversationAtStart = opts.conversation();
      before = inputEl.value;
      carried = ""; finalText = ""; interim = ""; level = 0; emptyRestarts = 0;
      bars.length = 0;
      hint.textContent = engine === "chrome" ? "" : "正在打开麦克风…";
      startedAt = performance.now(); lastPush = startedAt;
      composer.classList.add("dictating");
      live.hidden = false; row.hidden = false;
      button.setAttribute("aria-pressed", "true"); setMotionActive(button, true);
      render(); raf = requestAnimationFrame(draw);
      if (engine === "chrome") startChrome(session);
      else void startCloud(session);
    } catch { opts.notice("读取语音转文字设置失败，请重试。"); }
    finally {
      if (phase === "starting") { phase = "idle"; unlock(); }
    }
  };

  const stop = (keep: boolean): void => {
    if (phase === "idle") return;
    if (!keep) { session += 1; cloudRequest?.abort(); realtime?.cancel(); }
    if (phase !== "recording") return;
    phase = "idle";
    const mine = session;
    const conversation = conversationAtStart;
    cancelAnimationFrame(raf);
    stopRecognition(!keep);
    releaseMic();
    const said = spoken().trim();
    const capture = recording;
    recording = null;
    composer.classList.remove("dictating");
    live.hidden = true; row.hidden = true;
    button.removeAttribute("aria-pressed"); setMotionActive(button, false);
    const settle = (text: string): void => {
      inputEl.value = text;
      inputEl.dispatchEvent(new Event("input", { bubbles: true }));
      inputEl.focus(); inputEl.setSelectionRange(text.length, text.length);
    };
    const sameConversation = opts.conversation() === conversation;
    if (engine === "chrome") {
      unlock();
      if (sameConversation) settle(keep ? before + said : before);
      else if (keep && said) opts.notice(`换了会话，这次说的没放进输入框：「${said}」`);
      return;
    }
    if (!keep || !capture) {
      if (keep && !capture) opts.notice("麦克风还没准备好，这次没有录下声音，请重试。");
      capture?.cancel(); cloudRequest?.abort(); realtime?.cancel(); realtime = null; unlock();
      if (sameConversation) settle(before);
      return;
    }
    const wav = capture.stop();
    const streamSession = realtime;
    realtime = null;
    const controller = cloudRequest!;
    const provider = engine;
    if (sameConversation) settle(before);
    phase = "transcribing"; button.disabled = true;
    const placeholder = inputEl.placeholder;
    inputEl.placeholder = "正在转成文字…";
    const transcribed = provider === "stepfun-realtime" && streamSession
      ? streamSession.finish()
      : provider !== "stepfun-realtime" ? transcribeDictation(provider, serviceKey, wav, controller.signal) : Promise.reject(new Error("听写连接没有准备好，请重试。"));
    void transcribed.then(text => {
      if (session !== mine || controller.signal.aborted) return;
      if (!text) { opts.notice("没听清，再说一次。"); return; }
      if (opts.conversation() === conversation) settle(inputEl.value + text);
      else opts.notice(`换会话前说的这句没放进输入框：「${text}」`);
    }).catch(error => {
      if (!controller.signal.aborted && session === mine) {
        if (provider === "stepfun-realtime" && said && opts.conversation() === conversation) settle(inputEl.value + said);
        opts.notice(plainError(error, "没能转成文字，检查网络后再试。"));
      }
    }).finally(() => {
      phase = "idle"; button.disabled = false; unlock();
      if (inputEl.placeholder === "正在转成文字…") inputEl.placeholder = placeholder;
      if (cloudRequest === controller) cloudRequest = null;
    });
  };

  setup = mountDictationSetup({
    app: opts.app,
    mountCard: opts.mountCard,
    scrollToEnd: opts.scrollToEnd,
    retry: () => { void start(); },
    notice: opts.notice,
  });

  opts.before.addEventListener("click", event => {
    if (phase === "idle") return;
    event.preventDefault(); event.stopImmediatePropagation();
    opts.notice("说话输入正在用麦克风，请先确认或取消，再开启语音对话。");
  }, true);
  button.addEventListener("click", () => { if (phase === "recording") stop(true); else void start(); });
  okBtn.addEventListener("click", () => stop(true));
  cancelBtn.addEventListener("click", () => stop(false));
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && phase === "transcribing" && !event.isComposing && document.activeElement === inputEl) {
      event.preventDefault(); event.stopImmediatePropagation(); stop(false);
      opts.notice("已取消这次转写，原草稿保留。");
      return;
    }
    if (phase !== "recording" || event.isComposing) return;
    if (event.key === "Enter" && document.activeElement !== cancelBtn) { event.preventDefault(); event.stopImmediatePropagation(); stop(true); }
    else if (event.key === "Escape") { event.preventDefault(); event.stopImmediatePropagation(); stop(false); }
  }, true);
  addEventListener("pagehide", () => stop(false));

  return { busy: () => phase !== "idle", cancel: () => stop(false) };
}
