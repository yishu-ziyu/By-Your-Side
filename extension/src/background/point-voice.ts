import { INPROC_DOCUMENT } from "../inproc/shared.js";
import { readDictationSettings } from "../shared/dictation-config.js";
import { prepareRealtimeDictation } from "../shared/dictation-realtime.js";
import type { PointSetup } from "../shared/ptt.js";

export function providePointSetup(port: chrome.runtime.Port, active: () => boolean): void {
  // WHY: only the offscreen recorder may receive configuration. The page's own port only carries levels and text.
  const sender = port.sender;
  if (sender?.id !== chrome.runtime.id || sender.tab || sender.url !== chrome.runtime.getURL(INPROC_DOCUMENT) || !active()) {
    port.disconnect();
    return;
  }
  const abort = new AbortController();
  let release: (() => Promise<void>) | undefined;
  const close = () => {
    abort.abort();
    void release?.().catch(() => {});
    release = undefined;
  };
  port.onDisconnect.addListener(close);
  const prepare = async (): Promise<PointSetup> => {
    const { provider, key } = await readDictationSettings();
    abort.signal.throwIfAborted();
    if (provider === "chrome") return { provider };
    if (!key) return { error: "请先在设置中完成听写密钥配置。" };
    if (provider !== "stepfun-realtime") return { provider, key };
    const auth = await prepareRealtimeDictation(key, abort.signal);
    release = auth.removeRule;
    return { provider, nonce: auth.nonce };
  };
  void prepare().catch(() => ({ error: "无法准备听写，请检查语音设置。" })).then(setup => {
    if (abort.signal.aborted || !active()) { close(); port.disconnect(); return; }
    try { port.postMessage(setup); } catch { close(); port.disconnect(); }
  });
}
