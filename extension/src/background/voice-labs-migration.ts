import { hasPreviousPttUse } from "../shared/trace-store.js";
import { INPROC_VOICE_KEY, INPROC_VOICE_MODEL_KEY } from "../inproc/shared.js";
import { STEP_VOICE_STORAGE_KEY, VOICE_PERSONA_STORAGE_KEY } from "../../../shared/voice.js";
import { PTT_KEY, PTT_SPEAK_RESULT, PTT_SPEECH_KEY } from "../shared/ptt.js";
import { PTT_LAB_KEY, VOICE_CHAT_LAB_KEY } from "../shared/voice-labs.js";

const VOICE_CHAT_SIGNALS = [INPROC_VOICE_KEY, INPROC_VOICE_MODEL_KEY, STEP_VOICE_STORAGE_KEY, VOICE_PERSONA_STORAGE_KEY];
const PTT_SIGNALS = [PTT_KEY, PTT_SPEECH_KEY, PTT_SPEAK_RESULT];

export async function migrateVoiceLabs(usedPtt = hasPreviousPttUse): Promise<void> {
  const stored = await chrome.storage.local.get([VOICE_CHAT_LAB_KEY, PTT_LAB_KEY, ...VOICE_CHAT_SIGNALS, ...PTT_SIGNALS]);
  const touched = (keys: string[]) => keys.some(key => stored[key] !== undefined && stored[key] !== "" && stored[key] !== false);
  const updates: Record<string, boolean> = {};
  if (!(VOICE_CHAT_LAB_KEY in stored)) updates[VOICE_CHAT_LAB_KEY] = touched(VOICE_CHAT_SIGNALS);
  if (!(PTT_LAB_KEY in stored)) {
    const enabled = touched(PTT_SIGNALS) || await usedPtt().catch(() => undefined);
    if (enabled !== undefined) updates[PTT_LAB_KEY] = enabled;
  }
  if (Object.keys(updates).length) {
    const latest = await chrome.storage.local.get(Object.keys(updates));
    for (const key of Object.keys(updates)) if (key in latest) delete updates[key];
  }
  if (Object.keys(updates).length) await chrome.storage.local.set(updates);
}
