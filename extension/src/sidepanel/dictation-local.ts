import { bytesToBase64 } from "../../../shared/bytes.js";

export interface LocalPreview {
  push: (pcm: ArrayBuffer) => void;
  finish: () => void;
  close: () => void;
}

export function localPreview(onText: (text: string) => void, onStatus: (ready: boolean) => void): LocalPreview | undefined {
  if (typeof chrome.runtime.connectNative !== "function" || !navigator.platform.startsWith("Mac")) return;
  let port: chrome.runtime.Port;
  try { port = chrome.runtime.connectNative("com.byyourside.dictation"); }
  catch { return; }
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    port.disconnect();
  };
  const unavailable = () => {
    if (closed) return;
    close();
    onStatus(false);
  };
  let timer = setTimeout(unavailable, 4000);
  port.onDisconnect.addListener(() => { void chrome.runtime.lastError; unavailable(); });
  port.onMessage.addListener(message => {
    if (closed) return;
    if (message?.type === "ready") {
      clearTimeout(timer);
      onStatus(true);
    } else if (message?.type === "text" && typeof message.text === "string") {
      onText(message.text);
    } else if (message?.type === "done") close();
    else unavailable();
  });
  const post = (message: object) => {
    if (closed) return;
    try { port.postMessage(message); } catch { unavailable(); }
  };
  return {
    push: pcm => { if (!closed) post({ pcm: bytesToBase64(new Uint8Array(pcm)) }); },
    finish() {
      if (closed) return;
      clearTimeout(timer);
      timer = setTimeout(close, 2500);
      post({ type: "finish" });
    },
    close,
  };
}
