import { clearOrphanedOperationRules } from "./exec/operation-navigation.js";
import { withTimeout } from "./timeout.js";
import { TabFocus } from "./tab-focus.js";
import { installQuietTabs } from "./quiet-tabs.js";
import { installContinuationWakeup } from './continuation-wakeup.js';
import { assertSameDocument, refreshObservedDocument } from './observation-document.js';
import { readCurrentDocument } from './exec/page-readiness.js';
import {
  advanceConversationTurn,
  fillsUndoneActivity,
  assertNavigateAllowedByActivity,
  bindConversationWorkingTab,
  clearConversationTabActivity,
  drainConversationTabActivity,
  enterAuthorizedUserPhase,
  handleTabHandback,
  installLiveTabActivity,
  leaveAuthorizedUserPhase,
  leaveAuthorizedUserPhaseEverywhere,
  setConversationRunActivity,
} from './live-tab-activity.js';
import { activeTargetTabs, isPanelUrl, popoutSource } from "./target-window.js";
import { modelConfig } from "../shared/connections.js";
import { ConversationOpenings, type PageSession } from "./page-session.js";
import { INPROC_CONFIG_KEY, REFRESH_LIVE_MODELS } from "../inproc/shared.js";
import { installEdgePill } from "./edge-pill.js";
import { EDGE_TASK_ABORT, EDGE_TASK_STEER, SOFT_YIELD_RESUME } from "../shared/edge-pill.js";
import { YIELD_USER_TOUCHED_REFUSAL } from "../../../shared/soft-yield.js";
import { createBackgroundSoftYield } from "./soft-yield.js";
import { installFloatCard } from "./float-card.js";
import { installMarginalia } from "./marginalia.js";
import { installNudge } from "./nudge.js";
import { installDemonstrations } from "./demonstrations.js";
import { installBrowseHabits } from "./browse-habits.js";
import { installMemoryBackup } from "./memory-backup.js";
import { migrateVoiceLabs } from "./voice-labs-migration.js";
import { installSkillPackages } from "./skill-packages.js";
import { NUDGE_DRAFT_KEY, type NudgeCard } from "../shared/nudge.js";
import { installPageInteractions } from "./page-interactions.js";
import { registerToolPage } from "./tool-page.js";
import { pageTranslation, restoreTranslation } from "./exec/page-translation.js";
import { pluginOn, watchPlugins } from "./plugins.js";
import { installReading } from "./reading.js";
import { installPagePoint } from "./page-point.js";
import type { ReadingRecord } from "../shared/reading-state.js";
import type { AgentRunState, ClientMessage, ModelOption, PageContext, ServerMessage, TeamFrozenMember, TeamMemberPhase, TeamMemberView, ToolName } from "../../../shared/protocol.js";
import { isPttPageMessage, PTT_LEVEL, PTT_TARGET, PTT_WARM, READING_VOICE, type ReadingVoiceMessage, type PttCapsuleAction, type PttCommand, type PttLevelMessage, type PttPageMessage, type PttReply } from "../shared/ptt.js";
import { PTT_LAB_KEY, isLabOn } from "../shared/voice-labs.js";
import { installPttCapsule } from "./ptt-capsule.js";
import { readVoiceDictationKey } from "../shared/dictation-config.js";
import { createVoiceCaptureSink } from "../shared/trace-store.js";
import { pttTimingLine, voiceCaptureDayKey } from "../../../shared/voice-capture-core.js";
import { injectPageScripts, installReinject } from "./reinject.js";
import { installCursorSpots } from "./cursor-spot.js";
import { createPttVoice } from "./ptt-voice.js";
import { LEAD_SESSION_ID, isLeadSession, normalizeSessionId, validConversationId } from "../../../shared/protocol.js";
import type { TaskActionRequest } from "../../../shared/task-actions.js";
import { LEAD_COLOR, displayColor, displayNameFor } from "../../../shared/cast.js";
import { ControlGate, TeamControl, aggregateRunState, acceptIncomingTeam, applyControlSnapshot, applyMemberGates, mergeActiveMembersForTakeover, onUplinkLostDuringControl, prepareMemberHandback, reconcileTeamProgress, shouldAcknowledgePauseEcho, type ActiveMemberInput, snapshotControl, teamOwnerBanner, type TeamMemberActivity, toTeamMemberHandback } from "../../../shared/control.js";
import { isWriteTool, WRITE_TOOL_SET } from "../../../shared/effect-policy.js";
import { dimPage, glowPage } from "./page-glow.js";
import { CLEAR_CHAT_HISTORY, BLANK_DRAFT_PREFIX, DRAFT_GENERATION, PANEL_PORT_NAME, parseDeleteMessage, parseRedeliver, type BgToPanel, type ConnState, type PanelToBg } from "../relay.js";
import { resolveBackgroundSyncTarget, ensureClearedConversations, isBlankHome } from "../shared/conversation-sync.js";
import type { PanelHistoryEntry, PanelHistoryServerMessage, UserTurnContext } from "../relay.js";
import { HISTORY_PERSIST_BUDGET_BYTES, PanelHistory, answerPiece, cleanStoredHistory, exchangeRows, historyKeysToDrop, historyUpdatedAt, storedExchanges, type StoredPanelHistory, type WaitingExchange } from "./panel-history.js";
import { readUserAttachmentBlob, writeUserAttachmentBlob } from "../shared/durable-store.js";
import { blobToBase64 } from "../shared/image-thumb.js";
import { HOST_RECOVERY_KEY, Uplink, type UplinkHandlers } from "./uplink.js";
import { rememberTaskTab, taskPageContext } from "./task-pages.js";
import { retryPageNotice } from "./retry-page.js";
import { VoiceRelay } from "./voice-relay.js";
import {assertBrowserDecision} from './browser-observation.js';
import { closeTab, getActiveTab, listTabs, openTab, switchTab } from "./exec/tabs.js";
import { navigate } from "./exec/navigate.js";
import { snapshot, snapshotTab } from "./exec/snapshot.js";
import { pageText } from "./exec/page-text.js";
import { pageSkimTool, pageTransformTool } from "./exec/page-assist-tools.js";
import { TabSkeletonCache } from "../../../shared/tab-prewarm.js";
import { isReplayRequest } from "../shared/cursor-trail.js";
import { commitTrail } from "./exec/trail.js";
import { click, cursorGaze, doubleClick, hover, clearMarks, cancelMarkHold, fill, selectOption, uploadFile, hideCursorsForSessions, leaveCursorsForSessions, returnCursorsForSessions, inspectStepTarget, clearStepInspect, locatedStillThere, pointAtLocated, takeActionTarget, getControlBannerOwner, hideControlBannersForOwner, repaintTeamControlBanner, hideUserControlBanners, mark, playLastTrail, pressKeyGuarded, scroll, showHandoffMarks, showTeamControlBanners, stopTrailReplay, typeText } from "./exec/input.js";
import { notExecuted, type GuardPair, type ReadGuard, type WriteGuard } from "./exec/page-call.js";
import { guideStep } from "./exec/guide.js";
import { armEvent, waitEvent, disarmEvent, consumeEvents } from "./exec/page-events.js";
import { acceptDialog, dismissDialog, dialogInfo } from "./exec/dialog.js";
import { downloadUrl } from "./exec/download.js";
import { evaluateJs } from "./exec/evaluate.js";
import { fetchUrl } from "./exec/fetch-url.js";
import { network } from "./exec/network.js";
import { videoCaptions } from "./exec/video-captions.js";
import { videoKeyframes } from "./exec/video-keyframes.js";
import { screenshot } from "./exec/screenshot.js";
import { oneLine } from "./util.js";
import { detachSoon, sendCommand } from "./debugger.js";
import { isMarkActionId, markActionUserText } from "../shared/mark-actions.js";
import { bringForwardForUser } from "./foreground.js";
import { circledNames, locatedRef } from "./located-names.js";
import { rememberRequestWindow, getWorkingTabMap as allWorkingTabs, getWorkingTabId as workingTabForKey, setSessionClaimBlocked as blockKey, executionKey, parseExecutionKey, findSessionsForTab, guardToolAccess, setVisibleConversationId, setWindowVisibleConversation, clearWindowVisibleConversation, setConversationTitle, clearConversationTitles, clearConversationTitle, assertTargetTabOpen, resolveReadableTab } from "./state.js";
import { isRestrictedPage, RestrictedPageError } from '../../../shared/restricted-page.js';
import { approveNetworkOrigin, confirmRequest, confirmUnverifiedNetwork, isDirectPublicHost, isNetworkOriginApproved, isNetworkOriginRead, markDirectPublicHost, markNetworkOriginRead, reportSendClick, type SendGuard } from "./send-confirm.js";
import { readElement } from "./exec/read-element.js";
import { readElements } from "./exec/read-elements.js";
import { PendingControlTimeout } from "./control-pending.js";
import { programDeadlineExpired } from "../../../shared/timeouts.js";
import { ASK_MENU_ID, ASK_STORE, EXPLAIN_PROMPT, TEACH_MENU_ID, TEACH_PAGE_DRAFT, TEACH_SELECTION_DRAFT, clipSelection, type PendingAsk } from "../shared/ask-selection.js";

import { tabOwnership } from "./tab-ownership.js";
import { installConnector } from "./connector.js";
import { attachAntigravityHost } from "./antigravity.js";
import { fillUndoView, noteFillUndoRun, resetFillUndo, restoreFills, unwatchFillUndo, watchFillUndo, writtenFields } from "./fill-undo.js";
import {
  clearCursorStatus,
  clearAmbientCursorStatus,
  resumeCursorStatus,
  retireExecutionFeedback,
  showCursorStatus,
  showExecutionFeedback,
  suppressCursorStatus,
  workingTabBehindPill,
  type CursorStatusState,
} from "./cursor-status.js";

void Promise.resolve().then(() => chrome.storage.local.remove(["sideagent_observe", "sideagent_observed_patterns", "sideagent_teach_mode", "sideagent_companion_visible", "sideagent_token"])).catch(() => {});

type Handler = (params: any, sessionId: string) => Promise<unknown>;

const unguardedHandlers = {
  network: (p, sid) => network(p, sid),
  video_captions: (p, sid) => videoCaptions(p, sid),
  video_keyframes: (p, sid) => videoKeyframes(p, sid),
  tab_ownership: (p, sid) => tabOwnership.manage(p, sid, async keys => {

    for (const key of keys) { const who = parseExecutionKey(key); const owner = controller(who.conversationId); await owner.ready;

 if (p.overrideUserHold && who.conversationId !== parseExecutionKey(sid).conversationId) continue;

 if (owner.isUserHeld(who.sessionId)) throw new Error("页面现在归你，操作未执行"); }
  }),
  read_element: (p, sid) => readElement(p, sid),
  read_elements: (p, sid) => readElements(p, sid),
  list_tabs: (_p, sid) => listTabs(sid),
  get_active_tab: (_p, sid) => getActiveTab(sid),
  snapshot: (p, sid) => snapshot(p, sid),
  page_text: (p, sid) => pageText(p, sid),
  wait_event: (p, sid) => waitEvent(p, sid),
  disarm_event: (p, sid) => disarmEvent(p, sid),
  consume_events: (p, sid) => consumeEvents(p, sid),
  dialog_info: (p, sid) => dialogInfo(p, sid),
  field_history: async (_p, sid) => ({ fields: await writtenFields(parseExecutionKey(sid).conversationId) }),
} satisfies Partial<Record<ToolName, Handler>>;

let selectedConversationId = "default";

const connectedPanels = new Set<chrome.runtime.Port>();

const panelSelection = new Map<chrome.runtime.Port, string>();
const seenSelections = new WeakMap<chrome.runtime.Port, number>();

let focusedPanel: chrome.runtime.Port | undefined;

// WHY: 启动查询返回前可能已切页，先还原各窗口的活动页，再按顺序处理事件。
const focusReady = chrome.tabs.query({ active: true }).catch(() => []).then(tabs => {
  const focus = new TabFocus();
  for (const tab of tabs) if (tab.id !== undefined) focus.activate(tab.windowId, tab.id);
  return focus;
});
const panelWindow = new Map<chrome.runtime.Port, number>();
const panelInspections = new WeakMap<chrome.runtime.Port, { tabId?: number }>();

function clearPanelInspection(port: chrome.runtime.Port) {
  const prior = panelInspections.get(port);
  panelInspections.delete(port);
  if (prior?.tabId != null) void clearStepInspect(prior.tabId);
}

// WHY: a panel that has not reported its window yet still counts, so a just-opened panel never shows a redundant 「侧栏」 button.
function panelOpenInWindow(windowId: number): boolean {
  return [...connectedPanels].some(port => { const id = panelWindow.get(port); return id === undefined || id === windowId; });
}

function publishPanelState(): void {
  void chrome.tabs.query({ active: true }).then(tabs => {
    for (const tab of tabs) if (tab.id !== undefined) void chrome.tabs.sendMessage(tab.id, { type: "page_point_panel_state", open: panelOpenInWindow(tab.windowId) }).catch(() => {});
  }).catch(() => {});
}

const panelCreations = new Map<string, chrome.runtime.Port>();

chrome.windows.onRemoved.addListener(windowId => {
  void focusReady.then(focus => focus.close(windowId));
  void chrome.storage.session.remove(BLANK_DRAFT_PREFIX + windowId).catch(() => {});
});

function panelConversation(port: chrome.runtime.Port): string { return panelSelection.get(port) ?? selectedConversationId; }

// WHY: 侧栏停在"还没建的新会话"上时，那个编号在目录里不存在。给它建控制器没有意义，等真建了再说。
function knownConversation(id: string): boolean { return summaryById.has(id); }

function followFocused(id: string): void {
  selectedConversationId = id;
  // WHY: 还没建的空白只记在内存里。记进存储的话，下次打开会去继承一个不存在的会话。
  if (knownConversation(id)) void chrome.storage.local.set({ selectedConversationId: id });
  setVisibleConversationId(id);
  controller(id);
  evictIdleControllers();
}

function pageSelection(windowId: number | undefined) {
  const candidate = panelForWindow(windowId, true);
  const port = candidate && (windowId == null || panelWindow.get(candidate) === windowId) ? candidate : undefined;
  const id = port ? panelConversation(port) : candidate ? null : selectedConversationId;
  return { id, port };
}

async function conversationForRequest(windowId: number | undefined, selected?: ReturnType<typeof pageSelection>): Promise<string> {
  await startupReady;
  const selection = selected ?? pageSelection(windowId);
  if (!await transport.ready()) throw new Error("助手暂时无法连接，请重试。");
  const { id, port } = selection;
  if (id && knownConversation(id)) return id;
  const draft = port && id && id !== "default" ? id : undefined;
  const opened = await openConversation(windowId, selection, draft);
  if (!opened) throw new Error("会话暂时无法创建。");
  return opened;
}

async function sessionForPoint(windowId: number, cancelled: () => boolean): Promise<PageSession> {
  await startupReady;
  const selection = pageSelection(windowId);
  const stored = await chrome.storage.local.get(INPROC_CONFIG_KEY);
  if (!modelConfig(stored[INPROC_CONFIG_KEY])) return { kind: "needs_model" };
  if (!await transport.ready() || cancelled()) return { kind: "unavailable" };
  return { kind: "ready", id: await conversationForRequest(windowId, selection) };
}

function selectInPanel(port: chrome.runtime.Port, id: string): void {
  voiceRelay.selectionChanged(port, id);
  panelSelection.set(port, id);
  const windowId = panelWindow.get(port);

  if (windowId !== undefined) setWindowVisibleConversation(windowId, id);

  if (controllers.has(id) || summaryById.has(id) || (!conversationSummariesLoaded && knownStoredHistoryIds.has(id))) controller(id);

  if (port === focusedPanel) followFocused(id);
  evictIdleControllers();
}

function focusPanel(port: chrome.runtime.Port): void {
  focusedPanel = port;
  const id = panelSelection.get(port);
  const windowId = panelWindow.get(port);

  if (windowId !== undefined && id !== undefined) setWindowVisibleConversation(windowId, id);

  if (id !== undefined && id !== selectedConversationId) followFocused(id);
}

function syncWindowVisibleConversation(windowId: number): void {
  const remaining = [...connectedPanels].reverse().find(port => panelWindow.get(port) === windowId);

  if (remaining) setWindowVisibleConversation(windowId, panelConversation(remaining));
  else clearWindowVisibleConversation(windowId);
}

function panelForWindow(windowId: number | undefined, sidePanelOnly = false): chrome.runtime.Port | undefined {
  const usable = (port: chrome.runtime.Port | undefined) => !!port && !(sidePanelOnly && popoutSource(port.sender?.url) !== undefined);
  const fallback = usable(focusedPanel) ? focusedPanel : [...connectedPanels].reverse().find(usable);

  if (windowId == null) return fallback;

  if (usable(focusedPanel) && panelWindow.get(focusedPanel!) === windowId) return focusedPanel;

  return [...connectedPanels].reverse().find(port => usable(port) && panelWindow.get(port) === windowId) ?? fallback;
}

function conversationForWindow(windowId: number | undefined, sidePanelOnly = false): string {
  const port = panelForWindow(windowId, sidePanelOnly);

  return port ? panelConversation(port) : selectedConversationId;
}

async function selectForTab(id: string, tabId: number): Promise<void> {
  const windowId = await chrome.tabs.get(tabId).then(tab => tab.windowId, () => undefined);
  const port = panelForWindow(windowId, true);

  if (port) { selectInPanel(port, id); focusPanel(port); }
  else followFocused(id);
  broadcastConversations();
}

installPageInteractions();

installReinject();

// WHY: earlier versions downloaded a 118 MB language model in the background and kept an index of the memories beside it. Nothing reads either any more; the memories themselves live elsewhere.
chrome.runtime.onInstalled.addListener(() => {
  for (const name of ["transformers-cache", "experimental_transformers-hash-cache"]) void caches.delete(name);
  for (const name of ["sideagent-semantic-v1", "sideagent-semantic-v2"]) indexedDB.deleteDatabase(name);
});

installCursorSpots();

const pttTimingSink = createVoiceCaptureSink(message => console.debug("[sideagent]", message));
let pttCleanupDay: string | undefined;
const pttTiming = (pttId: string, conversationId: string, point: string, at = Date.now()) => {
 const day = voiceCaptureDayKey(at);
 if (day !== pttCleanupDay) { pttCleanupDay = day; pttTimingSink.cleanup(at); }
 pttTimingSink.appendLine(day, pttTimingLine(at, pttId, conversationId, point));
};
const pttVoice = createPttVoice((conversationId, message) => controller(conversationId).notice(message, "error"));
const pttCapsule = installPttCapsule(() => edgePill.refresh(), pttVoice, pttTiming);

const edgePill = installEdgePill(() => pttCapsule.tabId());
installFloatCard();

const marginalia = installMarginalia({
  send: message => transport.sendClientMessage(message),
  selected: () => selectedConversationId,
  publish: message => { for (const panel of connectedPanels) { try { panel.postMessage(message); } catch {  } } },
});

const nudge = installNudge({
  ready: () => transport.ready(),
  send: message => transport.sendClientMessage(message),
  selected: () => selectedConversationId,
  panelOpen: async (windowId, tabId) => {
    const panels = await chrome.runtime.getContexts({ contextTypes: [chrome.runtime.ContextType.SIDE_PANEL] }).catch(() => null);

    if (!panels?.length || panels.some(panel => panel.windowId === -1)) return connectedPanels.size > 0;

    return panels.some(panel => panel.windowId === windowId && (panel.tabId === -1 || panel.tabId === tabId));
  },
  act: (conversationId, text, card, context) => controller(conversationId).spoken(text, context, card),
});

const memoryBackup = installMemoryBackup(
  () => transport.ensureInprocPort(5_000),
  () => { if (!connectedPanels.size) transport.noteIdleHint(); },
);
void migrateVoiceLabs().catch(() => {});
void clearOrphanedOperationRules().catch(() => {});
const browseHabits = installBrowseHabits({ send: message => transport.sendClientMessage(message), shown: () => { const port = focusedPanel ?? [...connectedPanels].at(-1); return port ? panelConversation(port) : null; } });

let conversationSummaries: import("../../../shared/protocol.js").ConversationSummary[] = [];
const summaryById = new Map<string, import("../../../shared/protocol.js").ConversationSummary>();
const lastSentTitle = new Map<string, string>();
const lastTaskViews = new Map<string, Extract<ServerMessage, { type: "task_view" }>["view"]>();
const latestModelInfo = new Map<string, Extract<ServerMessage, { type: "model_info" }>>();
let conversationSummariesLoaded = false;
let clearGeneration = "";
let startupDone = false;
let startupReady: Promise<void> | null = null;

function sendConversations(port: chrome.runtime.Port): void {
  const selected = panelConversation(port);

  try {
    port.postMessage({
      kind: "conversations",
      conversations: conversationSummaries,
      selectedConversationId: selected,
      selection: seenSelections.get(port),
      resumeReading: reading.resumeOnOpen(selected),
      listKnown: conversationSummariesLoaded,
      clearGeneration: clearGeneration || undefined,
    } satisfies BgToPanel);
  } catch { }
}

function broadcastConversations(): void {
  for (const port of connectedPanels) sendConversations(port);
}

function broadcastToAllPanels(msg: BgToPanel): void {
  for (const port of connectedPanels) {
    try { port.postMessage(msg); } catch { }
  }
}

function hasPanelSelecting(id: string): boolean {
  for (const port of connectedPanels) {
    if (panelConversation(port) === id) return true;
  }

  return false;
}

function syncConversationTitle(id: string, title: string): void {
  if (lastSentTitle.get(id) === title) return;
  lastSentTitle.set(id, title);
  void setConversationTitle(id, title);
}

function upsertSummary(summary: import("../../../shared/protocol.js").ConversationSummary): void {
  summaryById.set(summary.id, summary);
  const index = conversationSummaries.findIndex((c) => c.id === summary.id);

  if (index >= 0) conversationSummaries[index] = summary;
  else conversationSummaries.push(summary);
}

function isGlobalServerMessage(msg: ServerMessage): boolean {
  return msg.type.startsWith("conversation_")
    || msg.type === "hello_ok"
    || msg.type === "memory_result"
    || msg.type === "task_history_result"
    || msg.type === "skill_operations_result"
    || msg.type === "site_note_delete_result"
    || msg.type === "site_note_list_result"
    || (msg.type === "model_info" && Array.isArray(msg.models) && msg.models.length > 0);
}

function shouldInstantiateController(msg: ServerMessage, cid: string): boolean {
  if (controllers.has(cid) || hasPanelSelecting(cid)) return true;

  if (msg.type === "task_view" || msg.type === "model_info") return false;

  if (msg.type === "status" && msg.state === "idle") return false;

  if (msg.type === "agent_event" && msg.event.kind === "thinking_level") return false;

  return true;
}

const controllers = new Map<string, ReturnType<typeof createConversationController>>();

const MAX_IDLE_CONTROLLERS = 2;

function canEvictController(id: string, c: ReturnType<typeof createConversationController>): boolean {
  if (changingHistory) return false;
  if (id === selectedConversationId || hasPanelSelecting(id)) return false;
  if (busyConversations.has(id) || checkingConversations.has(id)) return false;
  if (waitingRestoreIds.has(id)) return false;
  const summary = summaryById.get(id);
  if (summary && (summary.state !== "idle" || summary.waiting || summary.continuing)) return false;
  return c.canEvict();
}

