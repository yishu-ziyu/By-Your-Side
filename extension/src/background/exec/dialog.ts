import { LEAD_SESSION_ID, type ToolContract } from "../../../../shared/protocol.js";
import { ensureAttached } from "../debugger.js";
import { handleJsDialog, readDialogInfo } from "../page-events.js";
import { resolveWorkingTab } from "../state.js";

type Guard = (() => Promise<void>) & { checkNow?: () => void };

async function workingTabId(tabId: number | undefined, sessionId: string): Promise<number> {
  const tab = await resolveWorkingTab(tabId, sessionId);

  if (tab.id == null) throw new Error("工作标签页无效");

  return tab.id;
}

async function answerDialog(accept: boolean, tabIdParam: number | undefined, promptText: string | undefined, sessionId: string, beforeDispatch?: Guard) {
  const tabId = await workingTabId(tabIdParam, sessionId);
  await ensureAttached(tabId);
  const { ok, dialog } = await handleJsDialog(tabId, accept, promptText, beforeDispatch);

  return { ok, ...(dialog ? { dialog } : {}) };
}

export async function acceptDialog(params: ToolContract["accept_dialog"]["params"], sessionId: string = LEAD_SESSION_ID, beforeDispatch?: Guard): Promise<ToolContract["accept_dialog"]["data"]> {
  const { ok, ...rest } = await answerDialog(true, params.tabId, params.promptText, sessionId, beforeDispatch);

  return { accepted: ok, ...rest };
}

export async function dismissDialog(params: ToolContract["dismiss_dialog"]["params"], sessionId: string = LEAD_SESSION_ID, beforeDispatch?: Guard): Promise<ToolContract["dismiss_dialog"]["data"]> {
  const { ok, ...rest } = await answerDialog(false, params.tabId, undefined, sessionId, beforeDispatch);

  return { dismissed: ok, ...rest };
}

export async function dialogInfo(params: ToolContract["dialog_info"]["params"], sessionId: string = LEAD_SESSION_ID): Promise<ToolContract["dialog_info"]["data"]> {
  return readDialogInfo(await workingTabId(params.tabId, sessionId));
}
