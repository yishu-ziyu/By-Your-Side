import { createModelRuntime } from "./model-runtime.js";
import { startInprocHost } from "./browser-host.js";
import { installPushToTalk } from "./ptt-capture.js";
import { installPttSpeech } from "./ptt-speech.js";
import { installPdfTabReader } from "./pdf-tab.js";
import { installMemoryBackupBlobs } from "./memory-backup-blob.js";

installMemoryBackupBlobs();

startInprocHost({
  createRuntime: createModelRuntime,
  onConnect: (listener) => chrome.runtime.onConnect.addListener(listener),
});

installPushToTalk();
installPttSpeech();
installPdfTabReader();