function evictIdleControllers(keep = MAX_IDLE_CONTROLLERS): void {
  if (changingHistory) return;
  const evictable: string[] = [];
  for (const [id, c] of controllers) {
    if (canEvictController(id, c)) evictable.push(id);
  }
  const excess = evictable.length - keep;
  for (let i = 0; i < excess; i++) {
    const id = evictable[i]!;
    const c = controllers.get(id);
    if (!c) continue;
    controllers.delete(id);
    latestModelInfo.delete(id);
    unwatchFillUndo(id);
    c.unload();
  }
}

installDemonstrations(async tabId => {
  const active = await Promise.all([...controllers.values()].map(async controller =>
    controller.running() && await controller.worksOn(tabId) && controller.running()));
  return active.includes(true);
});

let connectionSnapshot: [ConnState, string?] = ["connecting"];

let helloSnapshot: Extract<ServerMessage, {type:"hello_ok"}> | null = null;
let pendingPanelModelSelection: string | null = null;

const HISTORY_PREFIX = "history:";

const HISTORY_CLEAN_SCHEMA_KEY = "sideagent_history_clean_v";

// WHY: cleanStoredHistory 的规则每多一条就加一，清理过一遍的旧档才会再过一次。
const HISTORY_CLEAN_SCHEMA_VERSION = 2;

const HISTORY_META_KEY = "sideagent_history_meta_v1";

type HistoryMetaEntry = { updatedAt: number; hasWaiting?: true };

let historyMeta: Record<string, HistoryMetaEntry> = {};
let historyMetaLoaded = false;
const knownStoredHistoryIds = new Set<string>();
const waitingRestoreIds = new Set<string>();
let historyCleanSettled = false;
let sessionHistoryKeysKnown = false;
const sessionHistoryKeys = new Set<string>();

const GONE_RETRY_WINDOW_MS = 10_000;

// WHY: the whole window is written each time, so saving every few characters turned one long answer into tens of megabytes. Only text still arriving waits this long; anything else would be missing if the browser were closed right after an answer.
const ANSWER_FLUSH_MS = 1_000;

const MAX_STORED_HISTORY_KEYS = 8;

const HISTORY_PRUNE_DELAY_MS = 5_000;

const CLEAR_CHAT_TIMEOUT_MS = 6_000;

async function storageKeys(area: chrome.storage.StorageArea): Promise<string[] | null> {
  const withGetKeys = area as chrome.storage.StorageArea & { getKeys?: () => Promise<string[]> };

  if (typeof withGetKeys.getKeys === "function") return withGetKeys.getKeys();

  return null;
}

function parseHistoryMeta(raw: unknown): Record<string, HistoryMetaEntry> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, HistoryMetaEntry> = {};

  for (const [key, entry] of Object.entries(raw as Record<string, unknown>)) {
    if (!key.startsWith(HISTORY_PREFIX) || !entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const rec = entry as { updatedAt?: unknown; hasWaiting?: unknown };
    const updatedAt = typeof rec.updatedAt === "number" && Number.isFinite(rec.updatedAt) ? rec.updatedAt : 0;
    out[key] = rec.hasWaiting === true ? { updatedAt, hasWaiting: true } : { updatedAt };
  }

  return out;
}

function mergeHistoryMeta(loaded: Record<string, HistoryMetaEntry>): void {
  const merged = { ...loaded, ...historyMeta };
  historyMeta = merged;
  historyMetaLoaded = true;

  for (const [key, entry] of Object.entries(merged)) {
    const id = key.slice(HISTORY_PREFIX.length);
    knownStoredHistoryIds.add(id);

    if (entry.hasWaiting) waitingRestoreIds.add(id);
  }
}

function restorePendingWaiting(list: readonly import("../../../shared/protocol.js").ConversationSummary[]): void {
  for (const c of list) {
    if (controllers.has(c.id) || waitingRestoreIds.has(c.id) || c.state === "running" || c.state === "user" || hasPanelSelecting(c.id)) {
      controller(c.id).tellRestored();
    }
  }
}

// WHY: MV3 service workers restart every ~30s; checking a schema version key skips full-store get(null) deserialization and repeated JSON.stringify scans after legacy histories are already migrated.
async function cleanHistoryArea(area: chrome.storage.StorageArea, isLocal: boolean): Promise<void> {
  const marker = await area.get(HISTORY_CLEAN_SCHEMA_KEY);

  if (marker[HISTORY_CLEAN_SCHEMA_KEY] === HISTORY_CLEAN_SCHEMA_VERSION) return;

  const keys = await storageKeys(area);
  const historyKeys = keys ? keys.filter((key) => key.startsWith(HISTORY_PREFIX)) : null;
  const stored = historyKeys
    ? (historyKeys.length ? await area.get(historyKeys) : {})
    : await area.get(null);
  const cleaned: Record<string, unknown> = {};
  const discoveredMeta: Record<string, HistoryMetaEntry> = {};

  for (const [key, value] of Object.entries(stored)) {
    if (!key.startsWith(HISTORY_PREFIX)) continue;
    const next = cleanStoredHistory(value);

    if (JSON.stringify(next) !== JSON.stringify(value)) cleaned[key] = next;

    if (isLocal) {
      const hasWaiting = storedExchanges(next).length > 0;
      discoveredMeta[key] = hasWaiting ? { updatedAt: historyUpdatedAt(next), hasWaiting: true } : { updatedAt: historyUpdatedAt(next) };
    } else {
      sessionHistoryKeys.add(key);
      if (storedExchanges(next).length > 0) waitingRestoreIds.add(key.slice(HISTORY_PREFIX.length));
    }
  }

  if (isLocal) {
    mergeHistoryMeta(discoveredMeta);
    cleaned[HISTORY_META_KEY] = historyMeta;
  } else {
    sessionHistoryKeysKnown = true;
  }

  cleaned[HISTORY_CLEAN_SCHEMA_KEY] = HISTORY_CLEAN_SCHEMA_VERSION;
  await area.set(cleaned);
}

const historyAreaCleaned = Promise.all([
  cleanHistoryArea(chrome.storage.local, true),
  cleanHistoryArea(chrome.storage.session, false),
]).catch(error => {
  console.error("[sideagent] 旧历史清理失败", error);
}).finally(() => {
  historyCleanSettled = true;
});

function handleConversationList(msg: Extract<ServerMessage, { type: "conversation_list" }>): void {
  conversationSummaries = msg.conversations;
  summaryById.clear();

  for (const conversation of msg.conversations) {
    summaryById.set(conversation.id, conversation);
    if (controllers.has(conversation.id) || conversation.state !== "idle" || hasPanelSelecting(conversation.id)) {
      syncConversationTitle(conversation.id, conversation.title);
    }
  }

  if (msg.conversations.length > 0) conversationSummariesLoaded = true;

  for (const c of controllers.values()) c.reconcileRun();

  restorePendingWaiting(msg.conversations);

  if (!historyCleanSettled) {
    void historyAreaCleaned.then(() => {
      if (waitingRestoreIds.size > 0) restorePendingWaiting(conversationSummaries);
    });
  }

  // WHY: avoid firing M concurrent setConversationTitle() storage reads for idle history; only sync tab-group titles for conversations that actually hold tabs.
  void allWorkingTabs().then((tabs) => {
    const boundIds = new Set(Object.keys(tabs).map((k) => parseExecutionKey(k).conversationId));

    for (const id of boundIds) {
      const summary = summaryById.get(id);
      if (summary) syncConversationTitle(id, summary.title);
    }
  }).catch(() => {});

  broadcastConversations();
  evictIdleControllers();
}

function handleConversationUpdated(msg: Extract<ServerMessage, { type: "conversation_updated" }>): void {
  upsertSummary(msg.conversation);
  syncConversationTitle(msg.conversation.id, msg.conversation.title);
  controllers.get(msg.conversation.id)?.reconcileRun();
  broadcastToAllPanels({ kind: "server", msg });
  if (msg.conversation.state === "idle") {
    evictIdleControllers();
    if (!connectedPanels.size) transport.noteIdleHint();
  }
}

function handleHelloOk(msg: Extract<ServerMessage, { type: "hello_ok" }>): void {
  helloSnapshot = msg;
  if (msg.model || msg.models?.length) pagePoint.modelReady();

  for (const c of controllers.values()) c.noteHelloOk(msg);
  broadcastToAllPanels({ kind: "server", msg });
}

const tabPrewarm = new TabSkeletonCache((tabId, max) => pageText({ tabId, max }).catch(() => null));

const pendingClearChat = new Map<string, (msg: Extract<ServerMessage, { type: "conversations_cleared" }>) => void>();

const skillPackages = installSkillPackages({
  conversationForRequest: async windowId => {
    const id = await conversationForRequest(windowId).catch(() => null);
    return id && knownConversation(id) ? id : null;
  },
  send: message => transport.sendClientMessage(message),
});

const transport = new Uplink({
 occupied: () => connectedPanels.size > 0 || busyConversations.size > 0 || checkingConversations.size > 0 ||
   pendingClearChat.size > 0 || connector.busy() || reading.busy() || pagePoint.busy() || memoryBackup.busy() ||
   [...controllers.values()].some(c => c.running()) ||
   conversationSummaries.some(c => c.waiting || c.continuing || c.state !== "idle"),
 onSleep() {
   connectionSnapshot = ["connecting"];
   helloSnapshot = null;
   latestModelInfo.clear();
   for (const c of controllers.values()) c.callbacks.onConnState("connecting");
   evictIdleControllers();
 },
 onServerMessage(msg) {
   connector.receive(msg);

   if (skillPackages.receive(msg)) return;

   if (msg.type === "reading_kind_result") { reading.judged(msg); return; }

   if (msg.type === "page_point_event") { pagePoint.receive(msg); return; }

   if (msg.type === "reading_route_result") { reading.routed(msg); return; }

   if (msg.type === "reading_event") { reading.receive(msg); marginalia.receive(msg); return; }

   if (msg.type === "browse_habit_result") { void browseHabits.receive(msg).catch(() => {}); return; }

   if (msg.type === "nudge_result" || msg.type === "nudge_validation") { nudge.receive(msg); return; }

   if (msg.type === "task_view") {
     edgePill.view(msg.view);
     nudge.view(msg.view);
     browseHabits.view(msg.view);
     lastTaskViews.set(msg.view.conversationId, msg.view);
     rememberTaskTab(msg.view);
   }
   if (msg.type === "agent_event" && msg.event.kind === "notice" && msg.event.receipt?.action === "steer" && msg.event.receipt.status === "accepted") softYield.resumeForSteer(msg.event.receipt.conversationId);
   if (msg.type === "memory_result" && msg.ok && msg.action !== "list") void nudge.memoryChanged().catch(() => {});

   pttCapsule.server(msg);
   reading.server(msg);
   pagePoint.server(msg);

   if (msg.type === "conversations_cleared") {
     const resolve = pendingClearChat.get(msg.requestId);

     if (resolve) {
       pendingClearChat.delete(msg.requestId);
       resolve(msg);
     }

     return;
   }

   if (msg.type === "voice") { voiceRelay.server(msg); return; }

   if (msg.type === "hello_ok") { handleHelloOk(msg); return; }

   if (msg.type === "conversation_list") { handleConversationList(msg); return; }

   if (msg.type === "conversation_updated") { handleConversationUpdated(msg); return; }

   if (msg.type === "conversation_deleted") {
     void forgetConversation(msg);

     return;
   }

   if (msg.type === "conversation_created") {
     const requester = msg.requestId ? panelCreations.get(msg.requestId) : undefined;

     if (msg.requestId) panelCreations.delete(msg.requestId);

     upsertSummary(msg.conversation);
     if (requester && connectedPanels.has(requester)) selectInPanel(requester, msg.conversation.id);
     syncConversationTitle(msg.conversation.id, msg.conversation.title);
     controller(msg.conversation.id);
     reading.created(msg);
     openingConversations.finish(msg.requestId, msg.conversation.id);
     // WHY: the requester must receive the request-to-conversation mapping before the general selection update.
     broadcastToAllPanels({ kind: "server", msg });
     broadcastConversations();

     return;
   }

   if (msg.type === "memory_result" || msg.type === "task_history_result" || msg.type === "skill_operations_result" || msg.type === "site_note_delete_result" || msg.type === "site_note_list_result") {
     broadcastToAllPanels({ kind: "server", msg });

     return;
   }

   if (msg.type === "model_info" && !msg.conversationId) {
     if (helloSnapshot && msg.models) helloSnapshot = { ...helloSnapshot, models: msg.models };
     broadcastToAllPanels({ kind: "server", msg });

     return;
   }

   const cid = msg.conversationId ?? "default";

   if (msg.type === "model_info") {
     latestModelInfo.set(cid, msg);
     if (msg.model && msg.model === pendingPanelModelSelection) {
       pendingPanelModelSelection = null;
       if (helloSnapshot) {
         helloSnapshot = { ...helloSnapshot, model: msg.model, ...(msg.models?.length ? { models: msg.models } : {}) };
       }
     }
   }

   if (!shouldInstantiateController(msg, cid)) return;
   const c = controller(cid);
   void c.ready.then(() => c.callbacks.onServerMessage(msg));
 },
 onConnState(...args) {
   connectionSnapshot = args;

   // WHY: a cold wake is not a lost connection. Clearing pending page requests here would cancel the first action.
   if (args[0] === "connecting" && !args[1]) return;
   if (args[0] !== "connected") { openingConversations.disconnect(); voiceRelay.disconnected(); reading.disconnected(); pagePoint.disconnected(); pttCapsule.disconnected(); edgePill.disconnected(); nudge.disconnected(); browseHabits.disconnected(); }

   if (args[0] === "connected") { transport.sendClientMessage({ type: "conversation_list" }); if (connectedPanels.size) browseHabits.panelOpened(); }

   for (const c of controllers.values()) c.callbacks.onConnState(...args);
   broadcastToAllPanels({ kind: "conn", state: args[0], detail: args[1] });
 },
});

const reading = installReading({
  ready: () => transport.ready(),
  send: message => transport.sendClientMessage(message), selected: () => selectedConversationId,
  import: async (id, record) => { const c = controller(id); await c.ready; await c.importReading(record); },
  select: (id, tabId) => void selectForTab(id, tabId),
  voice: pttVoice,
  act: (id, text, context) => controller(id).spoken(text, context, undefined, true),
  stopTask: id => controller(id).stop(),
});

const openingConversations = new ConversationOpenings(requestId => transport.sendClientMessage({ type: "conversation_create", requestId }));

function openConversation(windowId: number | undefined, selection = pageSelection(windowId), draft?: string): Promise<string | null> {
  const { id, port } = selection;
  const requestId = draft ?? `page-point-${crypto.randomUUID()}`;
  return openingConversations.open(requestId, created => {
    if (port && connectedPanels.has(port) && panelConversation(port) === id) selectInPanel(port, created);
    else if (!port && !connectedPanels.size && selectedConversationId === id) followFocused(created);
  }, panelCreations.has(requestId));
}

const pagePoint = installPagePoint({
  ready: () => transport.ready(),
  heldByUser: async id => { if (!knownConversation(id)) return true; const c = controller(id); await c.ready; return c.isUserHeld(LEAD_SESSION_ID); },
  openConversation,
  send: message => transport.sendClientMessage(message),
  sessionForPoint,
  act: (id, text, context, attachments) => controller(id).spoken(text, context, undefined, true, attachments),
  note: async (id, exchange) => { const c = controller(id); await c.ready; await c.noteExchange(exchange); },
  stopTask: id => controller(id).stop(),
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !(INPROC_CONFIG_KEY in changes)) return;
  const cfg = modelConfig(changes[INPROC_CONFIG_KEY]?.newValue);
  if (cfg && helloSnapshot) helloSnapshot = { ...helloSnapshot, model: `${cfg.provider}/${cfg.modelId}` };
  if (cfg && pagePoint.awaitingModel()) transport.wake();
});

const connector = installConnector({
  ready: async () => await transport.ready() && !!helloSnapshot?.model,
  send: message => transport.sendClientMessage(message),
  show: id => {
    const target = panelForWindow(undefined);

    if (!target) { followFocused(id);

 return; }
    selectInPanel(target, id);

    if (target !== focusedPanel) focusPanel(target);
    broadcastConversations();
  },
  run: async (id, text) => { const c = controller(id); await c.ready;

 return c.spoken(text, undefined, undefined, true); },
  stop: id => controller(id).stop(),
  busy: () => [...controllers.values()].some(c => c.running()),
});

const voiceRelay = new VoiceRelay(msg => {
  if (msg.type === "voice" && msg.command.kind === "commit") advanceConversationTurn(msg.conversationId ?? "default");

  return transport.sendClientMessage(msg);
}, panelConversation, (id, input) => controller(id).voiceInput(input));

const softYield = createBackgroundSoftYield();

chrome.tabs.onRemoved.addListener((tabId) => {
  softYield.clearTab(tabId);
});

chrome.runtime.onMessage.addListener((raw: unknown, sender, sendResponse) => {
  const msg = raw as { type?: unknown } | null;
  if (sender.id !== chrome.runtime.id || msg?.type !== SOFT_YIELD_RESUME || sender.tab?.id == null) return;
  sendResponse({ ok: softYield.resumeTab(sender.tab.id) });
  return true;
});

installLiveTabActivity(
  (cid, activity) => {
    void transport.sendClientMessage({ type: "tab_activity", conversationId: cid, tabId: activity.tabId, activity });
  },
  ({ tabId, event, activeConversations }) => {
    softYield.onUserTouch(tabId, event, activeConversations, cid => controller(cid).isUserHeld(LEAD_SESSION_ID));
  },
);

function controller(id: string) {
 let c = controllers.get(id);

 if (c) {
   controllers.delete(id);
   controllers.set(id, c);
   return c;
 }

 c = createConversationController(id); controllers.set(id,c); c.callbacks.onConnState(...connectionSnapshot);
 const summary = summaryById.get(id);
 if (summary) syncConversationTitle(id, summary.title);

 if (helloSnapshot) c.noteHelloOk(helloSnapshot);

 for (const port of connectedPanels) {
   if (panelConversation(port) === id) {
     const instance = c;
     void instance.ready.then(() => { if (connectedPanels.has(port) && panelConversation(port) === id) instance.syncPanel(port); });
   }
 }
 void c.ready.finally(() => evictIdleControllers());
 evictIdleControllers();

 return c;
}

function handlePanelSync(port: chrome.runtime.Port, msg: Extract<PanelToBg, { kind: "sync" }>): { targetId: string; syncMsg: Extract<PanelToBg, { kind: "sync" }> } {
  const knownIds = conversationSummariesLoaded
    ? new Set<string>([...controllers.keys(), ...summaryById.keys()])
    : new Set<string>([...controllers.keys(), ...summaryById.keys(), ...knownStoredHistoryIds]);
  const resolution = resolveBackgroundSyncTarget({
    selectedConversationId: panelConversation(port),
    clearGeneration,
    listKnown: conversationSummariesLoaded,
    knownIds,
    requestedId: msg.conversationId,
    validRequestedId: validConversationId(msg.conversationId),
    requestedBlank: msg.blank,
    panelClearGeneration: msg.clearGeneration,
  });

  if (resolution.shouldSelectInPanel) selectInPanel(port, resolution.targetId);
  else if (!panelSelection.has(port)) {
    panelSelection.set(port, resolution.targetId);
    const windowId = panelWindow.get(port);
    if (windowId !== undefined) setWindowVisibleConversation(windowId, resolution.targetId);
  }

  if (resolution.missedClear) {
    try {
      port.postMessage({
        kind: "chat_history_cleared",
        conversations: ensureClearedConversations(conversationSummaries),
        selectedConversationId: "default",
        clearGeneration: clearGeneration || undefined,
      } satisfies BgToPanel);
    } catch {  }
  }

  const syncMsg = resolution.missedClear
    ? { ...msg, conversationId: resolution.targetId, afterSeq: 0 }
    : msg.conversationId !== undefined && msg.conversationId !== resolution.targetId
      ? { ...msg, conversationId: resolution.targetId }
      : msg;

  return { targetId: resolution.targetId, syncMsg };
}

function routePanelPortMessage(port: chrome.runtime.Port, raw: unknown): void {
  if (!raw || typeof raw !== "object") return;
  const msg = raw as PanelToBg;

  if (typeof msg.kind !== "string") return;

  if (msg.kind === "ping") { port.postMessage({ kind: "pong" } satisfies BgToPanel); return; }

  if (!startupDone && startupReady) {
    void startupReady.then(() => { if (connectedPanels.has(port)) routePanelPortMessage(port, raw); });

    return;
  }

  const selectedAtReceipt = panelConversation(port);

  if ((msg.kind === "select_conversation" || msg.kind === "sync") && msg.selection !== undefined) seenSelections.set(port, msg.selection);

  if (msg.kind === "select_conversation" && validConversationId(msg.conversationId)) selectInPanel(port, msg.conversationId);

  const synced = msg.kind === "sync" ? handlePanelSync(port, msg) : null;
  const routed = synced ? synced.syncMsg : msg;

  if (routed.kind === "panel_window" && Number.isInteger(routed.windowId)) {
    const prevWindowId = panelWindow.get(port);
    panelWindow.set(port, routed.windowId);
    if (!panelSelection.has(port)) panelSelection.set(port, selectedAtReceipt);
    publishPanelState();

    if (prevWindowId !== undefined && prevWindowId !== routed.windowId) syncWindowVisibleConversation(prevWindowId);
    setWindowVisibleConversation(routed.windowId, panelConversation(port));
    void syncPanelTranslationState(port);
  }

  if (routed.kind === "client" && routed.msg?.type === "conversation_create" && typeof routed.msg.requestId === "string") {
    if (openingConversations.has(routed.msg.requestId)) return;
    panelCreations.set(routed.msg.requestId, port);
  }

  const passive = routed.kind === "sync" || routed.kind === "panel_window" || (routed.kind === "client" && routed.msg?.type === "task_view_query");
  if (!passive || !focusedPanel) focusPanel(port);

  if (routed.kind === "select_conversation") sendConversations(port);

  if (routed.kind === "sync") { sendConversations(port); transport.sendClientMessage({ type: "conversation_list" }); }

  if (routed.kind === "select_conversation" || routed.kind === "panel_window") return;

  if (routed.kind === "client" && routed.msg?.type === "voice") return;
  // WHY: an unopened or LRU-evicted conversation can appear in the menu without a live controller.
  if (routed.kind === "client" && (routed.msg?.type === "conversation_delete" || routed.msg?.type === "conversation_rename")) {
    transport.sendClientMessage(routed.msg);
    return;
  }
  const requested = synced ? synced.targetId : routed.kind === "client" ? routed.msg?.conversationId : "conversationId" in routed ? routed.conversationId : undefined;
  const targetId = validConversationId(requested) ? requested : selectedAtReceipt;
  // WHY: keep panel target resolution extracted so routePanelPortMessage stays simple while never dropping blank/evicted model switches.
  const target = canOpenPanelController(targetId, selectedAtReceipt, routed)
    ? controller(targetId)
    : controllers.get(targetId);

  if (!target) return;
  void target.ready.then(() => target.handlePanelMessage(port, routed));
}

