import { BACKUP_MIME, backupDownloadText } from "../shared/memory-backup.js";
import { MEMORY_BACKUP_DOWNLOAD_TARGET } from "./shared.js";

const REVOKE_AFTER_MS = 60_000;

export function createMemoryBackupBlob(text: string): Blob {
  return new Blob([backupDownloadText(text)], { type: BACKUP_MIME });
}

function holdBackup(port: MessagePort, url: string): void {
  const revoke = () => {
    clearTimeout(expiry);
    port.close();
    URL.revokeObjectURL(url);
  };
  const expiry = setTimeout(revoke, REVOKE_AFTER_MS);
  port.onmessage = revoke;
  try { port.postMessage(url); } catch { revoke(); }
}

export function installMemoryBackupBlobs(): void {
  navigator.serviceWorker.addEventListener("message", event => {
    const port = event.ports[0];
    if (!port || event.data?.target !== MEMORY_BACKUP_DOWNLOAD_TARGET || typeof event.data.text !== "string") return;
    if (event.origin !== location.origin || !(event.source instanceof ServiceWorker)
      || event.source.scriptURL !== chrome.runtime.getURL("background.js")) return;
    try { holdBackup(port, URL.createObjectURL(createMemoryBackupBlob(event.data.text))); }
    catch { port.postMessage(null); port.close(); }
  });
}
