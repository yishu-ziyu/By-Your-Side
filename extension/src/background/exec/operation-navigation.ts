import { operationOrigin } from "../../../../shared/learned-operations.js";

// WHY: A server can redirect after the approved URL was dispatched. The browser must enforce this for the entire main-frame navigation.
const FIRST_RULE = 80_000;
const LAST_RULE = 89_999;
const active = new Map<number, number>();
let cleanup: Promise<void> | undefined;

export async function clearOrphanedOperationRules(): Promise<void> {
  if (cleanup) return cleanup;
  const api = chrome.declarativeNetRequest;
  cleanup = api.getSessionRules().then(async rules => {
    const owned = new Set([...active.values()].flatMap(id => [id,id+1]));
    const ids = rules.filter(rule => !owned.has(rule.id) && rule.id >= FIRST_RULE && rule.id <= LAST_RULE && rule.condition.tabIds?.length === 1 &&
      rule.condition.resourceTypes?.length === 1 && rule.condition.resourceTypes[0] === "main_frame").map(rule => rule.id);
    if (ids.length) await api.updateSessionRules({ removeRuleIds: ids });
  }).catch(error => { cleanup = undefined; throw error; });
  return cleanup;
}

export async function withOperationOrigin<T>(tabId: number, origin: string, url: string, action: () => Promise<T>): Promise<T> {
  if (operationOrigin(url) !== origin || !origin) throw Error("做法只能打开原站点。");
  await clearOrphanedOperationRules();
  if (active.has(tabId)) throw Error("当前页面已有做法在打开网页。");
  const taken = new Set(active.values());
  let id = FIRST_RULE;
  while (taken.has(id)) id += 2;
  if (id >= LAST_RULE) throw Error("无法限定做法的站点，未打开网页。");
  active.set(tabId, id);
  const api = chrome.declarativeNetRequest;
  const match = {tabIds:[tabId],resourceTypes:["main_frame" as chrome.declarativeNetRequest.ResourceType]};
  const regexFilter = "^" + origin.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "/";
  try {
    await api.updateSessionRules({ addRules: [
      {id,priority:1,action:{type:"block" as chrome.declarativeNetRequest.RuleActionType},condition:match},
      {id:id+1,priority:2,action:{type:"allow" as chrome.declarativeNetRequest.RuleActionType},condition:{...match,regexFilter}},
    ] });
    try { return await action(); }
    finally {
      const remove = () => api.updateSessionRules({removeRuleIds:[id,id+1]});
      try { await remove(); }
      catch {
        try { await remove(); }
        catch (error) { cleanup = undefined; throw error; }
      }
    }
  } finally { active.delete(tabId); }
}
