import { BACKUP_MIME, backupDownloadText } from "../shared/memory-backup.js";
import { MEMORY_BACKUP_DOWNLOAD_TARGET } from "./shared.js";

const REVOKE_AFTER_MS = 60_000;

export function createMemoryBackupBlob(text: string): Blob {
  return new Blob([backupDownloadText(text)], { type: BACKUP_MIME });
}

export function installMemoryBackupBlobs(): () => boolean {
  let active = 0;
  const holdBackup = (port: MessagePort, url: string): void => {
    let revoked = false;
    active += 1;
    const revoke = () => {
      if (revoked) return;
      revoked = true;
      active = Math.max(0, active - 1);
      clearTimeout(expiry);
      port.close();
      URL.revokeObjectURL(url);
    };
    const expiry = setTimeout(revoke, REVOKE_AFTER_MS);
    port.onmessage = revoke;
    try { port.postMessage(url); } catch { revoke(); }
  };

  navigator.serviceWorker.addEventListener("message", event => {
    const port = event.ports[0];
    if (!port || event.data?.target !== MEMORY_BACKUP_DOWNLOAD_TARGET || typeof event.data.text !== "string") return;
    if (event.origin !== location.origin || !(event.source instanceof ServiceWorker)
      || event.source.scriptURL !== chrome.runtime.getURL("background.js")) return;
    try { holdBackup(port, URL.createObjectURL(createMemoryBackupBlob(event.data.text))); }
    catch { port.postMessage(null); port.close(); }
  });

  // WHY: keep inproc awake while a backup blob: URL is held for an in-flight download that may exceed the 15s idle threshold.
  return () => active > 0;
}