function canOpenPanelController(targetId: string, selectedAtReceipt: string, routed: PanelToBg): boolean {
  if (targetId === "default") return true;
  if (routed.kind === "sync") {
    return Boolean(routed.blank || !conversationSummariesLoaded || summaryById.has(targetId) || knownStoredHistoryIds.has(targetId));
  }
  if (routed.kind === "client" && (routed.msg?.type === "set_model" || routed.msg?.type === "set_thinking")) {
    if (routed.msg.type === "set_model") pendingPanelModelSelection = routed.msg.model;
    return targetId === selectedAtReceipt || summaryById.has(targetId);
  }
  return false;
}

chrome.runtime.onConnect.addListener(port => {
 if (attachAntigravityHost(port)) return;
 if (port.name !== PANEL_PORT_NAME || port.sender?.id !== chrome.runtime.id || !isPanelUrl(port.sender?.url)) return;
 voiceRelay.attach(port);
 connectedPanels.add(port);
 transport.wake();
 publishPanelState();
 edgePill.panel(true);
 browseHabits.panelOpened();
 void transport.refreshCatalogs();
 void syncPanelTranslationState(port);
 void chrome.tabs.query({ currentWindow: true }).then((tabs) => tabPrewarm.prewarmWindow(tabs)).catch(() => {});

 const initialId = panelConversation(port);
 const initial = controllers.get(initialId);
 if (initial) void initial.ready.then(() => { if (connectedPanels.has(port) && panelConversation(port) === initialId) initial.syncPanel(port); });

 port.onDisconnect.addListener(() => {
   clearPanelInspection(port);
   const closedWindowId = panelWindow.get(port);
   connectedPanels.delete(port); panelSelection.delete(port); panelWindow.delete(port);

   if (closedWindowId !== undefined) syncWindowVisibleConversation(closedWindowId);

   for (const [requestId, requester] of panelCreations) if (requester === port) panelCreations.delete(requestId);

   if (focusedPanel === port) { focusedPanel = undefined; const next = [...connectedPanels].at(-1); if (next) focusPanel(next); }

   publishPanelState();
   evictIdleControllers();
   if (!connectedPanels.size) { marginalia.stopAll(); edgePill.panel(false); transport.noteIdleHint(); } });
 port.onMessage.addListener((raw: unknown) => { routePanelPortMessage(port, raw); });
});

registerToolPage(sender => sender.id === chrome.runtime.id && isPanelUrl(sender.url));

chrome.runtime.onMessage.addListener((raw: unknown, sender, sendResponse) => {
 if (!raw || typeof raw !== "object" || (raw as {type?:unknown}).type !== "page_stop_click") return;
 const tabId = sender.tab?.id;
 void (async () => {
  for (const c of controllers.values()) {
   if (tabId != null && await c.worksOn(tabId)) { c.pauseFromPage(tabId); sendResponse({ok:true});

 return; }
  }

  sendResponse({ok:false,error:"NOT_WORKING_HERE"});
 })();

 return true;
});

chrome.runtime.onMessage.addListener((raw: unknown, sender, sendResponse) => {
 const msg = raw as { type?: unknown; text?: unknown; conversationId?: unknown; runId?: unknown } | null;
 if (sender.id !== chrome.runtime.id || sender.frameId !== 0 || (msg?.type !== EDGE_TASK_STEER && msg?.type !== EDGE_TASK_ABORT)) return;
 const tabId = sender.tab?.id;
 const shown = tabId && edgePill.taskFor(tabId);
 const text = typeof msg.text === "string" ? msg.text.trim().slice(0, 2000) : "";
 if (!shown || !shown.runId || shown.conversationId !== msg.conversationId || shown.runId !== msg.runId || (msg.type === EDGE_TASK_STEER && !text)) {
  sendResponse({ok:false});
  return;
 }

 const target = controller(shown.conversationId);
 void target.ready.then(async () => {
  const live = edgePill.taskFor(tabId!);
  if (live?.conversationId !== shown.conversationId || live.runId !== shown.runId) return false;
  return target.edgeAction(shown.runId!, msg.type === EDGE_TASK_STEER ? text : undefined, sender.tab?.windowId);
 }).then(ok => sendResponse({ok}), () => sendResponse({ok:false}));
 return true;
});

function pttFailureText(reply: Extract<PttReply, { ok: false }>): string {
 if (reply.reason === "empty") return "按住说话时，没有听到声音。再说一次。";

 if (reply.reason === "timeout") return "听写超时了，再说一次试试。";

 if (reply.reason === "device") return `麦克风打不开：${reply.message ?? "未知原因"}`;

 return `听写没成功：${reply.message ?? "未知原因"}`;
}

let pttTurn = 0;

chrome.runtime.onMessage.addListener((raw: Partial<PttPageMessage> | undefined, sender, sendResponse) => {
 if (!isPttPageMessage(raw) || sender.id !== chrome.runtime.id || sender.tab?.id == null) return;
 const tab = sender.tab;
 const tabId = tab.id!;
 // WHY: An immediate cancel must also supersede a start still waiting on settings or the offscreen host.
 const turn = raw.phase === "stop" ? pttTurn : ++pttTurn;
 const dropped = () => {
  if (turn === pttTurn) return false;
  sendResponse({ok: false, reason: "cancelled"});
  return true;
 };
 void (async () => {
  const configured = raw.phase !== "start" || !!(await readVoiceDictationKey()).key;
  if (dropped()) return;
  if (!configured) {
   await chrome.tabs.create({ url: chrome.runtime.getURL(`settings.html?readingTab=${tabId}#voice`) });
   sendResponse({ ok: false, reason: "failed", message: "请先配置网页语音。" });
   return;
  }
  const command: PttCommand = { target: PTT_TARGET, phase: raw.phase };
  const releasedAt = Date.now();
  transport.touch();
  const ready = raw.phase !== "start" || await transport.ensureInprocPort(5_000);
  if (dropped()) return;
  if (raw.phase === "start") { pttVoice.prepare(); reading.interrupt(tabId); pttCapsule.recording(tabId); }
  const reply = ready ? await (chrome.runtime.sendMessage(command) as Promise<PttReply | undefined>).catch(() => undefined) : undefined;
  const conversationId = conversationForWindow(tab.windowId);
  const conversation = controller(conversationId);

  if (dropped()) return;
  if (raw.phase === "cancel") pttCapsule.closed(tabId);
  else if (!reply) {
   const text = "按住说话没有接上：助手还没启动好，稍后再试。";
   conversation.notice(text, "error");
   pttCapsule.failed(tabId, text);
  } else if (!reply.ok) {
   if (reply.reason === "permission") {
    await chrome.tabs.create({ url: chrome.runtime.getURL("voice-permission.html") });
    if (dropped()) return;
    pttCapsule.failed(tabId, "麦克风还没授权，已打开授权页。");
   } else if (reply.reason !== "cancelled") {
    conversation.notice(pttFailureText(reply), "error");
    pttCapsule.failed(tabId, pttFailureText(reply));
   } else {
    pttCapsule.closed(tabId);
   }
  } else if (raw.phase === "stop") {
   const pttId = `ptt-${crypto.randomUUID().slice(0, 8)}`;
   pttTiming(pttId, conversationId, "released", releasedAt);
   pttTiming(pttId, conversationId, reply.text ? "dictated" : "dictated_empty");
   if (reply.text) {
    void chrome.tabs.sendMessage(tabId, { type: READING_VOICE, phase: "heard", text: reply.text } satisfies ReadingVoiceMessage, { frameId: 0 }).catch(() => {});
    await routeSpoken(tab, conversationId, reply.text, pttId, turn);
   }
   else pttCapsule.failed(tabId, pttFailureText({ ok: false, reason: "empty" }));
  }

  sendResponse(reply ?? { ok: false, reason: "failed" });
 })().catch(error => {
  if (dropped()) return;
  console.error("[ptt] background_failed", raw.phase, tabId, error instanceof Error ? error.message : String(error));
  pttCapsule.failed(tabId, "语音没有接上，请重新按住说话。");
  sendResponse({ ok: false, reason: "failed", message: "语音没有接上" });
 });

 return true;
});

async function translateTab(tab: { id?: number; title?: string; url?: string; windowId?: number }): Promise<boolean> {
 if (tab.id == null || !await pluginOn("translation") || !await transport.ready()) return false;
 const msg: ClientMessage = { type: "page_translate", context: { tabId: tab.id, title: tab.title ?? "", url: tab.url ?? "" }, conversationId: conversationForWindow(tab.windowId) };

 for (const end = Date.now() + 5_000; Date.now() < end; await new Promise(done => setTimeout(done, 200))) if (transport.sendClientMessage(msg)) return true;

 return false;
}

chrome.commands?.onCommand.addListener((command) => {
 if (command === "translate-page") {
  void activeTargetTabs().then(([tab]) => { if (tab) void translateTab(tab); });

  return;
 }

 if (command === "ask-selection") {
  void activeTargetTabs().then((tabs) => {
   const tabId = tabs[0]?.id;

   if (!tabId) return;
   const ask = () => chrome.tabs.sendMessage(tabId, { type: "ask-hotkey" });
   // WHY: Chrome holds the page scripts back until the page has finished loading, so on a slow page the shortcut did nothing.
   void ask().catch(() => injectPageScripts(tabId, true).then(ask)).catch(() => {});
  });
 }
});

function ensureAskMenu(): void {
 if (!chrome.contextMenus?.removeAll) return;
 chrome.contextMenus.removeAll(() => {
  chrome.contextMenus.create({
   id: ASK_MENU_ID,
   title: "问 By Your Side",
   contexts: ["selection"],
  });
  chrome.contextMenus.create({
   id: TEACH_MENU_ID,
   title: "教我怎么操作这一页",
   contexts: ["page", "selection"],
  });
 });
}

ensureAskMenu();
void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
installQuietTabs();

chrome.contextMenus?.onClicked.addListener((info, tab) => {
 if (!tab?.id) return;
 const tabId = tab.id;
 const open = (ask: PendingAsk) => {
  // WHY: opening a side panel needs the menu gesture before a cold agent connection can finish.
  const panel = chrome.sidePanel.open({ tabId });
  void Promise.all([panel, conversationForRequest(tab.windowId)]).then(([, id]) => controller(id).deliverAsk(ask)).catch(() => {});
 };

 if (info.menuItemId === TEACH_MENU_ID) {
  const selected = clipSelection(String(info.selectionText ?? ""));
  const ask: PendingAsk = {
   text: selected ?? (tab.title || tab.url || "当前网页"),
   draft: selected ? TEACH_SELECTION_DRAFT : TEACH_PAGE_DRAFT,
   tabId,
   title: tab.title ?? "",
   url: tab.url ?? "",
  };

  open(ask);

  return;
 }

 if (info.menuItemId !== ASK_MENU_ID) return;
 const text = clipSelection(String(info.selectionText ?? ""));

 if (!text) return;

 const ask: PendingAsk = {
  text,
  tabId,
  title: tab.title ?? "",
  url: tab.url ?? "",
 };

 void chrome.tabs.sendMessage(tabId, { type: "ask-open", text }).catch(() => {
  open(ask);
 });
});

async function readTabTranslated(tabId: number): Promise<boolean> {
 try {
  const [frame] = await chrome.scripting.executeScript({
   injectImmediately: true,
   target: { tabId, frameIds: [0] },
   world: "ISOLATED",
   func: () => document.documentElement.dataset.bysTranslated === "true" || Boolean(document.querySelector('[data-bys-translation="true"]')),
  });

  return frame?.result === true;
 } catch {
  return false;
 }
}

const panelTranslationSeq = new WeakMap<chrome.runtime.Port, number>();
const tabTranslationSeq = new Map<number, number>();

function nextPanelTranslationSeq(port: chrome.runtime.Port): number {
 const next = (panelTranslationSeq.get(port) ?? 0) + 1;
 panelTranslationSeq.set(port, next);

 return next;
}

function postTabTranslationState(windowId: number | undefined, tabId: number, translated: boolean): void {
 const msg: BgToPanel = { kind: "page_translation_state", tabId, translated };

 for (const port of connectedPanels) {
  const targetWindow = panelWindow.get(port);

  if (windowId !== undefined && targetWindow !== windowId) continue;
  nextPanelTranslationSeq(port);

  try { port.postMessage(msg); } catch {  }
 }
}

async function notifyTabTranslationState(tabId: number, known?: boolean): Promise<void> {
 const seq = (tabTranslationSeq.get(tabId) ?? 0) + 1;
 tabTranslationSeq.set(tabId, seq);

 if (!connectedPanels.size) return;
 const tab = await chrome.tabs.get(tabId).catch(() => null);

 if (!tab?.active || tabTranslationSeq.get(tabId) !== seq) return;
 const translated = known ?? await readTabTranslated(tabId);
 const fresh = known === undefined ? await chrome.tabs.get(tabId).catch(() => null) : tab;

 if (!fresh?.active || tabTranslationSeq.get(tabId) !== seq) return;
 postTabTranslationState(fresh.windowId, tabId, translated);
}

async function syncPanelTranslationState(port: chrome.runtime.Port): Promise<void> {
 const seq = nextPanelTranslationSeq(port);
 const windowId = panelWindow.get(port);
 const tabs = await chrome.tabs.query(windowId !== undefined ? { active: true, windowId } : { active: true, lastFocusedWindow: true }).catch(() => []);
 const tab = tabs[0];
 const translated = tab?.id != null ? await readTabTranslated(tab.id) : false;

 if (!connectedPanels.has(port) || panelTranslationSeq.get(port) !== seq || panelWindow.get(port) !== windowId) return;

 if (tab?.id != null) {
  const fresh = await chrome.tabs.get(tab.id).catch(() => null);

  if (!connectedPanels.has(port) || panelTranslationSeq.get(port) !== seq || panelWindow.get(port) !== windowId) return;
  if (!fresh?.active || (windowId !== undefined && fresh.windowId !== windowId)) return;
 }

 try {
  port.postMessage({ kind: "page_translation_state", translated, ...(tab?.id != null ? { tabId: tab.id } : {}) } satisfies BgToPanel);
 } catch {  }
}

async function restoreTranslatedTabs(): Promise<void> {
 const tabs = await chrome.tabs.query({ url: ["http://*/*", "https://*/*"], discarded: false });

 await Promise.all(tabs.map(async ({ id }) => {
  if (id === undefined || !await readTabTranslated(id)) return;
  await restoreTranslation(id).catch(() => {});
  await notifyTabTranslationState(id);
 }));
}

watchPlugins({ translation: () => { void restoreTranslatedTabs(); } });

async function runPageTranslationTool(
 params: Parameters<typeof pageTranslation>[0],
 sid: string,
 beforeDispatch?: Parameters<typeof pageTranslation>[2],
) {
 const receipt = await pageTranslation(params, sid, beforeDispatch);

 if (params.action === "apply" || params.action === "restore" || params.action === "peek" || params.action === "begin") {
  void notifyTabTranslationState(receipt.tabId, receipt.translated > 0);
 }

 return receipt;
}

chrome.tabs.onDetached.addListener(tabId => void focusReady.then(focus => focus.remove(tabId)));
chrome.tabs.onRemoved.addListener((tabId) => {
 void focusReady.then(focus => focus.remove(tabId));
 tabPrewarm.invalidate(tabId);
 tabTranslationSeq.delete(tabId);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
 if (changeInfo.url || changeInfo.status === "loading") {
  void focusReady.then(focus => focus.navigate(tabId));
  tabPrewarm.invalidate(tabId);
  tabTranslationSeq.set(tabId, (tabTranslationSeq.get(tabId) ?? 0) + 1);

  if (tab.active && connectedPanels.size) postTabTranslationState(tab.windowId, tabId, false);
 } else if (changeInfo.status === "complete" && tab.active && connectedPanels.size) {
  void notifyTabTranslationState(tabId);
 }

 if (changeInfo.status === "complete") {
  for (const c of controllers.values()) if (c.needsControlBanner()) c.restoreControlBannerOnUpdate(tabId, changeInfo);
 }
});

chrome.tabs.onActivated.addListener((info) => {
 void focusReady.then(focus => focus.activate(info.windowId, info.tabId));
 void notifyTabTranslationState(info.tabId);
 for (const c of controllers.values()) if (c.needsControlBanner()) c.restoreControlBannerOnActivate(info.tabId);
});

chrome.runtime.onMessage.addListener((raw: unknown, sender, sendResponse) => {
 if (!raw || typeof raw !== "object") return;
 const msg = raw as { type?: unknown; action?: unknown; text?: unknown; draft?: unknown };

 if (msg.type === "ASK_SELECTION_TO_PANEL") {
  if (!sender.tab?.id || sender.frameId !== 0 || typeof msg.text !== "string") return;
  const text = clipSelection(msg.text);

  if (!text) {
   sendResponse({ ok: false, error: "先选中一段文字。" });

   return;
  }

  const draft = typeof msg.draft === "string" && msg.draft.trim() ? msg.draft.trim().slice(0, 200) : undefined;
  const opened = chrome.sidePanel.open({ tabId: sender.tab.id });
  void Promise.all([opened, conversationForRequest(sender.tab.windowId)]).then(([, id]) =>
    controller(id).deliverAsk({ text, ...(draft ? { draft } : {}), tabId: sender.tab!.id!, title: sender.tab!.title ?? "", url: sender.url ?? sender.tab!.url ?? "" }))
   .then(() => sendResponse({ ok: true }), () => sendResponse({ ok: false, error: "未能转入侧栏，请重试。" }));

  return true;
 }

 if (msg.type === "page_point_panel_state") {
  sendResponse({ open: sender.tab?.windowId !== undefined && panelOpenInWindow(sender.tab.windowId) });

  return;
 }

 if (msg.type === "page_point_open_panel") {
  if (sender.tab?.windowId !== undefined) void chrome.sidePanel.open({ windowId: sender.tab.windowId }).catch(() => {});

  return;
 }

 if (msg.type === "sidepanel_capture_tab") {
  void (async () => {
   try {
    const tabs = await activeTargetTabs();
    const tab = tabs[0] ?? (await chrome.tabs.query({ active: true, currentWindow: true })).find(t => !isPanelUrl(t.url));

    if (!tab?.id || tab.windowId == null) {
     sendResponse({ ok: false, error: "未找到当前激活的标签页" });

     return;
    }

    const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" });
    sendResponse({
     ok: true,
     dataUrl,
     title: tab.title ?? "页面截图",
     url: tab.url ?? "",
    });
   } catch (err) {
    sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
   }
  })();

  return true;
 }

 if (msg.type !== "mark_action" || !isMarkActionId(msg.action)) return;
 const action = msg.action;
 void conversationForRequest(sender.tab?.windowId).then(id => controller(id).runMarkAction(action)).then(() => sendResponse({ ok: true }), () => sendResponse({ ok: false, error: "暂时无法开始，请重试。" }));

 return true;
});

chrome.runtime.onMessage.addListener((raw: unknown, sender, sendResponse) => {
 if (!raw || typeof raw !== "object" || (raw as {type?:unknown}).type !== "page_translate_click" || sender.id !== chrome.runtime.id || !sender.tab) return;
 void translateTab(sender.tab).then(ok => sendResponse({ ok }));

 return true;
});

const PTT_WARM_THROTTLE_MS = 30_000;
let lastPttWarmAt = -Infinity;
let pttWarmPending = false;

chrome.runtime.onMessage.addListener((raw: { type?: unknown } | undefined, sender) => {
 if (raw?.type !== PTT_WARM || sender.id !== chrome.runtime.id || sender.tab?.id == null) return;
 if (pttWarmPending || Date.now() - lastPttWarmAt < PTT_WARM_THROTTLE_MS) return;
 const id = conversationForWindow(sender.tab.windowId);
 pttWarmPending = true;
 // WHY: verify the PTT lab flag and dictation key before waking inproc so plain webpage selections never spin up the offscreen host.
 void Promise.all([chrome.storage.local.get(PTT_LAB_KEY), readVoiceDictationKey()]).then(async ([stored, { key }]) => {
  if (!isLabOn(stored[PTT_LAB_KEY]) || !key) return;
  lastPttWarmAt = Date.now();
  if (!await transport.ready()) return;
  transport.sendClientMessage({ type: "warm_up", connection: true, conversationId: id });
  pttVoice.prepare();
  return chrome.runtime.sendMessage({ target: PTT_TARGET, phase: "warm" } satisfies PttCommand);
 }).catch(() => {}).finally(() => { pttWarmPending = false; });
});

async function routeSpoken(tab: chrome.tabs.Tab, conversationId: string, text: string, pttId: string, turn: number): Promise<void> {
 const probe: unknown = await chrome.tabs.sendMessage(tab.id!, { type: "reading_voice_probe" }, { frameId: 0 }).catch(() => null);

 if (turn !== pttTurn) return;
 const selection = probe && typeof probe === "object" && "selection" in probe && typeof probe.selection === "string" ? probe.selection.trim() : "";
 const asked = probe && typeof probe === "object" && "asked" in probe && typeof probe.asked === "string" ? probe.asked : undefined;
 const source = probe && typeof probe === "object" && "source" in probe ? probe.source : undefined;

 if (!selection) return handOffSpoken(tab, conversationId, text, pttId, undefined, turn);
 const prefetched = reading.prefetch(tab.id!, text, source, turn);
 const routed = reading.route(text, selection, asked);
 const early = await Promise.race([prefetched, routed]);
 const route = early ?? await routed;

 if (turn !== pttTurn) { reading.cancelPrefetch(turn); return; }
 pttTiming(pttId, conversationId, `routed_${route}`);
 let card = false;

 if (route === "reading") {
  const answer: unknown = await chrome.tabs.sendMessage(tab.id!, { type: "reading_voice_ask", question: text }, { frameId: 0 }).catch(() => null);

  if (turn !== pttTurn) return;
  card = !!answer && typeof answer === "object" && "ok" in answer && answer.ok === true;
 }

 if (card) return pttCapsule.dismiss(tab.id!);
 reading.cancelPrefetch(turn);

 return handOffSpoken(tab, conversationId, text, pttId, selection, turn);
}

async function handOffSpoken(tab: chrome.tabs.Tab, conversationId: string, text: string, pttId?: string, selection?: string, turn?: number): Promise<void> {
 const context: PageContext = { tabId: tab.id!, title: tab.title ?? "", url: tab.url ?? "", ...(selection ? { selection: { text: selection.slice(0, 2000) } } : {}) };
 const handed = await controller(conversationId).spoken(text, context);

 if (turn !== undefined && turn !== pttTurn) return;

 if (handed) {
  if (pttId) pttTiming(pttId, conversationId, "handed");
  pttCapsule.handedOff(tab.id!, conversationId, text, pttId);
 }
 else pttCapsule.failed(tab.id!, "这句话没交给助手：助手没连上。", text);
}

chrome.runtime.onMessage.addListener((raw: Partial<PttCapsuleAction> | Partial<PttLevelMessage> | { type: "ptt_capsule_ready" } | undefined, sender) => {
 if (sender.id !== chrome.runtime.id) return;

 if (raw?.type === PTT_LEVEL && typeof raw.level === "number") { pttCapsule.level(raw.level); return; }

 if (raw?.type === "ptt_capsule_ready" && sender.frameId === 0 && sender.tab?.id != null) { pttCapsule.replay(sender.tab.id); return; }

 if (raw?.type !== "ptt_capsule_action" || sender.tab?.id == null) return;
 const tab = sender.tab;

 if (raw.action === "closed") pttCapsule.closed(tab.id!);

 if (raw.action === "hush") pttCapsule.hush();

 if (raw.action === "stop") {
  if (pttCapsule.tabId() !== tab.id) return;
  controller(pttCapsule.conversationId() ?? conversationForWindow(tab.windowId)).stop();
 }

 if (raw.action === "resend" && raw.text) void handOffSpoken(tab, conversationForWindow(tab.windowId), raw.text);
});

