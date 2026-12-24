import { activeTargetTabs } from "./target-window.js";
import { isLeadSession } from "../../../shared/protocol.js";
import { beginTabTransfer, getTabResource, getWorkingTabId, claimGlobalTab } from "./state.js";
import { parseExecutionKey } from "./tab-bindings.js";

class TabOwnership {
  private readonly inflight = new Map<string, Set<Promise<unknown>>>();

  run<T>(key: string, operation: () => Promise<T>): Promise<T> {
    const jobs = this.inflight.get(key) ?? new Set<Promise<unknown>>();
    this.inflight.set(key, jobs);
    const job = Promise.resolve().then(operation);
    jobs.add(job);
    void job.finally(() => {
      jobs.delete(job);

      if (!jobs.size) this.inflight.delete(key);
    }).catch(() => {});

    return job;
  }

  async manage(params: { action: "inspect" | "claim"; tabId?: number; expectedConversationId?: string | null; orActive?: boolean; overrideUserHold?: boolean }, leadKey: string, canTake: (keys: string[]) => Promise<void> = async () => {}) {
    const lead = parseExecutionKey(leadKey);

    if (!isLeadSession(lead.sessionId)) throw new Error("只有会话的主助手可以调整页面归属，操作未执行");

    if (params.action !== "inspect" && params.action !== "claim") throw new Error("无效的页面管理操作");
    const tabId = params.tabId ?? await getWorkingTabId(leadKey) ?? (params.orActive ? (await activeTargetTabs())[0]?.id ?? null : null);

    if (tabId == null) throw new Error("没有可接管的标签页");
    await chrome.tabs.get(tabId);
    const resource = await getTabResource(tabId);
    const conversationId = resource?.conversationId ?? null;
    const activeMembers: string[] = [];

    for (const key of resource?.collaborators ?? []) {
      const member = parseExecutionKey(key).sessionId;

      if (!isLeadSession(member) || await getWorkingTabId(key) === tabId) activeMembers.push(member);
    }

    if (params.action === "claim") {
      const expected = params.expectedConversationId === undefined ? lead.conversationId : params.expectedConversationId;

      if (conversationId !== expected) throw new Error("页面归属已变化，请重新查看后再接手");

      const previous = (resource?.collaborators ?? []).filter(key => key !== leadKey);
      const releaseFence = beginTabTransfer(tabId, leadKey);

      try {
        await canTake([...previous, leadKey]);
        await Promise.allSettled(previous.flatMap(key => [...(this.inflight.get(key) ?? [])]));
        await canTake([...previous, leadKey]);
        await claimGlobalTab(tabId, leadKey, expected);
      } finally {
        releaseFence();
      }
    }

    return { tabId, conversationId, owned: !!resource, foreign: !!resource && conversationId !== lead.conversationId, members: activeMembers };
  }
}

export const tabOwnership = new TabOwnership();
