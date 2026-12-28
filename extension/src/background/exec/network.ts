import { LEAD_SESSION_ID, type ToolContract } from "../../../../shared/protocol.js";
import { formatNetworkReport, pageTimingEntries, selectNetworkEntries, type NetworkEntry, type NetworkQuery } from "../../../../shared/network.js";
import { ensureAttached, sendCommand } from "../debugger.js";
import { clearNetworkRing, enableNetworkCapture, networkIdleFor, networkRingFor } from "../network-log.js";
import { resolveReadableTab } from "../state.js";

type NetworkParams = ToolContract["network"]["params"];
type NetworkResult = ToolContract["network"]["data"];

const clearKey = (tabId:number) => "networkClearedAt:" + tabId;
chrome.tabs.onRemoved.addListener(tabId => { void chrome.storage.session.remove(clearKey(tabId)).catch(() => {}); });

export async function network(params: NetworkParams, sessionId: string = LEAD_SESSION_ID): Promise<NetworkResult> {
  const tab = await resolveReadableTab(params.tabId, sessionId);

  if (tab.id == null) throw new Error("工作标签页无效");

  try {
    await ensureAttached(tab.id);
    await enableNetworkCapture(tab.id);
  } catch {
  }

  if (params.clear === true) {
    const clearedAt = Date.now();
    const cleared = clearNetworkRing(tab.id);
    await chrome.storage.session.set({ [clearKey(tab.id)]:clearedAt });

    const idle = networkIdleFor(tab.id)!;

    return {
      text: `Network buffer cleared (${cleared} request${cleared === 1 ? "" : "s"} dropped). In-flight tracking retained (${idle.inFlight} pending). Do the action you want to observe, then call network again.`,
      tabId: tab.id,
      total: 0,
      matched: 0,
      shown: 0,
      dropped: 0,
      inFlight: idle.inFlight,
      excludedInFlight: idle.excludedInFlight,
      lastActivityAt: idle.lastActivityAt,
      generation: idle.generation,
      integrity: idle.integrity,
      attached: idle.attached,
    };
  }

  const ring = networkRingFor(tab.id) ?? { entries: [], dropped: 0 };
  const entries = [...await requestsBeforeRecording(tab.id, ring.entries), ...ring.entries];

  const idle = networkIdleFor(tab.id) ?? {
    inFlight: 0, excludedInFlight: 0, lastActivityAt: 0, generation: 0, integrity: "none" as const, attached: false,
  };

  const query: NetworkQuery = { urlContains: params.urlContains, types: params.types, limit: params.limit };
  const { shown, matched } = selectNetworkEntries(entries, query);

  const text = formatNetworkReport(shown, {
    total: entries.length,
    matched,
    dropped: ring.dropped,
    types: params.types,
    urlContains: params.urlContains,
  });

  return {
    text,
    tabId: tab.id,
    total: entries.length,
    matched,
    shown: shown.length,
    dropped: ring.dropped,
    inFlight: idle.inFlight,
    excludedInFlight: idle.excludedInFlight,
    lastActivityAt: idle.lastActivityAt,
    generation: idle.generation,
    integrity: idle.integrity,
    attached: idle.attached,
  };
}

async function requestsBeforeRecording(tabId: number, recorded: readonly NetworkEntry[]): Promise<NetworkEntry[]> {
  const expression = `({ origin: performance.timeOrigin, rows: performance.getEntriesByType("resource").map(e => [e.name, e.initiatorType, e.responseStatus || 0, e.encodedBodySize || 0, e.duration, performance.timeOrigin + e.startTime]) })`;
  const reply = await sendCommand<{ result?: { value?: unknown } }>(tabId, "Runtime.evaluate", { expression, returnByValue: true }, undefined, 1500).catch(() => undefined);

  const key = clearKey(tabId);
  const time = (await chrome.storage.session.get(key))[key];
  return pageTimingEntries(reply?.result?.value, recorded, typeof time === "number" ? time : undefined);
}
