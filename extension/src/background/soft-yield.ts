import { SoftYieldController, type SoftYieldSnapshot } from "../../../shared/soft-yield.js";
import type { PageActivityInput } from "../../../shared/tab-activity.js";
import { SOFT_YIELD_SHOW, type SoftYieldView } from "../shared/edge-pill.js";
import { notExecuted } from "./exec/page-call.js";
import type { SendGuard } from "./send-confirm.js";

const CANCEL_POLL_MS = 100;

function toView(snapshot: SoftYieldSnapshot): SoftYieldView {
  return snapshot.active ? { active: true, composing: snapshot.composing } : null;
}

export function createBackgroundSoftYield(onTabYieldChange?: (tabId: number, active: boolean) => void) {
  const controller = new SoftYieldController({
    onTabState: (snapshot) => {
      onTabYieldChange?.(snapshot.tabId, snapshot.active);
      void chrome.tabs.sendMessage(snapshot.tabId, { type: SOFT_YIELD_SHOW, view: toView(snapshot) }).catch(() => {});
    },
  });

  return {
    onUserTouch(tabId: number, event: PageActivityInput, activeConversationIds: readonly string[], isUserHeld: (cid: string) => boolean): void {
      controller.onUserActivity(tabId, event, activeConversationIds, isUserHeld);
    },
    viewForTab(tabId: number): SoftYieldView {
      return toView(controller.tabSnapshot(tabId));
    },
    resumeTab(tabId: number): boolean {
      return controller.resumeTab(tabId, "manual_resume");
    },
    resumeTabForSteer(tabId: number): boolean {
      return controller.resumeTab(tabId, "steer");
    },
    resumeForSteer(conversationId: string): boolean {
      return controller.resumeConversation(conversationId, "steer");
    },
    clearTab(tabId: number): void {
      controller.clearTab(tabId);
    },
    clearConversation(conversationId: string): void {
      controller.clearConversation(conversationId);
    },
    async waitIfYielding(conversationId: string, tabId: number | null, isWrite: boolean, guard: SendGuard): Promise<void> {
      if (tabId == null || !controller.isYielding(conversationId, tabId)) return;
      const abort = new AbortController();
      const poll = setInterval(() => { if (guard.cancelled()) abort.abort(); }, CANCEL_POLL_MS);
      guard.waiting(true);

      try {
        if (guard.cancelled()) abort.abort();
        const outcome = await controller.waitUntilResumed(conversationId, tabId, abort.signal);
        if (outcome.reason === "steer") {
          throw notExecuted(new Error("你刚才补充了新要求，已暂停旧动作以便按新指示继续。"));
        }
        if (isWrite && outcome.userTouched && outcome.reason !== "cancelled") {
          throw notExecuted(new Error("你刚才手动操作了这一页，已暂停原定操作以便按最新页面状态继续。"));
        }
      } finally {
        clearInterval(poll);
        guard.waiting(false);
      }
    },
  };
}
