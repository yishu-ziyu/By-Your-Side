import { POINT_SETUP_PORT, type PointSetup } from "../shared/ptt.js";
import { connectRealtimeDictation } from "../shared/dictation-realtime.js";
import { recordDictation, speechRecognitionConstructor, transcribeDictation } from "../shared/dictation-service.js";

type Finish = () => Promise<string>;

function startChrome(signal: AbortSignal, interrupted: (message: string) => void): Promise<Finish> {
  const Recognition = speechRecognitionConstructor();
  if (!Recognition) throw new Error("当前浏览器不支持 Chrome 语音识别，请在设置中选择其他听写服务。");
  const recognition = new Recognition();
  recognition.lang = "zh-CN";
  recognition.continuous = true;
  recognition.interimResults = true;
  return new Promise((resolve, reject) => {
    let text = "";
    let ready = false;
    let stopped = false;
    let finish: ((value: string) => void) | undefined;
    let timer = setTimeout(() => fail("Chrome 语音识别启动超时，请检查网络。"), 15_000);
    function fail(message: string, permission = false) {
      if (stopped) return;
      stopped = true;
      clearTimeout(timer);
      if (ready) interrupted(message);
      reject(permission ? new DOMException(message, "NotAllowedError") : new Error(message));
      finish?.("");
    }
    signal.addEventListener("abort", () => {
      stopped = true;
      clearTimeout(timer);
      recognition.abort();
      reject(signal.reason);
      finish?.("");
    }, { once: true });
    recognition.onresult = event => {
      text = Array.from(event.results, item => item[0].transcript).join("");
    };
    recognition.onerror = event => fail(event.error === "not-allowed" ? "请先允许使用麦克风。" : "Chrome 语音识别失败，请检查网络或听写设置。", event.error === "not-allowed");
    recognition.onend = () => {
      if (stopped) return;
      if (!ready) { fail("麦克风未能启动，请重试。"); return; }
      if (!finish && !text.trim()) { fail("没有听到声音，再试一次。"); return; }
      stopped = true;
      clearTimeout(timer);
      finish?.(text);
    };
    recognition.onstart = () => {
      if (stopped) return;
      clearTimeout(timer);
      timer = setTimeout(() => fail("听写时间已到，请重新开始。"), 120_000);
      ready = true;
      resolve(() => new Promise<string>(done => {
        if (stopped) { done(text); return; }
        finish = done;
        clearTimeout(timer);
        timer = setTimeout(() => fail("Chrome 没有返回完整文字，请重试。"), 15_000);
        recognition.stop();
      }));
    };
    recognition.start();
  });
}

export async function startPointRecording(id: string, signal: AbortSignal, level: (value: number) => void, interrupted: (message: string) => void, opening: () => void): Promise<Finish> {
  const port = chrome.runtime.connect({ name: POINT_SETUP_PORT + id });
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    port.disconnect();
  };
  try {
    const setup = await new Promise<PointSetup>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("读取听写设置超时，请重试。")), 15_000);
      port.onMessage.addListener((setup: PointSetup) => { clearTimeout(timer); resolve(setup); });
      port.onDisconnect.addListener(() => { clearTimeout(timer); reject(new Error("听写连接已断开，请重试。")); });
      signal.addEventListener("abort", () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
    });
    signal.throwIfAborted();
    if ("error" in setup) throw new Error(setup.error);
    if (setup.provider === "chrome") { opening(); return startChrome(signal, interrupted); }
    const onLimit = () => interrupted("听写时间已到，请重新开始。");
    if (setup.provider === "stepfun-realtime") {
      const realtime = await connectRealtimeDictation({ nonce: setup.nonce, removeRule: async () => release() }, signal, () => {}, interrupted);
      signal.throwIfAborted();
      opening();
      const mic = await recordDictation(signal, level, onLimit, { push: pcm => realtime.push(pcm), retain: false });
      return () => { mic.stop(); return realtime.finish(); };
    }
    opening();
    const mic = await recordDictation(signal, level, onLimit);
    return () => transcribeDictation(setup.provider, setup.key, mic.stop(), signal);
  } finally { release(); }
}