chrome.runtime.onMessage.addListener((raw: unknown, sender, sendResponse) => {
 if (!raw || typeof raw !== "object" || (raw as {type?:unknown}).type !== "handback_click") return;
 void (async () => {
  const owner = sender.tab?.id == null ? undefined : getControlBannerOwner(sender.tab.id);

  if (!owner) { sendResponse({ok:false,error:"CONTROL_BANNER_EXPIRED"});

 return; }

  await controller(owner).handback();
  sendResponse({ok:true});
 })();

 return true;
});

chrome.runtime.onMessage.addListener((raw: unknown, sender, sendResponse) => {
 if (!raw || typeof raw !== "object" || (raw as {type?:unknown}).type !== "cross_page_click") return;
 const asked = (raw as { tabId?: unknown }).tabId;
 const target = (typeof asked === "number" && Number.isInteger(asked) ? asked : null) ?? workingTabBehindPill(sender.tab?.id);

 if (target == null || target === sender.tab?.id) { sendResponse({ok:false,error:"NO_WORKING_TAB"});

 return; }

 void (async () => {
   try {
     const tab = await chrome.tabs.get(target);

     if (tab.windowId != null) await chrome.windows.update(tab.windowId, { focused: true }).catch(() => undefined);
     await chrome.tabs.update(target, { active: true });
     sendResponse({ ok: true });
   } catch {
     sendResponse({ ok: false, error: "TAB_GONE" });
   }
 })();

 return true;
});

let historyPruneTimer: ReturnType<typeof setTimeout> | undefined;

function scheduleHistoryPrune(): void {
 if (historyPruneTimer) return;
 historyPruneTimer = setTimeout(() => {
  historyPruneTimer = undefined;
  void pruneStoredHistory(MAX_STORED_HISTORY_KEYS).catch(error => { console.error("[sideagent] 历史清理失败", error); });
 }, HISTORY_PRUNE_DELAY_MS);
}

async function pruneStoredHistory(keep: number): Promise<void> {
 const keys = await storageKeys(chrome.storage.local);
 const historyKeys = keys ? keys.filter(key => key.startsWith(HISTORY_PREFIX)) : null;

 if (historyKeys) {
  let metaChanged = false;
  const present = new Set(historyKeys);

  for (const key of Object.keys(historyMeta)) {
   if (!present.has(key)) {
    delete historyMeta[key];
    knownStoredHistoryIds.delete(key.slice(HISTORY_PREFIX.length));
    metaChanged = true;
   }
  }

  if (historyKeys.length <= keep) {
   if (metaChanged && historyMetaLoaded) await chrome.storage.local.set({ [HISTORY_META_KEY]: historyMeta });

   return;
  }

  const missing = historyKeys.filter(key => !Object.hasOwn(historyMeta, key));
  const fetched = missing.length ? await chrome.storage.local.get(missing) : {};
  const records = historyKeys.map(key => {
   const updatedAt = Object.hasOwn(historyMeta, key) ? historyMeta[key]!.updatedAt : historyUpdatedAt(fetched[key]);

   if (!Object.hasOwn(historyMeta, key)) {
    const hasWaiting = storedExchanges(fetched[key]).length > 0;
    historyMeta[key] = hasWaiting ? { updatedAt, hasWaiting: true } : { updatedAt };
    metaChanged = true;
   }

   return { key, updatedAt };
  });

  const drop = historyKeysToDrop(records, keep);

  for (const key of drop) {
   delete historyMeta[key];
   knownStoredHistoryIds.delete(key.slice(HISTORY_PREFIX.length));
   waitingRestoreIds.delete(key.slice(HISTORY_PREFIX.length));
   metaChanged = true;
  }

  if (drop.length) await chrome.storage.local.remove(drop);

  if (metaChanged && historyMetaLoaded) await chrome.storage.local.set({ [HISTORY_META_KEY]: historyMeta });

  return;
 }

 if (historyMetaLoaded && Object.keys(historyMeta).length <= keep) return;
 const all = await chrome.storage.local.get(null);

 const records = Object.keys(all)
  .filter(key => key.startsWith(HISTORY_PREFIX))
  .map(key => ({ key, updatedAt: historyUpdatedAt(all[key]) }));

 const drop = historyKeysToDrop(records, keep);

 for (const key of drop) {
  delete historyMeta[key];
  knownStoredHistoryIds.delete(key.slice(HISTORY_PREFIX.length));
  waitingRestoreIds.delete(key.slice(HISTORY_PREFIX.length));
 }

 if (drop.length) await chrome.storage.local.remove(drop);

 if (historyMetaLoaded) await chrome.storage.local.set({ [HISTORY_META_KEY]: historyMeta });
}

let changingHistory = false;

async function changeHistory(action: () => Promise<void>): Promise<void> {
 if (changingHistory) throw new Error("正在更新聊天记录，请稍后重试。");
 changingHistory = true;
 try {
  await Promise.all([...controllers.values()].map(c => c.ready));
  if (busyConversations.size || [...controllers.values()].some(c => c.running())) throw new Error("有任务正在进行，请先停止任务再删除。");
  await action();
 } finally {
  changingHistory = false;
 }
}

async function updateHostHistory(replacement?: { conversationId: string; windowStart?: import("../../../shared/protocol.js").HistoryBoundary; turns: import("../../../shared/protocol.js").ChatTurn[] }) {
 if (!await transport.ensureInprocPort(4_000)) throw new Error("会话尚未连接，请稍后重试。");
 const requestId = crypto.randomUUID();
 const wait = new Promise<Extract<ServerMessage, { type: "conversations_cleared" }> | null>(resolve => {
  const timer = setTimeout(() => {
   pendingClearChat.delete(requestId);
   resolve(null);
  }, CLEAR_CHAT_TIMEOUT_MS);

  pendingClearChat.set(requestId, msg => {
   clearTimeout(timer);
   resolve(msg);
  });
 });

 const sent = transport.sendClientMessage(replacement
   ? { type: "conversation_replace_history", requestId, ...replacement }
   : { type: "conversations_clear", requestId });
 if (!sent) {
  pendingClearChat.delete(requestId);
  throw new Error("会话尚未连接，请稍后重试。");
 }
 const reply = await wait;
 if (!reply) throw new Error("还未收到删除结果，请重新打开侧栏核对。");
 if (!reply.ok) throw new Error(reply.error || "无法更新聊天记录。");
 return reply;
}

async function clearStoredChatKeys(conversationId?: string): Promise<void> {
 const [localKeyList, sessionKeyList] = await Promise.all([
  storageKeys(chrome.storage.local),
  storageKeys(chrome.storage.session),
 ]);
 const allLocalKeys = localKeyList ?? Object.keys(await chrome.storage.local.get(null));
 const allSessionKeys = sessionKeyList ?? Object.keys(await chrome.storage.session.get(null));
 const mine = (key: string) => conversationId === undefined || key.endsWith(`:${conversationId}`);
 const localKeys = allLocalKeys.filter(key => mine(key) && (
  key.startsWith(HISTORY_PREFIX)
  || key === HISTORY_META_KEY
  || key.startsWith("sideagent_conversation_draft:")
  || key.startsWith("sideagent_conversation_draft_attachments:")
  || (conversationId === undefined && (key === "selectedConversationId" || key === "sideagent_open_threads_hidden"))
 ));
 const sessionKeys = allSessionKeys.filter(key => mine(key) && (
  key.startsWith(HISTORY_PREFIX)
  || key.startsWith("controlGate:")
  || (conversationId === undefined && (key === ASK_STORE || key === NUDGE_DRAFT_KEY || key === "selectedConversationId" || key.startsWith(BLANK_DRAFT_PREFIX)))
 ));

 await Promise.all([
  localKeys.length ? chrome.storage.local.remove(localKeys) : Promise.resolve(),
  sessionKeys.length ? chrome.storage.session.remove(sessionKeys) : Promise.resolve(),
 ]);
}

// WHY: 助手删掉会话后，后台还留着它的控制器、标题缓存、草稿和聊天记录键。不一起清，重连时它会复活。
async function forgetConversation(deleted: Extract<ServerMessage, { type: "conversation_deleted" }>): Promise<void> {
 const id = deleted.conversationId;

 controllers.get(id)?.dispose();
 controllers.delete(id);
 unwatchFillUndo(id);
 clearConversationTitle(id);
 lastSentTitle.delete(id);
 lastTaskViews.delete(id);
 latestModelInfo.delete(id);
 knownStoredHistoryIds.delete(id);
 waitingRestoreIds.delete(id);
 delete historyMeta[HISTORY_PREFIX + id];
 summaryById.delete(id);
 conversationSummaries = deleted.conversations;
 for (const summary of deleted.conversations) summaryById.set(summary.id, summary);
 await clearStoredChatKeys(id);

 // WHY: 正在看它的侧栏切到最近用过的另一个会话；一个都不剩时助手已新建 default。
 const next = conversationSummaries.filter(c => !isBlankHome(c)).sort((a, b) => b.updatedAt - a.updatedAt)[0]?.id ?? "default";

 if (selectedConversationId === id) {
   selectedConversationId = next;
   setVisibleConversationId(next);
   await chrome.storage.local.set({ selectedConversationId: next });
 }
 for (const port of connectedPanels) {
   if (panelConversation(port) === id) selectInPanel(port, next);
   try { port.postMessage({ kind: "conversation_deleted", conversationId: id, selectedConversationId: panelConversation(port) } satisfies BgToPanel); } catch {  }
 }
 broadcastConversations();
}

async function clearAllChatHistory(): Promise<void> {
 if (historyPruneTimer) {
  clearTimeout(historyPruneTimer);
  historyPruneTimer = undefined;
 }

 // WHY: release cached OPFS SyncAccessHandles in the offscreen worker before clearDurableStorage() calls removeEntry('pi-durable', { recursive: true }).
 await chrome.runtime.sendMessage({ target: "bys-opfs", op: "release_all" }).catch(() => undefined);
 const reply = await updateHostHistory();
 clearConversationTitles();
 lastSentTitle.clear();
 lastTaskViews.clear();
 latestModelInfo.clear();
 historyMeta = {};
 knownStoredHistoryIds.clear();
 waitingRestoreIds.clear();
 sessionHistoryKeys.clear();
 selectedConversationId = "default";
 setVisibleConversationId("default");
 clearWindowVisibleConversation();

 for (const port of connectedPanels) {
  panelSelection.set(port, "default");
  const windowId = panelWindow.get(port);

  if (windowId !== undefined) setWindowVisibleConversation(windowId, "default");
 }
 conversationSummaries = ensureClearedConversations(reply?.conversations ?? []);
 summaryById.clear();
 for (const c of conversationSummaries) summaryById.set(c.id, c);
 conversationSummariesLoaded = true;
 const nextGeneration = crypto.randomUUID();
 clearGeneration = nextGeneration;

 for (const [id, c] of controllers) {
  if (id === "default") c.clearHistory();
  else {
   c.dispose();
   unwatchFillUndo(id);
   controllers.delete(id);
  }
 }
 await navigator.locks.request(DRAFT_GENERATION, async () => {
  await chrome.storage.session.set({ [DRAFT_GENERATION]: nextGeneration });
  await clearStoredChatKeys();
 });
 controller("default").clearHistory();

 for (const port of connectedPanels) {
  try {
   port.postMessage({
    kind: "chat_history_cleared",
    conversations: conversationSummaries,
    selectedConversationId: "default",
    clearGeneration: nextGeneration,
   } satisfies BgToPanel);
  } catch {  }
 }
}

chrome.runtime.onMessage.addListener((raw: unknown, sender, sendResponse) => {
 if (sender.id !== chrome.runtime.id || !raw || typeof raw !== "object" || (raw as { type?: unknown }).type !== CLEAR_CHAT_HISTORY) return;
 if (sender.url?.split(/[?#]/, 1)[0] !== chrome.runtime.getURL("settings.html")) return;
 void changeHistory(clearAllChatHistory).then(
  () => sendResponse({ ok: true }),
  error => sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) }),
 );

 return true;
});

