import { SOURCE_VISIT_TTL, type SourceRequest } from "../shared/source-visit.js";

interface Claim {
  id: string;
  order: number;
  tabId?: number;
  cancelled: boolean;
  timer: ReturnType<typeof setTimeout>;
}

// WHY: 同一窗口的侧栏和弹窗共用点击顺序。新点击先撤销旧请求，再查标签和等待页面登记。
export function sourceRequests(revoke: (tabId: number, id: string, order: number) => void) {
  const latest = new Map<number, Claim>();
  const now = () => performance.timeOrigin + performance.now();
  const cancel = (claim: Claim) => {
    if (claim.cancelled) return;
    claim.cancelled = true;
    if (claim.tabId) revoke(claim.tabId, claim.id, claim.order);
  };
  const request = ({ action, windowId, id, order }: SourceRequest): boolean => {
    const previous = latest.get(windowId);
    if (action !== "claim") {
      if (!previous || previous.id !== id || previous.order !== order || previous.cancelled || order + SOURCE_VISIT_TTL <= now()) return false;
      if (action === "cancel") cancel(previous);
      return true;
    }
    if (order + SOURCE_VISIT_TTL <= now() || (previous && (previous.id === id || previous.order >= order))) return false;
    if (previous) {
      clearTimeout(previous.timer);
      cancel(previous);
    }
    const timer = setTimeout(() => latest.delete(windowId), SOURCE_VISIT_TTL);
    latest.set(windowId, { id, order, cancelled: false, timer });
    return true;
  };
  const owns = (id: string, tabId: number, order?: number): boolean => {
    for (const item of latest.values()) {
      if (item.id !== id || item.cancelled || item.order + SOURCE_VISIT_TTL <= now()) continue;
      if (order !== undefined && item.order === order && item.tabId === undefined) item.tabId = tabId;
      return item.tabId === tabId && (order === undefined || item.order === order);
    }
    return false;
  };
  return { request, owns };
}
