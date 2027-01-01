import { createModelRuntime } from "./model-runtime.js";
import { startInprocHost } from "./browser-host.js";
import { installPushToTalk } from "./ptt-capture.js";
import { installPttSpeech } from "./ptt-speech.js";
import { installPdfTabReader } from "./pdf-tab.js";
import { installMemoryBackupBlobs } from "./memory-backup-blob.js";

const backupBusy = installMemoryBackupBlobs();
const recording = installPushToTalk();
const speaking = installPttSpeech();

startInprocHost({
  createRuntime: createModelRuntime,
  busy: () => recording() || speaking() || backupBusy(),
  onConnect: (listener) => chrome.runtime.onConnect.addListener(listener),
});

installPdfTabReader();