chrome.runtime.onMessage.addListener((raw: unknown, sender, sendResponse) => {
 if (sender.id !== chrome.runtime.id || !raw || typeof raw !== "object" || (raw as { type?: unknown }).type !== REFRESH_LIVE_MODELS) return;
 if (sender.url?.split(/[?#]/, 1)[0] !== chrome.runtime.getURL("settings.html")) return;
 const { providers, force } = raw as { providers?: unknown; force?: unknown };
 const ids = Array.isArray(providers) ? providers.filter((id): id is string => typeof id === "string") : [];
 void transport.refreshLiveModels(ids, force === true).then(sendResponse, () => sendResponse({}));

 return true;
});

function isActiveControlSnapshot(raw: unknown): boolean {
 if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
 const snap = raw as { owner?: unknown; lastStatus?: unknown; team?: { phase?: unknown } };

 if (snap.owner === "user" || snap.lastStatus === "running" || snap.lastStatus === "user") return true;
 const phase = snap.team?.phase;

 return phase === "draining" || phase === "user" || phase === "restoring" || phase === "partial";
}

startupReady = (async () => {
 let recover = true;
 try {
  const [sessionKeys, localKeys, local] = await Promise.all([
   storageKeys(chrome.storage.session),
   storageKeys(chrome.storage.local),
   chrome.storage.local.get(["selectedConversationId", HISTORY_META_KEY, HOST_RECOVERY_KEY, INPROC_CONFIG_KEY]),
  ]);
  const controlKeys = sessionKeys ? sessionKeys.filter(key => key.startsWith("controlGate:")) : null;
  const stored = controlKeys
   ? await chrome.storage.session.get([DRAFT_GENERATION, "selectedConversationId", ...controlKeys])
   : await chrome.storage.session.get(null);

  if (!clearGeneration && typeof stored[DRAFT_GENERATION] === "string") clearGeneration = stored[DRAFT_GENERATION];
  selectedConversationId = validConversationId(local.selectedConversationId) ? local.selectedConversationId : validConversationId(stored.selectedConversationId) ? stored.selectedConversationId : "default";
  setVisibleConversationId(selectedConversationId);

  if (local[HISTORY_META_KEY] !== undefined) mergeHistoryMeta(parseHistoryMeta(local[HISTORY_META_KEY]));

  if (localKeys) {
   for (const key of localKeys) {
    if (key.startsWith(HISTORY_PREFIX)) knownStoredHistoryIds.add(key.slice(HISTORY_PREFIX.length));
   }
  }

  if (sessionKeys) {
   for (const key of sessionKeys) {
    if (key.startsWith(HISTORY_PREFIX)) {
     sessionHistoryKeys.add(key);
     knownStoredHistoryIds.add(key.slice(HISTORY_PREFIX.length));
    }
   }
   sessionHistoryKeysKnown = true;
  } else {
   for (const key of Object.keys(stored)) {
    if (key.startsWith(HISTORY_PREFIX)) {
     sessionHistoryKeys.add(key);
     knownStoredHistoryIds.add(key.slice(HISTORY_PREFIX.length));
    }
   }
   sessionHistoryKeysKnown = true;
  }

  controller(selectedConversationId);

  for (const [key, value] of Object.entries(stored)) {
   if (key.startsWith("controlGate:") && isActiveControlSnapshot(value)) {
    const id = key.slice("controlGate:".length);
    if (validConversationId(id)) controller(id);
   }
  }

  if (knownStoredHistoryIds.size > MAX_STORED_HISTORY_KEYS) scheduleHistoryPrune();
 // WHY: installations predating clean sleep have no recovery marker. Inspect their persisted work once.
 recover = local[HOST_RECOVERY_KEY] === true ||
   (local[HOST_RECOVERY_KEY] !== false && (!!local[INPROC_CONFIG_KEY] || knownStoredHistoryIds.size > 0)) ||
   Object.entries(stored).some(([key,value]) => key.startsWith("controlGate:") && isActiveControlSnapshot(value));
 } catch (error) {
  console.error("[sideagent] 启动恢复失败，仍继续连接", error);
 } finally {
  startupDone = true;
 }

 transport.start({ defer: !recover && !connectedPanels.size });
 installContinuationWakeup(HOST_RECOVERY_KEY, () => { void transport.recover().catch(() => transport.wake()); });
})();

const busyConversations = new Set<string>();
const checkingConversations = new Set<string>();

function noteRunSettle(conversationId: string, change: { busy?: boolean; checking?: boolean }): void {
  if (change.busy !== undefined) (change.busy ? busyConversations.add(conversationId) : busyConversations.delete(conversationId));

  if (change.checking !== undefined) (change.checking ? checkingConversations.add(conversationId) : checkingConversations.delete(conversationId));

  if (!busyConversations.size && !checkingConversations.size) {
    detachSoon();
    if (!connectedPanels.size) transport.noteIdleHint();
  }
  if (!busyConversations.has(conversationId) && !checkingConversations.has(conversationId)) evictIdleControllers();
}

function noteGoalCheck(conversationId: string, status: string, pageRead: boolean): void {
  const checking = status === "checking";
  noteRunSettle(conversationId, checking && pageRead ? { busy: false, checking: false } : { checking, ...(status === "continue" ? { busy: true } : {}) });
}

function createConversationController(conversationId: string) {
const key = (sid: string = LEAD_SESSION_ID) => executionKey(conversationId, sid);
watchFillUndo(conversationId, undo => broadcast({ kind: "fill_undo", undo }));
const getWorkingTabId = (sid: string = LEAD_SESSION_ID) => workingTabForKey(key(sid));
const pageRefTab = async (): Promise<number | undefined> => await getWorkingTabId() ?? (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0]?.id;
const setSessionClaimBlocked = (sid: string, blocked: boolean) => blockKey(key(sid), blocked);

async function statusTabId(sid: string, explicit?: unknown): Promise<number | null> {
  if (typeof explicit === "number") return explicit;
  const claimed = await getWorkingTabId(sid);

  if (claimed != null) return claimed;

  try {
    const [active] = await activeTargetTabs();

    return active?.id ?? null;
  } catch {
    return null;
  }
}

async function hidePresence(keys: string[], animated = false): Promise<void> {
  await Promise.all([animated ? leaveCursorsForSessions(keys) : hideCursorsForSessions(keys), ...keys.map(dimPage)]);
}

function emitHandoffPhase(phase: "leaving" | "user" | "rereading" | "agent"): void {
  broadcast({ kind: "handoff_phase", phase } satisfies BgToPanel);
}

const READ_TOOLS = new Set(["snapshot", "page_text", "read_element", "read_elements", "screenshot", "observe_page", "network", "video_captions", "video_keyframes"]);

const gazeTabs = new Map<string, number>();
const gazeQueue = new Map<string, Promise<void>>();

function queueGaze(k: string, step: () => Promise<void>): void {
  const next = (gazeQueue.get(k) ?? Promise.resolve()).then(step).catch(() => {});
  gazeQueue.set(k, next);
}

function gazeForRead(sid: string, name: string, params: Record<string, unknown> | undefined): void {
  const k = key(sid);
  const cid = parseExecutionKey(k).sessionId;
  let read: Parameters<typeof cursorGaze>[2] | null = null;

  if (name === "read_element" && typeof params?.target === "string") read = { kind: "element", target: params.target };
  else if (name === "read_elements" && typeof params?.selector === "string") read = { kind: "elements", selector: params.selector };

  if (!read) { settleGaze(sid, "off"); return; }
  const view = read;
  queueGaze(k, async () => {
    const tabId = await statusTabId(sid, params?.tabId);

    if (tabId == null) return;
    const previous = gazeTabs.get(k);

    if (previous != null && previous !== tabId) await cursorGaze(previous, cid, { kind: "off" });
    gazeTabs.set(k, tabId);
    await cursorGaze(tabId, cid, view);
  });
}

function settleGaze(sid: string, kind: "rest" | "off"): void {
  const k = key(sid);
  queueGaze(k, async () => {
    const tabId = gazeTabs.get(k);

    if (tabId == null) return;

    if (kind === "off") gazeTabs.delete(k);
    await cursorGaze(tabId, parseExecutionKey(k).sessionId, { kind });
  });
}

async function setCursorStatus(sid: string, state: CursorStatusState, explicitTabId?: unknown): Promise<void> {
  const tabId = await statusTabId(sid, explicitTabId);

  if ((state === "waiting" || state === "reading" || state === "translating") && statusBySession.get(sid) === "idle") return;
  await showCursorStatus({ key: key(sid), state, tabId });
}

async function applyCursorStatusEvent(
  sid: string,
  event: Extract<ServerMessage, { type: "agent_event" }>["event"],
): Promise<void> {
  switch (event.kind) {
    case "agent_start":
      resumeCursorStatus(key(sid));
      void retireExecutionFeedback();
      await setCursorStatus(sid, "waiting");

      return;
    case "tool_start": {
      const name = event.name;

      if (name !== "open_tab" && (READ_TOOLS.has(name) || isWriteTool(name))) void statusTabId(sid, event.params?.tabId).then(tabId => glowPage(key(sid), tabId));

      if (name === "page_translation" && event.params?.action === "translate") {
        await setCursorStatus(sid, "translating", event.params?.tabId);

        return;
      }

      if (READ_TOOLS.has(name)) {
        gazeForRead(sid, name, event.params as Record<string, unknown> | undefined);
        await setCursorStatus(sid, "reading", event.params?.tabId);

        return;
      }

      if (name === "click" || name === "fill" || name === "hover" || name === "mark" || name === "guide_step") {
        await clearCursorStatus(key(sid));
      }

      return;
    }

    case "tool_end":
      settleGaze(sid, "rest");
      await setCursorStatus(sid, "waiting");

      return;
    case "agent_end":
      softYield.clearConversation(conversationId);
      settleGaze(sid, "off");
      void dimPage(key(sid));
      await setCursorStatus(sid, "done");

      return;
    case "error":
      softYield.clearConversation(conversationId);
      settleGaze(sid, "off");
      void dimPage(key(sid));
      await setCursorStatus(sid, "failed");

      return;
    default:
      return;
  }
}

async function getWorkingTabMap() {
 const map = await allWorkingTabs();

 return Object.fromEntries(Object.entries(map).filter(([k]) => parseExecutionKey(k).conversationId === conversationId).map(([k,v]) => [parseExecutionKey(k).sessionId,v]));
}

const panelHistory = new PanelHistory();
const goneRetries = new Map<string, number>();
let pendingRetries = new WeakMap<chrome.runtime.Port, { key: string; text: string; at: number }>();
const waitingExchanges: WaitingExchange[] = [];
let restoredExchanges: WaitingExchange[] = [];
const historyKey = `${HISTORY_PREFIX}${conversationId}`;

const historyReady = historyAreaCleaned.then(() => chrome.storage.local.get(historyKey)).then(async got => {
 const saved: unknown = got[historyKey] ?? (!sessionHistoryKeysKnown || sessionHistoryKeys.has(historyKey) ? (await chrome.storage.session.get(historyKey))[historyKey] : undefined);
 panelHistory.restore(saved);
 restoredExchanges = storedExchanges(saved);
 for (const item of restoredExchanges) for (const row of exchangeRows(item, conversationId)) panelHistory.record(row);
}).catch(() => {});

let historyFlushTimer: ReturnType<typeof setTimeout> | undefined;
let historyFlushDue = 0;
let savingHistory = 0;
let hydrated = false;
let disposed = false;

function hasPersistableHistory(): boolean {
 return panelHistory.hasPersistable();
}

function flushHistory() {
 if (disposed) return;
 void saveHistory().catch(error => console.error("[sideagent] 面板历史落盘失败", error));
}

async function saveHistory() {
 if (historyFlushTimer) clearTimeout(historyFlushTimer);
 historyFlushTimer = undefined;
 if (disposed) return;

 savingHistory += 1;
 try {
  const deletedDeliveryIds = panelHistory.deletedDeliveries();

  if (!hasPersistableHistory() && !deletedDeliveryIds.length && !waitingExchanges.length) {
   delete historyMeta[historyKey];
   knownStoredHistoryIds.delete(conversationId);
   waitingRestoreIds.delete(conversationId);
   await Promise.all([
    chrome.storage.local.remove(historyKey),
    chrome.storage.session.remove(historyKey),
    historyMetaLoaded ? chrome.storage.local.set({ [HISTORY_META_KEY]: historyMeta }) : Promise.resolve(),
   ]);

   return;
  }
  const updatedAt = Date.now();
  const stored: StoredPanelHistory = {
   updatedAt,
   entries: panelHistory.persistWindow(HISTORY_PERSIST_BUDGET_BYTES),
   seqFloor: panelHistory.seqFloor(),
   ...(deletedDeliveryIds.length ? { deletedDeliveryIds } : {}),
   ...(waitingExchanges.length ? { waiting: waitingExchanges.map(item => ({ ...item, attachments: item.attachments.filter(file => file.type !== "image") })) } : {}),
  };
  historyMeta[historyKey] = waitingExchanges.length ? { updatedAt, hasWaiting: true } : { updatedAt };
  knownStoredHistoryIds.add(conversationId);
  if (waitingExchanges.length) waitingRestoreIds.add(conversationId);
  else waitingRestoreIds.delete(conversationId);
  await chrome.storage.local.set(historyMetaLoaded ? { [historyKey]: stored, [HISTORY_META_KEY]: historyMeta } : { [historyKey]: stored });
  scheduleHistoryPrune();
 } finally {
  savingHistory -= 1;
  if (!savingHistory && !disposed) evictIdleControllers();
 }
}

function clearHistory(): void {
 if (historyFlushTimer) {
  clearTimeout(historyFlushTimer);
  historyFlushTimer = undefined;
 }
 cancelHandbackCapture();
 cancelDrainingTakeover();

 if (exchange.pending) clearPendingControl(exchange.pending.requestId);

 if (remoteControl) {
  clearTimeout(remoteControl.timer);
  const currentRemote = remoteControl;
  remoteControl = null;
  currentRemote.settle();
 }

 const sessions = new Set<string>([LEAD_SESSION_ID, ...statusBySession.keys(), ...(team.view()?.members.map(member => member.sessionId) ?? [])]);
 for (const sid of sessions) setSessionClaimBlocked(sid, false);
 void memberTabIds().then(ids => hideControlBannersForOwner(conversationId, ids)).catch(() => {});
 void hidePresence([...sessions].map(key)).catch(() => {});

 gate.abort();
 team.clear();
 handoffAsk = null;
 epochRunId = undefined;
 executionEpochs.clear();
 abortedRuns.clear();
 resetFillUndo(conversationId);
 clearConversationTabActivity(conversationId);
 leaveAuthorizedUserPhaseEverywhere(`takeover:${conversationId}`);
 panelHistory.clear();
 waitingExchanges.length = 0;
 restoredExchanges.length = 0;
 goneRetries.clear();
 pendingRetries = new WeakMap();
 lastTaskViews.delete(conversationId);
 lastStatus = "idle";
 statusBySession.clear();
 activityBySession.clear();
 noteRunSettle(conversationId, { busy: false, checking: false });
 controlPersisted = false;
 void chrome.storage.session.remove(CONTROL_STORE).catch(() => {});
}

function finishSessionActivity(sid: string) {
  commitTrail(key(sid));
  if (lastStatus === "idle") rememberRequestWindow(conversationId);
  if (!isLeadSession(sid)) return;
  setConversationRunActivity(conversationId, null);
  softYield.clearConversation(conversationId);
}

function unload(): void {
 if (historyFlushTimer) {
  clearTimeout(historyFlushTimer);
  historyFlushTimer = undefined;
 }
 rememberRequestWindow(conversationId);
 disposed = true;
 cancelHandbackCapture();
 cancelDrainingTakeover();
 panelHistory.clear();
 goneRetries.clear();
 pendingRetries = new WeakMap();
 executionEpochs.clear();
 abortedRuns.clear();
 statusBySession.clear();
 activityBySession.clear();
 gazeTabs.clear();
 gazeQueue.clear();
}

function dispose(): void {
 rememberRequestWindow(conversationId);
 disposed = true;
 clearHistory();
}

let lastConn: { state: ConnState; detail?: string } = { state: "connecting" };
let lastHelloOk: { version: number; model?: string; models?: ModelOption[] } | null = null;
let lastStatus: AgentRunState = "idle";
const statusBySession = new Map<string, AgentRunState>();
const executionEpochs=new Map<string,number>();
let epochRunId:string|null|undefined;
const abortedRuns=new Set<string>();
let abortDrain:Promise<void>=Promise.resolve();
let remoteControl:{request:Extract<ServerMessage,{type:'task_control'}>;timer:ReturnType<typeof setTimeout>;abortAck?:(ok:boolean)=>void;settled:Promise<void>;settle:()=>void}|null=null;
const activityBySession = new Map<string, TeamMemberActivity>();
const gate = new ControlGate();
let team = new TeamControl();
const CONTROL_STORE = `controlGate:${conversationId}`;
const CONTROL_TIMEOUT_MS = 10_000;
// WHY: After acknowledgement the session has 30 seconds to start again. Allow delivery time within the 45-second control request.
const HANDBACK_PROGRESS_MS = 35_000;
let expiredHandback: {groupId:string; generation:number} | undefined;
const STEP_STILL_RUNNING = "助手手上的一步超过 10 秒还没结束，这一页可能还会被它改动。";
let controlRequestSeq = 0;
let handbackCaptureSeq = 0;

type PendingControl =
  | {
      action: "takeover";
      requestId: string;
      generation: number;
      pageTabId?: number;
      undo?: () => void;
      fallbackStatus: AgentRunState;
      timeout: PendingControlTimeout;
    }
  | {
      action: "handback";
      acknowledged?: boolean;
      captured: Map<string, { tabId:number; url:string; documentId:string|null }>;
      requestId: string;
      tabId: number;
      timeout: PendingControlTimeout;
    };

type TakeoverWait = { settled: Promise<void>; finish(): void; undo?: () => void };
type ControlExchange =
  | { phase: "idle" }
  | { phase: "reading_handback"; token: number }
  | { phase: "draining"; wait: TakeoverWait }
  | { phase: "takeover"; wait: TakeoverWait; request: Extract<PendingControl, { action: "takeover" }> }
  | { phase: "handback"; request: Extract<PendingControl, { action: "handback" }> };

const exchange = {
  state: { phase: "idle" } as ControlExchange,
  get captureToken(): number | null { return this.state.phase === "reading_handback" ? this.state.token : null; },
  get pending(): PendingControl | null { return "request" in this.state ? this.state.request : null; },
  get wait(): TakeoverWait | null { return "wait" in this.state ? this.state.wait : null; },
};

function ownsTakeover(wait: TakeoverWait): boolean { return exchange.wait === wait; }

function cancelDrainingTakeover(): void {
  if (exchange.state.phase !== "draining") return;
  const { wait } = exchange.state;
  exchange.state = { phase: "idle" };
  wait.undo?.();
  wait.finish();
}

function beginTakeoverWait(): TakeoverWait {
  let finish!: () => void;
  const settled = new Promise<void>(resolve => { finish = resolve; });
  const wait = { settled, finish };
  exchange.state = { phase: "draining", wait };
  return wait;
}

function cancelTakeover(pending: Extract<PendingControl, {action:"takeover"}>) {
 leaveAuthorizedUserPhaseEverywhere(`takeover:${conversationId}`);
 if (pending.pageTabId != null) {
  pending.undo?.();
 } else gate.cancelTakeover(pending.generation);
 emitHandoffPhase("agent");
}

function nextControlRequestId(action: "takeover" | "handback"): string {
  controlRequestSeq += 1;

  return `${action}-${Date.now()}-${controlRequestSeq}`;
}

function cancelHandbackCapture(): void {
  handbackCaptureSeq += 1;
  if (exchange.state.phase === "reading_handback") exchange.state = { phase: "idle" };
}

let controlPersisted = false;
let controlHydrated = false;

function persistControl(): void {
  const snap = {...snapshotControl(gate, lastStatus, team.view()), runId: epochRunId ?? null};
  controlPersisted = true;
  void chrome.storage.session.set({ [CONTROL_STORE]: snap }).catch(() => {
  });
}

let handoffAsk: string | null = null;

function teamBannerView() {
  const view = team.view();
  const ask = handoffAsk ? { ask: handoffAsk } : {};

  if (!view) return { status: "现在归你", action: "继续", actionEnabled: true, ...ask };
  const owner = teamOwnerBanner(view);

  return {
    ...owner,
    ...ask,
    members: view.members.map((m) => ({
      id: m.sessionId,
      initial: m.role === "lead" ? "L" : displayNameFor(m.sessionId).slice(0, 1).toUpperCase(),
      color: m.role === "lead" ? LEAD_COLOR : displayColor(m.sessionId),
    })),
  };
}

function clearTeam(): void {
  team.clear();
  persistControl();
  broadcastVisibleServer({ type: "team_status", team: null });
}

function emitTeam(): void {
  const view = team.view();

  if (!view || view.members.length === 0 && view.phase !== "aborted") return;
  const status: Extract<ServerMessage, { type: "team_status" }> = { type: "team_status", team: view };

  if (epochRunId) status.runId = epochRunId;
  broadcastVisibleServer(status);
}

function memberActivityForTakeover(phase: TeamMemberPhase, activity?: TeamMemberActivity): TeamMemberActivity {
  if (activity) return activity;

  if (phase === "waiting_message") return "waiting_message";

  if (phase === "waiting_tool") return "waiting_tool";

  return "running";
}

function freezeMemberForTakeover(member: TeamMemberView): TeamFrozenMember {
  return {
    sessionId: member.sessionId,
    role: member.role,
    activity: memberActivityForTakeover(member.phase, member.activity),
    tabId: member.tabId,
    title: member.title,
    url: member.url,
  };
}

async function localActiveMembers() {
  const statuses = [...statusBySession.entries()] as [string, AgentRunState][];

  if (!statusBySession.has(LEAD_SESSION_ID) && lastStatus !== "idle") {
    statuses.push([LEAD_SESSION_ID, lastStatus]);
  }

  const inflightSessionIds = gate.inflightSessionIds();
  const workingTabs = await getWorkingTabMap();

  const activeIds = new Set([
    ...statuses.flatMap(([id, state]) => state === "running" || state === "user" ? [id] : []),
    ...inflightSessionIds,
  ]);

  const tabIds = [...activeIds].flatMap((sessionId) => {
    const tabId = workingTabs[sessionId];

    return typeof tabId === "number" ? [tabId] : [];
  });

  const tabs = (
    await Promise.all(
      [...new Set(tabIds)].map(async (tabId) => {
        try {
          const tab = await chrome.tabs.get(tabId);

          return { id: tabId, title: tab.title ?? "", url: tab.url ?? "" };
        } catch {
          return null;
        }
      }),
    )
  ).filter((tab): tab is { id: number; title: string; url: string } => tab !== null);

  return mergeActiveMembersForTakeover({
    statuses,
    activities: activityBySession,
    inflightSessionIds,
    workingTabs,
    tabs,
  });
}

async function memberTabIds(): Promise<number[]> {
  const map = await getWorkingTabMap();
  const sessions = team.view()?.members.map((m) => m.sessionId) ?? [LEAD_SESSION_ID];
  const ids: number[] = [];

  for (const sid of sessions) {
    const id = map[sid];

    if (typeof id === "number") ids.push(id);
  }

  return ids;
}

async function hydrateControl(): Promise<void> {
  try {
    const got = await chrome.storage.session.get(CONTROL_STORE);
    const saved = got[CONTROL_STORE] as {runId?: string | null} | undefined;
    if (saved !== undefined) controlPersisted = true;
    epochRunId = saved?.runId ?? null;
    const applied = applyControlSnapshot(gate, got[CONTROL_STORE], team);
    lastStatus = applied.lastStatus;
    const recovering = team.view();
    if (recovering?.phase === "draining") {
      const wait = beginTakeoverWait();
      const requestId = nextControlRequestId("takeover");
      const first = recovering.members[0]?.tabId;
      const pageTabId = first != null && recovering.members.every(m => m.tabId === first && gate.isSessionBlocked(m.sessionId)) ? first : undefined;
      const generation = pageTabId == null ? (await gate.beginTakeover(CONTROL_TIMEOUT_MS)).generation : gate.gen;
      exchange.state = {phase:"takeover",wait,request:{
        action:"takeover", requestId, generation, pageTabId, fallbackStatus:lastStatus,
        undo:() => { for (const m of recovering.members) {
          gate.releaseSession(m.sessionId);
          setSessionClaimBlocked(m.sessionId,false);
        } },
        timeout:new PendingControlTimeout(CONTROL_TIMEOUT_MS, () => failPendingControl(requestId,"助手没有确认恢复接管，请重新接管。")),
      }};
    }

    if (applied.restoredUser || teamHeld()) {
      lastStatus = "user";
      statusBySession.set(LEAD_SESSION_ID, "user");

      for (const m of team.view()?.members ?? []) statusBySession.set(m.sessionId, m.phase === "restored" ? "running" : "user");

      void showUserControlGuarded();
    } else if (conversationId === "default") {
      try {
        const { tab } = await getActiveTab();
        await hideUserControlBanners(tab?.id);
      } catch {
      }
    }
  } catch {
  } finally {
    controlHydrated = true;
  }
}

const controlReady = hydrateControl();

function handleConnState(state: ConnState, detail?: string): void {
  lastConn = { state, detail };

  if(state!=='connected'&&remoteControl)finishRemoteControl(false,'连接中断，页面控制结果尚无法确认。',true);

  if (state !== "connected" && teamHeld() && !gate.isUser() && !exchange.pending) {
    persistControl();

    return;
  }

  if (state !== "connected") {
    cancelHandbackCapture();
    const pendingAction = exchange.pending?.action ?? null;

    const lostPending = onUplinkLostDuringControl({
      owner: gate.control,
      draining: gate.isDraining,
      pendingAction,
    });

    if (exchange.pending?.action === "takeover") {
      exchange.pending.timeout.pause();
    } else if (exchange.pending?.action === "handback") {
      emitNotice("连接中断，交还没有完成，页面仍归你。", "error");
    }

    lastHelloOk = null;
    lastModelInfo = null;

    if (lostPending.abortGate) {
      statusBySession.clear();
      activityBySession.clear();
      lastStatus = lostPending.lastStatus;
      gate.abort();
      if (controlPersisted) persistControl();
      void memberTabIds().then(ids => hideControlBannersForOwner(conversationId, ids));
    } else {
      lastStatus = lostPending.lastStatus;

      if (gate.isUser() || gate.isDraining) statusBySession.set(LEAD_SESSION_ID, lastStatus);
      if (controlPersisted || gate.isUser() || gate.isDraining || lastStatus !== "idle" || team.view() !== null) persistControl();
    }
  } else if (teamHeld() || gate.isUser() || gate.isDraining || exchange.pending?.action === "takeover") {
    const view = team.view();
    const requestId = exchange.pending?.action === "takeover" ? exchange.pending.requestId : nextControlRequestId("takeover");

    if (exchange.pending?.action === "takeover") exchange.pending.timeout.arm();
    const takeover: Extract<ClientMessage, { type: "takeover" }> = { type: "takeover", requestId };

    if (view) {
      takeover.groupId = view.groupId;
      takeover.generation = view.generation;
      takeover.members = view.members.map(freezeMemberForTakeover);
    }

    uplink.sendClientMessage(takeover);
    emitLocalStatus(gate.isUser() ? "user" : lastStatus);
    void showUserControlGuarded();
  }
}

let lastModelInfo: Extract<ServerMessage, { type: "model_info" }> | null = latestModelInfo.get(conversationId) ?? null;

function noteHelloOk(msg: Extract<ServerMessage, { type: "hello_ok" }>): void {
  const isKnownHistory = summaryById.has(conversationId) || knownStoredHistoryIds.has(conversationId);
  const resolvedModel = conversationId === "default"
    ? msg.model
    : lastModelInfo?.model ?? (!isKnownHistory ? msg.model : summaryById.get(conversationId)?.model);
  lastHelloOk = { version: msg.version, model: resolvedModel, models: msg.models };

  if (msg.models && conversationId === "default" && !lastModelInfo) {
    lastModelInfo = { type: "model_info", model: msg.model, models: msg.models };
  }
}

function broadcast(msg: BgToPanel): void {
  if (disposed) return;
  msg = { ...msg, conversationId } as BgToPanel;

  if (msg.kind === "server") msg = { ...msg, msg: { ...msg.msg, conversationId } };
  const global = msg.kind === "server" && isGlobalServerMessage(msg.msg);

  for (const panel of connectedPanels) {
    if (!global && panelConversation(panel) !== conversationId) continue;

    try {
      panel.postMessage(msg);
    } catch {
    }
  }
}

let pendingHistoryBroadcast: Promise<void> | null = null;

function enqueueHistoryBroadcast(waitFor: Promise<unknown> | null, emit: () => void): void {
  if (!waitFor && !pendingHistoryBroadcast) {
    emit();
    return;
  }
  const previous = pendingHistoryBroadcast ?? Promise.resolve();
  const next = previous
    .then(() => waitFor)
    .then(() => { if (!disposed) emit(); }, () => { if (!disposed) emit(); })
    .finally(() => { if (pendingHistoryBroadcast === next) pendingHistoryBroadcast = null; });
  pendingHistoryBroadcast = next;
}

function recordAndBroadcastHistory(item: Parameters<PanelHistory["record"]>[0], retryOf?: string): ReturnType<PanelHistory["record"]> {
  // WHY: 必须在用户图片 Blob 真正落盘 IDB 后再广播已剥离 dataBase64 的引用，否则其他侧栏立刻查 IDB 会读空且不会重试。
  const blobWrites: Promise<void>[] = [];
  const generatedThumbs = new Map<string, string>();
  if (item.kind === "user" && item.attachments?.length) {
    for (const att of item.attachments) {
      if (att.type === "image" && att.blobId && att.dataBase64) {
        const blobId = att.blobId;
        blobWrites.push(
          writeUserAttachmentBlob(conversationId, { id: blobId, mimeType: att.mimeType, dataBase64: att.dataBase64, thumbnail: att.thumbnail })
            .then((saved) => { if (saved.thumbnail) generatedThumbs.set(blobId, saved.thumbnail); }, () => {}),
        );
      }
    }
  }
  const entry = panelHistory.record(item, retryOf);
  if (disposed) return entry;

  if (item.kind === "user" || (item.kind === "server" && item.msg.type === "status" && item.msg.state === "idle")) flushHistory();
  else {
    const wait = answerPiece(item) ? ANSWER_FLUSH_MS : 100, due = Date.now() + wait;

    if (!historyFlushTimer || due < historyFlushDue) {
      clearTimeout(historyFlushTimer);
      historyFlushTimer = setTimeout(flushHistory, wait);
      historyFlushDue = due;
    }
  }
  enqueueHistoryBroadcast(
    blobWrites.length > 0 ? Promise.all(blobWrites) : null,
    () => {
      if (generatedThumbs.size > 0 && entry.item.kind === "user" && entry.item.attachments?.length) {
        for (const att of entry.item.attachments) {
          if (att.type === "image" && att.blobId && !att.thumbnail) {
            const thumb = generatedThumbs.get(att.blobId);
            if (thumb) att.thumbnail = thumb;
          }
        }
      }
      broadcast({ kind: "history", entries: [entry] });
    },
  );

  return entry;
}

function broadcastVisibleServer(msg: PanelHistoryServerMessage): void {
  msg = { ...msg, conversationId };

  if (panelHistory.isSuppressed({ kind: "server", msg })) return;
  recordAndBroadcastHistory({ kind: "server", msg });
}

function emitNotice(message: string, kind: "notice" | "error" = "notice"): void {
  broadcastVisibleServer({ type: "agent_event", event: { kind, message } });
}

function teamHeld(): boolean {
  const phase = team.view()?.phase;

  return (
    gate.isUser() ||
    phase === "draining" ||
    phase === "user" ||
    phase === "restoring" ||
    phase === "partial"
  );
}

// WHY: stopping on the page takes over that page only, so the whole-conversation gate still says agent.
function pageIsYours(): boolean {
  const phase = team.view()?.phase;

  return gate.isUser() || phase === "user" || phase === "partial";
}

async function showUserControlGuarded(tabId?: number): Promise<void> {
  if (!teamHeld()) return;
  const generation = gate.gen;
  const ids = await memberTabIds();

  if (tabId != null) ids.push(tabId);
  await showTeamControlBanners(ids, teamBannerView(), conversationId);

  if (!teamHeld() || gate.gen !== generation) {
    await hideControlBannersForOwner(conversationId, tabId != null ? [tabId] : []);
  }
}

// WHY: a page reloading in the background must not claim the page the user is looking at, which may belong to another conversation.
async function restoreControlBannerOn(tabId: number): Promise<void> {
  if (!teamHeld()) return;
  const generation = gate.gen;
  await repaintTeamControlBanner(tabId, teamBannerView(), conversationId);
  if (!teamHeld() || gate.gen !== generation) await hideControlBannersForOwner(conversationId, [tabId]);
}

function clearPendingControl(requestId: string): PendingControl | null {
  if (!exchange.pending || exchange.pending.requestId !== requestId) return null;
  const pending = exchange.pending;
  exchange.wait?.finish();
  exchange.state = { phase: "idle" };
  pending.timeout.pause();

  return pending;
}

function undoPendingControl(pending: PendingControl, status: AgentRunState): void {
  if (pending.action === "takeover") {
    cancelTakeover(pending);
    clearTeam();
    emitLocalStatus(status);
    void hideControlBannersForOwner(conversationId, pending.pageTabId != null ? [pending.pageTabId] : []);
  } else {
    emitLocalStatus("user");
    emitHandoffPhase("user");
    void showUserControlGuarded(pending.tabId);
  }
}

function failPendingControl(requestId: string, reason: string): void {
  const pending = clearPendingControl(requestId);

  if (!pending) return;

  if (pending.action === "handback") {
    const view = team.view();
    if (view) expiredHandback = {groupId:view.groupId, generation:view.generation};
    if (pending.acknowledged && view) {
      const members = view.members.map(member => member.phase === "restoring" ? {...member, phase:"user" as const} : member);
      team.hydrate({...view, members, phase:members.every(m => m.phase === "user") ? "user" : "partial"});
      emitTeam();
      reason = "未能及时确认原任务已恢复，尚未交还的页面仍归你。";
    }
    if (remoteControl?.request.requestId === requestId) finishRemoteControl(false, reason, true);
  }
  undoPendingControl(pending, pending.action === "takeover" ? pending.fallbackStatus : "user");

  emitNotice(reason, "error");
}

type PendingHandback = Extract<PendingControl, {action:"handback"}>;

function restoreCapturedMembers(pending: PendingHandback, members: TeamMemberView[]): void {
  for (const member of members) {
    if (member.phase !== "restored") continue;
    const page = pending.captured.get(member.sessionId);
    if (!page || (member.tabId != null && member.tabId !== page.tabId)) continue;
    pending.captured.delete(member.sessionId);
    void returnCursorsForSessions([key(member.sessionId)]);
    leaveAuthorizedUserPhase(page.tabId, `takeover:${conversationId}`);
    handleTabHandback(conversationId, page.tabId, page.url, page.documentId);
    refreshObservedDocument(page.tabId, key(member.sessionId), page.documentId, page.url);
    void glowPage(key(member.sessionId), page.tabId);
  }
}

function staleHandbackProgress(incoming: NonNullable<ReturnType<TeamControl["view"]>>): boolean {
  if (!["restored","restoring","partial"].includes(incoming.phase)) return false;
  if (expiredHandback?.groupId === incoming.groupId && expiredHandback.generation === incoming.generation) return true;
  const expected = team.view();
  if (!expected || expected.phase === "aborted") return true;
  const pending = exchange.pending;
  if (pending?.action !== "handback") return false;
  if (!pending.acknowledged || incoming.members.length !== expected.members.length) return true;
  return incoming.members.some(member => {
    const before = expected.members.find(item => item.sessionId === member.sessionId);
    return !before || (before.tabId != null && member.tabId !== before.tabId)
      || (before.capturedAt != null && member.capturedAt !== before.capturedAt);
  });
}

function finishAcknowledgedHandback(members: TeamMemberView[], allRestored: boolean): void {
  const pending = exchange.pending;
  if (pending?.action !== "handback" || !pending.acknowledged) return;
  restoreCapturedMembers(pending, members);
  if (members.some(member => member.phase === "restoring")) return;
  clearPendingControl(pending.requestId);
  emitHandoffPhase(allRestored ? "agent" : "user");
}

function handleControlResult(msg: Extract<ServerMessage, { type: "control_result" }>): void {
  if (!exchange.pending || exchange.pending.requestId !== msg.requestId || exchange.pending.action !== msg.action) return;
  const pending = exchange.pending;
  if (!msg.ok || pending.action === "takeover") clearPendingControl(msg.requestId);

  if (!msg.ok) {
    undoPendingControl(pending, msg.state === "running" ? "running" : "idle");

    emitNotice(msg.reason ?? `${msg.action === "takeover" ? "接管" : "交还"}没有被助手接受。`, "error");

    return;
  }

  if (pending.action === "takeover") {
    if (msg.team) {
      const acc = acceptIncomingTeam({
        incoming: msg.team,
        local: team.view(),
        pendingRequestId: pending.requestId,
        resultRequestId: msg.requestId,
      });

      if (!acc.accept) {
        emitNotice("接管确认已过期，已忽略。", "error");

        return;
      }
    }

    const memberIds = (msg.team?.members ?? team.view()?.members ?? []).map((m) => m.sessionId);

    if (msg.state !== "user" || (pending.pageTabId == null && !gate.commitTakeover(pending.generation, memberIds))) {
      cancelTakeover(pending);
      clearTeam();
      emitLocalStatus(pending.fallbackStatus);
      void hideControlBannersForOwner(conversationId, pending.pageTabId != null ? [pending.pageTabId] : []);
      emitNotice("接管没有完成。页面控制没有改变。", "error");

      return;
    }

    if (msg.team) team.hydrate(msg.team);
    else {
      for (const m of team.view()?.members ?? []) team.markDrained(m.sessionId);
      team.commitUser(team.view()?.generation ?? pending.generation);
    }

    for (const m of team.view()?.members ?? []) statusBySession.set(m.sessionId, "user");
    emitLocalStatus("user");
    emitTeam();
    emitHandoffPhase("user");
    void showUserControlGuarded();

    return;
  }

  if (msg.team) {
    const acc = acceptIncomingTeam({
      incoming: msg.team,
      local: team.view(),
      pendingRequestId: pending.requestId,
      resultRequestId: msg.requestId,
    });

    if (!acc.accept) {
      clearPendingControl(msg.requestId);
      emitNotice("交还确认已过期，已忽略。", "error");
      emitHandoffPhase("user");
      emitLocalStatus("user");
      void showUserControlGuarded(pending.tabId);

      return;
    }

    expiredHandback = undefined;
    team.hydrate(msg.team);
  }

  const view = team.view();
  // WHY: The first handback reply can acknowledge only the start of the restore. Keep the captured pages until the matching member updates arrive.
  if (view?.members.some(member => member.phase === "restoring")) {
    if (!pending.acknowledged) {
      pending.acknowledged = true;
      pending.timeout.arm(HANDBACK_PROGRESS_MS);
    }
    return;
  }
  clearPendingControl(pending.requestId);
  const anyRestored = view?.members.some((m) => m.phase === "restored") ?? msg.state === "running";
  const allRestored = view?.phase === "restored";

  if (anyRestored && view) {
    const applied = applyMemberGates(gate, view);
    restoreCapturedMembers(pending, view.members);

    for (const m of view.members) {
      statusBySession.set(m.sessionId, m.phase === "restored" ? "running" : "user");

      if (m.phase === "restored" && m.tabId != null) setSessionClaimBlocked(m.sessionId, false);
    }

    if (applied.globalHandback || allRestored) {
      emitHandoffPhase("agent");
      void hideControlBannersForOwner(conversationId, pending.tabId != null ? [pending.tabId] : []);
      emitLocalStatus("running");
    } else {
      emitHandoffPhase("user");
      emitLocalStatus("user");
      void showUserControlGuarded();
    }

    emitTeam();

    return;
  }

  emitHandoffPhase("user");
  emitLocalStatus("user");
  void showUserControlGuarded(pending.tabId);
  emitTeam();
}

function reconcileControlRun(): void {
  const current = summaryById.get(conversationId);
  const nextRun = current?.runId;

  if (!nextRun || nextRun === epochRunId) return;
  const stale = !!epochRunId || team.view()?.phase === "aborted";
  executionEpochs.clear();
  epochRunId = nextRun;

  if (stale) {
    cancelHandbackCapture();
    cancelDrainingTakeover();
    if (exchange.pending) {
      const pending = clearPendingControl(exchange.pending.requestId);
      if (pending?.action === "takeover" && !gate.isUser()) cancelTakeover(pending);
    }

    team = new TeamControl();
    statusBySession.clear();
    activityBySession.clear();
    lastStatus = gate.isUser() ? "user" : current!.state;

    if (remoteControl) { clearTimeout(remoteControl.timer); remoteControl.settle(); remoteControl = null; }

    if (!gate.isUser()) void hideControlBannersForOwner(conversationId);
    persistControl();
  }
}

const callbacks: UplinkHandlers = {
  onServerMessage(msg) {
    reconcileControlRun();

    if (msg.type === "task_view") { lastTaskViews.set(msg.view.conversationId, msg.view); rememberTaskTab(msg.view); }
    const knownRun = summaryById.get(conversationId)?.runId;

    if (knownRun && msg.runId && knownRun !== msg.runId && ["team_status","control_result","status","agent_event"].includes(msg.type)) return;

    if(!msg.runId||msg.runId===knownRun)for(const [id,epoch] of Object.entries(msg.epochs??{}))executionEpochs.set(id,Math.max(epoch,executionEpochs.get(id)??0));

    if(msg.type==='task_control'){void runRemoteControl(msg);

return;}

    if(msg.type==='task_control_ack'){if(remoteControl?.request.requestId===msg.requestId)remoteControl.abortAck?.(msg.ok);

return;}

    if (msg.type === "hello_ok") {
      lastHelloOk = { version: msg.version, model: conversationId === "default" ? msg.model : lastModelInfo?.model, models: msg.models };

      if (msg.models && conversationId === "default" && !lastModelInfo) lastModelInfo = { type: "model_info", model: msg.model, models: msg.models };
    } else if (msg.type === "model_info") {
      lastModelInfo = msg;
    } else if (msg.type === "team_status") {
      const incoming = msg.team;

      if (!incoming || staleHandbackProgress(incoming)) return;
      const acc = acceptIncomingTeam({
        incoming,
        local: team.view(),
        pendingRequestId: exchange.pending?.requestId ?? null,
        resultRequestId: null,
      });

      if (!acc.accept) return;
      team.hydrate(incoming);

      if (acc.restoreUser && (gate.isDraining || exchange.pending?.action === "takeover") && !gate.isUser()) {
        const ids = incoming.members.map((m) => m.sessionId);
        const gen = exchange.pending?.action === "takeover" ? exchange.pending.generation : gate.gen;

        if (gate.commitTakeover(gen, ids) || gate.isUser()) {
          if (exchange.pending?.action === "takeover") clearPendingControl(exchange.pending.requestId);

          for (const m of incoming.members) statusBySession.set(m.sessionId, "user");
          emitLocalStatus("user");
          void showUserControlGuarded();
        }
      }

      if (incoming.phase === "restoring" || incoming.phase === "partial" || incoming.phase === "restored") {
        const progress = reconcileTeamProgress(gate, incoming);
        finishAcknowledgedHandback(incoming.members, progress.hideBanners);

        for (const [sessionId, memberState] of progress.statuses) statusBySession.set(sessionId, memberState);

        for (const member of incoming.members) if (member.phase === "restored" && member.tabId != null) setSessionClaimBlocked(member.sessionId, false);

        lastStatus = aggregateRunState(statusBySession.values());
        persistControl();

        if (progress.hideBanners) void memberTabIds().then((ids) => hideControlBannersForOwner(conversationId, ids));
        else void showUserControlGuarded();
        emitTeam();
      }

      if(remoteControl?.request.action==='resume'){
        const current=team.view();

        if(current?.phase==='restored')finishRemoteControl(true);
        else if(current?.phase==='partial'&&!current.members.some(m=>m.phase==='restoring'))finishRemoteControl(false,'有的页面没有交还成功。看一下还在暂停的页面。',false,current.members.some(m=>m.phase==='restored'));
      }
    } else if (msg.type === "control_result") {
      handleControlResult(msg);

      if(remoteControl?.request.requestId===msg.requestId){
        const view=team.view();

        if(remoteControl.request.action==='resume'&&msg.ok&&view?.members.some(m=>m.phase==='restoring'))return;
        const pauseApplied=remoteControl.request.scope==='page'?view?.phase==='user'&&view.members.every(m=>gate.isSessionBlocked(m.sessionId)):gate.isUser()&&view?.phase==='user';
        const ok=msg.ok&&(remoteControl.request.action==='pause'?pauseApplied:view?.phase==='restored'&&!gate.isUser());
        finishRemoteControl(ok,msg.reason??(ok?undefined:'页面控制尚未完整生效。'),false,!ok&&!!view?.members.some(m=>m.phase==='restored'));
      }

      return;
    } else if (msg.type === "status") {
      if (exchange.pending && (msg.sessionId == null || msg.sessionId === LEAD_SESSION_ID)) {
        return;
      }

      if (gate.isSessionBlocked(msg.sessionId ?? LEAD_SESSION_ID) && msg.state !== "user") {
        if (team.member(msg.sessionId ?? LEAD_SESSION_ID)?.phase !== "restored") return;
      }

      const sid = msg.sessionId ?? LEAD_SESSION_ID;
      statusBySession.set(sid, msg.state);

      if (msg.state === "running") activityBySession.set(sid, "running");
      else if (msg.state === "idle") activityBySession.delete(sid);
      lastStatus = aggregateRunState(statusBySession.values());
      persistControl();
      noteRunSettle(conversationId, msg.state === "running" ? { busy: true, checking: false } : { busy: lastStatus !== "idle" });

      if (msg.state === "idle") {
        finishSessionActivity(sid);
      }

      if (msg.state === "running") {
        resumeCursorStatus(key(sid));
        void retireExecutionFeedback();
        void setCursorStatus(sid, "waiting");
      } else if (msg.state === "user") {
        void suppressCursorStatus(key(sid));
      } else if (msg.state === "idle") {
        void clearAmbientCursorStatus(key(sid));
        void dimPage(key(sid));
      }
    } else if (msg.type === "agent_event") {
      const sid = msg.sessionId ?? LEAD_SESSION_ID;

      if (msg.event.kind === "goal_check") noteGoalCheck(conversationId, msg.event.status, msg.event.pageRead === true);

      if (msg.event.kind === "tool_start") {
        activityBySession.set(sid, msg.event.name === "await_message" ? "waiting_message" : "waiting_tool");
      } else if (msg.event.kind === "tool_end") {
        activityBySession.set(sid, "running");

        if (ACTION_TARGET_TOOLS.has(msg.event.name)) {
          msg.event = attachActionTarget(msg.event, msg.sessionId);
        }
      }

      if (msg.event.kind === "execution_feedback") {
        const feedback = msg.event.feedback;
        void showExecutionFeedback(feedback).then(shown => {
          if (!shown) emitNotice(`${feedback.text}（页面提示无法显示，已保留在侧栏）`);
        });
      }

      void applyCursorStatusEvent(sid, msg.event);

    }

    if (handleToolServerMessage(msg)) return;

    if (msg.type === "status" || msg.type === "agent_event" || msg.type === "team_status") {
      broadcastVisibleServer(msg);
    } else {
      broadcast({ kind: "server", msg });
    }
  },
  onConnState(state, detail) {
    void controlReady.then(() => handleConnState(state, detail));
  },
};

let userTurn = 0;

const inFlightToolIds = new Set<string>();

const cancelledToolCalls = new Set<string>();

function attachActionTarget<T extends { toolCallId?: string }>(event: T, sessionId?: string): T & { pageTarget?: ReturnType<typeof takeActionTarget> extends infer R ? Exclude<R, null> : never } {
  const callKey = event.toolCallId ? `${key(normalizeSessionId(sessionId))}\0${event.toolCallId}` : undefined;
  const plate = takeActionTarget(callKey);
  return plate ? { ...event, pageTarget: plate } : event;
}

function handleToolServerMessage(msg: ServerMessage): boolean {
  if (msg.type === "tool_cancel") {
    if (inFlightToolIds.has(msg.id)) cancelledToolCalls.add(msg.id);

    return true;
  }

  if (msg.type !== "tool_call") return false;
  noteFillUndoRun(conversationId, msg.runId);
  inFlightToolIds.add(msg.id);
  void executeToolCall(msg.id, msg.name, msg.params, msg.sessionId, msg.programId, msg.runId, msg.epochs?.[normalizeSessionId(msg.sessionId)], msg.programDeadline, msg.sdkId, msg.voiceFill).finally(() => {
    inFlightToolIds.delete(msg.id);
    cancelledToolCalls.delete(msg.id);
  });

  return true;
}

const uplink = {
 sendClientMessage: (msg: ClientMessage) => {
   if (msg.type === "abort" || (msg.type === "task_action" && (msg.request.action === "abort" || msg.request.action === "pause"))) {
     softYield.clearConversation(conversationId);
   }

   if (msg.type === "user_message" || msg.type === "steer" || (msg.type === "task_action" && (msg.request.action === "start" || msg.request.action === "steer"))) {
     userTurn += 1;
     advanceConversationTurn(conversationId);
   }

   if (msg.type === "user_message" || (msg.type === "task_action" && msg.request.action === "start")) resetFillUndo(conversationId);

   return transport.sendClientMessage({ ...msg, conversationId });
 },
 retry: () => transport.retry(),
};

const ACTION_TARGET_TOOLS: ReadonlySet<string> = new Set(["click", "fill", "hover", "type_text"]);

const MIGRATED_GUARD_TOOLS: ReadonlySet<ToolName> = new Set([
  "click",
  "double_click",
  "hover",
  "fill",
  "select_option",
  "upload_file",
  "type_text",
  "press_key",
  "mark",
  "scroll",
]);

const TABLESS_TOOLS: ReadonlySet<string> = new Set(["open_tab", "list_tabs", "get_active_tab", "tab_ownership", "fetch", "observe_page", "field_history"]);

async function requestConfirmTab(key: string): Promise<number> {
  const tab = await resolveReadableTab(undefined, key).catch(() => null);

  return tab?.id ?? 0;
}

async function executeToolCall(
  id: string,
  name: ToolName,
  params: Record<string, unknown>,
  sessionId?: string,
  programId?: string,
  runId?:string|null,
  epoch?:number,
  programDeadline?:number,
  sdkId?:string,
  voiceFill?:true,
): Promise<void> {
  await controlReady;
  params = structuredClone(params);
  let pageEffectStarted = false;
  let pageState: ReturnType<typeof softYield.pageState> | undefined;
  const verifyDispatch = () => {
    checkIdentity();
    if (pageState && WRITE_TOOL_SET.has(name) && !pageState.canWrite()) {
      throw notExecuted(new Error(YIELD_USER_TOUCHED_REFUSAL));
    }
  };
  const checkDispatch = async () => { verifyDispatch(); await checkContinuationPage(); verifyDispatch(); };
  const readGuard: ReadGuard = Object.assign(checkDispatch, { kind: "read" as const, checkNow: verifyDispatch });
  const writeGuard: WriteGuard = Object.assign(async () => checkDispatch(), { kind: "write" as const, checkNow: verifyDispatch, noteEffect: () => { pageEffectStarted = true; } });
  const guardPair: GuardPair = { read: readGuard, write: writeGuard };
  const beforeDispatch = writeGuard;
  const pointerGuard = Object.assign(async () => readGuard(), { kind: "read" as const, checkNow: readGuard.checkNow, notePointerEffect: writeGuard.noteEffect });
  const isMigratedGuardTool = MIGRATED_GUARD_TOOLS.has(name);
  let result: Extract<ClientMessage, { type: "tool_result" }>;
  let executionFact: import("../../../shared/protocol.js").ToolExecutionFact = "not_executed";
  const sid = normalizeSessionId(sessionId);
  const actionCallId = `${key(sid)}\0${sdkId ?? id}`;
  if (runId && isLeadSession(sid)) {
    const bound = await workingTabForKey(key(sid)).catch(() => null);
    setConversationRunActivity(conversationId, runId, bound ?? (typeof params.tabId === "number" ? params.tabId : undefined));
  }
  let userWaitFrom = 0, userWaited = 0;
  // WHY: the program's own clock stops while the user decides; counting that time here cancelled the card after 60 s although it promises two minutes.
  const programExpired = () => !!programId && !userWaitFrom && programDeadlineExpired(programDeadline === undefined ? undefined : programDeadline + userWaited, Date.now());
  let operationGeneration: number | undefined;

  const checkIdentity=()=>{
    if(name==='page_translation'&&params.action==='settle')return;
    if(cancelledToolCalls.has(id))throw new Error('操作已取消，操作未执行。');
    if(programExpired())throw new Error('网页程序已超时，操作未执行。');
    const current = summaryById.get(conversationId)?.runId;

    if(runId&&(abortedRuns.has(runId)||current!==runId))throw new Error('原任务已停止或发生变化，操作未执行。');

    if(epoch!==undefined&&epoch<(executionEpochs.get(sid)??0))throw new Error('操作所属控制轮次已失效，操作未执行。');
    if(operationGeneration!==undefined&&(gate.gen!==operationGeneration||!gate.canLand(name,sid,params)))throw new Error('操作所属控制轮次已失效，操作未执行。');
  };
  const checkContinuationPage = async () => {
    const guard = params.continuationPage;
    if (guard === undefined) return;
    if (!guard || typeof guard !== 'object' || !('tabId' in guard) || !('url' in guard) || !('documentId' in guard)
      || typeof guard.tabId !== 'number' || !Number.isSafeInteger(guard.tabId) || guard.tabId !== params.tabId
      || typeof guard.url !== 'string' || typeof guard.documentId !== 'string' || !guard.documentId
      || !['snapshot','page_text','read_element','read_elements','mark','clear_marks'].includes(name)) throw new Error('持续委托的页面约束无效，操作未执行。');
    const tab = await chrome.tabs.get(guard.tabId);
    if (tab.url !== guard.url) throw new Error('委托页面已切换，操作未执行。');
    await assertSameDocument(guard.tabId, guard.documentId);
    checkIdentity();
  };

  const isConfirmedNotExecuted = (error: unknown): boolean =>
    Boolean(error && typeof error === "object" && "confirmedNotExecuted" in error && (error as { confirmedNotExecuted?: unknown }).confirmedNotExecuted === true);

  const rememberFact = (error: unknown): void => {
    if (error && typeof error === "object" && "executionFact" in error) {
      const reported = (error as { executionFact?: import("../../../shared/protocol.js").ToolExecutionFact }).executionFact;

      if (reported) executionFact = pageEffectStarted && reported === "not_executed" && !isConfirmedNotExecuted(error) ? "unknown" : reported;
    } else if (isMigratedGuardTool) {
      executionFact = pageEffectStarted ? "unknown" : "not_executed";
    }
  };

  const attachFact = (error: unknown): void => {
    if (!error || typeof error !== "object") return;
    const existing = (error as { executionFact?: string }).executionFact;

    if (pageEffectStarted && existing === "not_executed" && !isConfirmedNotExecuted(error)) { Object.assign(error,{executionFact:"unknown"});

 return; }

    if (existing === "not_executed" || existing === "unknown" || existing === "executed") return;

    try { (error as { executionFact?: string }).executionFact = isMigratedGuardTool ? (pageEffectStarted ? "unknown" : "not_executed") : executionFact; } catch {  }
  };

  try {
    checkIdentity();

    const handlers: Record<Exclude<ToolName, "observe_page">, Handler> = {
      ...unguardedHandlers,
      arm_event:(p,s)=>armEvent(p,s,beforeDispatch),
      screenshot:(p,s)=>screenshot(p,s,beforeDispatch),
      hover:(p,s)=>hover(p,s,guardPair,actionCallId),
      scroll:(p,s)=>scroll(p,s,guardPair),
      mark:(p,s)=>mark(p,s,guardPair),
      clear_marks:(p,s)=>clearMarks(s,p.tabId,beforeDispatch),
      page_skim:(p,s)=>pageSkimTool(p,s,beforeDispatch),
      page_transform:(p,s)=>pageTransformTool(p,s,beforeDispatch),
      switch_tab:(p,s)=>switchTab(p,s,beforeDispatch),
      navigate:(p,s)=>navigate(p,s,beforeDispatch,sendGuard.cancelled),
      open_tab:(p,s)=>openTab(p,s,beforeDispatch,sendGuard.cancelled,undefined, tabId => {
        if (!sendGuard.cancelled()) void glowPage(key(sid), tabId);
      }),
      close_tab:(p,s)=>closeTab(p,s,beforeDispatch),
      download_url:(p,s)=>downloadUrl(p,s,beforeDispatch),
      fill:(p,s)=>fill(p,s,guardPair,actionCallId,voiceFill ? sendGuard : undefined),
      select_option:(p,s)=>selectOption(p,s,guardPair),
      upload_file:(p,s)=>uploadFile(p,s,guardPair),
      type_text:(p,s)=>typeText(p,s,guardPair,actionCallId),
      double_click:(p,s)=>doubleClick(p,s,pointerGuard),
      accept_dialog:(p,s)=>acceptDialog(p,s,beforeDispatch),
      dismiss_dialog:(p,s)=>dismissDialog(p,s,beforeDispatch),
      page_translation:(p,s)=>runPageTranslationTool(p as Parameters<typeof pageTranslation>[0],s,beforeDispatch),
      fetch:(p,s)=>reportSendClick(sendGuard, fetchUrl(p,{
        beforeDispatch,
        confirmPost: async request => confirmRequest(await requestConfirmTab(s), request, sendGuard),
        isUnverifiedNetworkApproved: (origin, reads) => isNetworkOriginApproved(conversationId, origin) || !reads && isNetworkOriginRead(conversationId, origin),
        onUnverifiedRead: origin => markNetworkOriginRead(conversationId, origin),
        onUnverifiedNetworkApproved: origin => approveNetworkOrigin(conversationId, origin),
        onDirectPublicSuccess: host => markDirectPublicHost(conversationId, host),
        isDirectPublicHost: host => isDirectPublicHost(conversationId, host),
        confirmUnverifiedNetwork: async request => confirmUnverifiedNetwork(await requestConfirmTab(s), request, sendGuard, conversationId),
      })),
      click:(p,s)=>reportSendClick(sendGuard, click(p,s,pointerGuard,sendGuard,actionCallId)),
      guide_step:(p,s)=>guideStep(p,s,sendGuard),
      press_key:(p,s)=>reportSendClick(sendGuard, pressKeyGuarded(p,s,sendGuard,guardPair)),
      js:(p,s)=>evaluateJs(p,s),
    };

    const handler = name === "observe_page"
      ? (p: Record<string,unknown>) => voiceRelay.observe(conversationId,p.token,p.mode)
      : (handlers as Partial<Record<string, Handler>>)[name];

    if (!handler) throw new Error(`未知工具: ${String(name)}`);

    if (programId && gate.isSessionBlocked(sid)) throw new Error("页面现在归你，操作未执行");
    setSessionClaimBlocked(sid, gate.isSessionBlocked(sid));
    operationGeneration = gate.gen;

    const sendGuard: SendGuard = {
      inProgram: !!programId,
      task: runId ? `${runId}\u0000${userTurn}` : undefined,
      programExpired,
      cancelled: () => {
        if (cancelledToolCalls.has(id)) return true;

        try { checkIdentity(); } catch { return true; }

        return gate.gen !== operationGeneration || gate.isSessionBlocked(sid);
      },
      waiting: (on, guide, send) => {
        if (on) userWaitFrom ||= Date.now();
        else if (userWaitFrom) { userWaited += Date.now() - userWaitFrom; userWaitFrom = 0; }
        uplink.sendClientMessage({ type: "tool_waiting_user", id, waiting: on, ...(guide ? { guide } : {}), ...(send ? { send } : {}) }); },
    };

    const execute = async () => {
      checkIdentity();
      await checkContinuationPage();

      if(gate.gen!==operationGeneration)throw new Error('操作所属控制轮次已失效，操作未执行。');

      if (!TABLESS_TOOLS.has(name)) await assertTargetTabOpen(typeof params.tabId === "number" ? params.tabId : undefined, key(sid));
      await guardToolAccess(name, key(sid), typeof params.tabId === "number" ? params.tabId : undefined);
      checkIdentity();

      if (['snapshot', 'page_text', 'read_element', 'read_elements', 'screenshot', 'video_keyframes', 'js'].includes(name)) {
        const target = await resolveReadableTab(typeof params.tabId === 'number' ? params.tabId : undefined, key(sid));
        if (isRestrictedPage(target.url)) throw new RestrictedPageError(target.id ?? null, target.url ?? '');
      }

      if (!TABLESS_TOOLS.has(name) && !(name === "page_translation" && params.action === "settle")) {
        const yieldTabId = typeof params.tabId === "number" ? params.tabId : await workingTabForKey(key(sid)).catch(() => null);
        // WHY: A user-chosen destination needs a specific refusal. A fresh read can clear the generic pause, but cannot authorize overwriting this page.
        if (name === "navigate" && yieldTabId != null && typeof params.url === "string" && !softYield.pageState(conversationId, yieldTabId).canWrite()) {
          const tab = await chrome.tabs.get(yieldTabId);
          await assertNavigateAllowedByActivity(key(sid), yieldTabId, tab.active, params.url);
          checkIdentity();
        }
        await softYield.waitIfYielding(conversationId, yieldTabId, WRITE_TOOL_SET.has(name), sendGuard);
        if (yieldTabId != null) pageState = softYield.pageState(conversationId, yieldTabId);
        verifyDispatch();
        await checkContinuationPage();
      }

      if(gate.gen!==operationGeneration)throw new Error('操作所属控制轮次已失效，操作未执行。');

      return gate.run(id, name, async () => {
        await assertBrowserDecision(key(sid),name,params);
        verifyDispatch();

        if(gate.gen!==operationGeneration)throw new Error('操作所属控制轮次已失效，操作未执行。');
        executionFact = isMigratedGuardTool ? "not_executed" : "unknown";

        try {
          const r = name==='read_element'&&params.readback
            ? await readElement(params as unknown as import('../../../shared/protocol.js').ToolContract['read_element']['params'],key(sid),()=>{
              checkIdentity();

              if(gate.gen!==operationGeneration||gate.isSessionBlocked(sid))throw new Error('READBACK_CANCELLED');
            })
            : await handler(params, key(sid));

          executionFact = "executed";
          if (["snapshot", "page_text", "read_element", "read_elements", "screenshot", "video_keyframes"].includes(name) && !params.readback) pageState?.observed(name, r);

          return r;
        } catch (error) {
          attachFact(error);
          throw error;
        }
      }, sid, params);
    };

    const data = name === "tab_ownership" ? await execute() : await tabOwnership.run(key(sid), execute);

    if (isLeadSession(sid)) {
      const latestBound = await workingTabForKey(key(sid)).catch(() => null);
      if (latestBound != null) bindConversationWorkingTab(key(sid), latestBound);
    }

    result = { type: "tool_result", id, ok: true, data, executionFact: "executed" };
  } catch (e) {
    rememberFact(e);
    result = { type: "tool_result", id, ok: false, error: oneLine(e), executionFact };

    if (e instanceof RestrictedPageError) result.data = { restrictedPage: { tabId: e.tabId, url: e.url } };

    if (e && typeof e === "object" && "heldReason" in e) result.data = { heldReason: e.heldReason };
  }

  if (runId && isLeadSession(sid)) {
    const activity = drainConversationTabActivity(conversationId);
    if (activity) result.tabActivity = activity;
  }

  if (WRITE_TOOL_SET.has(name)) persistControl();
  uplink.sendClientMessage(result);
}

function emitLocalStatus(state: AgentRunState): void {
  statusBySession.set(LEAD_SESSION_ID, state);
  lastStatus = aggregateRunState(statusBySession.values());
  persistControl();
  broadcastVisibleServer({ type: "status", state });
}

async function drainPage(sessionIds: string[]): Promise<{ generation: number; superseded: boolean }> {
  const generation = gate.gen;

  if (!await gate.drainSessions(sessionIds, CONTROL_TIMEOUT_MS)) emitNotice(STEP_STILL_RUNNING);

  return { generation, superseded: gate.gen !== generation };
}

async function stopRunningLoad(sessionIds: string[], tabId: number | undefined): Promise<void> {
  const running = sessionIds.filter(id => gate.hasRunningStep([id]));
  if (!running.length) return;
  // WHY: Each member may have its own page. Only stop pages with work still in flight.
  const targets = tabId != null ? [tabId] : await Promise.all(running.map(id => getWorkingTabId(id)));
  await Promise.all([...new Set(targets)].map(async target => {
    if (target != null) await sendCommand(target, "Page.stopLoading").catch(() => {});
  }));
}

async function handleTakeover(requestedTabId?: number,remoteRequestId?:string,wholeTask=false,ask?:string,targets?:string[]): Promise<void> {
  await controlReady;

  const joined = !!exchange.wait;

  while (exchange.wait) await exchange.wait.settled;

  if (exchange.pending) {
    emitNotice(`正在${exchange.pending.action === "takeover" ? "接管" : "交还"}，请稍候。`);

    return;
  }

  // WHY: 一次点击同时走面板和服务端两条路；前一条失败时用户已被告知，这条再试一遍会让侧栏又卡一轮。
  if (joined && !gate.isUser() && team.view()?.phase !== "user") return;

  if (exchange.captureToken !== null) { emitNotice("正在读原任务的页面…"); return; }
  handoffAsk = ask ?? null;

  const held = team.view();
  const alreadyHeld = held?.phase === "user" && !wholeTask && requestedTabId != null
    && held.members.some(member => member.tabId === requestedTabId && gate.isSessionBlocked(member.sessionId));
  if (gate.isUser() || alreadyHeld) {
    void showUserControlGuarded();
    emitLocalStatus("user");
    emitTeam();

    return;
  }

  const wait = beginTakeoverWait();
  try {
    const targetTabId = wholeTask ? undefined : requestedTabId ?? await getWorkingTabId() ?? undefined;
    const allMembers = await localActiveMembers();
    if (!ownsTakeover(wait)) return;
    let members = allMembers;

    if (targetTabId != null) {
      const collaborators = (await findSessionsForTab(targetTabId)).filter(k => parseExecutionKey(k).conversationId === conversationId).map(k => parseExecutionKey(k).sessionId);

      if (!ownsTakeover(wait)) return;
      if (!collaborators.length) {
        emitNotice("TAB_OWNERSHIP_ERROR: 该页面不属于当前会话", "error");
        return;
      }

      const prior = collaborators.map(sid => {
        const wasBlocked = gate.isSessionBlocked(sid);
        const wasClaimBlocked = setSessionClaimBlocked(sid, true);
        gate.blockSession(sid);
        return { sid, wasBlocked, wasClaimBlocked };
      });
      const generation = gate.gen;
      wait.undo = () => {
        if (gate.gen !== generation) return;
        for (const { sid, wasBlocked, wasClaimBlocked } of prior) {
          if (!wasBlocked) gate.releaseSession(sid);
          setSessionClaimBlocked(sid, wasClaimBlocked);
        }
      };

      members = allMembers.filter(m => collaborators.includes(m.sessionId));

      for (const sid of collaborators) if (!members.some(m => m.sessionId === sid)) members.push({sessionId:sid,role:isLeadSession(sid)?"lead":"worker",activity:"running",tabId:targetTabId});
    }

    if (members.length === 0) {
      emitNotice("当前没有运行中的任务，不用接管。");

      return;
    }
    await stopThenRequestTakeover(wait, members, targetTabId, lastStatus, remoteRequestId, ask, targets);
  } finally {
    if (ownsTakeover(wait)) cancelDrainingTakeover();
  }
}

async function stopThenRequestTakeover(wait: TakeoverWait, members: ActiveMemberInput[], targetTabId: number | undefined, fallbackStatus: AgentRunState, remoteRequestId?: string, ask?: string, targets?: string[]): Promise<void> {
  softYield.clearConversation(conversationId);
  if (targetTabId != null) softYield.clearTab(targetTabId);
  void stopTrailReplay(key());
  team.snapshotAndFreeze(members);
  team.beginDrain();
  emitTeam();
  persistControl();

  if (ask && targetTabId != null) await bringForwardForUser(targetTabId, "hand_to_user");
  if (!ownsTakeover(wait)) return;
  const shown = showUserControlGuarded();

  if (ask && targetTabId != null && targets?.length) {
    const owner = members.find(m => m.role === "lead") ?? members[0];
    const tabId = targetTabId;

    if (owner) void shown.then(() => showHandoffMarks(tabId, targets, key(owner.sessionId))).catch(() => {});
  }
  const sessionIds = members.map(m => m.sessionId);
  const draining = targetTabId != null ? drainPage(sessionIds) : gate.beginTakeover(CONTROL_TIMEOUT_MS);
  if (targetTabId == null) {
    const generation = gate.gen;
    wait.undo = () => { gate.cancelTakeover(generation); };
  }
  await stopRunningLoad(sessionIds, targetTabId);
  if (targetTabId != null) enterAuthorizedUserPhase(targetTabId, `takeover:${conversationId}`);
  const result = await draining;
  if (!ownsTakeover(wait)) {
    if (targetTabId != null) leaveAuthorizedUserPhase(targetTabId, `takeover:${conversationId}`);
    return;
  }

  if ("stillBusy" in result && result.stillBusy) emitNotice(STEP_STILL_RUNNING);

  if (result.superseded) {
    leaveAuthorizedUserPhaseEverywhere(`takeover:${conversationId}`);
    clearTeam();

    return;
  }

  emitHandoffPhase("leaving");
  await hidePresence(members.map((m) => key(m.sessionId)), true);
  if (!ownsTakeover(wait)) return;

  for (const m of members) void suppressCursorStatus(key(m.sessionId));
  const requestId = remoteRequestId ?? nextControlRequestId("takeover");
  const frozen = team.view();
  const pending: Extract<PendingControl, { action: "takeover" }> = {
    action: "takeover",
    requestId,
    generation: result.generation,
    pageTabId: targetTabId,
    undo: wait.undo,
    fallbackStatus,
    timeout: new PendingControlTimeout(CONTROL_TIMEOUT_MS, () =>
      failPendingControl(requestId, "助手没有确认接管。页面还在助手手里。"),
    ),
  };
  exchange.state = { phase: "takeover", wait, request: pending };
  pending.timeout.arm();

  const takeover: Extract<ClientMessage, { type: "takeover" }> = { type: "takeover", requestId };

  if (remoteRequestId) takeover.taskRequestId = remoteRequestId;

  if (frozen) {
    takeover.groupId = frozen.groupId;
    takeover.generation = frozen.generation;
    takeover.members = frozen.members.map(freezeMemberForTakeover);
  }

  if (!uplink.sendClientMessage(takeover)) {
    const pending = clearPendingControl(requestId);

    if (pending?.action === "takeover" && pending.pageTabId == null) gate.commitTakeover(result.generation);

    for (const m of members) team.markDrained(m.sessionId);
    team.commitUser(team.view()?.generation ?? 1);
    emitTeam();
    emitLocalStatus("user");
    emitHandoffPhase("user");
    emitNotice("已接管。助手没有连接，不会再改页面。");
  }
}

async function handleHandback(remoteRequestId?:string): Promise<void> {
  await controlReady;

  if (exchange.captureToken !== null) {
    emitNotice("正在读原任务的页面…");

    return;
  }

  if (exchange.state.phase === "draining") {
    emitNotice("正在接管，请稍候。");

    return;
  }

  if (exchange.pending) {
    emitNotice(`正在${exchange.pending.action === "takeover" ? "接管" : "交还"}，请稍候。`);

    return;
  }

  if (!teamHeld()) {
    emitNotice("页面现在没有交给你，这一步不用做。");

    return;
  }

  const token = ++handbackCaptureSeq;
  const generation = gate.gen;
  exchange.state = { phase: "reading_handback", token };
  try {
    await readAndHandBack(remoteRequestId, token, generation);
  } finally {
    if (exchange.captureToken === token) exchange.state = { phase: "idle" };
  }
}

async function readAndHandBack(remoteRequestId: string | undefined, token: number, generation: number): Promise<void> {
  const frozen = team.view()?.members ?? [{ sessionId: LEAD_SESSION_ID, role: "lead" as const, phase: "user" as const }];
  let activeId: number | undefined;

  try {
    const { tab } = await getActiveTab();
    activeId = tab?.id;
  } catch {}

  emitHandoffPhase("rereading");
  const pages = [];
  const captured = new Map<string, { tabId:number; url:string; documentId:string|null }>();

  const settleCancelled = () => { if (handbackCaptureSeq === token + 1 || exchange.captureToken === token) emitHandoffPhase(teamHeld() ? "user" : "agent"); };

  for (const member of frozen) {
    if (exchange.captureToken !== token) { settleCancelled(); return; }
    const boundId = await getWorkingTabId(member.sessionId);
    const readId = boundId ?? (isLeadSession(member.sessionId) && frozen.length === 1 ? activeId : undefined);
    let bound: { id: number; title: string; url: string } | null = null;

    if (readId != null) {
      try {
        const tab = await chrome.tabs.get(readId);

        if (tab.id != null) bound = { id: tab.id, title: tab.title ?? "", url: tab.url ?? "" };
      } catch {}
    }

    let snapshot: string | undefined;
    let snapshotError: string | undefined;

    if (bound) {
      try {
        snapshot = (await snapshotTab(bound.id, "full_page", key(member.sessionId))).text;
        const currentDoc = await readCurrentDocument(bound.id).catch(() => null);
        const liveUrl = currentDoc?.url ?? bound.url;
        captured.set(member.sessionId, { tabId:bound.id, url:liveUrl, documentId:currentDoc?.documentId ?? null });
      } catch (e) {
        snapshotError = oneLine(e);
        emitNotice(`读不了 ${displayNameFor(member.sessionId)} 的页面：${snapshotError}。这个页面仍归你。`, "error");
      }
    }

    pages.push(
      prepareMemberHandback({
        sessionId: member.sessionId,
        boundTab: bound,
        snapshot,
        snapshotError,
        capturedAt: Date.now(),
      }),
    );
  }

  if (exchange.captureToken !== token || gate.gen !== generation || !teamHeld()) {
    settleCancelled();

    return;
  }

  const leadPage = pages.find((p) => isLeadSession(p.sessionId) && p.ok);
  const members = pages.map(toTeamMemberHandback);
  const requestId = remoteRequestId ?? nextControlRequestId("handback");
  const pending: Extract<PendingControl, { action: "handback" }> = {
    action: "handback",
    captured,
    requestId,
    tabId: leadPage && leadPage.ok ? leadPage.context.tabId : activeId ?? 0,
    timeout: new PendingControlTimeout(CONTROL_TIMEOUT_MS, () =>
      failPendingControl(requestId, "助手没有确认交还。页面仍归你。"),
    ),
  };
  exchange.state = { phase: "handback", request: pending };
  pending.timeout.arm();
  const teamViewNow = team.view();

  const payload: Extract<ClientMessage, { type: "handback" }> = {
    type: "handback",
    requestId,
    members,
  };

  if (remoteRequestId) payload.taskRequestId = remoteRequestId;

  if (teamViewNow) {
    payload.groupId = teamViewNow.groupId;
    payload.generation = teamViewNow.generation;
  }

  if (leadPage && leadPage.ok) {
    payload.context = leadPage.context;
    payload.snapshot = leadPage.snapshot;
  }

  if (!uplink.sendClientMessage(payload)) {
    failPendingControl(requestId, "当前没有连接到原会话，页面仍归你。");
  }
}

async function handleAbort(taskRequestId?:string): Promise<void> {
  const runId = summaryById.get(conversationId)?.runId;

  if(runId)abortedRuns.add(runId);
  cancelDrainingTakeover();
  cancelHandbackCapture();
  emitHandoffPhase("agent");

  if (exchange.pending) {
    const pending = clearPendingControl(exchange.pending.requestId);

    if (pending?.action === "takeover") cancelTakeover(pending);
  }

  const aborted = gate.abort();
  leaveAuthorizedUserPhaseEverywhere(`takeover:${conversationId}`);
  const sessions = [...new Set([LEAD_SESSION_ID, ...statusBySession.keys(), ...(team.view()?.members.map(member => member.sessionId) ?? [])])];
  team.abort();

  if (lastStatus !== "idle" || [...statusBySession.values()].some(state => state !== "idle")) {
    broadcastVisibleServer({ type: "agent_event", event: { kind: "run_stopped" } });
  }

  statusBySession.clear();
  activityBySession.clear();
  emitLocalStatus("idle");
  emitTeam();

  for (const sid of sessions) setSessionClaimBlocked(sid, false);

  void hidePresence(sessions.map(key));

  for (const sid of sessions) void suppressCursorStatus(key(sid));
  void memberTabIds().then(ids => hideControlBannersForOwner(conversationId, ids));
  void stopTrailReplay(key());

  const completion=Promise.all([abortDrain,aborted.settled]).then(async () => {
    if (gate.gen !== aborted.generation) return;

    await hidePresence(sessions.map(key));
    await hideControlBannersForOwner(conversationId, await memberTabIds());
    await stopTrailReplay(key());
  });

  abortDrain=completion.catch(()=>{});
  const abort: Extract<ClientMessage, { type: "abort" }> = { type: "abort" };

  if (taskRequestId) abort.taskRequestId = taskRequestId;
  const sent=uplink.sendClientMessage(abort);

  if(taskRequestId&&!sent)throw new Error('中止请求没有送到助手。');
  await completion;
}

function finishRemoteControl(ok:boolean,reason?:string,uncertain=false,partial=false):void{
  const current=remoteControl;

if(!current)return;remoteControl=null;clearTimeout(current.timer);current.abortAck?.(false);current.settle();
  uplink.sendClientMessage({type:'task_control_result',requestId:current.request.requestId,action:current.request.action,runId:current.request.runId,ok,reason:reason?.slice(0,1000),uncertain,partial});
}

function pauseEchoSatisfied(request: Extract<ServerMessage, { type: "task_control" }>): boolean {
  const view = team.view();
  if (request.scope === "page" && !gate.isUser() && !view?.members.some(member => member.tabId === request.tabId)) return false;
  const scopeIds = request.scope === "page" && view?.members.length ? view.members.map(m => m.sessionId) : undefined;
  const membersAllBlocked = view ? view.members.every(m => gate.isSessionBlocked(m.sessionId)) : false;

  return shouldAcknowledgePauseEcho({
    owner: gate.control,
    teamPhase: view?.phase ?? null,
    hasRunningStep: gate.hasRunningStep(scopeIds),
    incomingAsk: request.ask,
    currentAsk: handoffAsk,
    scope: request.scope,
    membersAllBlocked,
  });
}

async function runRemoteControl(request:Extract<ServerMessage,{type:'task_control'}>):Promise<void>{
  while(request.action==='abort'&&remoteControl)await remoteControl.settled;

  if(remoteControl){uplink.sendClientMessage({type:'task_control_result',requestId:request.requestId,action:request.action,runId:request.runId,ok:false,reason:'另一项页面控制还在进行，请稍后重试。'});

return;}

  if(summaryById.get(conversationId)?.runId!==request.runId){uplink.sendClientMessage({type:'task_control_result',requestId:request.requestId,action:request.action,runId:request.runId,ok:false,reason:'目标任务已变化，页面控制未执行。'});

return;}

  let settle=()=>{};
  const settled=new Promise<void>(resolve=>{settle=resolve;});
  const current={request,timer:setTimeout(() => {
    if (remoteControl?.request !== request) return;
    if (exchange.pending?.action === "handback" && exchange.pending.requestId === request.requestId) {
      failPendingControl(request.requestId, "页面控制结果尚无法确认。");
    } else finishRemoteControl(false,"页面控制结果尚无法确认。",true);
  },45_000),abortAck:undefined as ((ok:boolean)=>void)|undefined,settled,settle};remoteControl=current;

  try{
    if(request.action==='abort'){
      const backend=new Promise<boolean>(resolve=>current.abortAck=resolve);
      await handleAbort(request.requestId);const stopped=await backend;

      if(remoteControl===current)finishRemoteControl(stopped,stopped?undefined:'还不能确认助手已中止。',!stopped);

      return;
    }

    if (request.action === "pause") {
      await controlReady;

      if (exchange.wait) {
        while (exchange.wait) await exchange.wait.settled;

        if (remoteControl !== current) return;

        if (pauseEchoSatisfied(request)) {
          finishRemoteControl(true);

          return;
        }

        if (exchange.pending || (!gate.isUser() && team.view()?.phase !== "user")) {
          finishRemoteControl(false, "页面控制没有改变。");

          return;
        }
      } else if (pauseEchoSatisfied(request)) {
        finishRemoteControl(true);

        return;
      }

      await handleTakeover(request.tabId, request.requestId, request.scope !== "page", request.ask, request.targets);
    } else await handleHandback(request.requestId);

    if(remoteControl===current&&exchange.pending?.requestId!==request.requestId){
      if(request.action==='pause'&&pauseEchoSatisfied(request))finishRemoteControl(true);
      else if(request.action==='resume'&&team.view()?.members.some(m=>m.phase==='restoring'))return;
      else if(request.action==='resume'&&team.view()?.phase==='restored')finishRemoteControl(true);
      else finishRemoteControl(false,'页面控制没有改变。');
    }
  }catch(error){if(remoteControl===current)finishRemoteControl(false,oneLine(error),true);}
}

function requestPanelControl(action:'pause'|'resume'|'abort',tabId?:number):void{
  const runId = summaryById.get(conversationId)?.runId ?? null;

  if(action==='abort'&&runId===null&&(gate.isUser()||teamHeld())){
    void handleAbort().then(()=>emitNotice('旧任务没有恢复，已清除本地控制状态。')).catch(error=>emitNotice(oneLine(error),'error'));

return;
  }

  const actionRequest: TaskActionRequest={requestId:crypto.randomUUID(),conversationId,source:'text',action,expectedRunId:runId,scope:action==='pause'?(tabId==null?'task':'page'):'task'};

  if(tabId) actionRequest.tabId = tabId;

  if(!uplink.sendClientMessage({type:'task_action',request:actionRequest}))emitNotice('连接已断开，控制请求没有发送。','error');
}

async function readMentionedPages(entry: PanelHistoryEntry, pages: PageContext[], currentTabId?: number): Promise<void> {
  const settle = (tabId: number, status: "read" | "unread", reason?: string): void => {
    if (entry.item.kind !== "user") return;
    const page = entry.item.context?.pages?.find((p) => p.tabId === tabId);
    if (page) {
      page.status = status;
      if (reason) page.reason = reason;
      flushHistory();
    }
    broadcast({ kind: "mention_status", seq: entry.seq, tabId, status, ...(reason ? { reason } : {}) });
  };

  for (const page of pages) {
    if (page.tabId === currentTabId) {
      settle(page.tabId, "read");
      continue;
    }

    try {
      const cached = tabPrewarm.get(page.tabId, page.url);
      const got = cached ?? await pageText({ tabId: page.tabId, max: 4_000 });
      if (!got.text.trim()) throw new Error("这一页没有可读的正文");
      settle(page.tabId, "read");
    } catch (error) {
      const reason = error instanceof Error && /无效|关掉|不存在|No tab/.test(error.message)
        ? "那一页已经关掉了"
        : "读不到这一页";
      settle(page.tabId, "unread", reason);
    }
  }
}

async function attachPageContext<T extends Extract<ClientMessage, { type: "user_message" | "steer" }>>(
  msg: T,
  windowId?: number,
): Promise<T> {
  try {
    const { tab } = msg.context ? {tab:{id:msg.context.tabId,title:msg.context.title,url:msg.context.url}}
      : windowId === undefined ? await getActiveTab()
      : { tab: (await chrome.tabs.query({ active: true, windowId }))[0] };
    const selection = msg.context?.selection;

    const page = tab && typeof tab.id === "number"
      ? { tabId: tab.id, title: tab.title ?? "", url: tab.url ?? "" }
      : null;

    if (!page) return msg;
    const previousTabId = (await focusReady).previous(page.tabId);
    const doc = msg.spoken || msg.text || msg.attachments?.length
      ? await withTimeout(readCurrentDocument(page.tabId), 500, "无法确认网页文档").catch(() => null)
      : null;
    const documentId = doc?.url === page.url ? doc.documentId : undefined;

    return {
      ...msg,
      context: { ...page, ...(selection ? { selection } : {}), ...(previousTabId ? { previousTabId } : {}), ...(documentId ? {documentId} : {}) },
    };
  } catch {
    return msg;
  }
}

async function deliverAsk(ask: PendingAsk): Promise<void> {
  if (changingHistory) return;
  await chrome.storage.session.set({ [ASK_STORE]: {...ask, conversationId} });
  broadcast({ kind: "ask_selection", ask } satisfies BgToPanel);
}

function restoreControlBannerOnUpdate(tabId: number, changeInfo: chrome.tabs.OnUpdatedInfo): void {
  if (changeInfo.status !== "complete") return;
  void (async () => {
    await controlReady;

    if (!pageIsYours()) return;

    if (!(await memberTabIds()).includes(tabId)) return;
    await restoreControlBannerOn(tabId);
  })();
}

function restoreControlBannerOnActivate(tabId: number): void {
  void controlReady.then(async () => {
    if (!pageIsYours()) return;

    if (!(await memberTabIds()).includes(tabId)) return;
    void restoreControlBannerOn(tabId);
  });
}

async function runMarkAction(action: Parameters<typeof markActionUserText>[0]): Promise<void> {
  if (action === "cancel") await cancelMarkHold(key()).catch(() => {});

  const text = markActionUserText(action);
  const outgoing = await attachPageContext({ type: "user_message", text });
  uplink.sendClientMessage(outgoing);
}

function handleReplayShortcut(wire: ClientMessage, text: string): boolean {
  if (lastStatus !== "idle" || !isReplayRequest(text)) return false;
  const request = wire.type === "task_action" ? wire.request : null;
  if (request && (request.action !== "start" || request.taskId || request.pages?.length || request.attachments?.length || request.context?.selection)) return false;
  if (!request && wire.type !== "user_message") return false;

  void (async () => {
    const result = await playLastTrail(key()).catch(() => ({ steps: 0, reason: "failed" }));
    const message = result.steps > 0
      ? "正在回放刚才的操作。这不会撤销已经发生的事。"
      : result.reason === "tab-gone" ? "刚才操作过的标签页已经关掉了。"
      : result.reason === "failed" ? "回放没有完成。" : "刚才没有可以回放的操作。";
    const receipt = request ? {
      requestId: request.requestId, conversationId, source: request.source, action: request.action,
      runId: request.expectedRunId, text, targetTitle: "操作回放", status: "applied" as const, message, updatedAt: Date.now(),
    } : undefined;
    broadcast({ kind:"server", msg:{ type:"agent_event", conversationId, event:{kind:"notice", message, receipt} } });
  })();
  return true;
}

function handlePanelMessage(port: chrome.runtime.Port, msg: PanelToBg) {
    switch (msg.kind) {
      case "client": {
        const wireClient = msg.msg;

        if (wireClient?.type === "task_action" && wireClient.request.conversationId !== conversationId) {
          const { request } = wireClient;
          void (request.action === "resume" ? taskPageContext(request.conversationId, lastTaskViews.get(request.conversationId)) : Promise.resolve(null))
            .then((context) => uplink.sendClientMessage(context ? { ...wireClient, request: { ...request, context } } : wireClient));
          break;
        }

        const client = wireClient?.type==='task_action' && ['start','steer','resume'].includes(wireClient.request.action)
          ? {type:wireClient.request.action==='start'?'user_message' as const:'steer' as const,text:wireClient.request.text??'继续原任务',context:wireClient.request.context,attachments:wireClient.request.attachments,conversationId}
          : wireClient;

        if (!client || typeof client.type !== "string") break;

        if (client.type === "abort") {
          requestPanelControl('abort');
          break;
        }

        if (client.type === "user_message" || client.type === "steer") {

          const entry = recordAndBroadcastHistory({
            kind: "user",
            text: client.text,
            ...(wireClient.type === "task_action" ? { requestId: wireClient.request.requestId } : {}),
            attachments: client.attachments,
          }, wireClient.type === "task_action" ? wireClient.request.retry?.of : undefined);

          if (handleReplayShortcut(wireClient, client.text)) break;

          void stopTrailReplay(key());

          const retry = pendingRetries.get(port);
          pendingRetries.delete(port);
          const sourceWindow = panelWindow.get(port) ?? popoutSource(port.sender?.url);
          void attachPageContext(client, sourceWindow).then((enriched) => {
            const mentioned = wireClient.type === "task_action" ? wireClient.request.pages : undefined;
            if (entry.item.kind === "user" && (enriched.context || mentioned?.length)) {
              const { title, url, selection } = enriched.context ?? { title: "", url: "", selection: undefined };
              const context: UserTurnContext = { title, url, tabId: enriched.context?.tabId };

              if (selection?.text) context.selection = selection.text;
              if (mentioned?.length) {
                context.pages = mentioned.map((page) => ({ title: page.title, url: page.url, tabId: page.tabId, status: "pending" as const }));
              }
              entry.item.context = context;
              flushHistory();
              broadcast({ kind: "turn_context", seq: entry.seq, context: entry.item.context });
              if (mentioned?.length) void readMentionedPages(entry, mentioned, enriched.context?.tabId);
            }

            const original:ClientMessage = wireClient.type==='task_action'
              ? {...wireClient,conversationId,request:{...wireClient.request,context:enriched.context,attachments:enriched.attachments}}
              : { ...enriched, conversationId };

            const sent = uplink.sendClientMessage(original);
            if (sent && client.type === "user_message" && lastStatus === "idle") rememberRequestWindow(conversationId, sourceWindow);
            if (!sent) {
              panelHistory.markUndelivered(entry.seq, original);
              flushHistory();
              broadcast({ kind: "delivery", seq: entry.seq, ok: false, text: client.text, original } satisfies BgToPanel);
            } else {
              if (retry && retry.text === client.text && Date.now() - retry.at <= GONE_RETRY_WINDOW_MS) goneRetries.set(retry.key, Date.now());
              if (wireClient.type === "task_action" && wireClient.request.retry) {
                void retryPageNotice(wireClient.request.context, (id) => chrome.tabs.get(id)).then((message) => { if (message) emitNotice(message); });
              }
            }
          });
          break;
        }

        if (client.type === "page_translate" && !client.context) {
          void getActiveTab().then(({ tab }) => { if (tab) void translateTab(tab); });
          break;
        }

        if (client.type === "warm_up") {
          void attachPageContext({ type: "user_message", text: "", context: client.context }, panelWindow.get(port)).then((enriched) => {
            uplink.sendClientMessage({ ...client, ...(enriched.context ? { context: enriched.context } : {}) });
          });
          break;
        }

        uplink.sendClientMessage(client);
        break;
      }

      case "control":
        if (msg.action === "takeover") {
          void handleTakeover(msg.tabId, undefined, msg.tabId == null);

          if (!exchange.wait) requestPanelControl("pause", msg.tabId);
        } else requestPanelControl("resume");
        break;
      case "sync": {
        void historyReady.then(() => syncPanel(port, msg.afterSeq));
        break;
      }

      case "redeliver": {
        const request = parseRedeliver(msg);

        if (!request) break;
        const target = panelHistory.retryTarget(request.seq, request.text);

        if (target === "delivered") {
          port.postMessage({ kind: "delivery", seq: request.seq, ok: true, conversationId } satisfies BgToPanel);
          break;
        }

        if (target === "gone") {
          const now = Date.now();

          for (const [seen, at] of goneRetries) if (now - at > GONE_RETRY_WINDOW_MS) goneRetries.delete(seen);
          const retryKey = `${request.seq}\n${request.text}`;
          const resent = goneRetries.has(retryKey);

          if (!resent) pendingRetries.set(port, { key: retryKey, text: request.text, at: now });
          port.postMessage({ kind: "delivery", seq: request.seq, ok: false, reason: resent ? "resent" : "gone", conversationId } satisfies BgToPanel);
          break;
        }
        void stopTrailReplay(key());
        const ok = uplink.sendClientMessage(target.original);

        if (ok) {
          panelHistory.markDelivered(request.seq);
          flushHistory();
        }
        broadcast({ kind: "delivery", seq: request.seq, ok, text: request.text, original: target.original } satisfies BgToPanel);
        break;
      }

      case "delete_message": {
        const request = parseDeleteMessage(msg);

        if (!request) break;
        void changeHistory(async () => {
          const drop = new Set(request.seqs);
          const entries = panelHistory.since();
          const selected = entries.filter(entry => drop.has(entry.seq));
          if (!selected.length) return;
          const changesContext = selected.some(({ item }) => item.kind === "user" ? !item.undelivered :
            item.msg.type === "agent_event" && ["text_delta", "user_delivery", "user_delivery_stream"].includes(item.msg.event.kind));
          if (changesContext) {
            const windowStart = panelHistory.historyBoundary();
            const turns = await panelHistory.retainedTurnsWithBlobs(drop, async blobId => {
              const stored = await readUserAttachmentBlob(conversationId, blobId).catch(() => undefined);

              return stored ? blobToBase64(stored.blob) : undefined;
            });
            await updateHostHistory({ conversationId, windowStart, turns });
          }
          const removed = panelHistory.deleteEntries(drop);
          await saveHistory();
          broadcast({ kind: "message_deleted", seqs: removed });
        }).catch(error => emitNotice(error instanceof Error ? error.message : "删除失败，请重试。", "error"));
        break;
      }

      case "retry":
        uplink.retry();
        break;
      case "fill_undo":
        if (lastStatus !== "idle" || inFlightToolIds.size > 0) broadcast({ kind: "fill_undo", undo: fillUndoView(conversationId), refused: "busy" });
        else void restoreFills(conversationId).then(undone => {
          for (const { tabId, fields } of undone) uplink.sendClientMessage({ type: "tab_activity", tabId, activity: fillsUndoneActivity(tabId, fields) });
        });
        break;
      case "page_refs_check": {
        void (async () => {
          const tabId = await pageRefTab();
          const found: string[] = [];

          if (tabId != null) {
            for (const name of msg.names.slice(0, 20)) {
              const ref = locatedRef(tabId, name);

              if (ref !== undefined && await locatedStillThere(tabId, ref)) found.push(name);
            }

            for (const name of circledNames(tabId).slice(0, 10)) {
              const ref = locatedRef(tabId, name);

              if (!found.includes(name) && ref !== undefined && await locatedStillThere(tabId, ref)) found.push(name);
            }
          }
          if (connectedPanels.has(port)) {
            try { port.postMessage({ kind: "page_refs_found", id: msg.id, names: found, conversationId } satisfies BgToPanel); } catch { }
          }
        })();
        break;
      }
      case "page_ref_point": {
        void (async () => {
          const tabId = await pageRefTab();
          const ref = tabId == null ? undefined : locatedRef(tabId, msg.name);
          const ok = tabId != null && ref !== undefined && await pointAtLocated(tabId, ref, `「${msg.name.trim().slice(0, 20)}」在这里`);

          if (connectedPanels.has(port)) {
            try { port.postMessage({ kind: "page_ref_pointed", id: msg.id, ok, conversationId } satisfies BgToPanel); } catch { }
          }
        })();
        break;
      }
      case "inspect_step": {
        clearPanelInspection(port);
        if (!msg.target || !connectedPanels.has(port)) break;
        const inspection: { tabId?: number } = {};
        const target = msg.target;
        panelInspections.set(port, inspection);
        const current = () => panelInspections.get(port) === inspection && panelConversation(port) === conversationId;
        void (async () => {
          const tabId = msg.tabId ?? await getWorkingTabId() ?? (await activeTargetTabs())[0]?.id;
          if (!current()) return;
          inspection.tabId = tabId;
          const ok = tabId != null && await inspectStepTarget(tabId, target, msg.caption ?? "", msg.url, current);
          if (current()) port.postMessage({ kind: "inspect_step_result", requestId: msg.requestId, ok, conversationId } satisfies BgToPanel);
        })().catch(() => {});
        break;
      }
    }
  }

function syncPanel(rawPort: chrome.runtime.Port, afterSeq?: number) {
 if (pendingHistoryBroadcast) {
  void pendingHistoryBroadcast.then(() => {
   if (!disposed && connectedPanels.has(rawPort) && panelConversation(rawPort) === conversationId) syncPanel(rawPort, afterSeq);
  });
  return;
 }
 reconcileControlRun();

 const port = {
    postMessage: (message: BgToPanel) => rawPort.postMessage(message.kind === "server"
      ? { ...message, conversationId, msg: { ...message.msg, conversationId } }
      : { ...message, conversationId }),
  };

        port.postMessage({ kind: "conn", ...lastConn } satisfies BgToPanel);
        port.postMessage({ kind: "fill_undo", undo: fillUndoView(conversationId) } satisfies BgToPanel);
        void chrome.storage.session.get(ASK_STORE).then((stored) => {
          const ask = stored[ASK_STORE] as PendingAsk | undefined;

          if (!changingHistory && ask && typeof ask.text === "string" && (!ask.conversationId || ask.conversationId === conversationId)) {
            port.postMessage({ kind: "ask_selection", ask } satisfies BgToPanel);
          }
        });

        if (lastHelloOk) {
          const helloReplay: Extract<ServerMessage, { type: "hello_ok" }> = { type: "hello_ok", version: lastHelloOk.version, model: lastHelloOk.model };

          if (lastHelloOk.models) helloReplay.models = lastHelloOk.models;

          port.postMessage({ kind: "server", msg: helloReplay } satisfies BgToPanel);

          if (lastModelInfo) {
            port.postMessage({ kind: "server", msg: lastModelInfo } satisfies BgToPanel);
          }
        }

        port.postMessage({ kind: "history", entries: panelHistory.since(afterSeq ?? 0), replay: true } satisfies BgToPanel);
        if (afterSeq) for (const {seq, item} of panelHistory.recentContexts(afterSeq)) {
          if (item.kind === "user" && item.context) port.postMessage({ kind:"turn_context", seq, context:item.context });
        }
        port.postMessage({ kind: "server", msg: { type: "status", state: lastStatus } } satisfies BgToPanel);

        const status: Extract<ServerMessage, { type: "team_status" }> = { type: "team_status", team: team.view() };

        if (epochRunId) status.runId = epochRunId;
        port.postMessage({ kind: "server", msg: status } satisfies BgToPanel);

        const lastView = lastTaskViews.get(conversationId);

        if (lastView) port.postMessage({ kind: "server", msg: { type: "task_view", view: lastView } } satisfies BgToPanel);
        port.postMessage({ kind: "synced" } satisfies BgToPanel);
}

async function importReading(record: ReadingRecord): Promise<void> {
  for (const turn of record.turns) {
    recordAndBroadcastHistory({kind: 'user', text: turn.question === EXPLAIN_PROMPT ? '解释这段文字' : turn.question});
    recordAndBroadcastHistory({kind: 'server', msg: {type: 'agent_event', event: {kind: 'agent_start'}, conversationId}});

    if (turn.answer) recordAndBroadcastHistory({kind: 'server', msg: {type: 'agent_event', event: {kind: 'text_delta', delta: turn.answer}, conversationId}});

    if (turn.state === 'stopped' || turn.state === 'error') recordAndBroadcastHistory({kind: 'server', msg: {type: 'agent_event', event: {kind: 'notice', message: turn.state === 'stopped' ? '已停止回答。' : '这条阅读回答未完成。'}, conversationId}});
    recordAndBroadcastHistory({kind: 'server', msg: {type: 'agent_event', event: {kind: 'agent_end'}, conversationId}});
  }

  const current = [...record.turns].reverse().find(turn => turn.source)?.source ?? record.source;
  await deliverAsk({text:current.text,tabId:record.source.tabId,title:record.source.title,url:record.source.url});
  flushHistory();
}

const isControllerWorkingOnTab = async (tabId: number): Promise<boolean> => {
  if (gate.isUser()) return false;
  if (await getWorkingTabId() === tabId) return true;
  const active = lastStatus !== "idle" || [...statusBySession.values()].some((state) => state !== "idle");

  return active && (await memberTabIds()).includes(tabId);
};

function tellAssistant({ transcript }: WaitingExchange): void {
  if (transcript) uplink.sendClientMessage({ type: "reading_import", requestId: crypto.randomUUID(), transcript });
}

async function noteExchange(item: WaitingExchange): Promise<void> {
  waitingExchanges.push(item);
  if (lastStatus !== "idle") flushHistory();
  // WHY: these rows open and close a run in the panel, so writing them during a real run would end that run on screen.
  while (lastStatus !== "idle") await new Promise(done => setTimeout(done, 1000));
  const at = waitingExchanges.indexOf(item);
  if (at < 0) return;
  waitingExchanges.splice(at, 1);
  for (const row of exchangeRows(item, conversationId)) recordAndBroadcastHistory(row);
  tellAssistant(item);
  flushHistory();
}

const ready = Promise.all([controlReady, historyReady]).finally(() => {
  hydrated = true;
});

return { importReading, tellRestored: () => { void historyReady.then(() => restoredExchanges.splice(0).forEach(tellAssistant)); }, noteExchange, clearHistory, dispose, unload, canEvict: () => !disposed && hydrated && !savingHistory && !historyFlushTimer && lastStatus === "idle" && ![...statusBySession.values()].some((state) => state !== "idle") && !gate.isUser() && !pageIsYours() && exchange.state.phase === "idle" && !remoteControl && !waitingExchanges.length && !restoredExchanges.length, noteHelloOk, reconcileRun: reconcileControlRun, needsControlBanner: () => !controlHydrated || pageIsYours(), isUserHeld: (sid: string) => gate.isSessionBlocked(sid), callbacks, handlePanelMessage, syncPanel, deliverAsk, restoreControlBannerOnUpdate, restoreControlBannerOnActivate, runMarkAction, handback: () => requestPanelControl('resume'),
edgeAction: async (runId: string, text?: string, windowId?: number) => {
  const context = text ? (await attachPageContext({ type:"steer" as const, text, context:undefined as PageContext | undefined },windowId)).context : undefined;
  const view = lastTaskViews.get(conversationId);
  if (view?.state !== "running" || view.runId !== runId) return false;
  const request: TaskActionRequest = { requestId:crypto.randomUUID(), conversationId, source:"text", expectedRunId:runId,
    ...(text ? {action:"steer", text, context} : {action:"abort", scope:"task"}) };
  const sent = uplink.sendClientMessage({type:"task_action", request});
  if (sent && text) recordAndBroadcastHistory({kind:"user", text, requestId:request.requestId});
  return sent;
},
spoken: async (text: string, context?: PageContext, card?: NudgeCard, typed = false, attachments?: import("../../../shared/protocol.js").Attachment[]) => {
  const sent = uplink.sendClientMessage(await attachPageContext({ type: lastStatus === "idle" ? "user_message" : "steer", text, context, ...(attachments?.length ? { attachments } : {}), ...(card || typed ? {} : { spoken: true as const }) }));

  if (sent) recordAndBroadcastHistory(card ? { kind: "user", text, card } : { kind: "user", text, ...(attachments?.length ? { attachments } : {}), ...(context?.selection ? { context: { title: context.title, url: context.url, selection: context.selection.text } } : {}) });

  return sent;
},
stop: () => requestPanelControl("abort"),
running: () => lastStatus !== "idle" || [...statusBySession.values()].some((state) => state !== "idle"),
notice: emitNotice,
worksOn: isControllerWorkingOnTab,
pauseFromPage: (tabId: number) => { softYield.clearTab(tabId); void handleTakeover(tabId); if (!exchange.wait) requestPanelControl("pause", tabId); },
voiceInput:async(input:import('../../../shared/voice.js').VoiceInputContext)=>{const enriched=await attachPageContext({type:'user_message',text:'',spoken:true,context:input.context,attachments:input.attachments});

return {context:enriched.context,attachments:enriched.attachments};}, ready };

}
