import { INPROC_DOCUMENT } from "../inproc/shared.js";

let creatingInprocDocument: Promise<void> | null = null;

function inprocContexts() {
  return chrome.runtime.getContexts({ contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT] });
}

export function ensureInprocDocument(): Promise<void> {
  if (creatingInprocDocument) return creatingInprocDocument;
  const creating = (async () => {
    if ((await inprocContexts()).length) return;
    try {
      await chrome.offscreen.createDocument({
        url: INPROC_DOCUMENT,
        reasons: [chrome.offscreen.Reason.WORKERS, chrome.offscreen.Reason.USER_MEDIA, chrome.offscreen.Reason.BLOBS],
        justification: "Run the agent loop, record speech, and create private local backup downloads",
      });
    } catch (error) {
      if (!(await inprocContexts()).length) throw error;
    }
  })();
  creatingInprocDocument = creating;
  return creating.finally(() => { if (creatingInprocDocument === creating) creatingInprocDocument = null; });
}
