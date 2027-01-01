import { confirmAction } from "../shared/confirm-action.js";
import type { AnswerSourceMap } from "../../../shared/answer-source.js";
import { createMarginalia } from "./marginalia.js";
import { attachSourceCitations, captureCitationContext, type CitationContext } from "./sonar-citations.js";
import { attachAnswerSources, clearSourceJump, sourceTurns, sourcesForAnswer } from "./answer-sources.js";
import { factCheckAnswerId, renderFactCheck } from "./fact-check-note.js";
import { RunOrbActivity, orbStateRuns } from "./run-orb.js";
import { mountLiveGraph, type LiveGraph } from "./branch-view.js";
import { reducedMotion } from "./branch-graph.js";
import { mountVoiceUI } from "./voice-ui.js";
import { observeForCue, handoffCue } from "./cue.js";
import { declinedToSend, resetSendConfirmCards, sendConfirmCard } from "./send-confirm-card.js";
import { mountDictation } from "./dictation.js";
import { createOrb, type OrbHandle } from "./orb.js";
import { renderMarkdownHtml } from "./markdown.js";
import { withReadableTables } from "../shared/readable-tables.js";
import { bindAnswerCards, invalidateAppActions, markFreshApp, renderAnswerHtml } from "./answer-cards.js";
import { appMarkup } from "../../../shared/saved-tools.js";
import { answerMarkdown, answerSpeech, hasAnswerSketch } from "../../../shared/answer-cards.js";
import { linkifyPageRefs, quotedNames } from "./page-refs.js";
import { attachAnswerActions as attachCopyActions, dropShowTab, offerWorkingTab, setAnswerTime, siteGlyph } from "./answer-actions.js";
import { adoptFillUndo, fillUndoOf, fillUndoLabel, handFillUndoToCard, isFillUndoPending, noteFillUndo, requestFillUndo, resetFillUndo, setFillUndoHost } from "./fill-undo.js";
import { attachShorten } from "./answer-shorten.js";
import { revealText, showReceivedText } from "./stream-reveal.js";
import { configureOpenThreads, receiveOpenThreadsTasks, refreshOpenThreads } from "./open-threads.js";
import { mountVoiceOrb } from "../shared/orb-style.js";
import { syncColorScheme, syncColorTone } from "../shared/color-tone.js";
import { dropPendingMessage, holdPendingMessage, noteNeedsModelManual, playConnectArrival, renderReceipt } from "./receipt-view.js";
import { receiptCopy } from "./receipt-copy.js";
import { handoffChoices, numberedHandoffQuestion } from "../../../shared/handoff-choice.js";
import { DEFAULT_SEND_SHORTCUT, parseSendShortcut, SEND_SHORTCUT_KEY, sendShortcutLabel, shouldSendOnKeydown, type SendShortcut } from "../../../shared/send-shortcut.js";
import { TASK_TEXT_MAX, type TaskReceipt, type TaskActionRequest } from "../../../shared/task-actions.js";
import DOMPurify from "dompurify";
import { createElement as icon, ArrowUp, ArrowUpRight, Square, Ellipsis, LoaderCircle, BookOpen, SlidersHorizontal, PictureInPicture2 } from "lucide";
import { Camera, MousePointer2, Paperclip, Pencil, Plus } from "lucide";
import { ChevronRight, ArrowDown, Globe, PenLine, MousePointerClick, List, Brain, FileText, TextQuote, Keyboard, SquareTerminal, Workflow, Eye, ListChecks, Highlighter, ArrowLeftRight, X as XIcon, Languages, Download, Users, Bookmark, Wrench, Search, Trash2 } from "lucide";
import {
  clip as clipTitle,
  describeTool,
  actionCardLabel,
  historyEventTime,
  finishedRunTitle,
  skillStepText,
  spokenDuration,
  shortAction,
  splitAction,
  isPrepTool,
  actionKind,
  pastAction,
  HELD_TEXT,
  type ActionKind,
  isLiveViewportPinned,
  liveViewportOverflows } from "./steps.js";
import { isStepName, type StepDetail } from "../../../shared/tool-event-for-ui.js";
import { ArtifactCards } from "./artifact-card.js";
import { LruMap } from "./conversation-lru.js";
import { readUserAttachmentBlob, writeUserAttachmentBlob } from "../shared/durable-store.js";
import { base64ToBlob, makeImageThumbnail } from "../shared/image-thumb.js";
import { mountErrorCards, type KeyTarget, type KeyTestResult } from "./error-card.js";
import { isPluginOn, PLUGINS_KEY } from "../../../shared/plugins.js";
import { describeModelError, plainError } from "../../../shared/user-facing.js";
import { INPROC_CONFIG_KEY, INPROC_FAST_CONFIG_KEY, INPROC_BACKUP_CONFIG_KEY, INPROC_CREDENTIAL_PREFIX, INPROC_VOICE_MODEL_KEY } from "../inproc/shared.js";
import { FAST_MODEL_ALERT_EVENT, FAST_MODEL_ALERT_QUERY, FAST_MODEL_ALERT_SEEN_KEY, fastModelAlertCopy, isFastModelAlert, type FastModelAlert } from "../shared/auxiliary-alert.js";
import { CONNECTION_PREFIX, credentialFingerprint, modelConfig, withModelSettings } from "../shared/connections.js";
import { mountModelMenu } from "./model-menu.js";
import { chipLabel } from "./models.js";
import { mountReadingSettings } from "../shared/reading-settings.js";
import { D_TAP } from "../shared/motion-tokens.js";
import { AttachmentsManager } from "./attachments.js";
import { PagePicker, pickDetail } from "./page-pick.js";
import { QuoteSelection, sentQuotes } from "./quote-selection.js";
import { withoutQuoteHeads, withQuoteHeads } from "../../../shared/quote.js";
import type { PagePick } from "../../../shared/page-pick.js";
import { MaterialsTray, type TrayRemoval } from "./materials-tray.js";
import { retryRequest } from "../../../shared/task-retry.js";
import { hideTabIdsInHtml } from "./tab-id-text.js";
import { fileChip, fileMeta } from "./file-chip.js";
import { LEAD_SESSION_ID, isLeadSession, parseServerMessage } from "../../../shared/protocol.js";
import { checkNoteForUser, evidenceLine, mergeEvidence, nextWorkingTab, readbackKey } from "./claim-hold.js";
import type { AgentRunState, AgentUiEvent, Attachment, FieldReadback, ClientMessage, ConversationSummary, SkillOperationSummary, HeldReason, ModelConnectionIdentity, ModelOption, PageContext, ServerMessage, TeamView } from "../../../shared/protocol.js";
import { DEFAULT_STEP_VOICE, isStepVoice, parseVoicePersona, STEP_VOICE_STORAGE_KEY, VOICE_PERSONA_STORAGE_KEY, type UserDelivery, type VoiceInputContext } from "../../../shared/voice.js";
import { normalizeMemoryHostname,} from "../../../shared/memory.js";
import type { TaskHistoryEntry } from "../../../shared/task-history.js";
import { panelLive } from "../../../shared/control.js";
import { isWriteTool } from "../../../shared/effect-policy.js";
import { resultCardCopy } from "./selectors.js";
import { mountConversationMenu } from "./conversation-menu.js";
import { canAppendTraceFast, coalesceHistoryEntries, indexLatestTasks } from "./history-coalesce.js";
import { liveStatus, runMetaLine, STEER_OTHER_WAY } from "../../../shared/run-status.js";
import { TaskBar, hostOf } from "./task-bar.js";
import { mountComposerGlide } from "./composer-glide.js";
import { mountComposerCaret } from "./composer-caret.js";
import { animateSentBubble } from "./sent-bubble.js";
import type { TaskView } from "../../../shared/task-view.js";
import { plainStep } from "../../../shared/user-facing.js";
import { ResumeEntry } from "./resume-entry.js";
import { deliveryPresentation } from "./delivery-presentation.js";
import { BLANK_DRAFT_PREFIX, DRAFT_GENERATION, PANEL_PORT_NAME, parseDeliveryReceipt, type BgToPanel, type DeliveryReceipt, type FillUndoView, type PanelHistoryEntry, type PanelToBg, type UserTurnContext } from "../relay.js";
import { didMissClearGeneration, ensureClearedConversations, isBlankHome, pruneStaleConversationIds, resolvePanelSelection } from "../shared/conversation-sync.js";
import { ASK_STORE, type PendingAsk } from "../shared/ask-selection.js";
import { NUDGE_DRAFT_KEY } from "../shared/nudge.js";
import { installProactiveCard } from "./proactive-card.js";
import { acceptTeamStatus, emptyTeamRun, isRunId, observeRunStarted, type TeamRunState } from "../shared/team-run.js";
import { createAnswerSeenObserver, createUiRunTracker, setUiRunSource, setUiSelfUse, uiEvent } from "./ui-trace.js";
import { watchSelfUse } from "../shared/self-use.js";
import { mountMemoryDrawer } from "./memory-drawer.js";
import { mountExperienceAsk } from "./experience-ask.js";
import { mountMemoryInline } from "./memory-inline.js";
import { createGhostBar } from "./ghost-bar.js";
import { installChromeQuiet } from "./chrome-quiet.js";
import { isForkDecisionSuppressed, shouldShowTurnPageChip } from "./turn-display.js";
import { mountSlashSkills } from "./slash-skills.js";
import { mountPageOffers } from "./page-offers.js";
import { mountCollectorCard } from "./collector-card.js";
import { mountFastActionBanner } from "./fast-actions-ui.js";
import { mountTabMentions, type MentionedTab } from "./tab-mentions.js";
import { paintPlanReceipt } from "./task-plan.js";
import { mountAnswerCommand } from "./answer-command.js";
import { connectSkillOperations, deleteSkillOperation, knownSkillOperations, onSkillOperationsChange, receiveSkillMessage, refreshSkillOperations, runSkillOperation, skillOperationsLoaded } from "./skill-operations.js";
import { mountChapters } from "./chapters.js";
import { activeTargetTab, isFloat, isPopout, popoutConversation, targetWindowId } from "./target-window.js";
import { FLOAT_CARD_DEFAULT_RECT, FLOAT_CARD_KEY, readFloatCard } from "../shared/float-card.js";
import { bindMotionIcon } from "./motion-icon.js";
import { mountDottedGlow } from "./dotted-glow.js";
import { skillResultText } from "../shared/skill-result.js";
import { isVoiceDiagnosticsOn, VOICE_DIAGNOSTICS_KEY } from "../shared/voice-diagnostics.js";
import { VOICE_CHAT_LAB_KEY, isLabOn } from "../shared/voice-labs.js";

syncColorTone();
syncColorScheme();

const answerSources = new WeakMap<HTMLElement, Promise<CitationContext | null>>();

let currentCitationSource: Promise<CitationContext | null> | null = null;

let panelActivity = panelLive([], null);
let historyMode: "live" | "applying_updates" | "replaying" = "live";
const isReplayingHistory = () => historyMode === "replaying";
const isApplyingHistory = () => historyMode !== "live";

let citationRequestPending = false;

const pageRefWaits = new Map<string, (value: string[] | boolean) => void>();

function askPageRefs<T extends string[] | boolean>(message: PanelToBg & { id: string }): Promise<T> {
  return new Promise<T>((done) => {
    const timer = setTimeout(() => { pageRefWaits.delete(message.id); done((message.kind === "page_refs_check" ? [] : false) as T); }, 8_000);
    pageRefWaits.set(message.id, (value) => { clearTimeout(timer); done(value as T); });

    if (!channel.port) { pageRefWaits.get(message.id)?.(message.kind === "page_refs_check" ? [] : false); pageRefWaits.delete(message.id); return; }
    channel.port.postMessage(message);
  });
}

async function markPageRefs(answer: HTMLElement): Promise<void> {
  const names = quotedNames(answer);
  const found = await askPageRefs<string[]>({ kind: "page_refs_check", id: crypto.randomUUID(), names });

  if (!answer.isConnected) return;
  linkifyPageRefs(answer, found, {
    point: (name) => askPageRefs<boolean>({ kind: "page_ref_point", id: crypto.randomUUID(), name }),
    say: (text) => { sendInput(text); },
  });
}

function attachAnswerActions(answer: HTMLElement, delivered?: UserDelivery): void {
  if (delivered?.runId) answer.dataset.answerRunId = delivered.runId;
  if ((currentRun ?? lastRun)?.sendDeclined) {
    for (let node: Element | null = answer; node && !node.matches(".msg.user"); node = node.previousElementSibling) {
      node.querySelectorAll(".send-declined-card").forEach(card => card.remove());
    }
    answer.insertAdjacentHTML("beforeend", DECLINED_ANSWER);
  }
  attachCopyActions(answer);
  ensureMessageDeleteButton(answer);
  const run = currentRun ?? lastRun;

  if (run) attachSkillUndo(run, answer);
  memoryInline.adoptUsedLine(answer);
  placeTaskCardAfter(answer);
  syncAnswerTime(answer);
  if (!isReplayingHistory() && answer === fillUndoAnswer()) adoptFillUndo(answer);
  if (!isReplayingHistory() && planCardRun) paintPlanCard();
  if (listHidden()) shortenLater.add(answer);
  else attachShorten([answer]);
  scrollToEnd();

  if (delivered && !isReplayingHistory()) void markPageRefs(answer);
  if (delivered && !isReplayingHistory()) void offerWorkingTab(answer, selectedConversationId, delivered.sources ?? delivered.facts?.sources ?? [], delivered.tabId);
  const source = answerSources.get(answer);

  if (source) void source.then(context => attachSourceCitations(answer, context, delivered?.sources ?? delivered?.facts?.sources));
}

function placeTaskCardAfter(answer: HTMLElement): void {
  const card = Array.from(messagesEl.querySelectorAll<HTMLElement>(".ai-task-card")).pop();

  if (!card || !(card.compareDocumentPosition(answer) & Node.DOCUMENT_POSITION_FOLLOWING)) return;

  for (let node = card.nextElementSibling; node && node !== answer; node = node.nextElementSibling) {
    if (node.classList.contains("user")) return;
  }

  answer.after(card);
}

function syncAnswerTime(answer: HTMLElement): void {
  for (let node = answer.previousElementSibling; node && !node.matches(".msg.user"); node = node.previousElementSibling) {
    if (node.matches("details.run-steps.done")) {
      setAnswerTime(answer, node.querySelector(".run-time")?.textContent ?? "");

      return;
    }
  }
}

function attachDeliverySources(answer: HTMLElement, delivery: UserDelivery): void {
  attachAnswerSources(answer, delivery.sources ?? delivery.facts?.sources);
}

const PLACEHOLDER_IDLE = "说说你想完成什么…";

const PLACEHOLDER_NO_MODEL = "也可以先写下想做的事，连上模型后自动发…";

const PLACEHOLDER_PICKING = "点网页上的一块，加到这里。Esc 退出";

const PLACEHOLDER_RUNNING = "补充或改方向…";
const PLACEHOLDER_QUOTES = "还有要一起说的吗（可不写）";

let sendShortcut: SendShortcut = DEFAULT_SEND_SHORTCUT;

const sendShortcutText = (): string => sendShortcutLabel(sendShortcut, navigator.platform);

const userTakeoverPlaceholder = (): string => `补充要求，按 ${sendShortcutText()} 保存。点「交还」后生效`;

const PLACEHOLDER_DRAINING = "正在接管，助手不再做新的操作。";

const PLACEHOLDER_PARTIAL = "部分页面已交还。其余页面仍归你。";

DOMPurify.addHook("afterSanitizeAttributes", (node) => {
  if (node.tagName === "A") {
    node.setAttribute("target", "_blank");
    node.setAttribute("rel", "noopener noreferrer");
  }
});

const PANEL_HTML = { FORBID_TAGS: ["style", "link", "meta", "base", "form", "iframe", "object", "embed", "foreignObject", "dialog"], FORBID_ATTR: ["style"] };

const DECLINED_ANSWER = '<div class="gen-card send-declined-card"><div class="gc-actions"><button type="button" class="gc-btn primary" data-card-say="现在发送吧">现在发送吧</button></div></div>';

function renderFor(answer: HTMLElement): (text: string) => string {
  const sources = sourcesForAnswer(answer);
  return text => renderMarkdown(text, sources);
}

function renderMarkdown(text: string, sources: AnswerSourceMap = sourceTurns.current): string {
  try {
    // WHY: 放在最后：引用和算出的数值此时已经还原，格子长短按用户看到的字算。
    return withReadableTables(hideTabIdsInHtml(DOMPurify.sanitize(renderAnswerHtml(text, renderMarkdownHtml, sources), PANEL_HTML)));
  } catch (error) {
    // WHY: 一条回答排版失败若往外抛，重开侧栏时它后面的整段对话都不会显示；退回纯文字。
    console.error("answer render failed", error);
    const plain = document.createElement("p");
    plain.innerText = text;

    return plain.outerHTML;
  }
}

const app = document.getElementById("app")!;

app.innerHTML = `
  <header id="topbar">
    <button id="conversation-switcher" type="button" aria-haspopup="dialog" aria-controls="conversation-menu" aria-expanded="false" title="切换会话">新会话</button>
    <div id="status-pill" class="activity-island" title="当前连接与执行状态">
      <span id="status-dot" class="dot island-pulse-dot"></span>
      <span id="status-text">未连接</span>
    </div>
    <button id="conversation-rename" type="button" aria-label="重命名会话" title="重命名会话"></button>
    <button id="conversation-delete" type="button" aria-label="删除会话" title="删除会话"></button>
    <button id="conversation-new" type="button" aria-label="新会话" title="新会话">＋</button>
    <button id="memory-open" type="button" title="看、改、删助手记住的事" aria-haspopup="dialog" aria-expanded="false">记忆</button>
    <button id="header-more" type="button" popovertarget="header-menu" aria-label="更多选项" title="更多选项"></button>
    <div id="header-menu" popover="auto" aria-label="更多功能">
      <button id="popout-open" type="button"><span>浮在页面上</span></button>
      <button id="model-settings-open" type="button"><span>模型与语音</span></button>
      <button id="reading-settings-btn" type="button"><span>外观</span></button>
    </div>
  </header>
  <div id="ghost-bar" aria-label="直接操作当前页" hidden></div>
  <div id="task-strip" aria-label="当前会话与结果">
    <div id="task-result-card" hidden>
      <div id="task-result-primary"></div>
      <div id="task-result-secondary"></div>
    </div>
  </div>
  <button id="conversation-shade" type="button" aria-label="关闭会话列表" hidden></button>
  <div id="conversation-menu" role="dialog" aria-label="切换会话" hidden></div>
  <button id="memory-shade" type="button" aria-label="关闭记忆" hidden></button>
  <section id="memory-drawer" role="dialog" aria-label="记忆" aria-modal="false" hidden>
    <div class="memory-drawer-head">
      <div>
        <h2 id="memory-title">记忆</h2>
      </div>
      <button id="memory-close" type="button">关闭</button>
    </div>
    <label id="memory-search-field" class="memory-search-field">
      <span id="memory-search-icon" aria-hidden="true"></span>
      <input id="memory-search" type="search" placeholder="搜索记忆和过往任务" aria-label="搜索记忆和过往任务" autocomplete="off">
    </label>
    <div id="knowledge-body">
      <div id="memory-asks-host"></div>
      <details id="site-note-management"><summary>站点用法</summary><button id="site-note-refresh" type="button">刷新</button><div id="site-note-management-body"></div></details>
      <div id="memory-body"></div>
    </div>
  </section>
  <div id="marginalia-rail" aria-label="段落提示" hidden></div>
  <div id="messages-frame">
    <div id="messages">
      <div id="resume-entry-root"></div>
    </div>
    <div class="scroll-fade" data-edge="top" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></div>
    <div class="scroll-fade" data-edge="bottom" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></div>
  </div>
  <section id="starter" aria-label="开始方式">
    <canvas id="starter-glow" aria-hidden="true"></canvas>
    <p id="starter-brand"></p>
    <canvas id="starter-orb" aria-hidden="true"></canvas>
    <p id="starter-title"></p>
    <p id="starter-sub"></p>
  </section>
  <div class="composer-dock-wrap">
    <div id="attach-menu" class="action-menu-popover" role="menu" aria-label="添加与设置" hidden>
      <button type="button" role="menuitem" tabindex="-1" class="action-menu-item pressable" id="menu-action-upload" title="PDF、Word、Excel、PPT、CSV、文本和代码文件，以及图片。文件在本机读成文字再交给助手，也可以直接拖进输入框。">
        <span class="action-menu-item-icon" data-icon="upload"></span>
        <span class="action-menu-item-text"><span class="action-menu-item-label">添加文件或图片</span><span class="action-menu-item-sub">PDF、Word、Excel 等</span></span>
      </button>
      <button type="button" role="menuitem" tabindex="-1" class="action-menu-item pressable" id="menu-action-screenshot" title="只截当前网页中可见的部分。">
        <span class="action-menu-item-icon" data-icon="camera"></span>
        <span class="action-menu-item-label">页面截图</span>
      </button>
      <hr />
      <div role="group" aria-labelledby="marginalia-menu-label">
      <p class="composer-menu-label" id="marginalia-menu-label" title="显示当前段落的原文或解释。">段落提示</p>
      <button type="button" class="action-menu-radio" role="menuitemradio" tabindex="-1" data-marginalia="off">关闭</button>
      <button type="button" class="action-menu-radio" role="menuitemradio" tabindex="-1" data-marginalia="source">原文摘录</button>
      <button type="button" class="action-menu-radio" role="menuitemradio" tabindex="-1" data-marginalia="ai">解释段落<span>让助手解释正在读的段落。这会把段落发给模型</span></button>
      </div>
      <hr />
      <button id="voice-diagnostics-open" class="action-menu-radio" type="button" role="menuitem" tabindex="-1">语音诊断</button>
    </div>
    <input type="file" id="file-input" multiple hidden />
    <select id="marginalia-mode" aria-label="段落提示模式" hidden><option value="off">关闭</option><option value="source">原文摘录</option><option value="ai">解释段落 · 会发给模型</option></select>
    <div id="confirm-dock" hidden></div>
    <p id="confirm-announce" class="sr-only" role="status"></p>
    <div id="task-bar-root"></div>
    <div id="composer" class="composer-glass-dock">
      <div id="materials-tray-root"></div>
      <div id="ask-cite" hidden>
        <span id="ask-cite-host"></span>
        <span id="ask-cite-text"></span>
        <button type="button" id="ask-cite-close" aria-label="去掉这段引用" title="去掉这段引用">×</button>
      </div>
      <div id="attachments-strip" class="attachments-strip" hidden></div>
      <div id="quote-strip" aria-label="引用的话" hidden></div>
      <p id="handoff-banner" hidden role="status"></p>
      <div id="mention-strip" class="mention-strip" hidden></div>
      <textarea id="input" rows="1" placeholder="${PLACEHOLDER_IDLE}"></textarea>
      <div id="composer-bar">
        <div id="composer-bar-inner">
          <button id="attach-btn" class="composer-icon-btn" type="button" title="添加文件或截图" aria-label="添加文件或截图" aria-haspopup="menu" aria-expanded="false" aria-controls="attach-menu"></button>
          <button id="pick-btn" class="composer-icon-btn" type="button" title="从网页选取" aria-label="从网页选取" aria-pressed="false"></button>
          <button id="translate-btn" class="composer-icon-btn" type="button" title="翻译这一页（⌥T），再点一次还原" aria-label="翻译这一页" aria-pressed="false"></button>
          <button id="takeover-btn" type="button" title="接管：助手暂停，由你操作页面。操作完，点「交还」。" hidden>接管</button>
          <span id="composer-spacer"></span>
        </div>
        <button type="button" id="starter-connect">连接模型</button>
        <button id="steer-send-btn" type="button" title="发出插话（Enter）" aria-label="发出插话" hidden></button>
        <button id="send-btn" class="kinetic-morph-button" type="button" title="发送（Enter）">
          <span class="morph-icon-send"></span>
          <span class="morph-icon-stop"></span>
        </button>
      </div>
    </div>
  </div>
  <div id="open-threads-slot"></div>
`;

const headerMore = document.getElementById("header-more") as HTMLButtonElement;

const headerMenu = document.getElementById("header-menu")!;

headerMore.append(icon(Ellipsis));

headerMore.addEventListener("click", (event) => {
  headerMenu.classList.toggle("keyboard-open", event.detail === 0);
});

headerMenu.addEventListener("click", (event) => {
  if (!(event.target as Element).closest("button")) return;
  headerMenu.hidePopover();

  if (headerMenu.contains(document.activeElement)) headerMore.focus();
});

mountReadingSettings({
  app,
  trigger: document.getElementById("reading-settings-btn") as HTMLButtonElement,
  returnFocus: headerMore,
});

const statusDot = document.getElementById("status-dot") as HTMLElement;

const statusText = document.getElementById("status-text")!;

const messagesEl = document.getElementById("messages")!;

const uiRunTracker = createUiRunTracker();
let lastCompletedAssistant: { el: HTMLElement; runId: string | null } | null = null;
const resolveUiRunId = (runId?: string | null): string | null => runId ?? uiRunTracker.activeRunId() ?? uiRunTracker.lastRunId();

const answerSeen = createAnswerSeenObserver({
  root: messagesEl,
  isDocumentHidden: () => document.hidden,
  onSeen: ({ runId, elapsedSinceDoneMs, deliveryId, kind }) => {
    uiEvent("ui_answer_seen", {
      elapsedSinceDoneMs,
      ...(deliveryId ? { deliveryId } : {}),
      ...(kind ? { kind } : {}),
    }, runId);
  },
});

function observeAnswerElement(el: HTMLElement, meta: { runId?: string | null; deliveryId?: string; kind?: string }): void {
  if (isReplayingHistory()) return;
  const runId = resolveUiRunId(meta.runId);
  if (!runId) return;
  answerSeen.observe(el, {
    runId,
    doneAt: Date.now(),
    ...(meta.deliveryId ? { deliveryId: meta.deliveryId } : {}),
    ...(meta.kind ? { kind: meta.kind } : {}),
  });
}

function observeDeliveredAnswer(delivery: UserDelivery, el: HTMLElement): void {
  if ((delivery.kind === "reply" || delivery.kind === "finding") && delivery.text.trim()) {
    observeAnswerElement(el, { runId: delivery.runId, deliveryId: delivery.id, kind: delivery.kind });
  }
}

function trackLiveRunEvent(ev: AgentUiEvent, runId?: string | null): void {
  if (isReplayingHistory()) return;
  if (ev.kind === "agent_start") {
    lastCompletedAssistant = null;
    uiRunTracker.onRunStart(runId ?? conversations.get(selectedConversationId)?.runId);
  } else if (ev.kind === "tool_start") {
    lastCompletedAssistant = null;
  } else if (ev.kind === "agent_end") {
    if (lastCompletedAssistant?.el.isConnected) {
      observeAnswerElement(lastCompletedAssistant.el, { runId: lastCompletedAssistant.runId ?? runId, kind: "assistant" });
    }
    lastCompletedAssistant = null;
    uiRunTracker.onRunEnd(runId);
  } else if (ev.kind === "run_stopped") {
    lastCompletedAssistant = null;
    uiRunTracker.onRunEnd(runId);
  }
}

const chapters = mountChapters(messagesEl, document.getElementById("messages-frame")!, () => { pinned = false; });

const composerEl = document.getElementById("composer") as HTMLElement;

const inputEl = document.getElementById("input") as HTMLTextAreaElement;
const refreshCaret = mountComposerCaret(inputEl);

const sendBtn = document.getElementById("send-btn") as HTMLButtonElement;

sendBtn.disabled = true;

const ghostBar = createGhostBar(document.getElementById("ghost-bar")!);

installChromeQuiet({
  input: inputEl,
  messages: messagesEl,
  faded: () => ["#conversation-switcher", "#conversation-rename", "#conversation-delete", "#conversation-new", "#memory-open", "#header-more", "#attach-btn"].flatMap(selector => Array.from(document.querySelectorAll<HTMLElement>(selector))),
  hoverZone: "#topbar:hover, #composer-bar:hover",
  menuOpen: () => !!document.querySelector("#header-menu:popover-open") || ["conversation-menu", "attach-menu", "memory-drawer"].some(id => document.getElementById(id)?.hidden === false),
});

const slashSkills = mountSlashSkills({
  composerEl, inputEl,
  run: (text) => { inputEl.value = text; inputEl.dispatchEvent(new Event("input")); sendInput(); },
  runOperation: (operation, input) => {
    const tabId = activeTabContext()?.tabId;
    const run = () => showSkillResult(operation, input, tabId);
    if (!onBlankPage()) run();
    else if (!startOnBlank({ kind: "skill", run })) noticeSendFailed();
  },
  openTool: (tool) => {
    markFreshApp();
    const card = addMsg("msg assistant markdown", "");
    card.innerHTML = renderMarkdown(appMarkup(tool));
    scrollToEnd();
  },
  verifiedRequest: isLatestVerifiedRequest,
});
function showSkillResult(operation: SkillOperationSummary, input: Record<string, unknown>, tabId?: number): void {
  const card = addMsg("msg assistant skill-operation-result", "");
  card.dataset.skillId = operation.id;
  const paint = (msg?: Extract<ServerMessage, { type: "skill_operation_run_result" }>): void => {
    card.replaceChildren();
    const head = document.createElement("div");
    head.className = "skill-operation-result-head";
    const title = document.createElement("strong");
    title.textContent = operation.name;
    const meta = document.createElement("span");
    meta.textContent = "直接运行 · 未调用模型";
    head.append(title, meta);
    const body = document.createElement("pre");
    if (!msg) body.textContent = "正在读取当前页面…";
    else if (!msg.ok) {
      card.dataset.state = "error";
      body.textContent = `没有运行成功：${plainError(msg.error, "连接中断，请再试一次。")}`;
    } else if (!msg.result || msg.result.status !== "observed" && msg.result.status !== "empty") {
      card.dataset.state = "error";
      body.textContent = `没有运行成功：${plainError(msg.result && "reason" in msg.result ? msg.result.reason : "", "没有取得结果")}`;
    } else {
      const result = msg.result;
      card.dataset.state = result.status;
      body.textContent = skillResultText(result.data);
      if (result.status === "empty") meta.textContent += " · 没有读到内容";
    }
    card.append(head, body);
    const repair = msg?.result && "repairStep" in msg.result ? msg.result.repairStep : undefined;
    if (repair !== undefined) {
      const button = document.createElement("button");
      button.className = "pskill-btn";
      button.type = "button";
      button.textContent = "指出正确位置";
      button.onclick = () => slashSkills.repairOperation(operation.id, repair);
      card.append(button);
    }
    scrollToEnd();
  };
  paint();
  if (!runSkillOperation(operation.id, input, tabId, paint)) paint({ type: "skill_operation_run_result", requestId: "", ok: false, error: "助手没连上，请再试一次。" });
}

connectSkillOperations(msg => {
  if (!onBlankPage() || msg.type !== "skill_demonstration") return send(msg);
  const fail = () => receiveSkillMessage({ type: "skill_demonstration_result", requestId: msg.requestId, error: "未能连接会话，请重试。" });
  return startOnBlank({ kind: "skill", run: () => { if (!send(msg)) fail(); }, fail });
});
onSkillOperationsChange(() => {
  for (const button of messagesEl.querySelectorAll<HTMLButtonElement>(".skill-undo[data-skill-id]")) paintSkillUndo(button);
});

function paintSkillUndo(button: HTMLButtonElement): void {
  if (!skillOperationsLoaded()) return;
  const kept = knownSkillOperations().some(item => item.id === button.dataset.skillId);
  button.textContent = kept ? "撤销" : "已撤销";
  button.disabled = !kept;
}

function isLatestVerifiedRequest(bubble: HTMLElement): boolean {
  const runs = [...messagesEl.querySelectorAll<HTMLElement>("details.run-steps")]
    .filter(item => item.querySelector('.run-check[data-tone="ok"]') && !item.querySelector(".chip[data-skill-write]"));
  const endedAt = Number(runs.at(-1)?.dataset.endedAt);

  if (!Number.isFinite(endedAt) || Date.now() - endedAt > 30 * 60_000) return false;
  const run = runs.at(-1);

  for (let node = run?.previousElementSibling; node; node = node.previousElementSibling) {
    if (node.matches(".msg.user")) return node === bubble;
  }

  return false;
}

const tabMentions = mountTabMentions({
  composerEl,
  inputEl,
  stripEl: document.getElementById("mention-strip")!,
  onChange: () => {
    saveDraft();
    materialsTray?.sync();
  },
});

const answerCommand = mountAnswerCommand({
  inputEl,
  enterActsOnAnswer: () => sendShortcut === "enter" && !attachments.quotes().length,
  latestAnswer: () => document.querySelector<HTMLElement>(".msg.assistant.answer-latest"),
  saveSkill: (text) => slashSkills.saveFromText(text),
  continueInNew: (text) => {
    if (hasConversation() && creation.phase === "idle") requestNewConversation(`接着刚才：${text}`);
  },
});

document.addEventListener("answer-command", (event) => {
  const answer = (event.target as HTMLElement | null)?.closest<HTMLElement>(".msg.assistant");
  answerCommand.open(answer);
});

const takeoverBtn = document.getElementById("takeover-btn") as HTMLButtonElement;

const attachmentsStrip = document.getElementById("attachments-strip") as HTMLElement;

const attachBtn = document.getElementById("attach-btn") as HTMLButtonElement;
attachBtn.append(icon(Plus, { "aria-hidden": "true" }));

const attachMenu = document.getElementById("attach-menu") as HTMLElement;

document.getElementById("composer-bar")!.addEventListener("mousedown", (event) => {
  if (event.button !== 0 || !(event.target instanceof Element) || event.target.closest("button")) return;
  event.preventDefault();
  inputEl.focus();
});

const fileInput = document.getElementById("file-input") as HTMLInputElement;

let attachments!: AttachmentsManager;
let materialsTray: MaterialsTray | null = null;

const askCiteEl = document.getElementById("ask-cite") as HTMLElement;

const askCiteHost = document.getElementById("ask-cite-host") as HTMLElement;

const askCiteText = document.getElementById("ask-cite-text") as HTMLElement;

const askCiteClose = document.getElementById("ask-cite-close") as HTMLButtonElement;

let pendingAsk: PendingAsk | null = null;

let selectedConversationId = "default";
let issuedSelection = 0;
let cancelPendingKeySaves = (): void => {};
let dictationUI: ReturnType<typeof mountDictation> | undefined;

const PANEL_CONVERSATION_KEY = "sideagent-panel-conversation";
let startupFloatConversation: string | undefined;

if (popoutConversation) {
  try { if (isFloat || !sessionStorage.getItem(PANEL_CONVERSATION_KEY)) sessionStorage.setItem(PANEL_CONVERSATION_KEY, popoutConversation); } catch {  }
}

type PanelAvailability = "selecting_offline" | "selecting_connected" | "ready" | "selected_offline";
let availability: PanelAvailability = "selecting_offline";
const hasConversation = () => availability === "ready" || availability === "selected_offline";
const hasTransport = () => availability === "ready" || availability === "selecting_connected";

function setTransportConnected(connected: boolean): void {
  if (hasConversation()) availability = connected ? "ready" : "selected_offline";
  else availability = connected ? "selecting_connected" : "selecting_offline";
}

const completedConversations = new Set<string>();

type ConversationCreation = { phase: "idle" } | {
  // WHY: pending 是“只摆了空白首页、还没真建”的状态。发出第一句话才建，没发就走不留空会话。
  phase: "pending" | "send_when_created";
  id: string;
};
let creation: ConversationCreation = { phase: "idle" };

function takeConversationCreation(id: string) {
  if (creation.phase === "idle" || creation.id !== id) return null;
  const completed = creation;
  creation = { phase: "idle" };
  return completed;
}

type BootDecision = { phase: "pending" | "decided" } | { phase: "retry_scheduled"; timer: ReturnType<typeof setTimeout> };
let bootDecision: BootDecision = { phase: "pending" };
let bootInheritedId: string | null = null;

let bootCreateTimer: ReturnType<typeof setTimeout> | null = null;

const BOOT_DECISION_TIMEOUT_MS = 6_000;

const BOOT_IDLE_NEW_SESSION_MS = 30 * 60_000;

const BOOT_CREATE_FALLBACK_MS = 4_000;

const conversations = new Map<string, ConversationSummary>();

const receiptMessages = new Map<string, HTMLElement>();

const receiptForks = new Map<string, { request: TaskActionRequest; resolve: () => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();

const receiptForkPromises = new Map<string, Promise<void>>();

function forkReceipt(receipt: TaskReceipt): Promise<void> {
  const key = `${receipt.conversationId}:${receipt.requestId}`;
  const existing = receiptForkPromises.get(key);

  if (existing) return existing;

  if (!receipt.newConversationRequest) return Promise.reject(new Error('缺少原请求，请重新输入。'));
  const request = structuredClone(receipt.newConversationRequest);
  const creationId = crypto.randomUUID();

  const promise = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { receiptForks.delete(creationId); reject(new Error('新会话可能没有建好，原来的消息没有发出。打开会话列表看一下。')); }, 15000);
    receiptForks.set(creationId, {request, resolve, reject, timer});

    if (!send({type:'conversation_create',requestId:creationId})) {
      clearTimeout(timer); receiptForks.delete(creationId); reject(new Error('连接已断开，原请求未发送。'));
    }
  });

  receiptForkPromises.set(key,promise);
  void promise.catch(() => receiptForkPromises.delete(key));

  return promise;
}

const conversationSwitcher = document.getElementById("conversation-switcher") as HTMLButtonElement;

const conversationNew = document.getElementById("conversation-new") as HTMLButtonElement;
const conversationRename = document.getElementById("conversation-rename") as HTMLButtonElement;
const conversationDelete = document.getElementById("conversation-delete") as HTMLButtonElement;

const conversationMenu = document.getElementById("conversation-menu")!;

const conversationShade = document.getElementById("conversation-shade") as HTMLButtonElement;

const memoryOpen = document.getElementById("memory-open") as HTMLButtonElement;

const memoryShade = document.getElementById("memory-shade") as HTMLButtonElement;

const memoryDrawer = document.getElementById("memory-drawer") as HTMLElement;

const memoryClose = document.getElementById("memory-close") as HTMLButtonElement;

const memoryTitle = document.getElementById("memory-title") as HTMLElement;

const memoryBody = document.getElementById("memory-body") as HTMLElement;

type ConversationDraft = { text: string; attachments: Attachment[]; ask: PendingAsk | null; pages?: MentionedTab[] };

const DRAFT_CACHE_LRU_MAX = 8;

const draftFingerprints = new LruMap<string, string>(16);

const conversationDrafts = new LruMap<string, ConversationDraft>(
  DRAFT_CACHE_LRU_MAX,
  id => {
    draftFingerprints.delete(id);
    if (attachments && attachments.reading(id) === 0) attachments.forget(id);
  },
  id => id !== selectedConversationId && (!attachments || attachments.reading(id) === 0),
);

const activeConversationObjectUrls = new Set<string>();
const inflightAttachmentWrites = new Map<string, Promise<void>>();

function trackConversationObjectUrl(blob: Blob): string {
  const url = URL.createObjectURL(blob);
  activeConversationObjectUrls.add(url);

  return url;
}

function releaseConversationObjectUrl(url: string): void {
  if (!activeConversationObjectUrls.delete(url)) return;
  URL.revokeObjectURL(url);
}

function revokeConversationObjectUrls(): void {
  for (const url of activeConversationObjectUrls) URL.revokeObjectURL(url);
  activeConversationObjectUrls.clear();
}

function queueAttachmentBlobSave(conversationId: string, id: string, mimeType: string, dataBase64: string, thumbnail?: string): Promise<void> {
  const key = `${conversationId}\0${id}`;
  const write = writeUserAttachmentBlob(conversationId, { id, mimeType, dataBase64, thumbnail }).then(() => {}, () => {}).finally(() => {
    if (inflightAttachmentWrites.get(key) === write) inflightAttachmentWrites.delete(key);
  });
  inflightAttachmentWrites.set(key, write);

  return write;
}

async function openAttachmentOriginal(conversationId: string, blobKey: string): Promise<void> {
  const key = `${conversationId}\0${blobKey}`;
  await inflightAttachmentWrites.get(key);
  const stored = await readUserAttachmentBlob(conversationId, blobKey).catch(() => undefined);
  if (!stored) return;
  const url = URL.createObjectURL(stored.blob);
  window.open(url, "_blank");
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function bindUserAttachmentThumb(
  img: HTMLImageElement,
  att: Extract<Attachment, { type: "image" }>,
  conversationId: string,
): void {
  const blobKey = att.blobId ?? att.id;
  if (att.dataBase64) void queueAttachmentBlobSave(conversationId, blobKey, att.mimeType, att.dataBase64, att.thumbnail);

  if (att.thumbnail) {
    img.src = att.thumbnail;
    return;
  }

  if (att.dataBase64) {
    const blob = base64ToBlob(att.dataBase64, att.mimeType);
    const tempUrl = trackConversationObjectUrl(blob);
    img.src = tempUrl;
    void makeImageThumbnail(blob).then(thumb => {
      if (!thumb || !img.isConnected) return;
      img.src = thumb;
      releaseConversationObjectUrl(tempUrl);
    });
    return;
  }

  const key = `${conversationId}\0${blobKey}`;
  void Promise.resolve(inflightAttachmentWrites.get(key))
    .then(() => readUserAttachmentBlob(conversationId, blobKey))
    .then(async stored => {
      if (!stored || !img.isConnected || selectedConversationId !== conversationId) return;
      const thumb = stored.thumbnail ?? await makeImageThumbnail(stored.blob);
      if (!img.isConnected || selectedConversationId !== conversationId) return;
      img.src = thumb ?? trackConversationObjectUrl(stored.blob);
    })
    .catch(() => {});
}

let restoringDraft = false;

let draftRevision = 0;

let currentDraftReady = false;
let draftRestoreGeneration = 0;

let draftWrites = Promise.resolve();
const readDraftGeneration = async (): Promise<string> => {
  const value = (await chrome.storage.session.get(DRAFT_GENERATION))[DRAFT_GENERATION];
  return typeof value === "string" ? value : "";
};
let draftGeneration = readDraftGeneration();
let observedClearGeneration: string | null = null;
void draftGeneration.then(gen => {
  if (observedClearGeneration === null) observedClearGeneration = gen;
});
chrome.storage.session.onChanged.addListener(changes => {
  const next = typeof changes[DRAFT_GENERATION]?.newValue === "string" ? changes[DRAFT_GENERATION].newValue : "";
  if (!next || next === observedClearGeneration) return;
  observedClearGeneration = next;
  handleChatHistoryCleared(ensureClearedConversations([]), "default");
});

const DRAFT_KEY = "sideagent_conversation_draft:";

const DRAFT_ATTACHMENTS_KEY = "sideagent_conversation_draft_attachments:";

const draftAttachmentKeys = (draft: ConversationDraft): string[] => draft.attachments.map(a => a.type === "quote" ? `${a.id}:${a.note ?? ""}` : a.id);

const draftFingerprint = (draft: ConversationDraft): string => JSON.stringify({ ...draft, attachments: draftAttachmentKeys(draft) });

// WHY: 同一窗口重开侧栏时保留未发内容。空白页没有会话编号，不能与另一个窗口共用草稿。
const blankDraftKey = targetWindowId().then(id => id == null ? null : BLANK_DRAFT_PREFIX + id).catch(() => null);

function enqueueDraftWrite(write: () => Promise<void>): void {
  const generation = draftGeneration;
  draftWrites = draftWrites.catch(() => {}).then(() => navigator.locks.request(DRAFT_GENERATION, { mode: "shared" }, async () => {
    if (generation !== draftGeneration || await generation !== await readDraftGeneration()) return;
    await write();
  })).catch(() => { addMsg("msg error", "草稿未能保存，关闭侧栏前请先复制内容。"); });
}

function savedBlankDraft(value: unknown): { draft: Partial<ConversationDraft>; active: boolean } | null {
  if (!value || typeof value !== "object" || !("draft" in value)) return null;
  const draft = value.draft;
  if (!draft || typeof draft !== "object" || !("text" in draft) || typeof draft.text !== "string") return null;
  return { draft: draft as Partial<ConversationDraft>, active: "active" in value && value.active === true };
}

function writeBlankDraft(draft?: ConversationDraft, active = true): void {
  enqueueDraftWrite(async () => {
    const key = await blankDraftKey;
    if (!key) return;
    if (!draft || !(draft.text || draft.attachments.length || draft.ask || draft.pages?.length)) {
      await chrome.storage.session.remove(key);
      return;
    }
    await chrome.storage.session.set({ [key]: { draft, active } });
  });
}

function writeDraft(id: string, draft: ConversationDraft, withAttachments: boolean): void {
  const { attachments: atts, ...rest } = draft;
  enqueueDraftWrite(() => chrome.storage.local.set({ [DRAFT_KEY + id]: rest, ...(withAttachments ? { [DRAFT_ATTACHMENTS_KEY + id]: atts } : {}) }));
}

function saveDraft(): void {
  if (restoringDraft || !attachments) return;
  const id = selectedConversationId;
  const draft: ConversationDraft = { text: inputEl.value, attachments: attachments.getAttachments(), ask: pendingAsk, pages: tabMentions.items() };
  const fingerprint = draftFingerprint(draft);
  const previous = draftFingerprints.get(id);

  if (previous === fingerprint) return;
  const attachmentsChanged = !previous || JSON.parse(previous).attachments.join() !== draftAttachmentKeys(draft).join();
  draftRevision += 1;
  connectDraft = null;
  draftFingerprints.set(id, fingerprint);
  conversationDrafts.set(id, draft);
  if (creation.phase !== "idle" && creation.id === id) return writeBlankDraft(draft);
  writeDraft(id, draft, attachmentsChanged);
}

async function restoreDraft(id: string): Promise<void> {
  const revision = draftRevision;
  const generation = ++draftRestoreGeneration;
  let draft = conversationDrafts.get(id);

  if (!draft) {
    const blankKey = creation.phase !== "idle" && creation.id === id ? await blankDraftKey : null;
    const stored = blankKey ? await chrome.storage.session.get(blankKey)
      : await chrome.storage.local.get([DRAFT_KEY + id, DRAFT_ATTACHMENTS_KEY + id]);

    if (generation !== draftRestoreGeneration || selectedConversationId !== id) return;
    if (revision !== draftRevision) {
      finishDraftRestore(id);
      return;
    }
    const blank = blankKey ? savedBlankDraft(stored[blankKey]) : null;
    const saved = blank?.draft ?? stored[DRAFT_KEY + id] as Partial<ConversationDraft> | undefined;
    const atts = stored[DRAFT_ATTACHMENTS_KEY + id] ?? saved?.attachments;
    draft = saved || atts ? { text: "", ask: null, ...saved, attachments: Array.isArray(atts) ? atts : [] } : undefined;
    if (blankKey && draft) {
      conversationDrafts.set(id, draft);
      if (!blank?.active) writeBlankDraft(draft);
    }
  }

  if (selectedConversationId !== id) return;
  restoringDraft = true;

  try {
    inputEl.value = typeof draft?.text === "string" ? draft.text : "";
    pagePicker?.stop();
    attachments.restore(draft?.attachments ?? [], id);
    tabMentions.restore(Array.isArray(draft?.pages) ? draft.pages : []);
    pendingAsk = draft?.ask ?? null;

    if (pendingAsk) applyPendingAsk(pendingAsk);
    else askCiteEl.hidden = true;
    autoResize();
    draftFingerprints.set(id, draftFingerprint({ text: inputEl.value, attachments: attachments.getAttachments(), ask: pendingAsk, pages: tabMentions.items() }));
  } finally { restoringDraft = false; }
  finishDraftRestore(id);
}

function finishDraftRestore(id: string): void {
  currentDraftReady = true;
  updateStarterVisibility();
  for (const message of fileErrorsElsewhere.get(id) ?? []) addMsg("msg error", message);
  fileErrorsElsewhere.delete(id);
  const target = sendAfterRead.get(id)?.target;
  if (target) reviseTask(target);
  sendWhenRead(id);
}

function starterReady(): boolean {
  return historyPrimed && currentDraftReady;
}

let takingNudgeDraft = false;

async function takeNudgeDraft(): Promise<void> {
  if (!starterReady() || takingNudgeDraft) return;
  const generation = draftGeneration;
  takingNudgeDraft = true;
  let text = "";

  try {
    text = String((await chrome.storage.session.get(NUDGE_DRAFT_KEY))[NUDGE_DRAFT_KEY] ?? "").trim();
    await chrome.storage.session.remove(NUDGE_DRAFT_KEY);
  } finally { takingNudgeDraft = false; }

  if (!text || generation !== draftGeneration) return;
  appendToDraft(text);
}

function appendToDraft(text: string): void {
  inputEl.value = inputEl.value.trim() ? `${inputEl.value.trimEnd()}\n${text}` : text;
  inputEl.dispatchEvent(new Event("input"));
  inputEl.focus();
  inputEl.setSelectionRange(inputEl.value.length, inputEl.value.length);
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "session" && changes[NUDGE_DRAFT_KEY]?.newValue) void takeNudgeDraft();
  if (area === "local" && Object.keys(changes).some(key => key === INPROC_FAST_CONFIG_KEY || key.startsWith(INPROC_CREDENTIAL_PREFIX))) {
    clearFastModelAlert(true);
  }
});

let fastModelAlertEl: HTMLElement | null = null;
let seenFastAlertSignature: string | null = null;
const fastAlertReady = chrome.storage.session.get(FAST_MODEL_ALERT_SEEN_KEY)
  .then(stored => {
    const raw = stored[FAST_MODEL_ALERT_SEEN_KEY];
    if (typeof raw === "string" && raw) seenFastAlertSignature = raw;
  })
  .catch(() => {});

function clearFastModelAlert(resetSeen = false): void {
  fastModelAlertEl?.remove();
  fastModelAlertEl = null;
  if (resetSeen) {
    seenFastAlertSignature = null;
    void chrome.storage.session.remove(FAST_MODEL_ALERT_SEEN_KEY).catch(() => {});
  }
}

function presentFastModelAlert(alert: FastModelAlert | null): void {
  if (!alert) {
    clearFastModelAlert(true);
    return;
  }
  if (seenFastAlertSignature === alert.signature) return;
  seenFastAlertSignature = alert.signature;
  void chrome.storage.session.set({ [FAST_MODEL_ALERT_SEEN_KEY]: alert.signature }).catch(() => {});
  clearFastModelAlert(false);
  const noticeEl = addMsg("msg notice has-action", "");
  noticeEl.dataset.fastModelAlert = "1";
  const label = document.createElement("span");
  label.textContent = fastModelAlertCopy(alert);
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "notice-continue-btn";
  btn.textContent = "打开设置";
  btn.addEventListener("click", () => {
    void chrome.runtime.openOptionsPage().catch(() => {});
  });
  noticeEl.append(label, btn);
  fastModelAlertEl = noticeEl;
}

chrome.runtime.onMessage.addListener((raw: unknown, sender) => {
  if (sender.id !== chrome.runtime.id || sender.tab || !raw || typeof raw !== "object") return;
  const msg = raw as { type?: unknown; alert?: unknown };
  if (msg.type !== FAST_MODEL_ALERT_EVENT) return;
  const alert = msg.alert === null ? null : isFastModelAlert(msg.alert) ? msg.alert : undefined;
  if (alert === undefined) return;
  void fastAlertReady.then(() => presentFastModelAlert(alert));
});

void fastAlertReady.then(() => chrome.runtime.sendMessage({ type: FAST_MODEL_ALERT_QUERY })).then((reply: unknown) => {
  if (reply && typeof reply === "object" && "alert" in reply && isFastModelAlert((reply as { alert?: unknown }).alert)) {
    presentFastModelAlert((reply as { alert: FastModelAlert }).alert);
  }
}).catch(() => {});

const proactiveCard = installProactiveCard({
  mount: node => { appendToMessages(node); scrollToEnd(); },
  selected: () => selectedConversationId,
  ready: () => starterReady() && conversationEmpty(),
  memory: id => memoryDrawerCtrl.showHabit(id),
  ask: appendToDraft,
});

function updateStarterVisibility(): void {
  app.classList.toggle("starter-ready", starterReady());
  void takeNudgeDraft();
  void proactiveCard.refresh();
  refreshOpenThreads();
}

let modelConnected: boolean | null = null;

let restingPlaceholder = PLACEHOLDER_IDLE;

let pagePicker: PagePicker | null = null;

function setPlaceholder(text = restingPlaceholder): void {
  restingPlaceholder = text;
  inputEl.placeholder = pagePicker?.active ? PLACEHOLDER_PICKING : attachments?.quotes().length ? PLACEHOLDER_QUOTES : text;
}

const idlePlaceholder = () => modelConnected === false ? PLACEHOLDER_NO_MODEL : PLACEHOLDER_IDLE;

function paintStarterModelState(): void {
  const none = modelConnected === false;
  app.classList.toggle("no-model", none);
  document.getElementById("starter-title")!.textContent = none ? "连接模型，继续提问" : "";
  document.getElementById("starter-sub")!.textContent = none ? "选中的内容和问题会保留" : "";
  if (restingPlaceholder === PLACEHOLDER_IDLE || restingPlaceholder === PLACEHOLDER_NO_MODEL) setPlaceholder(idlePlaceholder());
}

const starterConnect = document.getElementById("starter-connect")!;
starterConnect.append(icon(ArrowUpRight));
starterConnect.onclick = () => {
  sendInput();
  void chrome.runtime.openOptionsPage().catch(() => addMsg("msg notice", "设置暂时打不开，请在扩展菜单中打开「选项」。"));
};

let userSentAt = 0;
const resendAfterConnect = new Map<string, { text: string; input?: SubmittedInput; page: Promise<PageContext | undefined>; card: HTMLElement; bubble: HTMLElement | null }>();

let lastSentPage: { requestId: string; input?: SubmittedInput; page: Promise<PageContext | undefined> } | null = null;

let resending: { conversationId: string; text: string; bubble: HTMLElement | null } | null = null;

let modelSaved: boolean | null = null;

let hostReportedModel: boolean | null = null;

function watchLocal(key: string, apply: (value: unknown) => void): void {
  void chrome.storage.local.get(key).then((stored) => apply(stored[key]), () => undefined);
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && key in changes) apply(changes[key]!.newValue);
  });
}

watchLocal(INPROC_CONFIG_KEY, (value) => {
  modelSaved = !!modelConfig(value);

  if (modelSaved && modelConnected === false) { modelConnected = true; paintStarterModelState(); }
});

function noteModelPresence(model: string | undefined, models: ModelOption[] | undefined): void {
  const was = hostReportedModel;
  hostReportedModel = !!model || !!models?.length;
  modelConnected = hostReportedModel || modelSaved === true;
  paintStarterModelState();

  if (bootDecision.phase !== "decided" && !modelConnected && bootInheritedId !== null) resolveBootSession(bootInheritedId, conversations.size > 0);

  if (was !== false || !hostReportedModel) return;
  const draft = connectDraft;
  connectDraft = null;
  if (draft && draft.id === selectedConversationId && draft.revision === draftRevision) {
    if (onBlankPage()) startOnBlank({ kind: "text", input: draft.input });
    else submitInput(draft.input);
    return;
  }
  const pending = resendAfterConnect.get(selectedConversationId);
  resendAfterConnect.clear();

  if (!pending || !pending.card.isConnected) return;
  const conversationId = selectedConversationId;

  void pending.page.then(async (page) => {
    if (conversationId !== selectedConversationId || !pending.card.isConnected) return;
    resending = { conversationId, text: pending.text, bubble: pending.bubble };
    const startedAt = performance.now();
    await playConnectArrival(pending.card, currentModelId ? chipLabel(currentModelId, knownModels) : null, pending.bubble);

    if (conversationId !== selectedConversationId) {
      resending = null;

      return;
    }

    const resend = () => pending.input
      ? submitInput({ ...pending.input, quick: true, context: page }, true)
      : sendInput(pending.text, page);
    if (userSentAt > startedAt || !resend()) {
      resending = null;
      dropPendingMessage(pending.card, pending.bubble);
    }
  });
}

function lastUserBubble(): HTMLElement | null {
  const bubbles = messagesEl.querySelectorAll<HTMLElement>(".msg.user");

  return bubbles[bubbles.length - 1] ?? null;
}

function readEntryRequestId(item: unknown): string | undefined {
  if (!item || typeof item !== "object") return undefined;
  const record = item as { requestId?: unknown; undelivered?: { original?: { type?: unknown; request?: { requestId?: unknown } } } };

  if (typeof record.requestId === "string" && record.requestId) return record.requestId;
  const original = record.undelivered?.original;

  if (original?.type === "task_action" && typeof original.request?.requestId === "string" && original.request.requestId) {
    return original.request.requestId;
  }

  return undefined;
}

function resolveUserEntryRequestId(item: unknown, text: string, restoring: boolean): string | undefined {
  const explicit = readEntryRequestId(item);

  if (explicit) return explicit;

  if (!restoring) {
    for (const pending of unconfirmedSends.values()) {
      if (pending.conversationId === selectedConversationId && pending.text === text && pending.postedOn === channel.port) return pending.requestId;
    }
  }

  return undefined;
}

function bindUserBubbleRequestId(text: string, requestId?: string): HTMLElement | null {
  const bubble = lastUserBubbleFor(text, requestId);

  if (requestId && bubble && !bubble.dataset.requestId) bubble.dataset.requestId = requestId;

  return bubble;
}

function syncReceiptBubbleRequestId(receipt: TaskReceipt): void {
  if (["accepted", "applied", "queued"].includes(receipt.status)) confirmSentText(receipt.text, receipt.requestId);
  if (!receipt.text.trim()) return;
  if (receipt.conversationId !== selectedConversationId && receipt.originConversationId !== selectedConversationId) return;
  bindUserBubbleRequestId(receipt.text, receipt.retryOf ?? receipt.requestId);
}

function lastUserBubbleFor(text: string, requestId?: string): HTMLElement | null {
  const bubbles = messagesEl.querySelectorAll<HTMLElement>(".msg.user");

  if (requestId) {
    for (let i = bubbles.length - 1; i >= 0; i -= 1) {
      const bubble = bubbles[i]!;

      if (bubble.dataset.requestId === requestId) return bubble;
    }
  }

  for (let i = bubbles.length - 1; i >= 0; i -= 1) {
    const bubble = bubbles[i]!;

    if (requestId && bubble.dataset.requestId && bubble.dataset.requestId !== requestId) continue;
    const body = bubble.dataset.sentText ?? bubble.querySelector(".user-msg-text")?.textContent ?? bubble.textContent ?? "";

    if (body.trim() === text.trim()) return bubble;
  }

  return lastUserBubble();
}

function conversationEmpty(): boolean {
  return !Array.from(messagesEl.children).some((child) => {
    if (child.id === "resume-entry-root") return child.childElementCount > 0;
    // WHY: A settled passive memory notice ("好，记住了") in an otherwise empty New Chat must not hide the starter orb and drop the composer to the bottom.
    if (child.classList.contains("memory-ask") && (child as HTMLElement).dataset.state !== "open") return false;
    if (child instanceof HTMLElement && child.dataset.fastModelAlert === "1") return false;

    return true;
  });
}

const collectorCard = mountCollectorCard({ composerEl, inputEl });
const fastActionBanner = mountFastActionBanner({ composerEl, onChanged: () => pageOffers.sync() });
const pageOffers = mountPageOffers({
  composerEl,
  inputEl,
  actions: (url) => slashSkills.pageActions(url),
  ready: () => conversationEmpty(),
  onFastActionRun: (result, url) => fastActionBanner.showRunResult(result, url),
  onOpenCollector: () => collectorCard.open(),
});

let wasEmpty = conversationEmpty();
app.classList.toggle("conversation-empty", wasEmpty);
function syncEmpty(): void {
  const empty = conversationEmpty();
  if (empty === wasEmpty) return;
  app.classList.toggle("conversation-empty", empty);
  if (empty) fastActionBanner.clear();
  wasEmpty = empty;
  pageOffers.sync();
  updateStarterVisibility();
}
// WHY: 只需观察 #messages 直接子节点、resume 容器和直接挂载的 .memory-ask 状态属性，避免流式正文微变动反复触发空态检查与 Chrome IPC。
const emptyObserver = new MutationObserver((records) => {
  for (const rec of records) {
    if (rec.target !== messagesEl) continue;
    for (const node of rec.addedNodes) {
      if (node instanceof HTMLElement && node.classList.contains("memory-ask")) {
        emptyObserver.observe(node, { attributes: true, attributeFilter: ["data-state"] });
      }
    }
  }
  syncEmpty();
});
emptyObserver.observe(messagesEl, { childList: true });
const initialResumeRoot = document.getElementById("resume-entry-root");
if (initialResumeRoot) emptyObserver.observe(initialResumeRoot, { childList: true });

mountComposerGlide(app, document.querySelector<HTMLElement>(".composer-dock-wrap")!, [app, messagesEl, document.getElementById("status-pill")!, sendBtn]);

function isUntitledConversation(summary: Pick<ConversationSummary, "title" | "isUntitled">): boolean {
  return summary.isUntitled ?? summary.title === "新会话"; // WHY: hardcode-ok 兼容旧存档缺失 isUntitled 字段时的未命名会话回退判断
}

function upsertConversation(c: ConversationSummary): void {
  const prev = conversations.get(c.id);
  if (c.id !== selectedConversationId && !c.checkpoint && (c.unread === true || (prev?.state === "running" && c.state === "idle"))) {
    completedConversations.add(c.id);
  }

  if (c.checkpoint || c.unread === false) completedConversations.delete(c.id);
  conversations.set(c.id, c);

  if (c.id === selectedConversationId) {
    noteRunStarted(c.runId);
    uiRunTracker.syncConversation(c);
  }
  syncMessageDeleteAvailability();
}

// WHY: 仅在后台确认列表已从宿主加载完毕时删掉多余会话，防止后台休眠冷启动的空广播闪空本地列表与未读完成标记。
function setConversationList(list: ConversationSummary[], listKnown = true): void {
  for (const id of pruneStaleConversationIds(conversations.keys(), list, listKnown)) {
    conversations.delete(id);
    completedConversations.delete(id);
  }
  for (const c of list) upsertConversation(c);
  syncMessageDeleteAvailability();
}

function applyServerConversationList(list: ConversationSummary[]): void {
  setConversationList(list, list.length > 0);
  renderConversations();
}

function applyConversationsEnvelope(envelope: Extract<BgToPanel, { kind: "conversations" }>): void {
  if (didMissClearGeneration(observedClearGeneration, envelope.clearGeneration)) {
    observedClearGeneration = envelope.clearGeneration;
    handleChatHistoryCleared(ensureClearedConversations(envelope.conversations), "default");

    return;
  }

  if (observedClearGeneration === null && envelope.clearGeneration) observedClearGeneration = envelope.clearGeneration;

  if (envelope.resumeReading) finishBootSession();

  const known = envelope.listKnown === true;
  setConversationList(envelope.conversations, known);

  const nextSelectedId = resolvePanelSelection({
    selectedConversationId: envelope.selectedConversationId,
    selection: envelope.selection,
    issuedSelection,
    listKnown: known,
    knownIds: conversations,
    blankId: creation.phase === "idle" ? null : creation.id,
  });

  if (nextSelectedId === null) {
    renderConversations();
    refreshOpenThreads();
    return;
  }

  if (bootDecision.phase !== "decided") {
    if (isFloat && startupFloatConversation && (!known || conversations.has(startupFloatConversation))) {
      const latest = startupFloatConversation;
      startupFloatConversation = undefined;
      finishBootSession();
      selectConversation(latest);
    } else resolveBootSession(nextSelectedId, known || envelope.conversations.length > 0);
  }
  else if (nextSelectedId !== selectedConversationId || !hasConversation()) {
    selectConversation(nextSelectedId, nextSelectedId !== envelope.selectedConversationId);
  }

  renderConversations();
  refreshOpenThreads();
}

const conversationMenuCtrl = mountConversationMenu({
  switcher: conversationSwitcher,
  menu: conversationMenu,
  shade: conversationShade,
  onBeforeOpen: () => {
    if (!memoryDrawerCtrl.isPastTasksPending()) requestPastTasks();
  },
  onSelect: (id) => selectConversation(id),
  onRename: (id, title) => send({ type: "conversation_rename", conversationId: id, title }),
  onDelete: (id) => send({ type: "conversation_delete", conversationId: id }),
});

conversationRename.append(icon(Pencil));
conversationRename.addEventListener("click", () => conversationMenuCtrl.renameCurrent());
conversationDelete.append(icon(Trash2));
conversationDelete.addEventListener("click", () => conversationMenuCtrl.deleteCurrent());

let indexedPastTasks: readonly TaskHistoryEntry[] | null = null;
let latestTaskByConversation = new Map<string, TaskHistoryEntry>();

function latestTaskFor(id: string): TaskHistoryEntry | undefined {
  const tasks = memoryDrawerCtrl.getPastTasks();
  if (tasks !== indexedPastTasks) {
    indexedPastTasks = tasks;
    latestTaskByConversation = indexLatestTasks(tasks);
  }

  return latestTaskByConversation.get(id);
}

let lastNewBtnCreating: boolean | null = null;
function renderConversations(): void {
  const creating = creation.phase === "send_when_created";
  conversationNew.disabled = availability !== "ready" || creating;
  if (lastNewBtnCreating !== creating) {
    lastNewBtnCreating = creating;
    conversationNew.replaceChildren(icon(creating ? LoaderCircle : Plus));
    conversationNew.setAttribute("aria-label", creating ? "正在新建会话" : "新会话");
    conversationNew.setAttribute("aria-busy", String(creating));
    conversationNew.title = creating ? "正在新建会话" : "新会话";
  }
  const current = conversations.get(selectedConversationId);
  conversationRename.disabled = availability !== "ready" || !current || isBlankHome(current);
  conversationDelete.disabled = conversationRename.disabled;
  conversationMenuCtrl.render({
    conversations: [...conversations.values()].filter(c => !isBlankHome(c)),
    selectedId: selectedConversationId,
    completedIds: completedConversations,
    latestTaskFor,
    isElsewhere: (c) => c.id !== selectedConversationId && separateAskOrigins.get(c.id) !== selectedConversationId,
  });
}

function resetConversationRender(): void {
  revokeConversationObjectUrls();
  if (inspectChip || inspectTimer) queueInspect(null);
  clearSourceJump();
  sourceTurns.clear();
  resetFillUndo();
  resetSendConfirmCards();
  planCardRun = null;
  planUndo = null;
  if (currentRun) { clearInterval(currentRun.timer); clearTimeout(currentRun.titleTimer); currentRun.orb.dispose(); }

  closeBlocks();
  currentRun = null;
  lastRun = null;
  pendingOpeningLines.length = 0;
  droppedOpeningLines.length = 0;
  sendChangedRuns.clear();
  runStartAt = 0;
  toolChips.clear();
  sessionRun.clear();
  teamView = null;
  teamRunId = null;
  panelActivity = panelLive([], null);
  syncMessageDeleteAvailability();
  pendingHandoff = null;
  applyHandoffPhase("agent");
  lastHistorySeq = 0;
  seqElements.clear();
  userBubbles.clear();
  clearPendingRedelivers();
  deliveredBubbles.clear();
  receiptMessages.clear();
  separateRequests.clear();
  separateReceipts.clear();
  memoryInline.resetUsedLines();
  leadDeliveryMode = null;
  currentLeadDraft = null;
  currentLeadDraftDetails = null;
  leadAnswer = null;
  lastReplayStaticRender = null;
  leadToolUsed = false;
  goalNote = null;
  goalStep = null;
  pendingSuperseded = null;
  historyPrimed = false;
  currentDraftReady = false;
  draftRestoreGeneration++;
  currentCitationSource = null;
  citationRequestPending = false;
  updateStarterVisibility();
  const resumeRoot = document.getElementById("resume-entry-root");
  answerSeen.clearPending();
  lastCompletedAssistant = null;
  artifactCards.reset();
  messagesEl.replaceChildren();

  if (resumeRoot) messagesEl.appendChild(resumeRoot);
  resumeEntry.clear();
  modelMenu.usage(null);
  setSessionState(LEAD_SESSION_ID, "idle");
}

function focusInputIfUnblocked(): void {
  if (!inputEl.isConnected || inputEl.disabled || inputEl.hidden || inputEl.closest("[hidden]")) return;
  if (composerEl.classList.contains("dictating") || dictationUI?.busy()) return;
  if (inputEl.getClientRects().length === 0) return;
  if (!memoryDrawer.hidden || !conversationMenu.hidden || !attachMenu.hidden) return;
  if (document.querySelector("#header-menu:popover-open, :popover-open, #think-menu.open, dialog[open], .confirm-dialog")) return;
  for (const el of document.querySelectorAll<HTMLElement>('[role="dialog"], [role="alertdialog"], [aria-modal="true"]')) {
    if (!el.hidden && !el.inert && !el.closest("[hidden], [inert]") && el.getClientRects().length > 0 && getComputedStyle(el).pointerEvents !== "none") return;
  }
  inputEl.focus({ preventScroll: true });
}

function selectConversation(id: string, notify = true, replacedId?: string): void {
  const replacing = replacedId === selectedConversationId;
  const waiting = sendAfterRead.get(selectedConversationId);
  if (waiting && waiting.target !== targetedTask) { waiting.target = targetedTask; waiting.text = null; }
  targetedTask = null;
  const preserveInitialDraft = !hasConversation() && (inputEl.value.length > 0 || attachments.getAttachments().length > 0 || pendingAsk !== null);

  if (replacing || id !== selectedConversationId) { cancelPendingKeySaves(); if (firstAction?.kind !== "voice") voiceUI.stop(); dictationUI?.cancel(); memoryInline.asksUnanswered("switched_conversation"); }
  completedConversations.delete(id);
  const currentSummary = conversations.get(id);
  if (currentSummary?.unread) conversations.set(id, { ...currentSummary, unread: false });
  conversationMenuCtrl.close(false);

  if (replacing || id !== selectedConversationId || !hasConversation()) {
    connectDraft = null;
    const recycled = replacing && id === selectedConversationId;
    if (!replacing && hasConversation()) saveDraft();
    if (creation.phase === "pending" && creation.id === selectedConversationId && id !== creation.id) {
      stashPendingDraft(creation.id);
    }
    selectedConversationId = id;
    availability = hasTransport() ? "ready" : "selected_offline";
    takeAutoRetryLock(id);

    try { sessionStorage.setItem(PANEL_CONVERSATION_KEY, id); } catch {  }
    if (isFloat) void rememberFloatConversation(id);
    sendBtn.disabled = false;

    if (preserveInitialDraft) saveDraft();
    draftRevision += 1;
    resetConversationRender();
    restoringDraft = true;
    inputEl.value = "";
    autoResize();
    pendingAsk = null;

    askCiteEl.hidden = true;
    attachments.restore([], id);
    tabMentions.clear();
    restoringDraft = false;

    if (recycled) {
      draftRestoreGeneration += 1;
      currentDraftReady = true;
      updateStarterVisibility();
    } else void restoreDraft(id).catch(() => addMsg("msg error", "未能恢复这段会话的输入草稿。"));
    uiRunTracker.onConversationSwitch(conversations.get(id));
  }

  renderConversations();
  renderTaskStrip();
  taskBar.reset();
  queryTaskView();

  issuedSelection += 1;
  if (notify) channel.port?.postMessage({ kind: "select_conversation", conversationId: id, selection: issuedSelection } satisfies PanelToBg);
  channel.port?.postMessage({ kind: "sync", conversationId: id, afterSeq: lastHistorySeq, selection: issuedSelection, blank: onBlankPage() } satisfies PanelToBg);
  focusInputIfUnblocked();
}

function resolveBootSession(inheritedId: string, listKnown: boolean): void {
  if (bootDecision.phase === "decided") return;
  bootInheritedId = inheritedId;
  if (resumeBlankAtBoot) {
    resumeBlankAtBoot = false;
    finishBootSession();
    requestNewConversation();
    return;
  }
  const inherited = conversations.get(inheritedId);
  const noModel = modelConnected === false;

  const goneRemembered = !inherited && listKnown && inheritedId === rememberedConversation();

  if (!inherited && !listKnown && !noModel) return;

  const settled = inherited !== undefined && inheritedId !== rememberedConversation() && inherited.state === "idle" && !inherited.checkpoint
    && !isUntitledConversation(inherited) && Date.now() - inherited.updatedAt > BOOT_IDLE_NEW_SESSION_MS;

  if ((inherited && !settled) || (noModel && !goneRemembered)) {
    finishBootSession();
    selectConversation(inheritedId, false);

    return;
  }

  if (!requestNewConversation()) { armBootDecisionTimeout();

 return; }

  finishBootSession();
}

function finishBootSession(): void {
  if (bootDecision.phase === "retry_scheduled") clearTimeout(bootDecision.timer);
  bootDecision = { phase: "decided" };
}

function armBootDecisionTimeout(): void {
  if (bootDecision.phase !== "pending") return;
  const timer = setTimeout(() => {
    if (bootDecision.phase === "decided") return;
    bootDecision = { phase: "pending" };

    if (!hasTransport()) { armBootDecisionTimeout();

 return; }

    if (!requestNewConversation()) { armBootDecisionTimeout();

 return; }

    finishBootSession();
  }, BOOT_DECISION_TIMEOUT_MS);
  bootDecision = { phase: "retry_scheduled", timer };
}

function requestNewConversation(continueDraft?: string): boolean {
  if (creation.phase !== "idle") return true;

  if (hasConversation()) saveDraft();
  const id = crypto.randomUUID();
  creation = { phase: "pending", id };
  if (continueDraft) {
    conversationDrafts.set(id, { text: continueDraft, attachments: [], pages: [], ask: null });
  } else if (pendingDraft) {
    conversationDrafts.set(id, pendingDraft);
    writeBlankDraft(pendingDraft);
    pendingDraft = null;
  }
  renderConversations();
  selectConversation(id, true);
  focusInputIfUnblocked();
  return true;
}

// WHY: 还没建的会话没有存草稿的地方。打的字离开时放这里，下次再出现空白首页时放回去；只在内存里，关掉侧栏就不要了。
let pendingDraft: ConversationDraft | null = null;
let resumeBlankAtBoot = false;

function stashPendingDraft(id: string): void {
  pendingDraft = conversationDrafts.get(id) ?? null;
  writeBlankDraft(pendingDraft ?? undefined, false);
  conversationDrafts.delete(id);
  draftFingerprints.delete(id);
  creation = { phase: "idle" };
}

// WHY: 要发的那句话还在空白首页的输入框里，跟着草稿一起挪到刚建的会话，切过去时才不会被清掉
function moveDraft(from: string, to: string): void {
  const drafted = conversationDrafts.get(from);
  if (!drafted) return;
  conversationDrafts.set(to, drafted);
  writeDraft(to, drafted, true);
  writeBlankDraft();
  conversationDrafts.delete(from);
  draftFingerprints.delete(from);
}

type SubmittedInput = {
  text: string;
  quick: boolean;
  context?: PageContext;
  mentioned: PageContext[];
  pendingAtts: Attachment[];
  ask: PendingAsk | null;
};

type FirstAction =
  | { kind: "text"; input: SubmittedInput; fingerprint?: string }
  | { kind: "voice" }
  | { kind: "skill"; run: () => void; fail?: () => void };
let firstAction: FirstAction | null = null;
let connectDraft: { id: string; revision: number; input: SubmittedInput } | null = null;

function onBlankPage(): boolean {
  return creation.phase !== "idle" && creation.id === selectedConversationId;
}

function startOnBlank(action: FirstAction): boolean {
  if (creation.phase !== "pending" || creation.id !== selectedConversationId) return false;
  saveDraft();
  if (action.kind === "text") action.fingerprint = draftFingerprints.get(creation.id);
  firstAction = action;
  creation.phase = "send_when_created";
  createPendingConversation();
  return true;
}

function sendAfterCreated(conversationId: string): void {
  const action = firstAction;
  firstAction = null;
  if (action?.kind === "voice") voiceUI.retarget(conversationId);
  else if (action?.kind === "skill") action.run();
  else if (action) submitInput(action.input, action.fingerprint !== draftFingerprints.get(conversationId));
}

function resetCreationAfterFailure(): void {
  if (creation.phase !== "send_when_created") return;
  creation.phase = "pending";
  if (creation.id !== selectedConversationId) stashPendingDraft(creation.id);
  if (firstAction?.kind === "voice") voiceUI.stop();
  if (firstAction?.kind === "skill") firstAction.fail?.();
  firstAction = null;
}

// WHY: 第一句话发出去了才真建会话。建不出来就退回空白首页，字还在。
function createPendingConversation(): void {
  if (creation.phase !== "send_when_created") return;
  const id = creation.id;

  // WHY: 后台转发消息要经过某个会话的控制器。借 default 的传，不依赖空白首页的编号有没有控制器。
  if (!send({ type: "conversation_create", requestId: id, conversationId: "default" })) {
    resetCreationAfterFailure();
    noticeSendFailed();
  } else {
    if (bootCreateTimer !== null) clearTimeout(bootCreateTimer);
    bootCreateTimer = setTimeout(() => {
      bootCreateTimer = null;

      if (creation.phase !== "send_when_created" || creation.id !== id) return;
      resetCreationAfterFailure();
      noticeSendFailed();
      renderConversations();
    }, BOOT_CREATE_FALLBACK_MS);
  }
  renderConversations();
}

conversationNew.onclick = () => {
  if (!hasConversation() || creation.phase !== "idle" && creation.phase !== "pending") return;
  // WHY: 空白页再点新建会沿用草稿，标题没有重新挂载，只需重播已有的逐字动画。
  for (const letter of document.getElementById("starter-brand")!.getAnimations({ subtree: true })) letter.currentTime = 0;
  if (creation.phase === "pending") { focusInputIfUnblocked(); return; }
  requestNewConversation();
};

function markMemoryUpdates(has: boolean): void {
  if (has) {
    memoryOpen.dataset.hasUpdates = "true";
    memoryOpen.title = "记忆（有新记录）";
  } else {
    delete memoryOpen.dataset.hasUpdates;
    memoryOpen.title = "记忆";
  }
}

const memoryInline = mountMemoryInline({
  messagesEl,
  asksHost: document.getElementById("memory-asks-host")!,
  onInspectorUpdate: () => markMemoryUpdates(true),
  send: (msg) => send(msg),
  conversationId: () => selectedConversationId,
  replaying: isReplayingHistory,
  drawer: () => memoryDrawerCtrl,
});

const experienceAsk = mountExperienceAsk({ place: (card, answerId) => { const answer = answerId && deliveredBubbles.get(answerId); if (answer) answer.after(card); else appendToMessages(card); scrollToEnd(); }, send: msg => send(msg), replaying: isReplayingHistory });

const memorySearch = document.getElementById("memory-search") as HTMLInputElement;

const memoryDrawerCtrl = mountMemoryDrawer({
  memoryDrawer,
  memoryShade,
  memoryOpen,
  memoryClose,
  memoryTitle,
  memoryBody,
  memorySearch,
  send: (msg) => send(msg),
  selectedConversationId: () => selectedConversationId,
  conversationTitle: (id) => conversations.get(id)?.title,
  onPastTasksRendered: () => { if (!conversationMenu.hidden) renderConversations(); },
  onOutcome: (outcome) => memoryInline.settle(outcome),
});

const {
  memoryState,
  openMemoryDrawer,
  requestPastTasks,
  processMemoryOutcome,
  handlePastTasksResult,
} = memoryDrawerCtrl;

const morphSend = sendBtn.querySelector(".morph-icon-send");

const morphStop = sendBtn.querySelector(".morph-icon-stop");

if (morphSend) morphSend.appendChild(icon(ArrowUp));

if (morphStop) morphStop.appendChild(icon(Square));

const steerSendBtn = document.getElementById("steer-send-btn") as HTMLButtonElement;

steerSendBtn.append(icon(ArrowUp));
const translateBtn = document.getElementById("translate-btn") as HTMLButtonElement;
const translateBtnLabel = document.createElement("span");
translateBtnLabel.className = "translate-btn-label";
translateBtnLabel.textContent = "还原";
translateBtn.append(icon(Languages), translateBtnLabel);
translateBtn.addEventListener("click", () => { send({ type: "page_translate" }); });
let translationOn = false;

function showTranslateButton(): void {
  translateBtn.hidden = !translationOn || !takeoverBtn.hidden;
}

function applyPlugins(stored: unknown): void {
  translationOn = isPluginOn(stored, "translation");
  showTranslateButton();
}

showTranslateButton();
void chrome.storage.local.get(PLUGINS_KEY).then(stored => applyPlugins(stored[PLUGINS_KEY]), () => applyPlugins(undefined));
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && PLUGINS_KEY in changes) applyPlugins(changes[PLUGINS_KEY]!.newValue);
});

function setPageTranslated(translated: boolean): void {
  translateBtn.classList.toggle("is-translated", translated);
  translateBtn.setAttribute("aria-pressed", String(translated));
  translateBtn.title = translated ? "还原当前页原文（⌥T）" : "翻译这一页（⌥T），再点一次还原";
  translateBtn.setAttribute("aria-label", translated ? "还原当前页原文" : "翻译这一页");
}

steerSendBtn.onclick = () => sendInput();

for (const [key, node] of [["camera", Camera], ["upload", Paperclip]] as const) {
  document.querySelector(`#attach-menu [data-icon="${key}"]`)?.replaceChildren(icon(node));
}

const screenshotAction = document.getElementById("menu-action-screenshot");
if (screenshotAction) bindMotionIcon(screenshotAction, "camera");

const memorySearchField = document.getElementById("memory-search-field");
const memorySearchIcon = document.getElementById("memory-search-icon");
if (memorySearchField && memorySearchIcon) {
  memorySearchIcon.append(icon(Search));
  bindMotionIcon(memorySearchField, "search");
}

function syncSteerSend(): void {
  steerSendBtn.hidden = !panelActivity.abortVisible || !inputEl.value.trim() && !attachments?.quotes().length;
  const idle = !panelActivity.abortVisible && !inputEl.value.trim() && !attachments?.getAttachments().length;

  if (idle) sendBtn.setAttribute("aria-disabled", "true");
  else sendBtn.removeAttribute("aria-disabled");
}

const readingSettingsButton = document.getElementById("reading-settings-btn")!;
readingSettingsButton.prepend(icon(BookOpen));
bindMotionIcon(readingSettingsButton, "book-open");

const modelSettingsOpen = document.getElementById("model-settings-open")!;

modelSettingsOpen.prepend(icon(SlidersHorizontal));
bindMotionIcon(modelSettingsOpen, "sliders-horizontal");

modelSettingsOpen.addEventListener("click", () => void chrome.runtime.openOptionsPage());

const popoutOpen = document.getElementById("popout-open")!;

popoutOpen.prepend(icon(PictureInPicture2));

if (isPopout) {
  popoutOpen.remove();
  document.documentElement.dataset.popout = "";
}

popoutOpen.addEventListener("click", () => void openFloat());

function watchFullyVisible(target: Element, onChange: (visible: boolean) => void): void {
  new IntersectionObserver(([entry]) => onChange((entry as (IntersectionObserverEntry & { isVisible?: boolean }) | undefined)?.isVisible === true),
    { trackVisibility: true, delay: 100 } as IntersectionObserverInit).observe(target);
}

if (isFloat) {
  let visible = false;
  watchFullyVisible(document.body, v => { visible = v; });
  for (const type of ["pointerdown", "mousedown", "mouseup", "click", "dblclick", "auxclick", "contextmenu", "keydown"]) {
    addEventListener(type, ev => { if (!visible) { ev.preventDefault(); ev.stopImmediatePropagation(); } }, true);
  }
}

async function openFloat(): Promise<void> {
  const tab = await activeTargetTab();

  // WHY: 浏览器自带的 PDF 阅读页和扩展商店也可能使用 HTTPS，确认内容脚本已装入后才能关闭原侧栏。
  const ready = tab?.id && tab.url && /^https?:/.test(tab.url) && await chrome.scripting.executeScript({
    target: { tabId:tab.id }, world: "ISOLATED",
    func: () => typeof window.__sideagent?.readMainText === "function",
  }).then(rows => rows[0]?.result === true, () => false);
  if (!ready) {
    addMsg("msg notice", "这个页面放不了浮动卡片。换到一个普通网页再试。");
    return;
  }
  const stored = readFloatCard((await chrome.storage.local.get(FLOAT_CARD_KEY))[FLOAT_CARD_KEY]);

  await chrome.storage.local.set({ [FLOAT_CARD_KEY]: { open: true, collapsed: false, conversation: selectedConversationId, rect: stored?.rect ?? FLOAT_CARD_DEFAULT_RECT } });
  window.close();
}

if (isFloat) {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !(FLOAT_CARD_KEY in changes)) return;
    const next = readFloatCard(changes[FLOAT_CARD_KEY]!.newValue);
    if (!next?.open) { startupFloatConversation = undefined; return; }
    if (!hasConversation()) { startupFloatConversation = next.conversation; return; }
    if (next.conversation !== selectedConversationId) selectConversation(next.conversation);
  });
}

async function rememberFloatConversation(id: string): Promise<void> {
  const stored = readFloatCard((await chrome.storage.local.get(FLOAT_CARD_KEY))[FLOAT_CARD_KEY]);

  if (stored && selectedConversationId === id && stored.conversation !== id) await chrome.storage.local.set({ [FLOAT_CARD_KEY]: { ...stored, conversation: id } });
}

if (isPopout) {
  chrome.windows.onRemoved.addListener(() => {
    void refreshActiveTab();
    void targetWindowId().then(windowId => {
      if (windowId != null) channel.port?.postMessage({ kind: "panel_window", windowId } satisfies PanelToBg);
    }).catch(() => {  });
  });
}

let activeTabInfo: { id: number; title: string; url: string } | null = null;

async function refreshActiveTab(): Promise<void> {
  try {
    const tab = await activeTargetTab();

    if (!tab) return;

    if (tab.id != null) {
      activeTabInfo = { id: tab.id, title: tab.title ?? "", url: tab.url ?? "" };
      ghostBar.setTab(activeTabInfo);
      marginalia.setPage(activeTabInfo);
      pageOffers.setPage(activeTabInfo.url);
    }

    try {
      if (tab.url) {
        const pageUrl = new URL(tab.url);
        memoryDrawerCtrl.setCurrentHostname(normalizeMemoryHostname(pageUrl.hostname) ?? "");
      }
    } catch {
      memoryDrawerCtrl.setCurrentHostname("");
    }

    materialsTray?.sync();
  } catch {
    materialsTray?.sync();
  }
}

if (typeof chrome !== "undefined" && chrome.tabs) {
  chrome.tabs.onActivated?.addListener((info) => { dropShowTab(info.tabId); void refreshActiveTab(); taskBar.noteTabsChanged(); });
  chrome.tabs.onUpdated?.addListener((_tabId, changeInfo) => {
    if (changeInfo.status || changeInfo.title || changeInfo.url) {
      void refreshActiveTab();
      taskBar.noteTabsChanged();
    }
  });
  chrome.tabs.onRemoved?.addListener((tabId) => { dropShowTab(tabId); taskBar.noteTabsChanged(); });
}

void refreshActiveTab();

const modelMenu = mountModelMenu({
  composer: document.getElementById("composer")!,
  after: document.getElementById("attach-btn")!,
  sendThinking: (model, level, restore) => { send({ type: "set_thinking", model, level, ...(restore ? {restore} : {}) }); },
  setModel: (model) => { send({ type: "set_model", model }); },
});

let knownModels: ModelOption[] = [];

let currentModelId: string | undefined;

let pendingModelSwitch: { id: string; done: () => void; timer: ReturnType<typeof setTimeout> } | null = null;

const keyTests = new Map<string, (result: KeyTestResult) => void>();
const keySaves = new Map<string, (ok: boolean) => void>();
const keySaveCancels = new Map<string, () => void>();
cancelPendingKeySaves = () => { for (const cancel of keySaveCancels.values()) cancel(); };
addEventListener("pagehide", cancelPendingKeySaves);

function noteModelInfo(model: string | undefined, models: ModelOption[] | undefined): void {
  if (models?.length) knownModels = models;

  if (!model) return;
  currentModelId = model;

  if (pendingModelSwitch?.id === model) { clearTimeout(pendingModelSwitch.timer); pendingModelSwitch.done(); pendingModelSwitch = null; }
}

const AUTO_RETRY_LOCK = "sideagent-auto-retry-owner";

let autoRetryLock: { conversationId: string; held: boolean; release: () => void } | null = null;

function takeAutoRetryLock(conversationId: string): void {
  if (autoRetryLock?.conversationId === conversationId) return;
  autoRetryLock?.release();

  if (!navigator.locks) return;
  let release = () => {};
  const done = new Promise<void>(resolve => { release = resolve; });
  const lock = { conversationId, held: false, release: () => release() };
  autoRetryLock = lock;
  void navigator.locks.request(`${AUTO_RETRY_LOCK}:${conversationId}`, () => {
    lock.held = true;
    if (autoRetryLock === lock && selectedConversationId === conversationId) errorCards.ownerChanged();
    return done;
  });
}

async function ownsAutoRetry(): Promise<boolean> {
  if (!navigator.locks) return true;

  if (autoRetryLock?.held && autoRetryLock.conversationId === selectedConversationId) return true;
  const { held = [] } = await navigator.locks.query();

  return !held.some(lock => lock.name === `${AUTO_RETRY_LOCK}:${selectedConversationId}`);
}

const keyRoleKeys = [INPROC_CONFIG_KEY, INPROC_FAST_CONFIG_KEY, INPROC_BACKUP_CONFIG_KEY];

async function resolveKeyTarget(identity: ModelConnectionIdentity): Promise<KeyTarget | null> {
  const conversationId = selectedConversationId;
  return withModelSettings(async () => {
    const stored = await chrome.storage.local.get(null);
    const connection = modelConfig(stored[CONNECTION_PREFIX + identity.provider]);
    const candidates = keyRoleKeys.map(role => modelConfig(stored[role])).filter(config => config && config.provider === identity.provider && config.modelId === identity.modelId);
    if (connection && connection.provider === identity.provider) candidates.push({ ...connection, modelId: identity.modelId });
    else if (identity.provider !== "custom" && stored[INPROC_CREDENTIAL_PREFIX + identity.provider]) candidates.push({ provider: identity.provider, modelId: identity.modelId });
    const bound = await Promise.all(candidates.map(async config => {
      if (!config || config.provider !== "custom") return config;
      if (!config.baseUrl || !identity.endpointHash) return null;
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(config.baseUrl));
      const hash = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
      return hash === identity.endpointHash ? config : null;
    }));
    const unique = [...new Map(bound.filter(config => config !== null).map(config => [JSON.stringify(config), config])).values()];
    const config = unique[0];
    if (unique.length !== 1 || !config || selectedConversationId !== conversationId) return null;
    if (config.provider === "custom" && keyRoleKeys.some(role => { const current = modelConfig(stored[role]); return current?.provider === "custom" && current.baseUrl !== config.baseUrl; })) return null;
    const credential: unknown = stored[INPROC_CREDENTIAL_PREFIX + config.provider];
    if (credential && typeof credential === "object" && "type" in credential && credential.type === "oauth") return null;
    return { config, credential: stored[INPROC_CREDENTIAL_PREFIX + config.provider], conversationId, runId: identity.runId, roles: JSON.stringify(keyRoleKeys.map(role => modelConfig(stored[role]))), connection: JSON.stringify(connection) };
  });
}

const errorCards = mountErrorCards({
  mount: (el) => appendToMessages(el),
  app,
  models: () => knownModels,
  currentModel: () => currentModelId,
  switchModel: (id) => new Promise((resolve, reject) => {
    if (pendingModelSwitch) clearTimeout(pendingModelSwitch.timer);
    pendingModelSwitch = { id, done: resolve, timer: setTimeout(() => { pendingModelSwitch = null; reject(new Error("切换超时")); }, 10_000) };
    send({ type: "set_model", model: id });
  }),
  retry: (auto, target) => { send({ type: "retry_after_error", ...(target ? { target: target.config, expectedRunId: target.runId, keySaveRequestId: target.saveRequestId, conversationId: target.conversationId ?? undefined } : {}), ...(auto ? { auto: true as const } : {}) }); },
  ownsAutoRetry,
  resolveKeyTarget,
  testKey: (key, target) => new Promise((resolve) => {
    if (selectedConversationId !== target.conversationId) { resolve({ ok: false, reason: "原任务已变化，请重新打开。" }); return; }
    const requestId = crypto.randomUUID();
    keyTests.set(requestId, resolve);
    setTimeout(() => { if (keyTests.delete(requestId)) resolve({ ok: false, reason: "测试没有回音，再试一次。" }); }, 70_000);
    send({ type: "model_key_test", requestId, key, target: target.config, expectedRunId: target.runId });
  }),
  saveKey: async (target, key, stillCurrent) => {
    if (selectedConversationId !== target.conversationId || !stillCurrent()) return false;
    const credentialHash = await credentialFingerprint(target.credential);
    if (selectedConversationId !== target.conversationId || !stillCurrent()) return false;
    return new Promise<boolean>(resolve => {
      const requestId = crypto.randomUUID();
      const cancel = () => {
        for (let i = queuedSends.length - 1; i >= 0; i -= 1) {
          const envelope = queuedSends[i];
          if (envelope?.kind === "client" && envelope.msg.type === "model_key_save" && envelope.msg.requestId === requestId) queuedSends.splice(i, 1);
        }
        const msg: ClientMessage = { type: "model_key_cancel", requestId, conversationId: target.conversationId ?? undefined };
        try { channel.port?.postMessage({ kind: "client", msg }); } catch {  }
      };
      keySaveCancels.set(requestId, cancel);
      const watch = setInterval(() => { if (selectedConversationId !== target.conversationId || !stillCurrent()) { cancel(); clearInterval(watch); } }, 100);
      keySaves.set(requestId, ok => { clearInterval(watch); keySaveCancels.delete(requestId); if (ok) target.saveRequestId = requestId; resolve(ok); });
      setTimeout(() => { if (keySaves.delete(requestId)) { clearInterval(watch); keySaveCancels.delete(requestId); cancel(); resolve(false); } }, 10_000);
      if (!send({ type: "model_key_save", requestId, key, target: target.config, expectedRunId: target.runId, roles: target.roles, connection: target.connection, credentialHash, conversationId: target.conversationId ?? undefined })) {
        keySaves.delete(requestId);
        keySaveCancels.delete(requestId);
        clearInterval(watch);
        resolve(false);
      }
    });
  },
  scrollToEnd: () => scrollToEnd(true),
});

type PanelChannel =
  | { phase: "disconnected"; port: null }
  | { phase: "connected"; port: chrome.runtime.Port }
  | { phase: "awaiting_pong"; port: chrome.runtime.Port; sentAt: number };
let channel: PanelChannel = { phase: "disconnected", port: null };

let reconnectAttempt = 0;

const PORT_PING_MS = 5_000;

const PORT_FRESH_MS = 1_000;

const PORT_PONG_TIMEOUT_MS = 10_000;

let lastPortMessage = 0;

let portWatch: ReturnType<typeof setInterval> | null = null;

const queuedSends: PanelToBg[] = [];

let lastDisconnectDetail = "";

let historyPrimed = false;

let currentAssistant: HTMLElement | null = null;

let currentAssistantText = "";

const ORB_BOX_THINKING = 18;

const ORB_BOX_STATUS = 16;

const orbByHost = new WeakMap<HTMLElement, OrbHandle>();

let runStartAt = 0;

interface RunHost {
  sendDeclined?: boolean;
  confirmations: Set<string>;
  doneMarkShown?: boolean;
  orbActivity: RunOrbActivity;
  root: HTMLDetailsElement;
  body: HTMLElement;
  timeEl: HTMLElement;
  start: number;
  titleEl: HTMLElement;
  orb: OrbHandle;
  timer: number;
  lastToolShort: string | null;
  chipGroup: ChipGroup | null;
  changedPage: boolean;
  titleAt: number;
  titleTimer: number;
  trail: HTMLElement;
  metaEl: HTMLElement;
  checkNote: string | null;
  thinkFrom: number;
  thinkSegments: Array<{ start: number; end: number }>;
  aside: string | null;
  guideHint: string | null;
  evidence: HTMLElement | null;
  evidenceLines: Array<{ key: string; field: string; value: string }>;
  answer: { text: string; el: HTMLElement; hostNote: boolean } | null;
  check: "checking" | "done" | "not_done" | "needs_user" | "continued" | "unavailable" | null;
  receipt: { head: string; total: string | null; steps: number; failed: number; ended: "completed" | "failed" | "stopped" } | null;
  graph: LiveGraph;
  readingTools: Map<string, boolean>;
  openingLines: HTMLElement[];
}

const ACTION_ICONS = {
  open: Globe, fill: PenLine, click: MousePointerClick, key: Keyboard, script: SquareTerminal, run: Workflow, look: Eye, pick: ListChecks, mark: Highlighter,
  tab: ArrowLeftRight, close: XIcon, translate: Languages, download: Download, team: Users, remember: Bookmark, other: Wrench,
  read: FileText, many: List, think: Brain,
} as const;

type IconKind = ActionKind | "read" | "many" | "think";

function setActionIcon(box: HTMLElement, kind: IconKind): void {
  if (box.dataset.kind === kind) return;
  box.dataset.kind = kind;
  const graphic = icon(ACTION_ICONS[kind]);
  graphic.setAttribute("aria-hidden", "true");
  box.replaceChildren(graphic);
}

const RUN_TITLE_HOLD_MS = 1100;

function paintAction(el: HTMLElement, text: string): void {
  const { verb, object } = splitAction(text);
  const v = document.createElement("span");
  v.className = "act-verb";
  v.textContent = verb;

  if (!object) { el.replaceChildren(v);

 return; }

  const o = document.createElement("span");
  o.className = "act-object";
  o.textContent = object;
  el.replaceChildren(v, " ", o);
}

function setRunTitle(run: RunHost, text: string, now = false): void {
  clearTimeout(run.titleTimer);
  const wait = now || isApplyingHistory() ? 0 : run.titleAt + RUN_TITLE_HOLD_MS - Date.now();

  const paint = () => {
    paintAction(run.titleEl, text);
    if (!run.receipt) run.titleEl.querySelector(".act-verb")?.after(run.timeEl);
    run.titleAt = Date.now();
    run.titleTimer = 0;
  };

  if (wait <= 0) paint();
  else run.titleTimer = window.setTimeout(paint, wait);
}

let currentRun: RunHost | null = null;

let lastRun: RunHost | null = null;

const pendingOpeningLines: HTMLElement[] = [];

const droppedOpeningLines: HTMLElement[] = [];
const sendChangedRuns = new Set<string>();

const deliveredBubbles = new Map<string, HTMLElement>();

const resultByConversation = new LruMap<string, { summary: string | null; remaining: string[]; unknown: boolean }>(16);

let leadDeliveryMode: "explicit" | null = null;

let currentLeadDraft: HTMLElement | null = null;

let currentLeadDraftDetails: HTMLDetailsElement | null = null;

let leadAnswer: { phase: "streaming" | "closed"; el: HTMLElement; text: string } | null = null;

let leadToolUsed = false;

let goalNote: string | null = null;
let goalStep: { at: number; of: number } | null = null;
let pendingSuperseded: { run: RunHost | null; el: HTMLElement; noteEl: HTMLElement | null; anchor: HTMLElement } | null = null;

interface ChipGroup {
  root: HTMLElement;
  row: HTMLElement;
  detail: HTMLElement;
  expanded: ToolChipEntry | null;
}

interface ToolChipEntry {
  chip: HTMLElement;
  dot: HTMLElement;
  dur: HTMLElement;
  start: number;
  name: string;
  detail: StepDetail | null;
  group: ChipGroup;
}

const toolChips = new Map<string, ToolChipEntry>();

let inspectTimer = 0;
let inspectRequestId = 0;
let inspectChip: HTMLElement | null = null;

function pageTargetOf(chip: HTMLElement): { target: string; tabId?: number; url?: string; caption: string } | null {
  const target = chip.dataset.pageTarget;

  if (!target) return null;
  const tabId = Number(chip.dataset.pageTab);
  const step = chip.dataset.stepIndex ?? "";
  const past = chip.dataset.past ?? chip.querySelector(".chip-label")?.textContent?.trim() ?? "点击";

  return {
    target,
    tabId: Number.isFinite(tabId) && tabId > 0 ? tabId : undefined,
    url: chip.dataset.pageUrl || undefined,
    caption: step ? `第 ${step} 步 · ${past}` : past,
  };
}

function queueInspect(chip: HTMLElement | null): void {
  window.clearTimeout(inspectTimer);
  const requestId = ++inspectRequestId;
  inspectChip = chip;
  inspectTimer = window.setTimeout(() => {
    inspectTimer = 0;
    const found = chip?.isConnected ? pageTargetOf(chip) : null;
    channel.port?.postMessage({ kind: "inspect_step", requestId, ...found } satisfies PanelToBg);
  }, chip ? D_TAP : 0);
}

function bindStepInspect(chip: HTMLElement): void {
  chip.addEventListener("pointerenter", () => queueInspect(chip));
  chip.addEventListener("pointerleave", () => queueInspect(null));
  chip.addEventListener("focus", () => queueInspect(chip));
  chip.addEventListener("blur", () => queueInspect(null));
}

function applyStepResult(requestId: number, ok: boolean): void {
  if (inspectChip?.isConnected && requestId === inspectRequestId) markChipPageGone(inspectChip, !ok);
}

function markChipPageGone(chip: HTMLElement, gone: boolean): void {
  chip.classList.toggle("page-gone", gone);
  let note = chip.querySelector<HTMLElement>(".chip-gone");

  if (!gone) {
    note?.remove();

    return;
  }

  if (!note) {
    note = document.createElement("span");
    note.className = "chip-gone";
    chip.append(note);
  }

  note.textContent = "页面已变";
}

function applyHandoffPhase(phase: "leaving" | "user" | "rereading" | "agent"): void {
  const banner = document.getElementById("handoff-banner");

  if (!banner) return;
  if (phase === "user") showPendingHandoff();
  else if (phase === "agent" || phase === "rereading") handoffCue(false);
  banner.hidden = phase === "agent";
  banner.dataset.phase = phase;
  banner.textContent = phase === "user" ? (handoffCard?.dataset.choice === "true" ? "等你选择 · 助手在旁边等" : "你在操作 · 助手在旁边等") : phase === "rereading" ? "助手先重读页面" : phase === "leaving" ? "正在暂停助手" : "";
  document.getElementById("composer")?.classList.toggle("you-operating", phase === "user");
  taskBar.setHandoffShown(phase === "user");
}

function setStatus(mode: "off" | "on" | "retry", text: string): void {
  statusDot.className = `dot island-pulse-dot${mode === "on" ? " on" : mode === "retry" ? " retry" : ""}`;
  statusText.textContent = text;
  const pill = document.getElementById("status-pill");

  if (pill) {
    pill.title = text;
    pill.setAttribute("aria-label", text);
    pill.classList.toggle("status-on", mode === "on");
    pill.classList.toggle("status-retry", mode === "retry");
    pill.classList.toggle("status-off", mode === "off");
  }
}

const toBottomBtn = document.createElement("button");

toBottomBtn.id = "to-bottom";

toBottomBtn.type = "button";

toBottomBtn.title = "回到底部";

toBottomBtn.setAttribute("aria-label", "回到底部");

toBottomBtn.setAttribute("aria-controls", "messages");

toBottomBtn.hidden = true;

toBottomBtn.appendChild(icon(ArrowDown));
const toBottomDot = document.createElement("span");
toBottomDot.className = "to-bottom-dot";
toBottomBtn.appendChild(toBottomDot);
let heightWhenLeft = 0;
const markToBottomNew = (fresh: boolean): void => {
  toBottomBtn.classList.toggle("has-new", fresh);
  toBottomBtn.setAttribute("aria-label", fresh ? "回到底部，有新内容" : "回到底部");
};

app.appendChild(toBottomBtn);

let pinned = true;

let runBodyPinned = true;

let followingLive = false;

const USER_SCROLL_QUIET_MS = 150;

let userScrollAt = -Infinity;

const SEEN_BOTTOM_MS = 100;

let heightLog: Array<{ at: number; height: number }> = [];

function pruneHeights(now: number): void {
  while (heightLog.length > 1 && now - heightLog[1]!.at >= SEEN_BOTTOM_MS) heightLog.shift();
}

function noteHeight(): void {
  const now = performance.now();
  pruneHeights(now);
  if (heightLog.at(-1)?.height !== messagesEl.scrollHeight) heightLog.push({ at: now, height: messagesEl.scrollHeight });
}

function seenBottom(): number {
  pruneHeights(performance.now());
  return Math.min(messagesEl.scrollHeight, ...heightLog.map((e) => e.height));
}

let lastScrollTop = 0;

let followScrollTop = -1;

let followRetry = 0;

let glideRaf = 0;

let lastGlideAt = 0;

let mutationRaf = 0;

const SCROLL_DAMPING = 16;

function cancelScrollGlide(): void {
  if (!glideRaf) return;
  window.cancelAnimationFrame(glideRaf);
  glideRaf = 0;
}

function nearBottom(): boolean {
  return messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight < 40;
}

function userScrolling(): boolean {
  return performance.now() - userScrollAt < USER_SCROLL_QUIET_MS;
}

function followLive(el: HTMLElement | null, stick: boolean): void {
  if (!el) return;

  if (stick) {
    followingLive = true;
    el.scrollTop = el.scrollHeight;
    followingLive = false;
  }

  el.classList.toggle("overflowing", liveViewportOverflows(el.scrollHeight, el.clientHeight));
  syncScrollFade(el, el);
}

function bindLiveViewport(el: HTMLElement, setPinned: (next: boolean) => void): void {
  el.addEventListener("wheel", (e) => { if (e.deltaY < 0 && el.scrollTop > 0) setPinned(false); }, { passive: true });
  el.addEventListener("scroll", () => {
    syncScrollFade(el, el);
    if (followingLive) return;
    setPinned(isLiveViewportPinned(el.scrollTop, el.scrollHeight, el.clientHeight));
  });
  const observer = new ResizeObserver(() => {
    if (!el.isConnected) { observer.disconnect(); return; }
    el.classList.toggle("overflowing", liveViewportOverflows(el.scrollHeight, el.clientHeight));
    syncScrollFade(el, el);
  });
  observer.observe(el);
}

function syncScrollFade(el: HTMLElement = messagesEl, frame: HTMLElement = messagesEl.parentElement!): void {
  const top = String(el.scrollTop > 0);
  const bottom = String(el.scrollHeight - el.scrollTop - el.clientHeight > 1);
  if (frame.dataset.fadeTop !== top) frame.dataset.fadeTop = top;
  if (frame.dataset.fadeBottom !== bottom) frame.dataset.fadeBottom = bottom;
}

function markUserScroll(): void {
  cancelScrollGlide();
  userScrollAt = performance.now();
}

function snapToEnd(): void {
  cancelScrollGlide();
  const before = messagesEl.scrollTop;
  messagesEl.scrollTop = messagesEl.scrollHeight;
  if (messagesEl.scrollTop !== before) followScrollTop = messagesEl.scrollTop;
}

function stepScrollGlide(now: number): void {
  glideRaf = 0;
  if (!pinned || userScrolling()) return;
  const target = Math.max(0, messagesEl.scrollHeight - messagesEl.clientHeight);
  const current = messagesEl.scrollTop;
  const diff = target - current;

  if (diff <= 0.75) {
    if (diff > 0) {
      messagesEl.scrollTop = target;
      followScrollTop = messagesEl.scrollTop;
    }
    toBottomBtn.hidden = true;

    return;
  }

  const dtSec = Math.min(0.05, Math.max(0.004, (now - lastGlideAt) / 1000));

  lastGlideAt = now;
  const step = Math.max(0.8, diff * (1 - Math.exp(-SCROLL_DAMPING * dtSec)));
  const before = messagesEl.scrollTop;

  messagesEl.scrollTop = Math.min(target, current + step);
  if (messagesEl.scrollTop !== before) followScrollTop = messagesEl.scrollTop;
  glideRaf = window.requestAnimationFrame(stepScrollGlide);
}

function followToEnd(immediate = false): void {
  if (immediate || reducedMotion() || isReplayingHistory()) {
    snapToEnd();

    return;
  }
  if (!glideRaf) {
    lastGlideAt = performance.now();
    glideRaf = window.requestAnimationFrame(stepScrollGlide);
  }
}

messagesEl.addEventListener("wheel", markUserScroll, { passive: true });

messagesEl.addEventListener("touchstart", markUserScroll, { passive: true });

messagesEl.addEventListener("touchmove", markUserScroll, { passive: true });

messagesEl.addEventListener("pointerdown", (e) => {
  if (e.target === messagesEl) markUserScroll();
});

document.addEventListener("keydown", (e) => {
  const target = e.target instanceof HTMLElement ? e.target : null;
  if (target?.closest("input, textarea, [contenteditable]")) return;
  if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(e.key)) markUserScroll();
});

messagesEl.addEventListener("scroll", () => {
  const top = messagesEl.scrollTop;

  const atEnd = messagesEl.scrollHeight - top - messagesEl.clientHeight <= 1;

  if (followScrollTop >= 0 && Math.abs(top - followScrollTop) <= 1.5) followScrollTop = -1;
  else {
    const next = seenBottom() - top - messagesEl.clientHeight < 40 && (top >= lastScrollTop || atEnd);
    const scrolledUp = top < lastScrollTop - 1 && !atEnd;

    if (next || userScrolling() || scrolledUp) pinned = next;
    if (!pinned) cancelScrollGlide();
  }
  lastScrollTop = top;
  toBottomBtn.hidden = pinned;

  if (pinned) {
    heightWhenLeft = 0;
    markToBottomNew(false);
  } else if (!heightWhenLeft) heightWhenLeft = messagesEl.scrollHeight;
  syncScrollFade();
});

new ResizeObserver(() => {
  if (pinned) scrollToEnd();
  syncScrollFade();
  followLive(currentRun?.body ?? null, false);
}).observe(messagesEl);

// WHY: Coalesce DOM mutation geometry reads into the next animation frame so streaming appends never trigger Forced Synchronous Layout.
new MutationObserver(() => {
  if (mutationRaf) return;
  mutationRaf = window.requestAnimationFrame(() => {
    mutationRaf = 0;
    noteHeight();
    syncScrollFade();
    followLive(currentRun?.body ?? null, false);
    if (pinned && !userScrolling() && messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight > 1) followToEnd();
    if (!pinned && !isReplayingHistory() && !toBottomBtn.hidden && !toBottomBtn.classList.contains("has-new") && heightWhenLeft > 0 && messagesEl.scrollHeight > heightWhenLeft + 8) markToBottomNew(true);
  });
}).observe(messagesEl, { childList: true, subtree: true, characterData: true });

// WHY: while a whole conversation is being restored the list is not laid out; measuring it row by row made a long one take seconds.
const listHidden = (): boolean => messagesEl.style.display === "none";
const shortenLater = new Set<HTMLElement>();

let scrollRaf = 0;

function runScrollToEnd(force: boolean): void {
  if (listHidden()) return;
  followLive(currentRun?.body ?? null, force || runBodyPinned);

  if (force || (pinned && !userScrolling())) followToEnd(force);
  else if (pinned && !followRetry) followRetry = window.setTimeout(() => { followRetry = 0; scrollToEnd(); }, USER_SCROLL_QUIET_MS);
  toBottomBtn.hidden = pinned || nearBottom();
}

function scrollToEnd(force = false): void {
  if (listHidden()) return;
  if (force || isReplayingHistory()) {
    if (scrollRaf) {
      window.cancelAnimationFrame(scrollRaf);
      scrollRaf = 0;
    }
    runScrollToEnd(force);
    return;
  }
  if (scrollRaf) return;
  // WHY: 流式高频 text_delta 期间把 scrollHeight/clientHeight 读取合并到下一帧，防止每字符触发同步强制回流。
  scrollRaf = window.requestAnimationFrame(() => {
    scrollRaf = 0;
    runScrollToEnd(false);
  });
}

toBottomBtn.onclick = () => {
  pinned = true;
  followToEnd(true);
  toBottomBtn.hidden = true;
  heightWhenLeft = 0;
  markToBottomNew(false);
};

const USER_MSG_FILES_SHOWN = 4;

function pickChip(pick: PagePick, src?: string): HTMLElement {
  const chip = document.createElement("div");
  chip.className = "file-chip user-msg-file user-msg-pick";
  chip.title = pick.text.slice(0, 300) || pick.title;
  const thumb = document.createElement("img");
  if (src) thumb.src = src;
  thumb.alt = "";
  const text = document.createElement("span");
  text.className = "file-chip-text";
  const name = document.createElement("span");
  name.className = "file-chip-name";
  name.textContent = pick.title;
  const meta = document.createElement("span");
  meta.className = "file-chip-meta";
  meta.textContent = pickDetail(pick);
  text.append(name, meta);
  if (src) chip.append(thumb);
  chip.append(text);

  return chip;
}

function addUserMsg(text: string, all?: Attachment[], requestId?: string): HTMLElement {
  const div = document.createElement("div");
  div.className = "msg user";

  if (requestId) div.dataset.requestId = requestId;
  const quotes = (all ?? []).filter(att => att.type === "quote");
  const atts = all?.filter(att => att.type !== "quote");

  const said = withoutQuoteHeads(text, quotes);

  if (quotes.length) {
    div.dataset.sentText = text;
    div.append(sentQuotes(quotes, quote => quoteSelection.jump(quote)));
  }

  if (atts && atts.length > 0) {
    const thumbs = document.createElement("div");
    thumbs.className = "user-msg-attachments";

    const files = atts.filter(att => att.type === "file");
    const shownFiles = files.length > USER_MSG_FILES_SHOWN + 1 ? USER_MSG_FILES_SHOWN : files.length;

    for (const att of atts) {
      if (att.type === "file") {
        const chip = fileChip(att.name, att.format, fileMeta(att)).el;
        chip.classList.add("user-msg-file");
        chip.hidden = files.indexOf(att) >= shownFiles;

        if (att.note) chip.title = att.note;
        thumbs.appendChild(chip);
      } else if (att.pick) {
        const chip = pickChip(att.pick);
        if (att.type === "image") {
          const thumb = document.createElement("img");
          thumb.alt = "";
          bindUserAttachmentThumb(thumb, att, selectedConversationId);
          chip.prepend(thumb);
        }
        thumbs.appendChild(chip);
      } else if (att.type === "image") {
        const img = document.createElement("img");
        img.className = "user-msg-img-thumb";
        img.alt = att.name || "图片附件";
        img.title = att.name || "点击查看原图";
        const convId = selectedConversationId;
        const blobKey = att.blobId ?? att.id;
        bindUserAttachmentThumb(img, att, convId);
        // WHY: 点击闭包只捕获会话与 blob 键，绝不留住数 MB Base64 原文；点开时按需读 IDB Blob 建临时 ObjectURL。
        img.onclick = (e) => {
          e.stopPropagation();
          void openAttachmentOriginal(convId, blobKey);
        };

        thumbs.appendChild(img);
      }
    }

    if (shownFiles < files.length) {
      const more = document.createElement("button");
      more.type = "button";
      more.className = "user-msg-files-more";
      more.textContent = `+${files.length - shownFiles} 个文件`;
      more.onclick = (e) => {
        e.stopPropagation();
        thumbs.querySelectorAll<HTMLElement>(".user-msg-file[hidden]").forEach(chip => { chip.hidden = false; });
        more.remove();
      };
      thumbs.appendChild(more);
    }

    div.appendChild(thumbs);
  }

  if (said) {
    const textEl = document.createElement("div");
    textEl.className = "user-msg-text";
    textEl.textContent = said;
    div.appendChild(textEl);
    slashSkills.decorateUserMessage(div, said);
  }

  appendToMessages(div);

  pinned = true;
  scrollToEnd();

  return div;
}

function renderTurnContext(bubble: HTMLElement, context: UserTurnContext): void {
  const next = bubble.nextElementSibling;
  const row = next instanceof HTMLElement && next.matches(".ctx-chips") ? next : document.createElement("div");
  row.className = "ctx-chips";
  row.setAttribute("aria-label", "这一轮带给助手的内容");
  const chips: HTMLElement[] = [];
  const host = hostOf(context.url);

  const pageTitle = [context.title, context.url].filter(Boolean).join("\n");

  const pageName = context.title || host;
  const askText = bubble.querySelector(".user-msg-text")?.textContent ?? bubble.textContent ?? "";
  if (shouldShowTurnPageChip({
    text: askText,
    pageName,
    pageTitleKey: pageTitle,
    prevPageTitleKey: previousPageChipTitle(bubble),
    hasSelection: !!context.selection,
    hasExplicitPages: !!(context.pages && context.pages.length > 0),
  })) {
    const glyph = siteGlyph(context.url, host);
    glyph.className = "cg";
    const chip = ctxChip(glyph, `来自页面：${clipTitle(pageName, 22)}`, pageTitle);
    chip.classList.add("page", "page-from");
    chips.push(chip);
  }

  for (const page of context.pages ?? []) {
    const glyph = siteGlyph(page.url, hostOf(page.url));
    glyph.className = "cg";
    const chip = ctxChip(glyph, page.title || hostOf(page.url), [page.title, page.url, page.reason].filter(Boolean).join("\n"));
    chip.dataset.tabId = String(page.tabId);
    chip.dataset.status = page.status ?? "pending";
    if (page.status === "read") {
      const ok = document.createElement("span");
      ok.className = "ctx-ok";
      ok.textContent = "✓";
      chip.append(ok);
    }
    chips.push(chip);
  }

  if (context.selection) {
    const glyph = document.createElement("span");
    glyph.className = "cg";
    glyph.append(icon(TextQuote));
    chips.push(ctxChip(glyph, `「${clipTitle(context.selection, 18)}」`, context.selection));
  }

  row.replaceChildren(...chips);

  if (chips.length && row !== next) bubble.after(row);
}

function previousPageChipTitle(bubble: HTMLElement): string | null {
  for (let node = bubble.previousElementSibling; node; node = node.previousElementSibling) {
    const chip = node.matches(".ctx-chips") ? node.querySelector<HTMLElement>(".ctx-chip.page") : null;

    if (chip) return chip.title;
  }

  return null;
}

function activeTabContext(): PageContext | undefined {
  return activeTabInfo?.url ? { tabId: activeTabInfo.id, url: activeTabInfo.url, title: activeTabInfo.title } : undefined;
}

const separateAskOrigins = new LruMap<string, string>(32);
const separateReceipts = new Map<string, TaskReceipt>();
const separateRequests = new Map<string, string>();
let targetedTask: TaskReceipt | null = null;

function reviseTask(receipt: TaskReceipt): void {
  targetedTask = receipt;
  inputEl.placeholder = `补充「${receipt.targetTitle}」`;
}

function resumeSeparateAsk(receipt: TaskReceipt): boolean {
  const context = activeTabContext();

  return send({ type: "task_action", request: { requestId: crypto.randomUUID(), conversationId: receipt.conversationId, source: "text", action: "resume", expectedRunId: receipt.runId, ...(context ? { context } : {}) } });
}

function isSeparateAsk(receipt: TaskReceipt): boolean {
  return (receipt.action === "start" || !!receipt.taskId) && receipt.originConversationId === selectedConversationId && receipt.conversationId !== selectedConversationId;
}

function renderSeparateAsk(receipt: TaskReceipt): void {
  separateAskOrigins.set(receipt.conversationId, receipt.originConversationId!);
  const requestKey = `${receipt.conversationId}:${receipt.requestId}`;
  const taskKey = receipt.taskId && `task:${receipt.taskId}`;
  const key = separateRequests.get(requestKey) ?? (taskKey && separateRequests.get(taskKey)) ?? taskKey ?? requestKey;
  separateRequests.set(requestKey, key);
  if (taskKey) separateRequests.set(taskKey, key);
  const prior = separateReceipts.get(key);
  if (prior && (receipt.updatedAt < prior.updatedAt || (prior.taskId && !receipt.taskId && receipt.action === "start"))) return;
  if (prior?.result && receipt.action === "status" && !receipt.result) {
    receipt = { ...receipt, result: prior.result };
  }
  separateReceipts.set(key, receipt);
  const previous = receiptMessages.get(key);
  const root = document.createElement("div");
  root.className = "msg separate-ask";
  root.dataset.requestId = receipt.requestId;
  const head = document.createElement("div");
  head.className = "separate-ask-head";
  const tag = document.createElement("span");
  tag.className = "separate-ask-tag";
  tag.textContent = receipt.targetTitle || receipt.text.slice(0, 36);
  const state = document.createElement("span");
  state.className = "separate-ask-state";
  const paused = receipt.taskState === 'paused' || receipt.taskState === 'interrupted' && receipt.status === 'queued';
  const stopped = receipt.status === "unknown" && !receipt.result;
  const cancelled = receipt.action === 'abort' && ['applied','accepted'].includes(receipt.status);
  state.textContent = cancelled ? '已取消' : receipt.result ? "已完成" : paused ? receipt.message : receipt.status === "queued" ? "排队中" : receipt.status === "accepted" ? "正在做，不打断当前任务" : receipt.message;
  head.append(tag, state);
  root.append(head);

  if (receipt.result) {
    const body = document.createElement("div");
    body.className = "separate-ask-answer";
    body.innerHTML = renderMarkdown(receipt.result.text);
    root.append(body);
  }
  const actions = document.createElement("div");
  actions.className = "separate-ask-actions";
  const view = document.createElement("button");
  view.type = "button";
  view.textContent = "看过程";
  view.onclick = () => selectConversation(receipt.conversationId);
  actions.append(view);

  if (paused) {
    const resume = document.createElement("button");
    resume.type = "button";
    resume.textContent = "继续";
    resume.onclick = () => { resume.disabled = true; const context = activeTabContext(); if (!send({ type: "task_action", request: { requestId: crypto.randomUUID(), taskId:receipt.taskId, conversationId: receipt.conversationId, originConversationId:selectedConversationId, source: "text", action: "resume", expectedRunId: receipt.runId, ...(context ? { context } : {}) } })) resume.disabled = false; };
    actions.append(resume);
  }

  if (stopped) {
    const resume = document.createElement("button");
    resume.type = "button";
    resume.textContent = "继续";
    resume.onclick = () => { resume.disabled = true; if (!resumeSeparateAsk(receipt)) resume.disabled = false; else setTimeout(() => { resume.disabled = false; }, 15_000); };
    actions.append(resume);
  }

  if (!cancelled && !receipt.result && (receipt.status === "queued" || receipt.status === "accepted")) {
    const revise = document.createElement('button');
    revise.type = 'button'; revise.textContent = '修改要求';
    revise.onclick = () => { reviseTask(receipt); inputEl.focus(); };
    const stop = document.createElement('button');
    stop.type = 'button'; stop.textContent = '取消';
    stop.onclick = () => { stop.disabled = true; if (!send({type:'task_action',request:{requestId:crypto.randomUUID(),taskId:receipt.taskId,conversationId:receipt.conversationId,originConversationId:selectedConversationId,source:'text',action:'abort',expectedRunId:receipt.runId}})) stop.disabled = false; };
    actions.append(revise,stop);
    const merge = document.createElement("button");
    merge.type = "button";
    merge.textContent = "改成补充上一件";
    merge.onclick = () => {
      merge.disabled = true;
      const context = activeTabContext();
      if (send({ type: "task_action", request: { requestId: crypto.randomUUID(), conversationId: receipt.conversationId, source: "text", action: "abort", expectedRunId: null, supplement: true, ...(context ? { context } : {}) } })) state.textContent = "正在并回上一件…";
      else merge.disabled = false;
    };
    actions.append(merge);
  }
  root.append(actions);

  if (previous) previous.replaceWith(root);
  else messagesEl.append(root);
  receiptMessages.set(key, root);
}

function ctxChip(glyph: HTMLElement, label: string, title: string): HTMLElement {
  const chip = document.createElement("span");
  chip.className = "ctx-chip";
  chip.title = title;
  const text = document.createElement("span");
  text.className = "cl";
  text.textContent = label;
  chip.append(glyph, text);

  return chip;
}

function appendToMessages(node: HTMLElement): void {
  const resumeRoot = document.getElementById("resume-entry-root");
  const anchor = resumeRoot?.parentElement === messagesEl ? resumeRoot : null;

  if (node.parentElement === messagesEl && node.querySelector(".artifact-inline-frame")) {
    const container = messagesEl as HTMLElement & { moveBefore?: (child: Node, before: Node | null) => void };

    if (typeof container.moveBefore === "function") container.moveBefore(node, anchor);
    return;
  }

  if (anchor) {
    messagesEl.insertBefore(node, anchor);
  } else {
    messagesEl.appendChild(node);
  }
}

const artifactCards = new ArtifactCards((el) => {
  appendToMessages(el);
  scrollToEnd();
}, () => selectedConversationId);

function addMsg(cls: string, text: string): HTMLElement {
  const div = document.createElement("div");
  div.className = cls;

  if (cls.split(/\s+/).includes("assistant") && currentCitationSource && !isReplayingHistory()) answerSources.set(div, currentCitationSource);
  div.textContent = text;
  appendToMessages(div);
  scrollToEnd();

  return div;
}

const pendingSiteNoteDeletes = new Map<string, (ok: boolean, error?: string) => void>();
let siteNoteListRequest = "";
const siteNoteManagement = document.getElementById("site-note-management") as HTMLDetailsElement;
const siteNoteBody = document.getElementById("site-note-management-body")!;

function requestSiteNotes(): void {
  siteNoteListRequest = crypto.randomUUID();
  const requestId = siteNoteListRequest;
  siteNoteBody.textContent = "正在读取…";
  if (!send({ type: "site_note_list", requestId })) { siteNoteBody.textContent = "未连接，无法读取。请刷新重试。"; return; }
  setTimeout(() => { if (siteNoteListRequest === requestId) { siteNoteListRequest = ""; siteNoteBody.textContent = "读取超时，请刷新重试。"; } }, 15000);
}
siteNoteManagement.addEventListener("toggle", () => { if (siteNoteManagement.open) requestSiteNotes(); });
document.getElementById("site-note-refresh")!.addEventListener("click", requestSiteNotes);
memoryOpen.addEventListener("click", () => {
  markMemoryUpdates(false);
  if (!memoryDrawer.hidden && siteNoteManagement.open) requestSiteNotes();
});
chrome.runtime.onMessage.addListener((message, sender) => {
  if (sender.id === chrome.runtime.id && message?.type === "site_notes_changed" && !memoryDrawer.hidden && siteNoteManagement.open) requestSiteNotes();
});

function renderSiteNoteList(msg: Extract<ServerMessage, { type: "site_note_list_result" }>): void {
  if (msg.requestId !== siteNoteListRequest) return;
  siteNoteListRequest = "";
  siteNoteBody.replaceChildren();
  if (!msg.ok || !msg.notes) { siteNoteBody.textContent = `无法读取：${plainError(msg.error, "请再试一次")}`; return; }
  const paused = document.createElement("p");
  paused.textContent = "这些是旧版自动记下的，助手已经不再用，可以删除。你留下的经验在「设置 → 插件」里。";
  siteNoteBody.append(paused);
  if (!msg.notes.length) { const empty = document.createElement("p"); empty.textContent = "暂无站点用法"; siteNoteBody.append(empty); }
  for (const note of msg.notes) {
    const row = document.createElement("p");
    const label = document.createElement("span");
    label.textContent = `${note.host}：${note.text} `;
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = "删除";
    const status = document.createElement("span");
    button.onclick = () => {
      const requestId = crypto.randomUUID();
      button.disabled = true;
      status.textContent = "正在删除…";
      const timer = setTimeout(() => {
        if (!pendingSiteNoteDeletes.delete(requestId)) return;
        button.disabled = false;
        status.textContent = "删除结果未知，请重新打开列表核对。";
      }, 15000);
      pendingSiteNoteDeletes.set(requestId, (ok, error) => {
        clearTimeout(timer);
        if (ok) { row.remove(); void chrome.runtime.sendMessage({ type: "site_notes_changed" }).catch(() => {}); }
        else { button.disabled = false; status.textContent = `删除失败：${plainError(error, "请再试一次")}`; }
      });
      if (!send({ type: "site_note_delete", requestId, ...note })) {
        pendingSiteNoteDeletes.delete(requestId); clearTimeout(timer); button.disabled = false; status.textContent = "未连接，删除失败。";
      }
    };
    row.append(label, button, status);
    siteNoteBody.append(row);
  }
}

function receiveSiteMessage(msg: ServerMessage): boolean {
  switch (msg.type) {
    case "site_note_delete_result":
      pendingSiteNoteDeletes.get(msg.requestId)?.(msg.ok, msg.error);
      pendingSiteNoteDeletes.delete(msg.requestId);
      return true;
    case "site_note_list_result": renderSiteNoteList(msg); return true;
    case "experience_answer_result": experienceAsk.receive(msg); return true;
    default: return false;
  }
}

function renderMemoryEvent(ev: Extract<AgentUiEvent, { kind: "memory" }>): void {
  if (ev.action === "used") memoryInline.noteUsed(ev);
  else if (!(ev.action === "saved" && ev.entries.some(entry => memoryInline.isLearnedRule(entry.id)))) memoryInline.renderReceipt();
  refreshMemoryIfStale(ev.rev);
}

function awaitingFirstStep(): boolean {
  const last = [...messagesEl.children].reverse().find((e) => e.matches(".msg.user, .msg.assistant, details.run-steps"));

  return !!last?.matches(".msg.user");
}

function ensureRun(): NonNullable<typeof currentRun> {
  if (currentRun) return currentRun;
  const root = document.createElement("details");
  root.className = "run-steps";
  root.dataset.phase = "thinking";
  const summary = document.createElement("summary");
  const orb = createOrb("thinking", ORB_BOX_STATUS, true);

  if (!isApplyingHistory()) orb.setRunning(true);
  const beat = document.createElement("span");
  beat.className = "run-beat";
  beat.setAttribute("aria-hidden", "true");
  beat.append(orb.el);
  const title = document.createElement("span");
  title.className = "run-title";
  paintAction(title, "正在：思考");
  const timeEl = document.createElement("span");
  timeEl.className = "run-time";
  const chevron = document.createElement("span");
  chevron.className = "run-chevron";
  chevron.appendChild(icon(ChevronRight));
  const meta = document.createElement("span");
  meta.className = "run-meta";
  meta.hidden = true;
  summary.append(beat, title, timeEl, chevron, meta);
  const body = document.createElement("div");
  body.className = "run-body";
  runBodyPinned = true;
  bindLiveViewport(body, (next) => {
    runBodyPinned = next;
  });
  const reveal = document.createElement("div");
  reveal.className = "run-reveal";
  reveal.append(body);
  root.append(summary, reveal);
  root.addEventListener("toggle", () => followLive(body, false));
  if (isReplayingHistory()) appendToMessages(root);
  else messagesEl.appendChild(root);
  const graph = mountLiveGraph({ history: isApplyingHistory });
  root.after(graph.el);
  const trail = document.createElement("div");
  trail.className = "run-trail";
  trail.hidden = true;
  graph.el.after(trail);
  const start = runStartAt || eventTime();
  retirePlanCard();

  currentRun = {
    confirmations: new Set(),
    root,
    body,
    timeEl,
    start,
    titleEl: title,
    orb,
    timer: 0,
    lastToolShort: null,
    chipGroup: null,
    orbActivity: new RunOrbActivity(),
    changedPage: false,
    titleAt: 0,
    titleTimer: 0,
    trail,
    metaEl: meta,
    checkNote: null,
    thinkFrom: start,
    thinkSegments: [],
    aside: null,
    guideHint: null,
    evidence: null,
    evidenceLines: [],
    answer: null,
    check: null,
    receipt: null,
    graph,
    readingTools: new Map(),
    openingLines: pendingOpeningLines.splice(0),
  };
  startLiveSeconds(currentRun, start);

  return currentRun;
}

function renderTrail(run: RunHost): void {
  const key = JSON.stringify([run.aside, run.guideHint]);

  if (run.trail.dataset.key === key) return;

  run.trail.dataset.key = key;
  const rows: HTMLElement[] = [];

  if (run.aside) {
    const aside = document.createElement("div");
    aside.className = "trail-aside";
    aside.textContent = run.aside;
    rows.push(aside);
  }

  if (run.guideHint) {
    const hint = document.createElement("div");
    hint.className = "trail-aside warn";
    hint.textContent = run.guideHint;
    rows.push(hint);
  }

  run.trail.replaceChildren(...rows);
  run.trail.hidden = rows.length === 0;

  if (run.graph.el.nextElementSibling !== run.trail) run.graph.el.after(run.trail);
}

const SHOW_SECS_MS = 3_000;

const THINK_MIN_MS = 100;

function stopLiveSeconds(run: RunHost): void {
  if (!run.timer) return;
  clearInterval(run.timer);
  run.timer = 0;
}

const THINKING_TITLE = "正在：思考";

function startLiveSeconds(run: RunHost, from = Date.now()): void {
  if (run.timer) return;
  const tick = () => {
    if (currentRun !== run) return;
    run.timeEl.textContent = refreshLiveStatus(run);
  };
  const delay = 1000 - (((Date.now() - from) % 1000) + 1000) % 1000 + 30;
  const align = window.setTimeout(() => {
    if (run.timer !== align) return;
    run.timer = window.setInterval(tick, 1000);
    tick();
  }, delay);
  run.timer = align;
}

function runningTool(run: RunHost) {
  return [...toolChips.values()].find(entry => entry.chip.isConnected && run.body.contains(entry.chip));
}

function refreshLiveStatus(run: RunHost): string {
  if (run.root.hasAttribute("data-wait-user") || isApplyingHistory()) return "";
  const tool = runningTool(run);
  const from = Number.isFinite(run.thinkFrom) ? run.thinkFrom : tool && Number.isFinite(tool.start) ? tool.start : Number.NaN;
  const step = Number.isFinite(run.thinkFrom) ? "思考" : (tool?.chip.dataset.past || run.lastToolShort || "这一步");
  const status = liveStatus({ step: plainStep(step), from, now: Date.now() });
  if (!status) return "";
  const shown = (run.titleEl.textContent ?? "").replace(run.timeEl.textContent ?? "", "");
  if (shown !== status.title && (shown === "" || shown.startsWith("正在：") || shown === "仍在处理")) setRunTitle(run, status.title, true); // WHY: hardcode-ok 比的是侧栏自己写的标题，不是用户原句
  return status.time;
}

function closeThink(run: RunHost, at: number): void {
  const from = run.thinkFrom;
  run.thinkFrom = Number.NaN;

  if (!Number.isFinite(from) || !Number.isFinite(at) || at - from < THINK_MIN_MS) return;
  run.thinkSegments.push({ start: from, end: at });

  if (at - from < SHOW_SECS_MS) return;
  const row = document.createElement("div");
  row.className = "run-think";
  row.textContent = `想了 ${spokenDuration(from, at)}`;
  (run.chipGroup?.row ?? run.body).appendChild(row);
}

function openThink(run: RunHost, at: number): void {
  if (Number.isFinite(run.thinkFrom)) return;
  run.thinkFrom = at;

  if (run.timer) {
    stopLiveSeconds(run);
    startLiveSeconds(run, at);
    run.timeEl.textContent = refreshLiveStatus(run);
  }
}

function doneSteps(run: RunHost): HTMLElement[] {
  return Array.from(run.body.querySelectorAll<HTMLElement>(".chip:not(.prep):not(.note):not(.running)"));
}

function renderRunMeta(run: RunHost): void {
  const done = doneSteps(run);
  const failed = done.filter(chip => chip.classList.contains("error")).length;
  const steps = runMetaLine(done.length, failed) ?? "";
  const text = [run.checkNote, steps].filter(Boolean).join(" · ");

  if (run.metaEl.textContent !== text) run.metaEl.textContent = text;
  run.metaEl.hidden = !text;
}

interface ReceiptRow { current(): boolean; write(step: number): void; fits(step: number): boolean }

const receiptRows = new Map<Element, ReceiptRow>();
const receiptWidths = new ResizeObserver((changes) => fitReceipts(changes.map((change) => change.target)));

// WHY: all rows change their words first and are measured together; one at a time, each measure laid out the whole conversation again.
function fitReceipts(rows: Element[]): void {
  let waiting = rows.flatMap((row) => {
    const receipt = receiptRows.get(row);
    if (receipt?.current()) return [receipt];
    receiptWidths.unobserve(row);
    receiptRows.delete(row);

    return [];
  });

  for (let step = 0; waiting.length; step++) {
    for (const receipt of waiting) receipt.write(step);
    waiting = waiting.filter((receipt) => !receipt.fits(step));
  }
}

function paintReceipt(title: HTMLElement, head: string, names: string[], tail: string): void {
  const verb = document.createElement("span");
  verb.className = "act-verb";
  const chain = document.createElement("span");
  chain.className = "act-object run-chain-names";
  const warn = document.createElement("span");
  warn.className = "run-receipt-tail";
  warn.textContent = tail;
  title.classList.add("run-receipt");
  title.replaceChildren(verb, chain, warn);

  const wordings: Array<() => void> = names.length < 2 ? [] : Array.from({ length: names.length - 1 }, (_, i) => () => {
    const k = names.length - i, front = Math.ceil(k / 2);
    chain.textContent = i === 0 ? names.join(" → ") : [...names.slice(0, front), "…", ...names.slice(names.length - (k - front))].join(" → ");
  });
  if (names.length === 1) wordings.push(() => { verb.textContent = head + "："; chain.textContent = names[0]!; });
  if (names.length > 1) wordings.push(() => { chain.textContent = `… → ${names[names.length - 1]}`; });
  wordings.push(() => { chain.textContent = ""; verb.textContent = head; });
  verb.textContent = head;
  const row = title.closest<HTMLElement>("details.run-steps") ?? title;
  receiptRows.set(row, {
    current: () => title.isConnected && verb.parentElement === title,
    write: (step) => { if (step === 0) verb.textContent = names.length > 1 ? `${head}：` : head; wordings[Math.min(step, wordings.length - 1)]!(); },
    fits: (step) => step >= wordings.length - 1 || chain.scrollWidth <= chain.clientWidth + 1 && title.scrollWidth <= title.clientWidth + 1,
  });
  if (!listHidden()) fitReceipts([row]);
  receiptWidths.observe(row);
}

const sessionRun = new Map<string, AgentRunState>();

let teamView: TeamView | null = null;

let teamRunId: string | null = null;

function applyTeamRun(next: TeamRunState): void {
  if (next.team === teamView && next.runId === teamRunId) return;
  teamView = next.team;
  teamRunId = next.runId;
  setSessionState(LEAD_SESSION_ID, sessionRun.get(LEAD_SESSION_ID) ?? (next.team ? "user" : "idle"));
}

function noteRunStarted(runId: string | null | undefined): void {
  if (!isRunId(runId)) return;
  applyTeamRun(observeRunStarted({ team: teamView, runId: teamRunId }, runId));
}

function applyTeamStatus(team: TeamView, runId: string | null | undefined): void {
  const decision = acceptTeamStatus({ team: teamView, runId: teamRunId }, team, runId, isApplyingHistory());

  if (decision.accept) applyTeamRun(decision.state);
}

function renderTaskStrip(): void {
  const card = resultCardCopy(resultByConversation.get(selectedConversationId) ?? { summary: null });
  const cardEl = document.getElementById("task-result-card");
  const primaryEl = document.getElementById("task-result-primary");
  const secondaryEl = document.getElementById("task-result-secondary");
  const resumeRoot = document.getElementById("resume-entry-root");
  const hasResume = !!resumeRoot && !resumeRoot.hidden && resumeRoot.hasChildNodes();

  if (cardEl && primaryEl && secondaryEl) {
    const result = resultByConversation.get(selectedConversationId);
    const plainReply = !!result?.summary && !result.unknown && !result.remaining?.length;
    cardEl.hidden = !card.visible || plainReply || hasResume;
    primaryEl.textContent = card.primary;
    secondaryEl.textContent = card.secondary;
    secondaryEl.hidden = !card.secondary;
  }

  const strip = document.getElementById("task-strip")!;
  strip.hidden = !Array.from(strip.children).some((child) => !(child as HTMLElement).hidden);
}

function setSessionState(sessionId: string, state: AgentRunState): void {
  sessionRun.set(sessionId, state);
  const flags = panelLive(sessionRun.values(), teamView);
  if (isLeadSession(sessionId)) uiRunTracker.onSessionState(state, flags.live, conversations.get(selectedConversationId)?.runId);
  const stopping = teamView?.phase === "draining";
  const previous = panelActivity;
  panelActivity = flags;
  syncMessageDeleteAvailability();

  if (flags.userHasPage !== previous.userHasPage) {
    currentRun?.graph.user(flags.userHasPage);

    if (!flags.userHasPage) collapseHandoffCard(!panelActivity.running);
    const phase = document.getElementById("handoff-banner")?.dataset.phase;

    if (flags.userHasPage && phase !== "user" && phase !== "leaving") applyHandoffPhase(stopping ? "leaving" : "user");
    else if (!flags.userHasPage && phase === "user") applyHandoffPhase("agent");
  } else if (!flags.live) collapseHandoffCard(true);

  if (!stopping && document.getElementById("handoff-banner")?.dataset.phase === "leaving") applyHandoffPhase(flags.userHasPage ? "user" : "agent");

  takeoverBtn.hidden = !flags.takeoverVisible && !flags.userHasPage;
  showTranslateButton();
  takeoverBtn.dataset.mode = flags.userHasPage ? "handback" : "takeover";
  const handingOver = teamView?.phase === "draining" || teamView?.phase === "restoring";
  takeoverBtn.disabled = handingOver;
  const handback = handoffCard?.querySelector<HTMLButtonElement>(".btn-primary");
  if (handback) handback.disabled = !flags.userHasPage || handingOver;
  takeoverBtn.textContent = stopping ? "接管中" : flags.userHasPage ? "交还" : "接管";
  takeoverBtn.title = flags.userHasPage ? "交还：助手先重读页面，再接着做。" : "接管：助手暂停，由你操作页面。操作完，点「交还」。";

  if (flags.abortVisible) {
    sendBtn.classList.add("stopping");
    sendBtn.title = "中止";
    sendBtn.hidden = false;
  } else {
    sendBtn.classList.remove("stopping");
    sendBtn.title = `发送（${sendShortcutText()}）`;
    sendBtn.hidden = !flags.sendVisible;
  }

  syncSteerSend();

  const statusPill = document.getElementById("status-pill");

  if (statusPill) {
    statusPill.classList.toggle("running", flags.live);
  }

  renderTaskStrip();
  setPlaceholder(
    teamView?.phase === "draining"
      ? PLACEHOLDER_DRAINING
      : teamView?.phase === "partial" || teamView?.phase === "restoring"
        ? PLACEHOLDER_PARTIAL
        : flags.composer === "user"
          ? (handoffCard?.dataset.choice === "true" ? "输入你的选择" : handoffCard ? "补充要求会先保存，准备好后点「交还」" : userTakeoverPlaceholder())
          : flags.composer === "running"
            ? PLACEHOLDER_RUNNING
            : idlePlaceholder());

  if (flags.userHasPage && currentRun) {
    stopLiveSeconds(currentRun);
  } else if (previous.userHasPage && currentRun && flags.running) {
    startLiveSeconds(currentRun, currentRun.start);
  }

  if (currentRun) {
    if (teamView?.phase === "aborted") currentRun.orbActivity.stop();
    syncRunOrb(currentRun);
  }

  if (flags.finishRun) {
    const outcome = currentRun?.orbActivity.state();

    if (outcome === "stopped" || outcome === "failed") {
      foldLeadAnswer();
      restoreSupersededAnswer();
    }
    closeBlocks();
    finishRun();
    sessionRun.clear();
    }
}

const RUN_ENDINGS = { user: "已暂停", completed: "本轮结束", failed: "出错", stopped: "已中止" } as const;

function syncRunOrb(run: RunHost): void {
  const activity = run.orbActivity.state(panelActivity.userHasPage);
  const state = run.root.hasAttribute("data-wait-user") && (activity === "thinking" || activity === "executing") ? "waiting" : activity;
  run.root.dataset.phase = state;
  const ending = state in RUN_ENDINGS ? RUN_ENDINGS[state as keyof typeof RUN_ENDINGS] : null;

  if (ending && state !== "completed" && !run.root.classList.contains("done") && run.titleEl.textContent !== ending) setRunTitle(run, ending, true);
  const reading = run.readingTools.size > 0 && [...run.readingTools.values()].every(Boolean);
  run.orb.setState(state === "executing" && reading ? "reading" : state);
  run.orb.setRunning(!isApplyingHistory() && orbStateRuns(state));
}

function finishReceipt(run: RunHost, endedAt: number, hasResumeReceipt: boolean): void {
  const outcome = run.orbActivity.state();
  const done = Array.from(run.body.querySelectorAll<HTMLElement>(".chip:not(.prep):not(.note)"));
  const ended = outcome === "failed" || outcome === "stopped" ? outcome : "completed";
  const only = done.length === 1 && ended === "completed" ? done[0] : null;
  clearTimeout(run.titleTimer);

  const failed = done.filter(chip => chip.classList.contains("error")).length;
  const skillChip = ended === "completed" ? done.find(chip => chip.dataset.skill === "saved" || chip.dataset.skill === "used") ?? done.find(chip => chip.dataset.skill === "unused") : undefined;
  const head = hasResumeReceipt && done.length === 0 && ended === "completed" ? "恢复记录"
    : skillChip?.dataset.past ? skillChip.dataset.past
    : only?.dataset.past ? only.dataset.past
    : finishedRunTitle(ended === "completed" ? done.length - failed : done.length, ended, failed);
  run.receipt = { head: run.checkNote && !done.length ? run.checkNote : head, total: spokenDuration(run.start, endedAt), steps: done.length, failed, ended };

  if (Number.isFinite(endedAt)) run.root.dataset.endedAt = String(endedAt);

  if ((!done.length && (run.checkNote || (hasResumeReceipt && ended === "completed"))) || skillChip || only?.dataset.past) setRunTitle(run, run.receipt.head, true);
  else {
    const names = ended === "failed" ? [] : done.filter(chip => !chip.classList.contains("error")).map(chip => chip.dataset.short ?? "").filter(Boolean);
    paintReceipt(run.titleEl, head, names, ended === "completed" && failed ? ` · ${failed} 次没做成` : "");
  }
}

function finishRun(): void {
  const run = currentRun;
  currentRun = null;
  runStartAt = 0;

  if (!run) return;
  for (const acts of run.root.querySelectorAll(".run-escalate")) acts.remove();
  lastRun = run;
  stopLiveSeconds(run);
  const endedAt = eventTime();
  closeThink(run, endedAt);
  run.trail.remove();
  const hasSteps = Array.from(run.body.children).some(child => !(child as HTMLElement).hidden);
  run.orbActivity.finish();
  const outcome = run.orbActivity.state();
  const hasResumeReceipt = !!run.body.querySelector(".receipt-history");
  const keepProcess = run.changedPage || hasResumeReceipt || outcome === "failed" || outcome === "stopped" || cardTurn(run.root);

  if (!run.checkNote && !run.check && (!hasSteps || !keepProcess)) {
    const drop = () => {
      run.root.remove();
      run.graph.el.remove();

      if (run.answer) {
        for (const line of run.openingLines.splice(0)) line.remove();
      } else {
        droppedOpeningLines.push(...run.openingLines.splice(0));
      }

      if (lastRun === run) lastRun = null;
    };

    drop();

    return;
  }

  run.root.classList.add("done");
  if (run.checkNote || run.check) run.root.hidden = false;
  syncRunOrb(run);
  finishReceipt(run, endedAt, hasResumeReceipt);

  run.timeEl.textContent = "";
  run.metaEl.hidden = true;
  mergeRepeatedSteps(run);
  const total = spokenDuration(run.start, endedAt);

  if (total && hasSteps) {
    const thought = run.thinkSegments.reduce((sum, seg) => sum + (seg.end - seg.start), 0);
    const line = document.createElement("div");
    line.className = "run-total";
    line.textContent = thought >= 1_000 ? `共 ${total}，其中想了 ${spokenDuration(0, thought)}` : `共 ${total}`;
    run.body.appendChild(line);
  }
  const planTop = run.root.classList.contains("plan-card") && !pinned ? run.root.getBoundingClientRect().top : null;
  run.root.open = false;
  placeProcessBeforeAnswer(run.root);

  if (run.receipt && (run.root.classList.contains("plan-card") || planUndo)) {
    run.root.classList.add("plan-card");
    planCardRun = run;
    paintPlanCard();
  }

  if (planTop !== null) messagesEl.scrollTop += run.root.getBoundingClientRect().top - planTop;
  run.graph.finish();

  if (run.graph.el.hidden) run.graph.el.remove();
  else run.root.after(run.graph.el);

  if (run.evidence) (run.graph.el.isConnected ? run.graph.el : run.root).after(run.evidence);

  for (let node = run.root.nextElementSibling; node && !node.matches(".msg.user"); node = node.nextElementSibling) {
    if (node instanceof HTMLElement && node.matches(".msg.assistant")) syncAnswerTime(node);
  }

  if (run.answer) foldAnsweredRun(run);
  scrollToEnd();
}

let planCardRun: RunHost | null = null;
let planUndo: FillUndoView | null = null;

function retirePlanCard(): void {
  if (!planCardRun) { planUndo = null; return; }

  if (planUndo?.state === "ready") {
    const button = planCardRun.root.querySelector<HTMLButtonElement>(".plan-undo");
    if (button?.previousSibling?.textContent === " · ") button.previousSibling.remove();
    button?.remove();
    const scope = planCardRun.root.querySelector(".plan-fill-scope p");
    if (scope) scope.textContent = "新任务已开始，上一轮的填写记录不再用于恢复。";
  }
  planCardRun = null;
  planUndo = null;
}

function planCardAnswer(run: RunHost): HTMLElement | null {
  for (let node = run.root.nextElementSibling; node && !node.matches(".msg.user"); node = node.nextElementSibling) {
    if (node instanceof HTMLElement && node.matches(".msg.assistant") && node.querySelector(".answer-actions")) return node;
  }

  return null;
}

function paintPlanCard(): void {
  const run = planCardRun;

  if (!run?.root.isConnected || !run.receipt) return;
  const undo = planUndo;
  const answer = planCardAnswer(run);

  if (answer && undo) handFillUndoToCard(answer, run.root);
  paintPlanReceipt(run.root, {
    filled: undo?.state === "ready" ? undo.count + (undo.unavailable?.length ?? 0) : undo?.state === "restored" ? undo.restored.length + undo.skipped.length + (undo.unavailable?.length ?? 0) : undo ? undo.fields.length || null : null,
    steps: run.receipt.steps - run.receipt.failed,
    total: run.receipt.total,
    ended: run.receipt.ended,
    undo: !undo || (undo.state === "ready" && undo.count === 0) || undo.state === "page_changed" ? "none" : answer && isFillUndoPending(answer) ? "pending" : undo.state === "ready" ? "ready" : undo.state === "restored" ? "done" : "closed",
    undoLabel: undo ? fillUndoLabel(undo) : "",
    undoable: undo?.state === "restored" ? [...undo.restored, ...undo.skipped.map(s => s.field)] : undo?.fields ?? [],
    unavailable: undo?.unavailable ?? [],
    untracked: undo?.untracked ?? [],
    onUndo: () => {
      const owner = planCardAnswer(run);

      if (owner) void requestFillUndo(owner).finally(paintPlanCard);
      else channel.port?.postMessage({ kind: "fill_undo", conversationId: selectedConversationId } satisfies PanelToBg);
    },
  });
  adoptPlanResume();
}

function runForDelivery(runId: string | null): RunHost | null {
  const run = currentRun ?? lastRun;
  const own = run?.root.dataset.runId;

  return run && !(own && runId && own !== runId) ? run : null;
}

function noteRunAnswer(delivery: UserDelivery, el: HTMLElement): void {
  if (delivery.kind !== "finding") return;
  const run = runForDelivery(delivery.runId);

  if (!run) return;
  run.answer = { text: delivery.text, el, hostNote: !!delivery.hostNote };

  if (run !== currentRun && run.root.isConnected && run.root.classList.contains("done")) foldAnsweredRun(run);
}

function mergeRepeatedSteps(run: RunHost): void {
  const key = (chip: Element) => `${chip.classList.contains("error")}|${chip.querySelector(".chip-label")?.textContent ?? ""}`;

  for (const row of run.body.querySelectorAll<HTMLElement>(".chip-row")) {
    let first: HTMLElement | null = null;
    let count = 1;

    const flush = () => {
      if (first && count > 1) first.querySelector(".chip-label")?.append(` ×${count}`);
    };

    for (const node of Array.from(row.children)) {
      if (first && node.matches(".chip") && key(node) === key(first)) {
        node.remove();
        count += 1;
        continue;
      }
      flush();
      first = node instanceof HTMLElement && node.matches(".chip") ? node : null;
      count = 1;
    }
    flush();
  }
}

function hasUserAfter(node: Element | null): boolean {
  for (let next = node?.nextElementSibling ?? null; next; next = next.nextElementSibling) {
    if (next.matches(".msg.user")) return true;
  }

  return false;
}

function renderOpenGoalNotice(ev: Extract<AgentUiEvent, { kind: "goal_check" }>): void {
  const noteText = checkNoteForUser(ev.finding, ev.remaining);
  if (!ev.canContinue || isReplayingHistory()) {
    addMsg("msg notice", noteText);
    return;
  }
  const noticeEl = addMsg("msg notice has-action", "");
  const label = document.createElement("span");
  label.textContent = noteText;
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "notice-continue-btn";
  btn.textContent = "继续执行";
  btn.addEventListener("click", () => {
    btn.disabled = true;
    const prompt = ev.remaining ? `继续：${ev.remaining}` : "继续完成刚才未执行的操作";
    if (!sendInput(prompt)) btn.disabled = false;
  });
  noticeEl.append(label, btn);
}

function beginGoalRedo(checked: RunHost | null): void {
  const answerEl = checked?.answer?.el ?? latestAnswerEl();

  if (hasUserAfter(answerEl ?? checked?.root ?? null)) {
    goalNote = null;
    goalStep = null;

    return;
  }

  const preservedStart = checked?.start || runStartAt;
  closeBlocks();
  finishRun();
  if (preservedStart) runStartAt = preservedStart;
  const anchor = document.createElement("div");
  anchor.className = "redo-anchor";
  anchor.hidden = true;
  supersedeAnswer(checked?.answer ? checked : null, anchor);
  appendToMessages(anchor);
}

function supersedeAnswer(run: RunHost | null, anchor: HTMLElement): void {
  const el = run?.answer?.el ?? latestAnswerEl();

  if (!el?.isConnected) return;
  let noteEl: HTMLElement | null = null;

  if (run?.answer) {
    noteEl = document.createElement("div");
    noteEl.className = "run-superseded";
    noteEl.textContent = `第一次的回答：${run.answer.text.replace(/\s+/g, " ").trim()}`;
    run.body.insertBefore(noteEl, run.body.querySelector(":scope > .run-total"));
  }
  el.remove();
  pendingSuperseded = { run, el, noteEl, anchor };
}

function restoreSupersededAnswer(beforeNode: HTMLElement | null = null): void {
  const saved = pendingSuperseded;
  pendingSuperseded = null;
  goalNote = null;
  goalStep = null;

  if (saved) {
    saved.noteEl?.remove();
    saved.anchor.remove();

    if (!saved.el.isConnected) {
      const after = saved.run?.evidence?.isConnected ? saved.run.evidence
        : saved.run?.graph.el.isConnected ? saved.run.graph.el
          : saved.run?.root.isConnected ? saved.run.root
            : null;

      if (after && after.parentElement === messagesEl) after.after(saved.el);
      else if (beforeNode && beforeNode.parentElement === messagesEl) messagesEl.insertBefore(saved.el, beforeNode);
      else appendToMessages(saved.el);
    }

    if (saved.run && saved.run.check === "continued") {
      saved.run.check = null;

      if (saved.run.answer && saved.run.root.classList.contains("done")) paintAnsweredTitle(saved.run);
    }
  }

  if (currentRun?.checkNote) {
    currentRun.checkNote = null;
    setRunTitle(currentRun, THINKING_TITLE);
    renderRunMeta(currentRun);
  }
}

function placeRunAfterSteer(bubble: HTMLElement): void {
  if (!currentRun || currentRun.root.classList.contains("done") || currentRun.body.querySelector(".chip")) return;

  if (!(currentRun.root.compareDocumentPosition(bubble) & Node.DOCUMENT_POSITION_FOLLOWING)) return;
  let anchor: Element = bubble;

  while (anchor.nextElementSibling?.matches(".ctx-chips, .steer-received")) anchor = anchor.nextElementSibling;
  anchor.after(currentRun.root);

  if (currentRun.trail.isConnected) currentRun.root.after(currentRun.trail);
}

function latestAnswerEl(): HTMLElement | null {
  for (let node = messagesEl.lastElementChild; node && !node.matches(".msg.user"); node = node.previousElementSibling) {
    if (node instanceof HTMLElement && node.matches(".msg.assistant[data-delivery-id]:not(.opening-line)") && node.dataset.deliveryKind !== "ack") return node;
  }

  return null;
}

function comparableText(text: string): string {
  return text.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[\s*_`#>~|-]/g, "");
}

function foldAnsweredRun(run: RunHost): void {
  const answer = run.answer;

  if (!answer || !run.receipt) return;

  const openings: HTMLElement[] = [];
  const seenOpenings = new Set<HTMLElement>();

  for (const line of run.openingLines.splice(0)) {
    if (line.isConnected && !seenOpenings.has(line)) {
      seenOpenings.add(line);
      openings.push(line);
    }
  }

  for (let node = run.root.previousElementSibling; node && !node.matches(".msg.user, details.run-steps, .redo-anchor"); node = node.previousElementSibling) {
    if (node instanceof HTMLElement && node.matches(".opening-line") && !seenOpenings.has(node)) {
      seenOpenings.add(node);
      openings.unshift(node);
    }
  }

  for (const line of openings.reverse()) {
    line.classList.remove("msg", "assistant");
    line.classList.add("run-plan");
    run.body.prepend(line);
  }

  if (run.evidence && run.evidence.parentElement !== run.body) run.body.insertBefore(run.evidence, run.body.querySelector(":scope > .run-total"));
  const said = comparableText(answer.text);
  const shown = comparableText(answer.el.textContent ?? "");

  for (const narration of run.body.querySelectorAll<HTMLElement>(":scope > details.thinking.narration")) {
    const text = comparableText(narration.querySelector("pre")?.textContent ?? "");

    if (text && (text === said || text === shown)) narration.remove();
  }

  paintAnsweredTitle(run);
  attachSkillUndo(run);
}

function attachSkillUndo(run: RunHost, answer = run.answer?.el): void {
  const id = run.body.querySelector<HTMLElement>('.chip[data-skill="saved"]')?.dataset.skillId;
  const actions = answer?.querySelector<HTMLElement>(":scope > .answer-actions");

  if (!id || !actions || actions.querySelector(".skill-undo")) return;
  const undo = document.createElement("button");
  undo.type = "button";
  undo.className = "skill-undo";
  undo.dataset.skillId = id;
  undo.textContent = "撤销";
  undo.title = "删除刚存的这条技能";
  undo.addEventListener("click", () => {
    undo.disabled = true;

    if (!deleteSkillOperation(id, ok => { if (!ok) { undo.textContent = "没撤销成，再试一次"; undo.disabled = false; } })) {
      undo.disabled = false;
      undo.textContent = "没连上，再试一次";
    }
  });
  actions.prepend(undo);
  refreshSkillOperations();
}

function resumeCardShown(): boolean {
  const root = document.getElementById("resume-entry-root");

  return !!root?.isConnected && !root.hidden && root.childElementCount > 0 && !!root.closest("#messages");
}

function runCheckStatus(run: RunHost): { text: string; tone: "ok" | "warn" | null } | null {
  if (!run.receipt || run.receipt.ended !== "completed") return null;

  if (run.root.dataset.runId && sendChangedRuns.has(run.root.dataset.runId)) return null;
  if (run.check === "checking") return { text: "核对中…", tone: null };

  if (run.check === "done") return run.answer?.hostNote
    ? { text: "页面结果还没核实", tone: "warn" }
    : { text: "已核对页面", tone: "ok" };
  const notDone = run.receipt.failed ? `有 ${run.receipt.failed} 步没做成` : "还没做完";

  if (run.check === "not_done") return resumeCardShown() ? null : { text: notDone, tone: "warn" };

  if (run.check !== "continued" && run.check !== "needs_user" && run.answer?.hostNote) return { text: notDone, tone: "warn" };

  return null;
}

function doneMark(run: RunHost): HTMLElement {
  const mark = document.createElement("span");
  mark.className = "run-done-mark";
  mark.setAttribute("aria-hidden", "true");
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", "M3.5 8.5l3 3 6-7");
  path.setAttribute("pathLength", "1");
  svg.append(path);
  mark.append(svg);

  if (!run.doneMarkShown && !isReplayingHistory()) mark.classList.add("fresh");
  run.doneMarkShown = true;

  return mark;
}

function paintAnsweredTitle(run: RunHost): void {
  const title = run.titleEl;

  if (!run.receipt || !title) return;
  if (run.check === "done" && !run.answer?.hostNote && run.receipt.ended === "failed" && run.orbActivity.onlyStepFailed() && !run.root.classList.contains("plan-card")) {
    run.receipt.ended = "completed";
    run.receipt.head = finishedRunTitle(run.receipt.steps - run.receipt.failed, "completed");
    run.orbActivity.confirmStepOutcome();
    syncRunOrb(run);
  }
  clearTimeout(run.titleTimer);
  const verb = document.createElement("span");
  verb.className = "act-verb";
  verb.textContent = run.receipt.head;
  const tail = document.createElement("span");
  tail.className = "run-receipt-tail";
  tail.textContent = run.receipt.total ? ` · ${run.receipt.total}` : "";
  const status = runCheckStatus(run);
  const check = document.createElement("span");
  check.className = "run-check";
  check.textContent = status ? ` · ${status.text}` : "";

  if (status?.tone) check.dataset.tone = status.tone;
  title.classList.add("run-receipt");
  const kept = status?.tone === "ok" ? title.querySelector<HTMLElement>(":scope > .run-done-mark") : null;
  const mark = status?.tone === "ok" ? kept ?? doneMark(run) : null;

  for (const node of [...title.childNodes]) if (node !== mark) node.remove();

  if (mark && !mark.isConnected) title.prepend(mark);
  title.append(verb, tail, check);
}

function placeProcessBeforeAnswer(root: HTMLElement): void {
  let anchor: Element | null = root.previousElementSibling;

  while (anchor && !anchor.classList.contains("user")) anchor = anchor.previousElementSibling;

  if (!anchor) return;
  let redo: Element | null = null;

  for (let node = anchor.nextElementSibling; node && node !== root; node = node.nextElementSibling) {
    if (node.classList.contains("redo-anchor")) redo = node;
  }

  if (redo) { if (redo.nextElementSibling !== root) redo.after(root); return; }
  let next = anchor.nextElementSibling;

  const keepsBefore = (node: HTMLElement) => node.dataset.deliveryKind === "ack" || node.matches(".opening-line, .ctx-chips, .steer-received, details.run-steps.done, .run-live-graph, .fill-evidence")
    || (node.matches(".ai-task-card") && !!node.nextElementSibling?.matches(".opening-line"));

  while (next instanceof HTMLElement && next !== root && keepsBefore(next)) next = next.nextElementSibling;

  if (next && next !== root && next.parentNode === messagesEl) messagesEl.insertBefore(root, next);
}

function cardTurn(root: HTMLElement): boolean {
  let node = root.previousElementSibling;

  while (node && !node.matches(".msg.user")) node = node.previousElementSibling;

  return !!node?.classList.contains("card-turn");
}

let answerSourcesEpoch = 0;
let lastReplayStaticRender: { el: HTMLElement; text: string; epoch: number } | null = null;

function isSameReplayStaticRender(el: HTMLElement, text: string): boolean {
  return isReplayingHistory()
    && lastReplayStaticRender !== null
    && lastReplayStaticRender.el === el
    && lastReplayStaticRender.text === text
    && lastReplayStaticRender.epoch === answerSourcesEpoch;
}

const sketchSnapshots = new WeakSet<HTMLElement>();
const streamRuns = new WeakMap<HTMLElement, string | null>();

function showSketchSnapshot(answer: HTMLElement): boolean {
  if (sketchSnapshots.has(answer)) return true;
  if (!hasAnswerSketch(answer.dataset.markdown ?? "")) return false;
  showReceivedText(answer, renderFor(answer));
  answer.classList.remove("streaming");
  if (!answer.querySelector(".gc-sketch-mark.is-incomplete, .gc-sketch-note[data-gc-late]")) {
    const note = document.createElement("div");
    note.className = "gc-sketch-note sketch-interruption";
    note.textContent = "回答未完成";
    answer.append(note);
  }
  // WHY: 只提供复制，不登记任务结果、朗读或触发答后操作。
  attachCopyActions(answer);
  sketchSnapshots.add(answer);
  return true;
}

function resumeSketch(answer: HTMLElement): void {
  if (!sketchSnapshots.delete(answer)) return;
  answer.removeAttribute("title");
  answer.classList.remove("answer-latest");
  for (const node of answer.querySelectorAll(":scope > .sketch-interruption, :scope > .answer-actions, :scope > .answer-panel")) node.remove();
}

function interruptSketches(reason: "stop" | "error" | "offline" | "end", runId?: string | null): void {
  const matches = (el: HTMLElement) => !runId || !streamRuns.get(el) || streamRuns.get(el) === runId;
  for (const el of deliveredBubbles.values()) {
    if (el.dataset.streaming !== "true" || !matches(el)) continue;
    if (showSketchSnapshot(el) && reason === "stop") el.dataset.streaming = "cancelled";
  }
  if (reason === "end") return;
  for (const el of [leadAnswer?.el, currentAssistant]) {
    if (el && matches(el)) showSketchSnapshot(el);
  }
}

function closeBlocks(disconnected = false): void {
  if (currentAssistant && !sketchSnapshots.has(currentAssistant)) {
    const answer = currentAssistant;
    if (!disconnected && !isReplayingHistory() && currentAssistantText.trim()) {
      lastCompletedAssistant = { el: answer, runId: resolveUiRunId(streamRuns.get(answer)) };
    }
    if (isSameReplayStaticRender(answer, currentAssistantText)) attachAnswerActions(answer);
    else revealText(answer, currentAssistantText, { render: renderFor(answer), live: !isReplayingHistory(), final: true, onProgress: scrollToEnd, after: () => attachAnswerActions(answer) });
  }
  lastReplayStaticRender = null;

  document.querySelector(".msg.assistant.streaming")?.classList.remove("streaming");

  if (!disconnected || !currentAssistant || !sketchSnapshots.has(currentAssistant)) {
    currentAssistant = null;
    currentAssistantText = "";
  }

  closeLeadDraft();

  if (leadAnswer) {
    if (sketchSnapshots.has(leadAnswer.el)) {
      if (!disconnected) leadAnswer.phase = "closed";
      return;
    }
    if (/<sketch\s/.test(leadAnswer.text)) revealText(leadAnswer.el, leadAnswer.text, { render: renderFor(leadAnswer.el), live: !isReplayingHistory(), final: true, onProgress: scrollToEnd });
    leadAnswer.el.classList.remove("streaming");
    leadAnswer.phase = "closed";
  }
}

function closeLeadDraft(): void {
  if (currentLeadDraftDetails) {
    orbByHost.get(currentLeadDraftDetails)?.setRunning(false);
    currentLeadDraftDetails.classList.remove("streaming");
  }

  currentLeadDraft = null;
  currentLeadDraftDetails = null;
}

function quietRunForProse(): void {
  const run = currentRun;
  if (!run || run.body.querySelector(".chip") || run.root.classList.contains("plan-card")) return;
  stopLiveSeconds(run);
  run.thinkFrom = Number.NaN;
  run.timeEl.textContent = "";
  run.root.hidden = true;
}

function appendLeadAnswer(delta: string, runId?: string | null): void {
  ensureRun();

  if (leadAnswer?.phase === "closed") foldLeadAnswer();

  if (!leadAnswer) {
    quietRunForProse();
    leadAnswer = { phase: "streaming", el: addMsg("msg assistant markdown streaming", ""), text: "" };
  }

  if (sketchSnapshots.has(leadAnswer.el)) leadAnswer.el.classList.add("streaming");
  resumeSketch(leadAnswer.el);
  streamRuns.set(leadAnswer.el, runId ?? null);
  bindHistorySeq(leadAnswer.el);
  leadAnswer.text += delta;
  revealText(leadAnswer.el, leadAnswer.text, { render: renderFor(leadAnswer.el), live: !isReplayingHistory(), final: false, onProgress: scrollToEnd });
  if (isReplayingHistory()) lastReplayStaticRender = { el: leadAnswer.el, text: leadAnswer.text, epoch: answerSourcesEpoch };
}

function foldLeadAnswer(): void {
  if (!leadAnswer) return;
  const { el: answer, text, phase } = leadAnswer;
  leadAnswer = null;
  lastReplayStaticRender = null;
  if (sketchSnapshots.has(answer)) return;
  answer.remove();

  if (!currentRun || !text) return;
  closeLeadDraft();
  appendLeadDelta(text);

  if (phase === "closed") closeLeadDraft();
}

function keepOpeningLine(line: HTMLElement, text: string): void {
  if (!isSameReplayStaticRender(line, text)) {
    revealText(line, text, { render: renderFor(line), live: !isReplayingHistory(), final: true, onProgress: scrollToEnd });
  }
  lastReplayStaticRender = null;
  line.classList.remove("streaming");
  line.classList.add("opening-line");

  if (currentRun) {
    messagesEl.insertBefore(line, currentRun.root);
    currentRun.openingLines.push(line);
  } else {
    pendingOpeningLines.push(line);
  }
  leadAnswer = null;
}

function adoptLeadAnswer(deliveryId: string, kind: string, runId: string | null | undefined): void {
  if (!leadAnswer || deliveredBubbles.has(deliveryId) || (kind !== "finding" && kind !== "reply")) return;
  const currentRunId = conversations.get(selectedConversationId)?.runId ?? null;

  if (runId && currentRunId && runId !== currentRunId) return;
  leadAnswer.el.dataset.deliveryId = deliveryId;
  leadAnswer.el.dataset.deliveryKind = kind;
  leadAnswer.el.dataset.streaming = "true";
  deliveredBubbles.set(deliveryId, leadAnswer.el);
  leadAnswer = null;
}

function appendLeadDelta(delta: string): void {
  const run = ensureRun();

  if (!currentLeadDraft) {
    const details = document.createElement("details");
    details.className = "thinking narration streaming";
    details.open = true;
    run.chipGroup = null;
    const summary = document.createElement("summary");
    const orb = createOrb("composing", ORB_BOX_THINKING);

    if (!isApplyingHistory()) orb.setRunning(true);
    orbByHost.set(details, orb);
    summary.appendChild(orb.el);
    const label = document.createElement("span");
    label.textContent = "执行过程";
    summary.appendChild(label);
    const pre = document.createElement("pre");
    details.append(summary, pre);
    run.body.appendChild(details);
    currentLeadDraft = pre;
    currentLeadDraftDetails = details;
  }

  appendTrace(currentLeadDraft, delta);
  scrollToEnd();
}

const traceText = new WeakMap<HTMLElement, string>();

function appendTrace(pre: HTMLElement, delta: string): void {
  if (!delta) return;
  const text = (traceText.get(pre) ?? "") + delta;
  traceText.set(pre, text);
  const sketched = /<sketch\s/.test(text);

  if (!sketched && canAppendTraceFast(delta)) {
    const last = pre.lastChild;
    if (last && last.nodeType === Node.TEXT_NODE) (last as Text).appendData(delta);
    else pre.append(document.createTextNode(delta));

    return;
  }

  // WHY: 「执行过程」按纯文字显示；示意的写法对用户是代码，先换成可读的文字，没写完的部分照样保留。
  const parts = (sketched ? answerMarkdown(text, sourceTurns.current) : text).replace(/\n{2,}/g, "\n").split(/\*\*([^*\n]+)\*\*/g).map((part, i) => {
    if (i % 2 === 0) return part;

    const strong = document.createElement("strong");
    strong.textContent = part;

    return strong;
  });

  pre.replaceChildren(...parts);
}

function appendDelta(delta: string, runId?: string | null): void {
  if (!currentAssistant) {
    currentAssistant = addMsg("msg assistant markdown streaming", "");
  }
  if (sketchSnapshots.has(currentAssistant)) currentAssistant.classList.add("streaming");
  resumeSketch(currentAssistant);
  streamRuns.set(currentAssistant, runId ?? null);
  bindHistorySeq(currentAssistant);
  currentAssistantText += delta;
  revealText(currentAssistant, currentAssistantText, { render: renderFor(currentAssistant), live: !isReplayingHistory(), final: false, onProgress: scrollToEnd });
  if (isReplayingHistory()) lastReplayStaticRender = { el: currentAssistant, text: currentAssistantText, epoch: answerSourcesEpoch };

  scrollToEnd();
}

function buildChipGroup(host: HTMLElement, before?: HTMLElement | null): ChipGroup {
  const root = document.createElement("div");
  root.className = "chip-group";
  const row = document.createElement("div");
  row.className = "chip-row";
  const detail = document.createElement("div");
  detail.className = "chip-detail";
  detail.hidden = true;
  root.append(row, detail);

  if (before) host.insertBefore(root, before);
  else host.appendChild(root);

  return { root, row, detail, expanded: null };
}

function renderChipDetail(entry: ToolChipEntry): void {
  const detail = entry.group.detail;
  const found = entry.detail;

  if (!found) return;
  const line = document.createElement(found.href ? "a" : "div");
  line.className = "chip-detail-text";
  line.textContent = found.text;

  if (line instanceof HTMLAnchorElement && found.href) {
    line.href = found.href;
    line.target = "_blank";
    line.rel = "noopener noreferrer";
  }

  detail.replaceChildren(line);
}

function toggleChipDetail(entry: ToolChipEntry): void {
  const group = entry.group;

  if (group.expanded === entry) {
    group.expanded = null;
    entry.chip.classList.remove("active");
    entry.chip.setAttribute("aria-expanded", "false");
    group.detail.hidden = true;

    return;
  }

  group.expanded?.chip.classList.remove("active");
  group.expanded?.chip.setAttribute("aria-expanded", "false");
  group.expanded = entry;
  entry.chip.classList.add("active");
  entry.chip.setAttribute("aria-expanded", "true");
  entry.chip.after(group.detail);
  renderChipDetail(entry);
  group.detail.hidden = false;
  scrollToEnd();
}

const BOOKKEEPING_TOOLS = new Set(["send_user_message"]);

const PAGE_VIEWING_TOOLS = new Set(["scroll", "hover", "arm_event", "wait_event", "disarm_event"]);

let handoffCard: HTMLElement | null = null;
let pendingHandoff: { id: string; ask: string; choices: string[] | null } | null = null;

function showPendingHandoff(): void {
  if (!pendingHandoff || teamView?.phase === "draining" || teamView?.phase === "restoring") return;
  showHandoffCard(pendingHandoff.ask, pendingHandoff.choices);
  pendingHandoff = null;
  if (!isReplayingHistory()) handoffCue(true);
}


function showHandoffCard(ask: string, choices: string[] | null): void {
  const choice = !!choices;
  const card = document.createElement("div");
  card.className = "handoff-card";
  if (choice) card.dataset.choice = "true";
  const title = document.createElement("strong");
  const inline = choices && numberedHandoffQuestion(ask, choices);
  title.textContent = choice ? inline ?? ask : "需要你来这一步";
  card.append(title);
  if (!choice) {
    const body = document.createElement("p");
    body.className = "handoff-ask";
    body.textContent = ask;
    card.append(body);
  }
  if (choices && !inline) {
    const list = document.createElement("ol");
    for (const label of choices) {
      const row = document.createElement("li");
      row.textContent = label;
      list.append(row);
    }
    card.append(list);
  }
  const note = document.createElement("p");
  note.className = "handoff-note";
  note.textContent = choice ? "回复选项名称或序号。拒绝或要求等待时，页面仍归你。" : "交给你期间，我不读也不动这个页面。";
  const actions = document.createElement("div");
  actions.className = "handoff-actions";
  const done = document.createElement("button");
  done.type = "button";
  done.className = "btn-primary";
  done.textContent = choice ? "继续" : "做好了，交还";
  done.disabled = !panelLive(sessionRun.values(), teamView).userHasPage || teamView?.phase === "draining" || teamView?.phase === "restoring";
  done.onclick = () => channel.port?.postMessage({ kind: "control", action: "handback", conversationId: selectedConversationId } satisfies PanelToBg);
  const hint = document.createElement("span");
  hint.className = "handoff-note";
  hint.textContent = "或点页面右边的「继续」";
  actions.append(done, hint);
  card.append(note, actions);
  appendToMessages(card);
  scrollToEnd();
  handoffCard = card;
}

function collapseHandoffCard(stopped = false): void {
  pendingHandoff = null;
  handoffCue(false);
  for (const card of messagesEl.querySelectorAll<HTMLElement>(".handoff-card")) {
    card.textContent = stopped ? "任务已中止" : card.dataset.choice === "true" ? "已继续 · 我从当前页面接着做" : "你已交还 · 我从你所在的页面接着做";
    card.className = "handoff-done";
  }
  handoffCard = null;
}

function changesPage(name: string, tabsAction: string | undefined, method: unknown): boolean {
  if (name === "tabs") return tabsAction === "open" || tabsAction === "close" || tabsAction === "show";

  if (name === "fetch") return String(method ?? "GET").toUpperCase() === "POST";

  return isWriteTool(name) && !PAGE_VIEWING_TOOLS.has(name);
}

function onToolStart(ev: { toolCallId: string; name: string; params: Record<string, unknown>; detail?: StepDetail }): void {
  const action = describeTool(ev.name, ev.params);
  const run = ensureRun();
  closeBlocks();
  closeThink(run, eventTime());

  if (ev.name === "hand_to_user") {
    run.orbActivity.observe({ kind: "tool_start", ...ev }, "main");
    syncRunOrb(run);
    pendingHandoff = { id: ev.toolCallId, ask: String(ev.params.ask ?? ""), choices: handoffChoices(ev.params.ask, ev.params.kind, ev.params.options) };
    if (panelActivity.userHasPage) showPendingHandoff();

    return;
  }

  collapseHandoffCard();

  if (BOOKKEEPING_TOOLS.has(ev.name)) {
    run.orbActivity.observe({ kind: "tool_start", ...ev }, "main");
    syncRunOrb(run);

    return;
  }

  run.root.hidden = false;
  startLiveSeconds(run);
  ensureRun();
  run.lastToolShort = action.short;

  if (!run.chipGroup) run.chipGroup = buildChipGroup(run.body);
  const group = run.chipGroup;

  const prep = isPrepTool(ev.name, ev.params);
  run.readingTools.set(ev.toolCallId, prep);
  run.orbActivity.observe({ kind: "tool_start", ...ev }, "main");
  syncRunOrb(run);

  if (ev.name === "guide_step" || changesPage(ev.name, typeof ev.params.action === "string" ? ev.params.action : undefined, ev.params.method)) run.changedPage = true;

  const kind: IconKind = prep ? "read" : actionKind(ev.name, ev.params);

  if (orbStateRuns(run.orbActivity.state(panelActivity.userHasPage))) {
    setRunTitle(run, `正在：${actionCardLabel(ev.name, ev.params)}`);
  }

  const expandable = ev.detail ?? null;
  const chip = document.createElement(expandable ? "button" : "div");
  if (chip instanceof HTMLButtonElement) chip.type = "button";
  chip.className = prep ? "chip prep" : "chip";
  chip.dataset.kind = kind;
  chip.dataset.past = pastAction(ev.name, ev.params);
  chip.dataset.short = shortAction(ev.name, ev.params);

  if (ev.name === "learned_operation" && (ev.params.action === "save" || ev.params.action === "delete")) chip.dataset.skillWrite = "1";
  if (expandable) chip.setAttribute("aria-expanded", "false");

  if (!isApplyingHistory()) chip.classList.add("running");
  const dot = document.createElement("span");
  dot.className = "chip-dot running";
  const iconBox = document.createElement("span");
  iconBox.className = "chip-icon";
  setActionIcon(iconBox, kind);
  const label = document.createElement("span");
  label.className = "chip-label";
  paintAction(label, actionCardLabel(ev.name, ev.params));
  const dur = document.createElement("span");
  dur.className = "dur";
  dur.hidden = true;
  chip.append(dot, iconBox, label, dur);

  if (expandable) {
    const more = document.createElement("span");
    more.className = "chip-more";
    more.appendChild(icon(ChevronRight));
    chip.append(more);
  }

  if (typeof ev.params.target === "string" && ev.params.target) chip.dataset.pageTarget = ev.params.target;
  chip.dataset.stepIndex = String(group.row.querySelectorAll(".chip").length + 1);
  bindStepInspect(chip);

  const entry: ToolChipEntry = {
    chip,
    dot,
    dur,
    start: eventTime(),
    name: ev.name,
    detail: expandable,
    group,
  };

  if (expandable) chip.onclick = () => toggleChipDetail(entry);
  group.row.appendChild(chip);
  toolChips.set(ev.toolCallId, entry);
  run.graph.start({
    id: ev.toolCallId,
    name: ev.name,
    params: ev.params,
    label: shortAction(ev.name, ev.params),
    url: typeof ev.params.url === "string" ? ev.params.url : undefined,
  });
  scrollToEnd();
}

function stepFailed(ev: Parameters<typeof onToolEnd>[0], entry: ToolChipEntry): boolean {
  if (ev.timeout && !ev.isError) entry.chip.dataset.past = ev.timeout.copy;
  return (ev.isError || !!ev.timeout) && !ev.repeatRefused && !ev.heldReason;
}

function onToolEnd(ev: { toolCallId: string; isError: boolean; pageTitle?: string; timeout?: { copy: string; retry: boolean }; reason?: string; repeatRefused?: true; heldReason?: HeldReason; sendConfirmed?: true; pageTarget?: { target: string; label: string; tabId: number; url: string }; skill?: { id: string; name: string; outcome: "saved" | "used" | "unused" } }): void {
  if (!ev.heldReason && (ev as { sendDeclined?: unknown }).sendDeclined === true) ev = { ...ev, heldReason: "declined" };
  const run = currentRun ?? lastRun;

  if (run && ev.heldReason === "declined") run.sendDeclined = true;
  if (run && ev.sendConfirmed) run.sendDeclined = false;

  if (run) {
    run.readingTools.delete(ev.toolCallId);
    run.orbActivity.observe({ kind: "tool_end", name: "", ...ev, isError: ev.isError || Boolean(ev.timeout) });
    syncRunOrb(run);
  }

  const entry = toolChips.get(ev.toolCallId);
  toolChips.delete(ev.toolCallId);

  if (run && run === currentRun && !toolChips.size && orbStateRuns(run.orbActivity.state(panelActivity.userHasPage))) {
    setRunTitle(run, THINKING_TITLE);
    openThink(run, eventTime());
  }

  if (!entry) return;
  const failed = stepFailed(ev, entry);
  entry.dot.className = `chip-dot ${failed ? "error" : "done"}`;
  entry.chip.classList.remove("running");

  if (!isApplyingHistory()) {
    entry.dot.classList.add("settling");
    window.setTimeout(() => entry.dot.classList.remove("settling"), 500);
  }

  const end = eventTime();
  const slow = Number.isFinite(entry.start) && Number.isFinite(end) && end - entry.start >= SHOW_SECS_MS;
  entry.dur.hidden = !slow;
  entry.dur.textContent = slow ? spokenDuration(entry.start, end) ?? "" : "";

  if (failed) entry.chip.classList.add("error");

  if (ev.pageTarget) {
    if (ev.pageTarget.target) entry.chip.dataset.pageTarget = ev.pageTarget.target;
    if (ev.pageTarget.url) entry.chip.dataset.pageUrl = ev.pageTarget.url;
    if (ev.pageTarget.tabId) entry.chip.dataset.pageTab = String(ev.pageTarget.tabId);
  }

  const label = entry.chip.querySelector<HTMLElement>(".chip-label");
  const pageTitle = !failed && entry.chip.dataset.kind === "open" ? ev.pageTitle ?? null : null;

  if (ev.pageTarget?.label && isStepName(ev.pageTarget.label) && label && !pageTitle && !ev.heldReason) {
    const next = actionCardLabel(entry.name, {}, ev.pageTarget.label);
    entry.chip.dataset.past = next;
    entry.chip.dataset.short = next;
    paintAction(label, next);
  }

  if (pageTitle && label) {
    entry.chip.dataset.past = `打开了 ${pageTitle}`;
    entry.chip.dataset.short = shortAction("navigate", {}, pageTitle);
    paintAction(label, `打开页面 ${pageTitle}`);
  }

  if (entry.name === "learned_operation") refreshSkillOperations();

  if (ev.skill && label) {
    const text = skillStepText(ev.skill);
    entry.chip.dataset.past = text;
    entry.chip.dataset.short = text;
    entry.chip.dataset.skill = ev.skill.outcome;
    entry.chip.dataset.skillId = ev.skill.id;
    paintAction(label, text);
  }

  if (ev.repeatRefused && label) label.append("（已做过，没再重复）");

  if (ev.sendConfirmed && label) {
    entry.chip.dataset.past = `${entry.chip.dataset.past ?? ""}（你确认过）`;
    label.append("（你确认过）");
  }

  if (ev.heldReason && label) {
    const text = HELD_TEXT[ev.heldReason];
    entry.chip.dataset.past = text;
    label.textContent = text;
  }

  if (failed && label) {
    const timeout = ev.timeout ?? null;
    const note = document.createElement("span");
    note.className = "act-failed";
    note.textContent = ` · ${timeout?.copy ?? ev.reason ?? "没做成"}`;
    label.append(note);
    if (timeout) {
      const acts = document.createElement("span");
      acts.className = "run-escalate";
      const retry = document.createElement("button");
      retry.type = "button";
      retry.textContent = "重试";
      retry.onclick = (event) => { event.preventDefault(); event.stopPropagation(); sendInput("重试刚才没做成的那一步。"); };
      const other = document.createElement("button");
      other.type = "button";
      other.textContent = "换个方法";
      other.onclick = (event) => { event.preventDefault(); event.stopPropagation(); sendInput(STEER_OTHER_WAY); };
      const halt = document.createElement("button");
      halt.type = "button";
      halt.textContent = "中止";
      halt.onclick = (event) => { event.preventDefault(); event.stopPropagation(); if (run && currentRun === run && panelActivity.abortVisible) stopCurrentTask(); };
      if (timeout.retry) acts.append(retry);
      acts.append(other, halt);
      label.after(acts);
    }
  }

  run?.graph.end(ev.toolCallId, {
    failed,
    reason: ev.reason ?? (failed ? "没做成" : undefined),
    result: pageTitle ?? (failed ? undefined : entry.chip.dataset.short),
    label: entry.chip.dataset.short ?? undefined,
  });

  if (run && run === currentRun) renderRunMeta(run);

  scrollToEnd();
}

function groupProcessReceipts(): void {
  const receipts = Array.from(messagesEl.children).filter(
    (node): node is HTMLElement => node instanceof HTMLElement && !!node.dataset.processRunId,
  );

  for (const receipt of receipts) {
    const run = Array.from(messagesEl.querySelectorAll<HTMLElement>(".run-steps[data-run-id]"))
      .reverse().find((node) => node.dataset.runId === receipt.dataset.processRunId);

    run?.querySelector(".run-body")?.append(receipt);
  }
}

function showReadback(readback: NonNullable<Extract<AgentUiEvent, { kind: "tool_end" }>["readback"]>, key: string): void {
  const line = evidenceLine(readback, key);
  const run = currentRun;

  if (!line || !run) return;
  run.evidenceLines = mergeEvidence(run.evidenceLines, line);

  if (!run.evidence) {
    run.evidence = document.createElement("div");
    run.evidence.className = "fill-evidence";
    (run.trail.isConnected ? run.trail : run.root).after(run.evidence);
  }

  run.evidence.replaceChildren(...run.evidenceLines.map(({ field, value }) => {
    const row = document.createElement("div");
    row.className = "fill-evidence-line";
    const label = document.createElement("b");
    label.textContent = `${field}现在是：`;
    row.append(label, `「${value}」`);

    return row;
  }));
  scrollToEnd();
}

let workingTabKey = "tab-start";
const fieldTargets = new Map<string, { target: unknown; tab: string }>();

function noteFieldTarget(ev: AgentUiEvent): void {
  if (ev.kind !== "tool_start") return;
  workingTabKey = nextWorkingTab(workingTabKey, ev.name, ev.params, ev.toolCallId);
  fieldTargets.set(ev.toolCallId, { target: ev.params.target, tab: workingTabKey });
}

function fieldKeyOf(toolCallId: string, readback: FieldReadback, pageTarget?: { tabId: number; url: string }): string {
  const start = fieldTargets.get(toolCallId);

  return readbackKey(start?.target, start?.tab ?? workingTabKey, readback, pageTarget);
}

function syncVoiceGuideStatus(waiting: boolean, guide?: { step: number; target?: string }): void {
  if (!waiting || !guide) {
    voiceUI.setGuideStatus(null);

    return;
  }

  voiceUI.setGuideStatus(guide.target ? `已在网页圈出第 ${guide.step} 步「${guide.target}」，等你操作` : `已在网页圈出第 ${guide.step} 步，等你操作`);
}

function noteConfirmation(run: RunHost, ev: Extract<AgentUiEvent,{kind:"send_confirm_wait"}>): void {
  const key = ev.confirm?.id ?? "pending";
  if (ev.waiting) run.confirmations.add(key);
  else run.confirmations.delete(key);
  const waiting = run.confirmations.size > 0;
  run.root.toggleAttribute("data-wait-user", waiting);
  syncRunOrb(run);
  if (waiting) {
    closeThink(run, eventTime());
    setRunTitle(run, "等你确认", true);
  } else {
    setRunTitle(run, THINKING_TITLE, true);
    openThink(run, eventTime());
  }
}

const SOURCE_EVENTS = new Set<AgentUiEvent["kind"]>(["answer_sources", "text_delta", "user_delivery", "user_delivery_stream"]);

function handleAgentEvent(ev: AgentUiEvent, sessionId?: string, runId?: string | null): void {
  if (sessionId && !isLeadSession(sessionId)) return;

  if (SOURCE_EVENTS.has(ev.kind)) sourceTurns.select(runId);
  if (!isReplayingHistory()) observeForCue(ev);
  noteFieldTarget(ev);

  const progressRun = currentRun ?? lastRun;

  if (progressRun && (ev.kind === "error" || ev.kind === "agent_end" || ev.kind === "run_stopped")) { progressRun.orbActivity.observe(ev); syncRunOrb(progressRun); }

  switch (ev.kind) {
    case "thinking_level":
      if (!isReplayingHistory()) modelMenu.thinking(ev);
      break;
    case "memory":
      renderMemoryEvent(ev);
      break;
    case "memory_ask":
      memoryInline.renderAsk(ev);
      break;
    case "experience_ask":
      experienceAsk.render(ev);
      break;
    case "answer_sources":
      answerSourcesEpoch += 1;
      sourceTurns.receive(ev.sources);
      break;
    case "fact_check": {
      lastReplayStaticRender = null;
      const answer = renderFactCheck(ev, messagesEl, (answer, text) => {
        answer.dataset.markdown = text;
        if (answer === currentAssistant) currentAssistantText = text;
        revealText(answer, text, { render: renderFor(answer), live: false, final: true, after: () => attachAnswerActions(answer) });
      });
      bindHistorySeq(answer);
      if (!isReplayingHistory()) uiEvent("ui_fact_check", {
        outcome: answer ? "applied" : "answer_missing",
        problems: ev.problems.length,
        documentVisible: !document.hidden,
        answerId: factCheckAnswerId(answer, ev),
      }, resolveUiRunId(runId));
      break;
    }
    case "text_delta":
      if (currentRun) closeThink(currentRun, eventTime());

      if (leadDeliveryMode === "explicit") {
        if (leadToolUsed) appendLeadDelta(ev.delta);
        else appendLeadAnswer(ev.delta, runId);
      } else {
        appendDelta(ev.delta, runId);
      }

      break;
    case "tool_start":
      if (leadDeliveryMode === "explicit") {
        if (!leadToolUsed && leadAnswer?.text.trim()) keepOpeningLine(leadAnswer.el, leadAnswer.text);
        else foldLeadAnswer();
        leadToolUsed = true;
      }

      onToolStart(ev);
      break;
    case "send_confirm_wait": {
      const run = currentRun;
      if (run && declinedToSend(ev.confirm)) run.sendDeclined = true;
      const resultRun = run ?? lastRun;
      const resultRunId = runId ?? resultRun?.root.dataset.runId;
      if (resultRunId && (ev.confirm?.clicked === "changed" || ev.confirm?.clicked === "unverified")) {
        if (sendChangedRuns.size >= 200) sendChangedRuns.delete(sendChangedRuns.values().next().value!);
        sendChangedRuns.add(resultRunId);
      }
      if (resultRun && ev.confirm?.clicked === "yes") resultRun.sendDeclined = false;
      if (resultRunId && ev.confirm?.clicked === "yes") sendChangedRuns.delete(resultRunId);
      if (resultRun?.answer && resultRun.receipt && resultRun.root.classList.contains("done") && ev.confirm?.clicked) paintAnsweredTitle(resultRun);
      const card = sendConfirmCard(ev.confirm);

      if (card && !document.getElementById("confirm-dock")?.contains(card)) {
        appendToMessages(card);
        scrollToEnd();
      }

      if (run && !ev.confirm?.clicked) noteConfirmation(run, ev);

      break;
    }
    case "guide_wait": {
      syncVoiceGuideStatus(ev.waiting, ev.guide);
      const run = currentRun;

      if (!run) break;
      const waiting = ev.waiting && ev.guide;
      setRunTitle(run, waiting ? `第 ${waiting.step} 步 · 等你操作` : run.confirmations.size ? "等你确认" : THINKING_TITLE, true);
      run.root.toggleAttribute("data-wait-user", !!waiting || run.confirmations.size > 0);
      syncRunOrb(run);

      if (waiting || run.confirmations.size) closeThink(run, eventTime());
      else openThink(run, eventTime());
      run.guideHint = waiting && waiting.state === "no_change" ? (waiting.target ? `点了「${waiting.target}」，页面没有变化` : "点了，页面没有变化") : null;
      renderTrail(run);
      break;
    }
    case "tool_end":
      if (ev.isError && ev.toolCallId === pendingHandoff?.id) pendingHandoff = null;
      onToolEnd(ev);

      if (ev.readback && !ev.isError) showReadback(ev.readback, fieldKeyOf(ev.toolCallId, ev.readback, ev.pageTarget));
      fieldTargets.delete(ev.toolCallId);
      break;
    case "agent_start":
      resumeEntry.holdForCheck(false);
      if (!citationRequestPending) currentCitationSource = null;

      citationRequestPending = false;

      if (!runId || runId === conversations.get(selectedConversationId)?.runId) noteRunStarted(runId);

      if (lastRun && lastRun !== currentRun && lastRun.check === "checking" && lastRun.root.dataset.runId !== runId) {
        lastRun.check = "unavailable";

        if (lastRun.answer && lastRun.root.isConnected) paintAnsweredTitle(lastRun);
      }
      foldLeadAnswer();
      leadDeliveryMode = (ev as { deliveryMode?: "explicit" }).deliveryMode ?? null;
      leadToolUsed = false;
      resultByConversation.delete(selectedConversationId);
      renderTaskStrip();
      closeBlocks();

      errorCards.retire();
      ensureRun();

      if (goalNote !== null) {
        const run = ensureRun();
        setRunTitle(run, goalStep ? `还在做第 ${goalStep.at} 件（共 ${goalStep.of} 件）` : "还没做完，接着做", true);
        run.checkNote = goalNote;
        renderRunMeta(run);
        goalNote = null;
        goalStep = null;
      }

      break;
    case "goal_check": {
      goalNote = ev.status === "continue" ? checkNoteForUser(ev.finding, ev.remaining) : null;
      goalStep = ev.status === "continue" ? ev.step ?? null : null;

      resumeEntry.holdForCheck(ev.status === "checking");
      if (ev.status === "checking" && currentRun) setRunTitle(currentRun, "正在对一遍还有没有没做的", true);
      const checked = currentRun ?? lastRun;

      if (checked) {
        checked.check = ev.status === "checking" ? "checking" : ev.status === "done" ? "done" : ev.status === "continue" ? "continued" : ev.status === "needs_user" ? "needs_user" : ev.status === "unavailable" ? "unavailable" : "not_done";

        if (checked.answer && checked !== currentRun && checked.root.classList.contains("done")) paintAnsweredTitle(checked);
      }
      if (ev.status === "open" && !resumeCardShown()) renderOpenGoalNotice(ev);

      if (ev.status === "continue" && !ev.held) beginGoalRedo(checked);
      break;
    }
    case "turn_end":
      closeBlocks();
      break;
    case "context_usage":
      modelMenu.usage({ used: ev.used, window: ev.window, model: ev.model });
      break;
    case "run_stopped":
      interruptSketches("stop", runId);
      break;
    case "agent_end":
      interruptSketches("end", runId);
      closeBlocks();
      memoryInline.flushUsedLine();
      foldLeadAnswer();
      leadDeliveryMode = null;
      artifactCards.settleAfterTurn();
      break;
    case "user_delivery":
      handleUserDelivery(ev.delivery);

      if (ev.delivery.conversationId === selectedConversationId) errorCards.delivered();
      break;
    case "artifact":
      artifactCards.apply(ev);
      break;
    case 'user_delivery_stream':
      handleUserDeliveryStream(ev.stream, runId);
      break;
    case "notice":
      if (ev.aside) {
        if (currentRun) {
          currentRun.aside = ev.message;
          renderTrail(currentRun);
        } else if (!isApplyingHistory()) {
          addMsg("msg notice", ev.message);
        }
      } else if (ev.progress) {
        if (currentRun && !isApplyingHistory()) setRunTitle(currentRun, ev.message);
      } else if (ev.plan) {
        const key = `plan:${ev.plan.conversationId}:${ev.plan.id}`;
        const text = `语音计划 · 共${ev.plan.steps.length}步\n` + ev.plan.steps.map((s, i) => `${i + 1}. ${s.targetTitle ?? '目标会话'} · ${s.receipt?.message ?? (s.status === 'pending' ? '结果未知' : '没做')}\n${s.text}`).join('\n');
        const previous = receiptMessages.get(key);
        if (previous) previous.textContent = text;
        else receiptMessages.set(key, addMsg('msg notice', text));
      } else if (ev.receipt) {
        syncReceiptBubbleRequestId(ev.receipt);
        handleNoticeReceipt({ receipt: ev.receipt });
      } else {
        bindHistorySeq(addMsg("msg notice", ev.message));
      }
      break;
    case "error": {
      interruptSketches("error", runId);
      const copy = describeModelError(ev.message);

      if (copy) errorCards.show({ ...copy, ...(ev.modelConnection ? { modelConnection: ev.modelConnection } : {}) }, !isReplayingHistory());
      else if (!errorCards.recoveryFailed(plainError(ev.message, "重试没有成功。"))) {
        const plain = plainError(ev.message, "");

        if (plain) bindHistorySeq(addMsg("msg error", plain));
        else errorCards.show({ kind: "unknown", title: "这一步出错了", copy: "你的话还在，可以重试。", detail: ev.message }, !isReplayingHistory());
      }
      break;
    }
  }

  trackLiveRunEvent(ev, runId);

  if (currentRun && runId && currentRun.root.dataset.runId !== runId) {
    currentRun.root.dataset.runId = runId;
    groupProcessReceipts();
  } else if (ev.kind === "notice" && ev.receipt) {
    groupProcessReceipts();
  }
}

function handleUserDeliveryStream(s: import("../../../shared/voice.js").UserDeliveryStream, runId?: string | null): void {
  if (s.kind === "ack") {
    if (!isReplayingHistory() && currentRun && s.phase === "streaming" && s.text.trim()) {
      currentRun.aside = s.text.trim();
      renderTrail(currentRun);
    }
    return;
  }

  if (s.phase === "streaming") adoptLeadAnswer(s.id, s.kind, s.runId);
  const bubble = deliveredBubbles.get(s.id);
  const owner = bubble && streamRuns.get(bubble);
  const incoming = s.runId ?? runId ?? null;
  if (s.phase === "cancelled" && bubble && owner && incoming && owner !== incoming && hasAnswerSketch(bubble.dataset.markdown ?? "")) return;
  const state = bubble ? { streaming: bubble.dataset.streaming === 'true', cancelled: bubble.dataset.streaming === 'cancelled' } : undefined;
  const plan = deliveryPresentation({ kind: 'stream', phase: s.phase }, state);

  if (plan === 'ignore' || plan === 'status') return;
  if (plan === 'mark_cancelled') {
    bubble!.dataset.streaming = 'cancelled';
    bubble!.title = '这次回答未完成';
    showSketchSnapshot(bubble!);
    return;
  }
  if (!bubble) quietRunForProse();

  const target = bubble ?? addMsg('msg assistant markdown', '');
  if (!bubble) { target.dataset.deliveryId = s.id; target.dataset.deliveryKind = s.kind; deliveredBubbles.set(s.id, target); }
  bindHistorySeq(target);

  // WHY: 重连时重发同一段并不代表有新内容，仍应允许复制。
  if (sketchSnapshots.has(target) && target.dataset.markdown === s.text) return;
  resumeSketch(target);
  streamRuns.set(target, incoming);
  target.dataset.streaming = 'true';
  revealText(target, s.text, { render: renderFor(target), live: !isReplayingHistory(), final: false, onProgress: scrollToEnd });
  if (isReplayingHistory()) showSketchSnapshot(target);
  scrollToEnd();
}

function handleNoticeReceipt(ev: { receipt: TaskReceipt }): void {
  materialsTray?.noteReceipt(ev.receipt);

  if (ev.receipt.conversationId === selectedConversationId && ev.receipt.action === "abort") {
    if (ev.receipt.status === "accepted" || ev.receipt.status === "applied") {
      materialsTray?.clearPending(selectedConversationId);
    }
    else if (ev.receipt.status === "rejected" || ev.receipt.status === "failed") taskBar.noteStopFailed(ev.receipt.message);
  }

  resumeEntry.noteReceipt(ev.receipt);

  if (isSeparateAsk(ev.receipt)) { renderSeparateAsk(ev.receipt); scrollToEnd(); return; }
  const key = `${ev.receipt.conversationId}:${ev.receipt.retryOf ?? ev.receipt.requestId}`;
  const previous = receiptMessages.get(key);
  const follow = ev.receipt.followUp;
  if (follow) {
    const receipt = ev.receipt;
    const box = document.createElement('div');
    box.className = 'msg notice follow-up';
    box.dataset.ticket = follow.ticket;
    box.textContent = `「${clipTitle(receipt.text || '追问', 24)}」${receipt.message}`;
    const button = (label: string, action: 'continue' | 'cancel') => {
      const el = document.createElement('button');
      el.type = 'button'; el.className = 'mt-head-button'; el.textContent = label;
      el.onclick = () => {
        if (selectedConversationId !== receipt.conversationId) return;
        if (send({type:'follow_up_action',conversationId:receipt.conversationId,ticket:follow.ticket,action})) el.disabled = true;
        else noticeSendFailed();
      };
      box.append(el);
    };
    if (follow.state === 'ready') button('继续追问','continue');
    if (follow.state === 'waiting' || follow.state === 'ready') button('取消追问','cancel');
    if (previous) previous.replaceWith(box);
    else messagesEl.append(box);
    receiptMessages.set(key,box);
    return;
  }
  const copy = receiptCopy(ev.receipt, selectedConversationId);
  if (handoffCard && ev.receipt.conversationId === selectedConversationId && ev.receipt.taskState === "paused"
    && ev.receipt.action === "steer" && ev.receipt.status === "accepted" && !isReplayingHistory()) {
    const note = handoffCard.querySelector(".handoff-note");
    if (note) note.textContent = handoffCard.dataset.choice === "true" ? "已记下这条消息，仍在等你选择。" : copy.summary;
  }

  if (isForkDecisionSuppressed(ev.receipt) || copy.collapsed) {
    previous?.remove();
    receiptMessages.delete(key);
    return;
  }

  const restoreFocus = previous?.contains(document.activeElement);
  const receipt = renderReceipt(ev.receipt, selectedConversationId, previous, forkReceipt);
  if (previous) previous.replaceWith(receipt);
  if (!previous || !copy.inProcess) messagesEl.append(receipt);
  receiptMessages.set(key, receipt);

  if (ev.receipt.needsModel && ev.receipt.text.trim()) {
    if (!isReplayingHistory() && lastSentPage?.requestId === ev.receipt.requestId) {
      const bubble = bindUserBubbleRequestId(ev.receipt.text, ev.receipt.requestId);
      holdPendingMessage(receipt, bubble);
      resendAfterConnect.set(ev.receipt.conversationId, { text: ev.receipt.text, input: lastSentPage.input, page: lastSentPage.page, card: receipt, bubble });
      lastSentPage = null;
    } else noteNeedsModelManual(receipt);
  }

  if (restoreFocus) receipt.querySelector<HTMLElement>('summary,button')?.focus({ preventScroll: true });
  scrollToEnd();
}

function handleUserDelivery(delivery: UserDelivery): void {
  if (!delivery || typeof delivery.id !== "string" || !delivery.id) return;
  const cid = delivery.conversationId;

  if (!cid || cid !== selectedConversationId) return;

  if (delivery.kind === "ack") {
    if (!isReplayingHistory() && currentRun && delivery.text.trim()) {
      currentRun.aside = delivery.text.trim();
      renderTrail(currentRun);
    }
    voiceUI.deliver?.(delivery);
    return;
  }

  if ((delivery.kind === "reply" || delivery.kind === "finding") && delivery.text.trim()) {
    for (const line of droppedOpeningLines.splice(0)) line.remove();
    if (!currentRun) {
      for (const line of pendingOpeningLines.splice(0)) line.remove();
    }
  }
  if (currentRun?.aside && (delivery.kind === "reply" || delivery.kind === "finding")) {
    currentRun.aside = null;
    renderTrail(currentRun);
  }
  const currentRunId = conversations.get(cid)?.runId ?? null;
  const staleForStrip = currentRunId !== null && delivery.runId !== null && delivery.runId !== currentRunId;

  if ((delivery.kind === "finding" || delivery.kind === "reply") && !staleForStrip) {
    pendingSuperseded = null;
    const previous = resultByConversation.get(cid);
    const facts = delivery.facts;
    resultByConversation.set(cid, {
      summary: answerSpeech(delivery.text, delivery.sources).trim().slice(0, 160),
      remaining: facts ? facts.remaining.map((item) => item.description) : previous?.remaining ?? [],
      unknown: facts ? facts.remaining.some((item) => item.status === "unknown") : previous?.unknown ?? false,
    });
    renderTaskStrip();
  }

  if (!staleForStrip) adoptLeadAnswer(delivery.id, delivery.kind, delivery.runId);
  const existing = deliveredBubbles.get(delivery.id);

  const existingState = existing
    ? { streaming: existing.dataset.streaming === 'true', cancelled: existing.dataset.streaming === 'cancelled' }
    : undefined;

  const plan = deliveryPresentation({ kind: 'delivery' }, existingState);

  if (plan === 'status') {
    bindHistorySeq(existing!);
    return;
  }

  if (plan === 'update_text') {
    const answer = existing!;
    bindHistorySeq(answer);
    resumeSketch(answer);
    delete answer.dataset.streaming;
    revealText(answer, delivery.text, { render: renderFor(answer), live: !isReplayingHistory(), final: true, onProgress: scrollToEnd,
      after: () => { if (delivery.kind === 'reply' || delivery.kind === 'finding') { attachAnswerActions(answer, delivery); attachDeliverySources(answer, delivery); } } });
    existing!.dataset.deliveryKind = delivery.kind;
    voiceUI.deliver?.(delivery);

    noteRunAnswer(delivery, answer);
    observeDeliveredAnswer(delivery, answer);
    scrollToEnd();

    return;
  }

  voiceUI.deliver?.(delivery);

  const bubble = addMsg("msg assistant markdown", "");
  bindHistorySeq(bubble);
  revealText(bubble, delivery.text, { render: renderFor(bubble), live: !isReplayingHistory(), final: true, onProgress: scrollToEnd,
    after: () => { if (delivery.kind === 'reply' || delivery.kind === 'finding') { attachAnswerActions(bubble, delivery); attachDeliverySources(bubble, delivery); } } });
  bubble.dataset.deliveryId = delivery.id;
  bubble.dataset.deliveryKind = delivery.kind;
  deliveredBubbles.set(delivery.id, bubble);

  noteRunAnswer(delivery, bubble);
  observeDeliveredAnswer(delivery, bubble);
  scrollToEnd();
}

function send(msg: ClientMessage): boolean {
  return post({ kind: "client", msg: { ...msg, conversationId: msg.conversationId ?? selectedConversationId } });
}

function post(envelope: PanelToBg): boolean {
  if (!channel.port || !hasTransport()) return false;

  if (queuedSends.length || performance.now() - lastPortMessage > PORT_FRESH_MS) {
    queuedSends.push(envelope);
    pingPort();

    return true;
  }

  try {
    channel.port.postMessage(envelope);

    return true;
  } catch {
    return false;
  }
}

{
  const canvas = document.querySelector<HTMLCanvasElement>("#starter-orb")!;
  const brand = document.getElementById("starter-brand")!;
  brand.setAttribute("aria-label", "By Your Side");
  brand.append(...Array.from("By Your Side", (ch, i) => {
    const span = document.createElement("span");
    span.textContent = ch;
    span.setAttribute("aria-hidden", "true");
    span.style.setProperty("--i", String(i));
    return span;
  }));
  const glow = document.querySelector<HTMLCanvasElement>("#starter-glow")!;
  let stop: (() => void) | null = null;
  const observer = new IntersectionObserver(([entry]) => {
    if (entry?.isIntersecting && !stop) {
      const stopOrb = mountVoiceOrb(canvas, 56, () => "idle");
      const stopGlow = mountDottedGlow(glow, () => modelConnected === false || !brand.offsetParent ? canvas : brand);
      stop = () => { stopOrb(); stopGlow(); };
    } else if (!entry?.isIntersecting && stop) { stop(); stop = null; }
  });
  observer.observe(canvas);
}

configureOpenThreads({
  root: document.getElementById("open-threads-slot")!,
  send,
  conversations: () => conversations.values(),
  currentConversationId: () => selectedConversationId,
  ready: () => starterReady() && conversationEmpty(),
  selectConversation: (id) => selectConversation(id),
});

const resumeEntry = new ResumeEntry({
  root: document.getElementById("resume-entry-root")!,
  sendResume: (request) => send({ type: "task_action", request }),
  getContext: async () => {
    try {
      const tab = await activeTargetTab({ lastFocused: true });

      if (!tab?.id) return null;

      return { tabId: tab.id, title: tab.title ?? "", url: tab.url ?? "" };
    } catch {
      return null;
    }
  },
});

function renderStreamTaskCard(view: TaskView): void {
  const resumeRoot = document.getElementById("resume-entry-root")!;

  if (!view.runId || !view.goal || view.state === "none") return;

  let card = Array.from(messagesEl.querySelectorAll<HTMLElement>(".ai-task-card"))
    .find(node => node.dataset.runId === view.runId);

  if (card && Number(card.dataset.observedAt) > view.observedAt) return;

  if (view.state === "idle" && !view.results.length && !view.outstanding.length && !view.resumable) {
    if (card) { messagesEl.append(resumeRoot); card.remove(); }

    return;
  }

  if (!card) {
    card = document.createElement("section");
    card.className = "ai-task-card";
    card.dataset.runId = view.runId;
    card.innerHTML = `<div class="ai-task-footer"></div>`;
    appendToMessages(card);
  }

  card.dataset.observedAt = String(view.observedAt);
  (planResumeHost(view.runId) ?? card.querySelector(".ai-task-footer")!).append(resumeRoot);
}

function planResumeHost(runId: string | null | undefined): HTMLElement | null {
  const root = planCardRun?.root;

  if (!root?.isConnected || !root.matches(".plan-failed, .plan-stopped")) return null;

  if (runId && root.dataset.runId && root.dataset.runId !== runId) return null;
  let host = root.querySelector<HTMLElement>(":scope > .plan-resume");

  if (!host) {
    host = document.createElement("div");
    host.className = "plan-resume";
    root.append(host);
  }

  return host;
}

function adoptPlanResume(): void {
  const resumeRoot = document.getElementById("resume-entry-root");
  const taskCard = resumeRoot?.closest<HTMLElement>(".ai-task-card");

  if (!resumeRoot || !taskCard) return;
  const host = planResumeHost(taskCard.dataset.runId);

  if (host) host.append(resumeRoot);
}

function queryTaskView(): void {
  // WHY: 还没建的空白没有任务可看，问了助手那边只会报"会话不存在"
  if (availability !== "ready" || bootDecision.phase !== "decided" || creation.phase === "pending") return;
  send({ type: "task_view_query", requestId: crypto.randomUUID() });
}

function handleMemoryResult(msg: Extract<ServerMessage, { type: "memory_result" }>): void {
  const outcome = memoryState.receive(msg.conversationId, msg);
  processMemoryOutcome(outcome, msg.requestId);

  if (outcome.kind === "ignored") memoryInline.settleIgnored(msg.requestId);

  if (outcome.kind === "ignored" && outcome.reason === "unknown-request" && msg.ok) refreshMemoryIfStale(msg.rev);
}

function refreshMemoryIfStale(rev: number | undefined): void {
  memoryDrawerCtrl.refreshIfStale(rev, memoryInline.hasLearnedRules());
}

const inputContext = (): VoiceInputContext => {
  const context: VoiceInputContext = { attachments: attachments?.getAttachments() ?? [] };

  if (pendingAsk) {
    context.context = { tabId: pendingAsk.tabId, title: pendingAsk.title, url: pendingAsk.url, ...(pendingAsk.text ? { selection: { text: pendingAsk.text } } : {}) };
  }

  return context;
};

// WHY: 停在还没建的空白上就开口说话，先建会话，建好再由 retarget 把开头的指令投到新会话。先回 true，让语音端等着。
function sendVoice(msg: ClientMessage): boolean {
  if (onBlankPage() && msg.type === "voice" && msg.command.kind === "start") return startOnBlank({ kind: "voice" });
  return send(msg);
}

const voiceUI = mountVoiceUI(composerEl, () => selectedConversationId, sendVoice, inputContext);
dictationUI = mountDictation({
  composer: composerEl,
  inputEl,
  before: composerEl.querySelector<HTMLElement>(".voice-start")!,
  notice: (text) => addMsg("msg notice", text),
  conversation: () => selectedConversationId,
  voiceBusy: () => document.querySelector<HTMLElement>(".voice-progress")?.hidden === false,
  app,
  mountCard: (el) => { appendToMessages(el); scrollToEnd(true); },
  scrollToEnd: () => scrollToEnd(true),
});

watchLocal(STEP_VOICE_STORAGE_KEY, (voice) => voiceUI.setVoice(isStepVoice(voice) ? voice : DEFAULT_STEP_VOICE));
watchLocal(VOICE_PERSONA_STORAGE_KEY, (persona) => voiceUI.setPersona(parseVoicePersona(persona)));
watchLocal(INPROC_VOICE_MODEL_KEY, (model) => voiceUI.setVoiceModel(model));

const diagnosticRecord = composerEl.querySelector<HTMLElement>('.voice-record');

const voiceDiagnosticsEntry = document.querySelector<HTMLElement>('#voice-diagnostics-open');

function showVoiceDiagnosticsEntry(on: boolean): void {
  if (voiceDiagnosticsEntry) voiceDiagnosticsEntry.hidden = !on;
  voiceDiagnosticsEntry?.previousElementSibling?.toggleAttribute('hidden', !on);

  if (!on && diagnosticRecord) diagnosticRecord.hidden = true;
}

showVoiceDiagnosticsEntry(false);
const showVoiceChat = (on: boolean) => app.classList.toggle('voice-chat-on', on);
watchLocal(VOICE_DIAGNOSTICS_KEY, value => showVoiceDiagnosticsEntry(isVoiceDiagnosticsOn(value)));
watchLocal(VOICE_CHAT_LAB_KEY, value => showVoiceChat(isLabOn(value)));

attachBtn.addEventListener('click', () => {
  const mode = document.querySelector<HTMLSelectElement>('#marginalia-mode')!.value;

  for (const item of attachMenu.querySelectorAll<HTMLElement>('[data-marginalia]')) item.setAttribute('aria-checked', String(item.dataset.marginalia === mode));
});

attachMenu.addEventListener('click', (event) => {
  const item = (event.target as Element).closest<HTMLElement>('[data-marginalia]');

  if (!item) return;
  const select = document.querySelector<HTMLSelectElement>('#marginalia-mode')!;
  select.value = item.dataset.marginalia!;
  select.dispatchEvent(new Event('change'));
  attachments.closeMenu();
});

document.querySelector('#voice-diagnostics-open')?.addEventListener('click', () => {
  attachments.closeMenu();

  if (!diagnosticRecord) return;
  diagnosticRecord.hidden = !diagnosticRecord.hidden;
  const details = diagnosticRecord.querySelector<HTMLDetailsElement>('details');

  if (details) details.open = !diagnosticRecord.hidden;
});

function resolveServerMessage(raw: string | ServerMessage): ServerMessage | null {
  if (typeof raw === "string") return parseServerMessage(raw);
  return raw && typeof raw === "object" && typeof raw.type === "string" ? raw : null;
}

function handleServerMessage(raw: string | ServerMessage): void {
  const msg = resolveServerMessage(raw);

  if (!msg) return;

  if (msg.type === "voice") { voiceUI.receive(msg);

 return; }

  if (receiveSiteMessage(msg)) return;

  if (msg.type === "memory_result") {
    handleMemoryResult(msg);

    return;
  }

  if (receiveSkillMessage(msg)) return;

  if (msg.type === "task_history_result") {
    if (memoryInline.settleTaskHistory(msg.requestId, msg.ok, msg.error)) {
      if (msg.ok && !memoryDrawer.hidden) requestPastTasks();

      return;
    }

    if (!receiveOpenThreadsTasks(msg)) handlePastTasksResult(msg);

    return;
  }

  if (msg.type === "conversation_created" || msg.type === "conversation_updated") {
    upsertConversation(msg.conversation);

    if (msg.type === 'conversation_created' && msg.requestId) {
      const pending = receiptForks.get(msg.requestId);

      if (pending) {
        clearTimeout(pending.timer); receiptForks.delete(msg.requestId);
        const {request} = pending;
        const moved: TaskActionRequest = {requestId:crypto.randomUUID(),conversationId:msg.conversation.id,source:'text',action:'start',expectedRunId:null,forkedFrom:{conversationId:request.conversationId,requestId:request.requestId},text:request.text,context:request.context,pages:request.pages,attachments:request.attachments};

        if (send({type:'task_action',conversationId:msg.conversation.id,request:moved})) { pending.resolve(); selectConversation(msg.conversation.id); }
        else pending.reject(new Error('新会话已建好，原来的消息还没发出。连接恢复后，再发一次。'));
      }
    }

    const completed = msg.type === "conversation_created" && takeConversationCreation(msg.requestId);
    if (completed) {
      // WHY: 刚按发送就切去旧会话时，创建结果仍属于原请求。只向它返回的编号移交草稿。
      moveDraft(completed.id, msg.conversation.id);
      selectConversation(msg.conversation.id, true, completed.id);

      if (completed.phase === "send_when_created") sendAfterCreated(msg.conversation.id);
    }

    renderConversations();

    return;
  }

  if (msg.type === "conversation_list") {
    applyServerConversationList(msg.conversations);

    return;
  }

  if (msg.conversationId && msg.conversationId !== selectedConversationId) {
    if (msg.type === "model_info" && Array.isArray(msg.models) && msg.models.length > 0) modelMenu.update(undefined, msg.models);

    return;
  }

  switch (msg.type) {
    case "hello_ok":
      setStatus("on", "已连接");
      modelMenu.update(msg.model, msg.models ?? []);
      noteModelInfo(msg.model, msg.models);
      noteModelPresence(msg.model, msg.models);
      modelMenu.connected();
      break;
    case "model_info":
      modelMenu.update(msg.model, msg.models);
      noteModelInfo(msg.model, msg.models);

      if (msg.model || msg.models?.length) noteModelPresence(msg.model, msg.models);
      break;
    case "model_key_save_result":
      keySaves.get(msg.requestId)?.(msg.ok);
      keySaves.delete(msg.requestId);
      break;
    case "model_key_test_result":
      keyTests.get(msg.requestId)?.(msg);
      keyTests.delete(msg.requestId);
      break;
    case "status":
      setSessionState(msg.sessionId ?? LEAD_SESSION_ID, msg.state);

      if ((msg.sessionId ?? LEAD_SESSION_ID) === LEAD_SESSION_ID && currentRun) {
        if (msg.state === "user") closeThink(currentRun, eventTime());
        else if (msg.state === "running" && !toolChips.size) openThink(currentRun, eventTime());
      }

      if (msg.state === "running" && (msg.sessionId ?? LEAD_SESSION_ID) === LEAD_SESSION_ID && awaitingFirstStep()) ensureRun();
      break;
    case "task_view":
      resumeEntry.apply(msg.view.continuation ? null : msg.view, { checkpointUnavailable: conversations.get(selectedConversationId)?.checkpoint === "unavailable" });

      if (lastRun?.answer && lastRun.receipt && lastRun.root.classList.contains("done") && lastRun.root.isConnected) paintAnsweredTitle(lastRun);

      if (msg.view.conversationId === selectedConversationId) renderStreamTaskCard(msg.view);
      renderTaskStrip();

      if (msg.view.conversationId === selectedConversationId) taskBar.updateView(msg.view);
      break;
    case "team_status":
      if (msg.team === null) { applyTeamRun(emptyTeamRun()); break; }
      noteRunStarted(conversations.get(selectedConversationId)?.runId);
      applyTeamStatus(msg.team, msg.runId);
      break;
    case "agent_event":
      handleAgentEvent(msg.event, msg.sessionId, msg.runId);
      break;
    default:
      break;
  }
}

function fillUndoAnswer(): HTMLElement | null {
  const answer = messagesEl.querySelector<HTMLElement>(".msg.assistant.answer-latest");
  const user = Array.from(messagesEl.querySelectorAll<HTMLElement>(".msg.user")).pop();

  if (!answer || (user && answer.compareDocumentPosition(user) & Node.DOCUMENT_POSITION_FOLLOWING)) return null;

  return answer;
}

setFillUndoHost({
  send: () => channel.port?.postMessage({ kind: "fill_undo", conversationId: selectedConversationId } satisfies PanelToBg),
  follow: () => scrollToEnd(),
});

function handleBgMessage(envelope: BgToPanel): void {
  if (envelope.kind === "page_translation_state") {
    setPageTranslated(envelope.translated);

    return;
  }

  if (envelope.kind === "fill_undo") {
    if (envelope.conversationId && envelope.conversationId !== selectedConversationId) return;
    noteFillUndo(envelope.undo, envelope.refused, fillUndoAnswer());
    if (envelope.undo) {
      planUndo = envelope.undo;
      paintPlanCard();
    } else if (planUndo?.state === "ready") retirePlanCard();

    return;
  }

  if (envelope.kind === "pong") {
    noteChannelMessage();
    reconnectAttempt = 0;
    flushQueuedSends();

    return;
  }

  if (envelope.kind === "conversations") {
    applyConversationsEnvelope(envelope);

    return;
  }

  if (envelope.kind === "server") {
    if (envelope.conversationId && envelope.conversationId !== selectedConversationId
      && !envelope.msg.type.startsWith("conversation_") && envelope.msg.type !== "memory_result" && envelope.msg.type !== "task_history_result" && envelope.msg.type !== "skill_operations_result" && envelope.msg.type !== "site_note_delete_result" && envelope.msg.type !== "site_note_list_result"
      && envelope.msg.type !== "model_info") return;
    handleServerMessage(envelope.msg);

    return;
  }

  if (envelope.kind === "history") {
    if ((envelope.conversationId ?? "default") !== selectedConversationId) return;

    if (bootDecision.phase !== "decided") {
      for (const entry of envelope.entries) {
        const item = entry.item;

        if (item.kind === "server" && item.msg.type === "agent_event" && (item.msg.event.kind === "user_delivery" || item.msg.event.kind === "user_delivery_stream")) {
          handleAgentEvent(item.msg.event, item.msg.sessionId, item.msg.runId);
        }
      }

      return;
    }

    if (!historyPrimed && envelope.replay !== true) return;

    applyHistory(envelope.entries, envelope.replay === true);

    return;
  }

  if (envelope.kind === "synced") {
    restoreLostSend();
    const undoAnswer = fillUndoAnswer();

    if (undoAnswer) {
      adoptFillUndo(undoAnswer);
      const undo = fillUndoOf(undoAnswer);
      if (undo && lastRun?.receipt && planCardAnswer(lastRun) === undoAnswer) {
        planCardRun = lastRun;
        planUndo = undo;
        lastRun.root.classList.add("plan-card");
        paintPlanCard();
      }
    }

    return;
  }

  if (envelope.kind === "page_section" || envelope.kind === "marginalia") {
    marginalia.receive(envelope);

    return;
  }

  if (envelope.kind === "ask_selection") {
    if (envelope.conversationId && envelope.conversationId !== selectedConversationId) return;
    applyPendingAsk(envelope.ask);

    return;
  }

  if (envelope.kind === "turn_context") {
    if ((envelope.conversationId ?? "default") !== selectedConversationId) return;
    const bubble = userBubbles.get(envelope.seq);

    if (bubble) renderTurnContext(bubble, envelope.context);

    return;
  }

  if (envelope.kind === "mention_status") {
    if ((envelope.conversationId ?? "default") !== selectedConversationId) return;
    const row = userBubbles.get(envelope.seq)?.nextElementSibling;
    const chip = row instanceof HTMLElement && row.matches(".ctx-chips")
      ? row.querySelector<HTMLElement>(`.ctx-chip[data-tab-id="${envelope.tabId}"]`)
      : null;
    if (chip) {
      chip.dataset.status = envelope.status;
      if (envelope.status === "read" && !chip.querySelector(".ctx-ok")) {
        const ok = document.createElement("span");
        ok.className = "ctx-ok";
        ok.textContent = "✓";
        chip.append(ok);
      }
      const reason = plainError(envelope.reason, "");
      if (reason) chip.title = `${chip.title}\n${reason}`;
    }

    return;
  }

  if (envelope.kind === "page_refs_found" || envelope.kind === "page_ref_pointed") {
    pageRefWaits.get(envelope.id)?.(envelope.kind === "page_refs_found" ? envelope.names : envelope.ok);
    pageRefWaits.delete(envelope.id);

    return;
  }

  if (envelope.kind === "inspect_step_result") {
    if ((envelope.conversationId ?? "default") !== selectedConversationId) return;
    applyStepResult(envelope.requestId, envelope.ok);

    return;
  }

  if (envelope.kind === "handoff_phase") {
    if ((envelope.conversationId ?? "default") !== selectedConversationId) return;
    applyHandoffPhase(envelope.phase);

    return;
  }

  if (envelope.kind === "delivery") {
    if ((envelope.conversationId ?? "default") !== selectedConversationId) return;
    const receipt = parseDeliveryReceipt(envelope);

    if (receipt) handleDeliveryReceipt(receipt);

    return;
  }

  if (envelope.kind !== "conn") return;
  setTransportConnected(envelope.state === "connected");
  renderConversations();

  if (envelope.state === "connected") {
    flushQueuedSends();
    setStatus("on", "已连接");
    voiceUI.reconnected();
    queryTaskView();
    marginalia.refresh();

    if (bootDecision.phase !== "decided" && bootInheritedId !== null) resolveBootSession(bootInheritedId, conversations.size > 0);
  } else if (envelope.state === "connecting") {
    setStatus("retry", "连接中…");
  } else {
    interruptSketches("offline");
    if (!panelLive(sessionRun.values(), teamView).userHasPage) {
      closeBlocks(true);
      finishRun();
      sessionRun.clear();
      applyTeamRun(emptyTeamRun());
    }

    resetCreationAfterFailure();
    sendWhenRead(selectedConversationId);
    renderConversations();
    modelMenu.reset();
    setStatus("off", "未连接");

    if (envelope.detail && envelope.detail !== lastDisconnectDetail) {
      lastDisconnectDetail = envelope.detail;
      addMsg("msg notice", envelope.detail);
    }

  }
}

let lastHistorySeq = 0;

let currentHistorySeq: number | null = null;
let currentHistorySeqs: readonly number[] | null = null;

let historyOccurredAt: number | undefined;

const messageSeqs = new WeakMap<HTMLElement, Set<number>>();

const seqElements = new Map<number, Set<HTMLElement>>();

function bindHistorySeqList(el: HTMLElement, seqList: readonly number[]): void {
  let seqs = messageSeqs.get(el);
  if (!seqs) {
    seqs = new Set<number>();
    messageSeqs.set(el, seqs);
  }
  let added = false;
  for (const itemSeq of seqList) {
    if (!Number.isSafeInteger(itemSeq) || itemSeq <= 0) continue;
    if (!seqs.has(itemSeq)) {
      seqs.add(itemSeq);
      added = true;
    }
    let els = seqElements.get(itemSeq);
    if (!els) {
      els = new Set<HTMLElement>();
      seqElements.set(itemSeq, els);
    }
    els.add(el);
  }
  if (added) el.dataset.historySeqs = [...seqs].join(",");
  if (!el.matches(".msg.assistant")) ensureMessageDeleteButton(el);
}

function bindHistorySeq(el: HTMLElement | null | undefined, seq: number | null = currentHistorySeq): void {
  if (!el) return;
  if (seq === currentHistorySeq && currentHistorySeqs && currentHistorySeqs.length > 1) {
    bindHistorySeqList(el, currentHistorySeqs);
    return;
  }
  if (seq == null || !Number.isSafeInteger(seq) || seq <= 0) return;
  let seqs = messageSeqs.get(el);

  if (!seqs) {
    seqs = new Set<number>();
    messageSeqs.set(el, seqs);
  }
  seqs.add(seq);
  el.dataset.historySeqs = [...seqs].join(",");

  let els = seqElements.get(seq);

  if (!els) {
    els = new Set<HTMLElement>();
    seqElements.set(seq, els);
  }
  els.add(el);

  if (!el.matches(".msg.assistant")) ensureMessageDeleteButton(el);
}

function hasActiveTask(): boolean {
  if (panelActivity.live) return true;
  for (const c of conversations.values()) {
    if (c.state !== "idle") return true;
  }

  return false;
}

function syncMessageDeleteAvailability(): void {
  messagesEl.classList.toggle("delete-locked", hasActiveTask());
}

function ensureMessageDeleteButton(el: HTMLElement): void {
  if (!el.matches(".msg.user, .msg.assistant, .msg.notice, .msg.error")) return;
  if (!messageSeqs.get(el)?.size) return;

  const isAssistant = el.matches(".msg.assistant");
  const actions = isAssistant ? el.querySelector<HTMLElement>(":scope > .answer-actions") : null;
  if (isAssistant && (!actions || el.matches(".opening-line") || el.dataset.deliveryKind === "ack")) return;

  const existing = el.querySelector<HTMLButtonElement>(":scope > .answer-actions > .msg-delete-btn, :scope > .msg-hover-actions > .msg-delete-btn");
  if (existing) return;

  const button = document.createElement("button");
  button.type = "button";
  button.className = "msg-delete-btn";
  button.setAttribute("aria-label", "删除这条消息");
  button.title = "删除";
  button.append(icon(Trash2));
  button.addEventListener("click", (event) => {
    event.stopPropagation();
    void requestDeleteMessage(el);
  });

  if (actions) {
    const anchor = actions.querySelector(".answer-command-btn");
    if (anchor) anchor.after(button);
    else actions.append(button);

    return;
  }

  const wrap = document.createElement("div");
  wrap.className = "msg-hover-actions";
  wrap.append(button);
  el.append(wrap);
}

async function requestDeleteMessage(el: HTMLElement): Promise<void> {
  if (hasActiveTask()) return;
  const seqs = [...(messageSeqs.get(el) ?? [])];

  const conversationId = selectedConversationId;
  if (!seqs.length || !channel.port || document.querySelector(".confirm-dialog")) return;
  const confirmed = await confirmAction({
    title: "删除这条消息？",
    description: "只删除这一条，其他消息和已保存的记忆会保留。删除后无法恢复。",
    confirmLabel: "删除",
  });
  if (confirmed && !hasActiveTask() && el.isConnected && selectedConversationId === conversationId) {
    channel.port?.postMessage({ kind: "delete_message", seqs, conversationId } satisfies PanelToBg);
  }
}

function removeRenderedMessage(el: HTMLElement): void {
  const wasLatest = el.classList.contains("answer-latest");

  if (el.matches(".msg.user")) {
    const seq = Number(el.dataset.seq);
    clearTimeout(pendingRedelivers.get(seq)?.timer);
    pendingRedelivers.delete(seq);
    removeUserBubble(seq, el);
  } else {
    if (el.dataset.deliveryId) deliveredBubbles.delete(el.dataset.deliveryId);
    if (el === currentAssistant) {
      currentAssistant = null;
      currentAssistantText = "";
    }
    if (leadAnswer?.el === el) leadAnswer = null;
    el.remove();
  }

  if (wasLatest) {
    const last = Array.from(messagesEl.querySelectorAll<HTMLElement>(".msg.assistant")).pop();
    last?.classList.add("answer-latest");
  }
}

function handleMessagesDeleted(seqs: number[]): void {
  const toRemove = new Set<HTMLElement>();

  for (const seq of seqs) {
    const els = seqElements.get(seq);

    if (!els) continue;
    for (const el of els) toRemove.add(el);
  }

  for (const el of toRemove) {
    const owned = messageSeqs.get(el);

    if (owned) {
      for (const seq of owned) {
        const els = seqElements.get(seq);
        els?.delete(el);
        if (els && els.size === 0) seqElements.delete(seq);
      }
      messageSeqs.delete(el);
    }

    if (el.isConnected) removeRenderedMessage(el);
  }
  quoteSelection.mark(attachments.quotes());
  updateStarterVisibility();
}

// WHY: 会话删掉后，侧栏里它的草稿、结果卡、附件缓存要跟着清，不然重连后会在别的地方冒出来。
function handleConversationDeleted(id: string, nextSelectedId: string): void {
  conversations.delete(id);
  for (const table of [completedConversations, resultByConversation, separateAskOrigins, resendAfterConnect, conversationDrafts, draftFingerprints, sendAfterRead]) table.delete(id);
  attachments.forget(id);
  for (const item of unconfirmedSends.values()) if (item.conversationId === id) confirmSentText(item.text, item.requestId);
  fileErrorsElsewhere.delete(id);
  if (selectedConversationId === id) selectConversation(nextSelectedId, true, id);
  else renderConversations();
  draftWrites = draftWrites.catch(() => {}).then(() => chrome.storage.local.remove([DRAFT_KEY + id, DRAFT_ATTACHMENTS_KEY + id]));
}

function handleChatHistoryCleared(nextConversations: ConversationSummary[], nextSelectedId: string): void {
  finishBootSession();
  if (bootCreateTimer !== null) clearTimeout(bootCreateTimer);
  bootCreateTimer = null;
  creation = { phase: "idle" };
  conversations.clear();
  for (const c of nextConversations) upsertConversation(c);
  draftGeneration = readDraftGeneration();
  draftRevision++;
  unconfirmedSends.clear();
  conversationDrafts.clear();
  draftFingerprints.clear();
  sendAfterRead.clear();
  fileErrorsElsewhere.clear();
  completedConversations.clear();
  resultByConversation.clear();
  separateAskOrigins.clear();
  conversationMenuCtrl.reset();
  resendAfterConnect.clear();
  pendingDraft = null;
  resumeBlankAtBoot = false;
  firstAction = null;
  try { sessionStorage.removeItem(PANEL_CONVERSATION_KEY); } catch {  }

  selectedConversationId = nextSelectedId || "default";
  availability = hasTransport() ? "ready" : "selected_offline";
  resetConversationRender();
  restoringDraft = true;
  inputEl.value = "";
  autoResize();
  pendingAsk = null;
  askCiteEl.hidden = true;
  attachments.resetAll(selectedConversationId);
  tabMentions.clear();
  restoringDraft = false;
  historyPrimed = true;
  currentDraftReady = true;
  renderConversations();
  renderTaskStrip();
  taskBar.reset();
  updateStarterVisibility();
}

function eventTime(): number { return historyEventTime(isApplyingHistory(), historyOccurredAt); }

const userBubbles = new Map<number, HTMLElement>();

const pendingRedelivers = new Map<number, { original: ClientMessage; awaitingHistory?: boolean; timer: ReturnType<typeof setTimeout> }>();

const REDELIVER_TIMEOUT_MS = 10_000;

function clearPendingRedelivers(): void {
  for (const pending of pendingRedelivers.values()) clearTimeout(pending.timer);
  pendingRedelivers.clear();
}

function enableRetry(bubble: HTMLElement): void {
  const retry = bubble.querySelector<HTMLButtonElement>("button[data-retry]");

  if (!retry) return;
  retry.disabled = false;
  retry.textContent = "重试";
}

function removeUserBubble(seq: number, bubble: HTMLElement): void {
  const chips = bubble.nextElementSibling;

  if (chips instanceof HTMLElement && chips.matches(".ctx-chips")) chips.remove();
  bubble.remove();
  userBubbles.delete(seq);
}

function replaceRetriedBubble(requestId: string | undefined, text: string): void {
  for (const [seq, pending] of pendingRedelivers) {
    if (!pending.awaitingHistory) continue;
    const msg = pending.original;
    if (msg.type === "task_action" ? requestId !== msg.request.requestId
      : (msg.type !== "user_message" && msg.type !== "steer") || requestId || text !== msg.text) continue;
    clearTimeout(pending.timer);
    pendingRedelivers.delete(seq);
    const bubble = userBubbles.get(seq);
    if (bubble) removeUserBubble(seq, bubble);
    return;
  }
}

function handleDeliveryReceipt({ seq, ok, text, original, reason }: DeliveryReceipt): void {
  const bubble = userBubbles.get(seq);
  const pending = pendingRedelivers.get(seq);

  if (pending) {
    clearTimeout(pending.timer);
    pendingRedelivers.delete(seq);
  }

  if (!bubble) return;

  if (ok) {
    bubble.classList.remove("undelivered");
    bubble.querySelectorAll(".delivery-tag, button[data-retry]").forEach((el) => el.remove());
    delete bubble.dataset.failed;

    return;
  }

  if (reason) {
    if (!pending) return;

    if (reason === "gone") {
      if (!send(pending.original)) {
        enableRetry(bubble);
        noticeSendFailed();
        return;
      }
      pending.awaitingHistory = true;
      pending.timer = setTimeout(() => {
        pendingRedelivers.delete(seq);
        enableRetry(bubble);
      }, REDELIVER_TIMEOUT_MS);
      pendingRedelivers.set(seq, pending);
      return;
    }
    removeUserBubble(seq, bubble);

    return;
  }

  if (bubble.dataset.failed === "true") {
    enableRetry(bubble);

    return;
  }

  if (!original || text === undefined) return;
  bubble.dataset.failed = "true";
  bubble.classList.add("undelivered");
  chapters.deliveryFailed();
  const tag = document.createElement("span");
  tag.className = "delivery-tag";
  tag.textContent = "未送达";
  const retry = document.createElement("button");
  retry.type = "button";
  retry.dataset.retry = "";
  retry.textContent = "重试";
  retry.title = "重新发送这条消息";
  retry.onclick = () => {
    if (!post({ kind: "redeliver", seq, text, conversationId: selectedConversationId })) {
      noticeSendFailed();

      return;
    }

    retry.disabled = true;
    retry.textContent = "已重试";
    clearTimeout(pendingRedelivers.get(seq)?.timer);
    pendingRedelivers.set(seq, {
      original,
      timer: setTimeout(() => {
        pendingRedelivers.delete(seq);
        enableRetry(bubble);
      }, REDELIVER_TIMEOUT_MS),
    });
  };

  bubble.append(tag, retry);
}

function showRestoredSketches(restoring: boolean): void {
  if (!restoring) return;
  if (leadAnswer) showSketchSnapshot(leadAnswer.el);
  if (currentAssistant) showSketchSnapshot(currentAssistant);
}

function applyHistory(entries: PanelHistoryEntry[], restoring = false): void {
  historyMode = restoring ? "replaying" : "applying_updates";
  // WHY: only for a full restore, since hiding the list loses the scroll position.
  const wholeConversation = restoring && lastHistorySeq === 0;

  if (wholeConversation) messagesEl.style.display = "none";

  let appliedSteps = 0;
  // WHY: 截断的历史可能从插话开始，见到任务状态前不把它当成一次新的提问。
  let truncated = wholeConversation && (entries[0]?.seq ?? 0) > 1;

  try {
    try {
      const steps = coalesceHistoryEntries(entries, lastHistorySeq);
      appliedSteps = steps.length;
      for (const step of steps) {
        const entry = step.entry;
        currentHistorySeq = entry.seq;
        currentHistorySeqs = step.seqs;
        historyOccurredAt = entry.occurredAt;

        if (entry.item.kind === "user") {
          sourceTurns.beginTurn();
          const steering = panelActivity.running && !entry.item.undelivered;

          restoreSupersededAnswer();

          if (!panelActivity.running) {
            runStartAt = eventTime();
          }
          const entryRequestId = resolveUserEntryRequestId(entry.item, entry.item.text, restoring);
          const sentHere = !!entryRequestId && unconfirmedSends.get(entryRequestId)?.conversationId === selectedConversationId;
          confirmSentText(entry.item.text, entryRequestId, restoring);
          if (!restoring) replaceRetriedBubble(entryRequestId, entry.item.text);
          const resent = resending && resending.conversationId === selectedConversationId && resending.text === entry.item.text ? resending : null;
          resending = null;
          resendAfterConnect.delete(selectedConversationId);
          const held = messagesEl.querySelector<HTMLElement>(".msg.user.held-pending");
          const reuse = resent?.bubble?.isConnected ? resent.bubble : held && entry.item.text && (held.dataset.sentText ?? held.querySelector(".user-msg-text")?.textContent ?? held.textContent ?? "").trim() === entry.item.text.trim() ? held : null;
          const bubble = reuse ?? addUserMsg(entry.item.text, entry.item.attachments, entryRequestId);
          if (sentHere && !restoring && !reuse && !entry.item.undelivered && !entry.item.card) {
            animateSentBubble(bubble, wasEmpty ? messagesEl : undefined);
          }

          if (entryRequestId) bubble.dataset.requestId = entryRequestId;
          bubble.dataset.seq = String(entry.seq);
          userBubbles.set(entry.seq, bubble);
          bindHistorySeq(bubble, entry.seq);
          chapters.noteUserTurn(bubble, entry.item, !truncated && !panelActivity.running && !panelActivity.userHasPage);

          if (entry.item.card) proactiveCard.turn(entry.item.card, bubble, entry.occurredAt);
          else if (entry.item.context) renderTurnContext(bubble, entry.item.context);

          if (steering) placeRunAfterSteer(bubble);

          if (entry.item.undelivered) handleDeliveryReceipt({ seq: entry.seq, ok: false, text: entry.item.text, original: entry.item.undelivered.original });
        }
        else {
          if (entry.item.msg.type === "status") truncated = false;
          chapters.noteServer(entry.item.msg);
          handleServerMessage(entry.item.msg);
        }

        lastHistorySeq = step.lastSeq;
      }
      showRestoredSketches(restoring);
    } finally {
      if (wholeConversation) {
        messagesEl.style.display = "";
        const answers = [...shortenLater].filter((answer) => answer.isConnected);
        shortenLater.clear();
        attachShorten(answers);
      }
    }
    if (wholeConversation) {
      syncEmpty();
      chapters.flush();
      scrollToEnd();
    }
  } finally {
    historyMode = "live";
    currentHistorySeq = null;
    currentHistorySeqs = null;
    historyOccurredAt = undefined;
    lastReplayStaticRender = null;
  }

  if (currentRun && !restoring) syncRunOrb(currentRun);
  const wasPrimed = historyPrimed;
  historyPrimed = true;
  memoryInline.noteReopenedAsks(restoring);
  const quotes = attachments.quotes();
  if (restoring || !wasPrimed || quotes.length > 0) quoteSelection.mark(quotes);
  if (restoring || !wasPrimed) updateStarterVisibility();
  if (!wholeConversation && (appliedSteps > 0 || restoring || !wasPrimed)) scrollToEnd(false);
}

function noteChannelMessage(): void {
  lastPortMessage = performance.now();
  if (channel.phase === "awaiting_pong") channel = { phase: "connected", port: channel.port };
}

function connect(): void {
  let p: chrome.runtime.Port;

  try {
    p = chrome.runtime.connect({ name: PANEL_PORT_NAME });
  } catch {
    scheduleReconnect();

    return;
  }

  channel = channel.phase === "awaiting_pong" ? { ...channel, port: p } : { phase: "connected", port: p };
  lastPortMessage = performance.now();
  watchPort();
  p.onMessage.addListener((msg: BgToPanel) => {
    if (channel.port !== p) return;
    noteChannelMessage();
    if (msg.kind === "message_deleted") {
      if ((msg.conversationId ?? "default") === selectedConversationId) handleMessagesDeleted(msg.seqs);
    } else if (msg.kind === "chat_history_cleared") {
      if (msg.clearGeneration && msg.clearGeneration === observedClearGeneration) {
        setConversationList(msg.conversations, msg.conversations.length > 0);
        renderConversations();
      } else {
        if (msg.clearGeneration) observedClearGeneration = msg.clearGeneration;
        handleChatHistoryCleared(msg.conversations, msg.selectedConversationId);
      }
    } else if (msg.kind === "conversation_deleted") {
      handleConversationDeleted(msg.conversationId, msg.selectedConversationId);
    } else {
      handleBgMessage(msg);
    }
    flushQueuedSends();
  });
  p.onDisconnect.addListener(() => {
    if (channel.port !== p) return;
    channel = { phase: "disconnected", port: null };
    setTransportConnected(false);
    interruptSketches("offline");
    voiceUI.disconnect();
    scheduleReconnect();
  });
  const sync: Extract<PanelToBg, { kind: "sync" }> = { kind: "sync", afterSeq: lastHistorySeq, selection: issuedSelection, blank: onBlankPage() };
  if (observedClearGeneration !== null) sync.clearGeneration = observedClearGeneration;

  if (hasConversation()) sync.conversationId = selectedConversationId;
  else {
    const remembered = rememberedConversation();

    if (remembered) sync.conversationId = remembered;
  }
  p.postMessage(sync satisfies PanelToBg);
  void targetWindowId().then(windowId => {
    if (windowId != null && channel.port === p) p.postMessage({ kind: "panel_window", windowId } satisfies PanelToBg);
  }).catch(() => {  });
}

function rememberedConversation(): string | undefined {
  try { return sessionStorage.getItem(PANEL_CONVERSATION_KEY) ?? undefined; } catch { return undefined; }
}

function reportFocus(): void {
  try { channel.port?.postMessage({ kind: "focus" } satisfies PanelToBg); } catch {  }
}

window.addEventListener("focus", reportFocus);
document.addEventListener("pointerdown", reportFocus, true);

function watchPort(): void {
  portWatch ??= setInterval(pingPort, PORT_PING_MS);
}

function pingPort(): void {
  if (channel.phase !== "connected") return;
  const sentAt = performance.now();
  channel = { phase: "awaiting_pong", port: channel.port, sentAt };

  try {
    channel.port.postMessage({ kind: "ping" } satisfies PanelToBg);
  } catch {
    replaceDeadPort();

    return;
  }

  setTimeout(() => {
    if (channel.phase === "awaiting_pong" && channel.sentAt === sentAt) replaceDeadPort();
  }, PORT_PONG_TIMEOUT_MS);
}

function flushQueuedSends(): void {
  if (!channel.port || !hasTransport()) return;

  for (const queued of queuedSends.splice(0)) {
    channel.port.postMessage(queued);

    if (queued.kind === "client" && queued.msg.type === "task_action") {
      const pending = unconfirmedSends.get(queued.msg.request.requestId);
      if (pending?.postedOn === "queued") pending.postedOn = channel.port;
    }
  }
}

function replaceDeadPort(): void {
  console.info("[voice] panel_port_replaced", JSON.stringify({ lastMessageAgeMs: performance.now() - lastPortMessage, pingAgeMs: channel.phase === "awaiting_pong" ? performance.now() - channel.sentAt : null }));
  const dead = channel.port;
  channel = { phase: "disconnected", port: null };
  setTransportConnected(false);
  interruptSketches("offline");
  voiceUI.disconnect();

  try {
    dead?.disconnect();
  } catch {
  }

  connect();
}

function scheduleReconnect(): void {
  setStatus("retry", "重连中…");
  const delay = Math.min(5_000, 500 * 2 ** reconnectAttempt);
  reconnectAttempt += 1;
  setTimeout(connect, delay);
}

function autoResize(): void {
  inputEl.style.height = "auto";
  inputEl.style.height = `${Math.min(inputEl.scrollHeight, 140)}px`;
  refreshCaret();
  syncSteerSend();
  composerEl.classList.toggle("has-text", Boolean(inputEl.value.trim()));
  materialsTray?.sync();
}

let inputWidth = 0;
new ResizeObserver(() => {
  if (inputEl.clientWidth === inputWidth) return;
  inputWidth = inputEl.clientWidth;
  autoResize();
}).observe(inputEl);

const quoteSelection = new QuoteSelection({
  messages: messagesEl,
  add: (quote) => attachments.addQuote(quote),
  onJump: () => { pinned = false; },
});

attachments = new AttachmentsManager({
  composerEl,
  stripEl: attachmentsStrip,
  quoteStripEl: document.getElementById("quote-strip")!,
  onQuoteOpen: (quote) => quoteSelection.jump(quote),
  onQuoteKeydown: (event) => {
    if (event.key === "Escape" && !event.isComposing) inputEl.focus({ preventScroll: true });
    if (!shouldSendOnKeydown(event, sendShortcut)) return;
    event.preventDefault();
    if (sendInput()) inputEl.focus({ preventScroll: true });
  },
  inputEl,
  attachBtn,
  menuEl: attachMenu,
  fileInputEl: fileInput,
  onChanged: (_count, scope) => {
    if (!scope || scope === selectedConversationId) {
      autoResize();
      saveDraft();
    } else {
      const draft = conversationDrafts.get(scope) ?? { text: "", attachments: [], ask: null };
      draft.attachments = attachments.getAttachments(scope);
      conversationDrafts.set(scope, draft);
      writeDraft(scope, draft, true);
    }
  },
  onDisplayChanged: (scope) => {
    if (scope && scope !== selectedConversationId) return;
    materialsTray?.sync();
    pagePicker?.sync();
    quoteSelection.mark(attachments?.quotes() ?? []);
    setPlaceholder();
  },
  onError: (errMsg, scope) => {
    if (!scope || scope === selectedConversationId) addMsg("msg error", errMsg);
    else fileErrorsElsewhere.set(scope, [...(fileErrorsElsewhere.get(scope) ?? []), errMsg]);
  },
});

const pickBtn = document.getElementById("pick-btn") as HTMLButtonElement;
pickBtn.append(icon(MousePointer2));
pagePicker = new PagePicker({
  button: pickBtn,
  picks: () => attachments.picks(),
  add: async (pick, dataUrl) => { await attachments.addPick(pick, dataUrl); },
  remove: (id) => attachments.removePick(id),
  sent: () => { for (const pick of attachments.picks()) attachments.removePick(pick.id); },
  onActive: () => {
    setPlaceholder();
    inputEl.focus({ preventScroll: true });
  },
  onError: (message) => { addMsg("msg error", message); },
});

materialsTray = new MaterialsTray({
  root: document.getElementById("materials-tray-root")!,
  app,
  inputHasText: () => Boolean(inputEl.value.trim()),
  conversationId: () => selectedConversationId,
  onRetry: (original) => {
    const request = retryRequest(original, conversations.get(original.conversationId)?.runId ?? null);

    if (!send({ type: "task_action", request })) { noticeSendFailed(); return false; }
    materialsTray?.noteRequestSent(request);
    return true;
  },
  page: () => activeTabInfo ? { tabId: activeTabInfo.id, title: activeTabInfo.title, url: activeTabInfo.url } : null,
  selection: () => pendingAsk,
  mentions: () => tabMentions.items(),
  attachments: () => attachments.snapshot(selectedConversationId),
  onMention: () => {
    const start = inputEl.selectionStart ?? inputEl.value.length;
    const end = inputEl.selectionEnd ?? start;
    const before = inputEl.value.slice(0, start);
    inputEl.setRangeText(before && !/\s$/.test(before) ? " @" : "@", start, end, "end");
    inputEl.dispatchEvent(new Event("input", { bubbles: true }));
    inputEl.focus({ preventScroll: true });
  },
  onRemove: removeDraftMaterials,
});
materialsTray.sync();

async function resolveTabPage(tabId: number): Promise<{ title?: string; url?: string } | null> {
  try {
    const { title, url } = await chrome.tabs.get(tabId);

    return { title, url };
  } catch { return null; }
}

function activeTabId(): Promise<number | null> {
  return activeTargetTab({ lastFocused: true })
    .then((tab) => tab ?? chrome.tabs.query({ active: true }).then(([fallback]) => fallback).catch(() => undefined))
    .then((tab) => tab?.id ?? null)
    .catch(() => null);
}

const taskBar = new TaskBar({
  root: document.getElementById("task-bar-root")!,
  resolvePage: resolveTabPage,
  currentConversationId: () => selectedConversationId,
  onRetryControl: (action) => {
    if (action === "stop") stopCurrentTask();
    else requestTakeover();
  },
  onContinuationControl: (action, view) => {
    const context = activeTabContext();
    send({ type: 'task_action', request: { requestId: crypto.randomUUID(), conversationId: view.conversationId, source: 'text', action, expectedRunId: view.runId, expectedControlVersion: view.controlVersion, ...(context ? { context } : {}) } });
  },
});

window.addEventListener("pagehide", () => taskBar.dispose());

function removeDraftMaterials(items: TrayRemoval[]): () => void {
  const generation = draftGeneration;
  const beforeAsk = pendingAsk;
  const beforeMentions = tabMentions.items();
  const beforeAttachments = attachments.getAttachments(selectedConversationId);

  for (const item of items) {
    if (item.kind === "selection") clearPendingAsk();
    else if (item.kind === "mention" && item.tabId !== undefined) tabMentions.remove(item.tabId);
    else if (item.kind === "attachment" && item.attachmentId) attachments.removeItem(item.attachmentId, selectedConversationId);
  }

  autoResize();
  saveDraft();

  return () => {
    if (generation !== draftGeneration) return;
    if (beforeAsk) {
      applyPendingAsk(beforeAsk);
      void chrome.storage?.session?.set({ [ASK_STORE]: { ...beforeAsk, conversationId: selectedConversationId } });
    }
    tabMentions.restore(beforeMentions, { keepStatus: true });
    attachments.restore(beforeAttachments, selectedConversationId);
    autoResize();
    saveDraft();
    materialsTray?.sync();
  };
}

function applyPendingAsk(ask: PendingAsk): void {
  pendingAsk = ask;

  askCiteHost.textContent = hostOf(ask.url);
  askCiteText.textContent = ask.text || ask.title;
  askCiteText.title = ask.text;
  askCiteEl.hidden = false;

  if (ask.draft && !inputEl.value.trim()) {
    inputEl.value = ask.draft;
    inputEl.dispatchEvent(new Event("input"));
  }

  inputEl.focus({ preventScroll: true });
  saveDraft();
  materialsTray?.sync();
}

function clearPendingAsk(): void {
  pendingAsk = null;
  askCiteEl.hidden = true;

  askCiteText.textContent = "";
  void chrome.storage?.session?.remove(ASK_STORE);
  saveDraft();
  materialsTray?.sync();
}

askCiteClose.addEventListener("click", () => clearPendingAsk());

let sendFailNotifiedFor: string | null = null;

function noticeSendFailed(): void {
  if (sendFailNotifiedFor === selectedConversationId) return;
  sendFailNotifiedFor = selectedConversationId;
  addMsg("msg notice", "这条消息没有发出。侧栏和扩展后台断开了。你的文字和引用都还在。连接恢复后，再发送一次。");
}

type UnconfirmedSend = {
  requestId: string;
  text: string;
  ask: PendingAsk | null;
  attachments: Attachment[];
  pages: PageContext[];
  conversationId: string;
  postedOn: chrome.runtime.Port | "queued";
  notice?: HTMLElement;
};
const unconfirmedSends = new Map<string, UnconfirmedSend>();

function confirmSentText(text: string, requestId?: string, restoring = false): void {
  requestId ??= resolveUserEntryRequestId(null, text, restoring);
  if (!requestId) return;
  unconfirmedSends.get(requestId)?.notice?.remove();
  unconfirmedSends.delete(requestId);
}

function restoreSubmission(lost: UnconfirmedSend): boolean {
  if (selectedConversationId !== lost.conversationId || !unconfirmedSends.has(lost.requestId)) return false;
  if (!currentDraftReady || inputEl.value || pendingAsk || attachments.reading() || attachments.getAttachments().length || tabMentions.items().length) return false;
  inputEl.value = withoutQuoteHeads(lost.text, lost.attachments.filter(a => a.type === "quote"));
  if (lost.attachments.length) attachments.restore(lost.attachments, selectedConversationId);
  if (lost.pages.length) tabMentions.restore(lost.pages.map(page => ({...page, status: "pending"})));
  if (lost.ask) applyPendingAsk(lost.ask);
  autoResize();
  saveDraft();
  confirmSentText(lost.text, lost.requestId);
  return true;
}

function restoreLostSend(): void {
  for (const lost of unconfirmedSends.values()) {
    if (lost.postedOn === "queued" || lost.postedOn === channel.port || lost.conversationId !== selectedConversationId || lost.notice?.isConnected) continue;
    materialsTray?.forgetRequest(lost.conversationId, lost.requestId);
    if (resending?.conversationId === lost.conversationId && resending.text === lost.text) resending = null;
    if (restoreSubmission(lost)) {
      addMsg("msg notice", "断线时没有收到发送确认。已放回输入框，重新发送前请先核对会话。");
      continue;
    }
    const label = lost.text.slice(0, 40) || `${lost.attachments.length} 个附件`;
    const notice = addMsg("msg notice", `「${label}」没有收到发送确认。请先处理输入框里的草稿，再取回这条消息。`);
    lost.notice = notice;
    const recover = document.createElement("button");
    recover.type = "button";
    recover.textContent = "取回消息";
    recover.onclick = () => {
      if (!restoreSubmission(lost)) recover.textContent = "请先清空输入框和材料";
    };
    notice.append(recover);
  }
}

type SendAfterRead = { notice: HTMLElement | null; text: string | null; items: string; target: TaskReceipt | null };
const sendAfterRead = new Map<string, SendAfterRead>();
const fileErrorsElsewhere = new LruMap<string, string[]>(16);

function forgetSendAfterRead(conversation: string): void {
  sendAfterRead.get(conversation)?.notice?.remove();
  sendAfterRead.delete(conversation);
}

const draftItems = (): string => `${attachments.contentKey()}|${tabMentions.pages().map(page => page.tabId).join()}`;

function sendWhenRead(conversation: string): void {
  const waiting = sendAfterRead.get(conversation);
  if (!waiting || selectedConversationId !== conversation || creation.phase === "send_when_created") return;
  const reading = attachments.reading();

  if (!reading) {
    forgetSendAfterRead(conversation);
    if (inputEl.value === waiting.text && draftItems() === waiting.items && targetedTask === waiting.target) sendInput();
    else addMsg("msg notice", "等文件读完的时候内容有变化，所以没有自动发送。内容都还在，确认后再发一次。");

    return;
  }

  waiting.notice?.remove();
  waiting.notice = addMsg("msg notice", `文件还在读（${reading} 个），读完就发送。`);
  void attachments.whenRead(conversation).then(() => sendWhenRead(conversation));
}

function sendInput(quick?: string, quickPage?: PageContext): boolean {
  if (!hasConversation()) return false;
  if (!quick && dictationUI?.busy() && !dictationUI.acceptPreview()) {
    addMsg("msg notice", "请先结束说话输入，等文字出现后再发送。按 Esc 可以取消。");
    return false;
  }

  const typed = Array.from(quick ?? inputEl.value).filter((ch) => {
    const code = ch.charCodeAt(0);

    return code === 9 || code === 10 || code === 13 || (code >= 32 && code !== 127);
  }).join("").trim();
  const text = quick ? typed : withQuoteHeads(typed, attachments.quotes());

  if (!quick && attachments.reading()) {
    const conversation = selectedConversationId;

    const waiting = sendAfterRead.get(conversation);
    sendAfterRead.set(conversation, { notice: waiting?.notice ?? null, text: inputEl.value, items: draftItems(), target: targetedTask });
    if (!waiting) sendWhenRead(conversation);

    return false;
  }

  if (!quick) forgetSendAfterRead(selectedConversationId);

  const pendingAtts = quick ? [] : attachments.getAttachments();

  if (!text && pendingAtts.length === 0) return false;

  if (text.length > TASK_TEXT_MAX) {
    addMsg("msg notice", `写得太长，没有发出。这次一共 ${text.length} 字，最多 ${TASK_TEXT_MAX} 字。内容都还在，删短一些或分几次发。`);
    scrollToEnd(true);

    return false;
  }

  const context: PageContext | undefined = quickPage ?? (pendingAsk && !quick
    ? {
        tabId: pendingAsk.tabId,
        title: pendingAsk.title,
        url: pendingAsk.url,
        ...(pendingAsk.text ? { selection: { text: pendingAsk.text } } : {}),
      }
    : undefined);

  const mentioned = quick ? [] : tabMentions.pages();

  // WHY: 创建会话的等待期间，用户可能继续改字。只发送按下发送时已确认的内容，后来输入的保留为草稿。
  const input = { text, quick: !!quick, context, mentioned, pendingAtts, ask: quick ? null : pendingAsk };
  if (!quick && modelConnected === false && (onBlankPage() || conversationEmpty())) {
    // WHY: 首次连接前保留整个输入，包括只有附件的提问。配置期间改了草稿或切了会话就不自动发。
    saveDraft();
    connectDraft = { id: selectedConversationId, revision: draftRevision, input: { ...input, context: context ?? activeTabContext() } };
    return false;
  }
  if (onBlankPage()) {
    startOnBlank({ kind: "text", input });
    return false;
  }
  return submitInput(input);
}

function submitInput(input: SubmittedInput, keepDraft = false): boolean {
  const { text, quick, context, mentioned, pendingAtts, ask } = input;
  const held = panelLive(sessionRun.values(), teamView).userHasPage;
  for (const oldBtn of messagesEl.querySelectorAll(".notice-continue-btn")) oldBtn.remove();
  if (!panelActivity.running && !held) runStartAt = Date.now();

  const conversation = selectedConversationId;
  const targetConversation = targetedTask?.conversationId ?? selectedConversationId;
  const clientAttachments = pendingAtts.length > 0
    ? pendingAtts.map(att => {
      if (att.type !== "image" || !att.dataBase64) return att;
      const blobId = att.blobId ?? att.id;
      void queueAttachmentBlobSave(targetConversation, blobId, att.mimeType, att.dataBase64, att.thumbnail);
      if (targetConversation !== conversation) {
        void queueAttachmentBlobSave(conversation, blobId, att.mimeType, att.dataBase64, att.thumbnail);
      }

      return { ...att, blobId };
    })
    : undefined;

  const request = {
    requestId: crypto.randomUUID(),
    conversationId: targetedTask?.conversationId ?? selectedConversationId,
    ...(targetedTask ? {taskId:targetedTask.taskId,originConversationId:selectedConversationId} : {}),
    source: 'text' as const,
    action: (targetedTask||panelActivity.running||held ? 'steer' : 'start') as "steer" | "start",
    expectedRunId: targetedTask ? targetedTask.runId : conversations.get(selectedConversationId)?.runId ?? null,
    text,
    context,
    pages: mentioned.length ? mentioned : undefined,
    attachments: clientAttachments,
  };

  const sent = send({ type: "task_action", request });

  if (!sent) { noticeSendFailed();

 return false; }

  targetedTask = null;

  invalidateAppActions();

  marginalia.showConversation();
  const citationPage = context ?? activeTabInfo;

  if (!panelActivity.running && !held) { currentCitationSource = citationPage ? captureCitationContext(citationPage) : null; citationRequestPending = true; }

  const queued = queuedSends.some((e) => e.kind === "client" && e.msg.type === "task_action" && e.msg.request.requestId === request.requestId);
  unconfirmedSends.set(request.requestId, { requestId: request.requestId, text, ask, attachments: pendingAtts, pages: mentioned, conversationId: conversation, postedOn: queued ? "queued" : channel.port ?? "queued" });

  materialsTray?.noteRequestSent({ ...request, context: context ?? (activeTabInfo ? {
    tabId: activeTabInfo.id, title: activeTabInfo.title, url: activeTabInfo.url,
  } : undefined) });

  const page = context ? Promise.resolve(context) : (async () => {
    try {
      const id = await activeTabId();

      if (id == null) return undefined;
      const info = (await resolveTabPage(id)) ?? { title: "", url: "" };

      return { tabId: id, title: info.title ?? "", url: info.url ?? "" };
    } catch { return undefined;  }
  })();

  lastSentPage = { requestId: request.requestId, page, input: modelConnected === false ? input : undefined };

  sendFailNotifiedFor = null;
  const superseded = resendAfterConnect.get(conversation);

  if (superseded) dropPendingMessage(superseded.card, superseded.bubble);
  resendAfterConnect.delete(conversation);
  if (!quick) userSentAt = performance.now();

  if (quick || keepDraft) return true;
  inputEl.value = "";
  tabMentions.clear();
  syncSteerSend();
  clearPendingAsk();
  pagePicker?.stop();
  attachments.clear();
  autoResize();
  saveDraft();

  return true;
}

function stopCurrentTask(): void {
  if (!send({ type: "abort" })) return;
  invalidateAppActions();
  taskBar.noteControlRequested("stop");

  if (currentRun) { currentRun.orbActivity.stop(); syncRunOrb(currentRun); }
}

bindAnswerCards(messagesEl, (text) => sendInput(text), () => selectedConversationId);

sendBtn.onclick = () => {
  if (panelActivity.abortVisible) {
    stopCurrentTask();
  } else {
    sendInput();
  }
};

inputEl.addEventListener("input", () => { autoResize(); saveDraft(); syncSteerSend(); });
inputEl.addEventListener("focus", () => { send({ type: "warm_up" }); });
inputEl.addEventListener("input", () => { if (inputEl.value.length === 1) send({ type: "warm_up" }); });

window.addEventListener("pagehide", saveDraft);

setUiRunSource(() => uiRunTracker.activeRunId());

const selfUseBanner = document.createElement("div");
selfUseBanner.id = "self-use-banner";
selfUseBanner.hidden = true;
selfUseBanner.textContent = "模拟用户正在试用：这段时间不写记忆，也不记过往任务和浏览习惯";
messagesEl.before(selfUseBanner);
watchSelfUse(active => { selfUseBanner.hidden = !active; setUiSelfUse(active); });
const panelOpenedAt = Date.now();
uiEvent("ui_panel_open");
document.addEventListener("visibilitychange", () => {
  answerSeen.onVisibilityChange(document.hidden);
  uiEvent(document.hidden ? "ui_panel_hidden" : "ui_panel_visible");
  if (!document.hidden) memoryInline.noteReopenedAsks();
});
window.addEventListener("pagehide", () => {
  answerSeen.clearPending();
  clearSourceJump();
  memoryInline.asksUnanswered("panel_closed");
  uiEvent("ui_panel_close", { openMs: Date.now() - panelOpenedAt });
});

function applySendShortcut(next: SendShortcut): void {
  sendShortcut = next;
  answerCommand.syncHint();
  const keyLabel = sendShortcutText();
  steerSendBtn.title = `发出插话（${keyLabel}）`;
  if (!panelActivity.abortVisible) sendBtn.title = `发送（${keyLabel}）`;
  if (panelActivity.composer === "user" && !handoffCard && teamView?.phase !== "draining" && teamView?.phase !== "partial" && teamView?.phase !== "restoring") {
    inputEl.placeholder = userTakeoverPlaceholder();
  }
}

watchLocal(SEND_SHORTCUT_KEY, (value) => applySendShortcut(parseSendShortcut(value)));

inputEl.addEventListener("keydown", (e) => {
  if (tabMentions.handleKeydown(e)) return;
  if (slashSkills.handleKeydown(e)) return;
  if (answerCommand.handleKeydown(e)) return;

  if (shouldSendOnKeydown(e, sendShortcut)) {
    e.preventDefault();
    if (modelConnected === false && starterConnect.checkVisibility()) starterConnect.click();
    else sendInput();
  }
});

document.addEventListener("keydown", (e) => {
  if (answerCommand.handleKeydown(e)) return;
});

function requestTakeover(): void {
  taskBar.noteControlRequested("takeover");
  channel.port?.postMessage({ kind: "control", action: "takeover", conversationId: selectedConversationId } satisfies PanelToBg);
}

takeoverBtn.onclick = () => {
  if (panelActivity.userHasPage) channel.port?.postMessage({ kind: "control", action: "handback", conversationId: selectedConversationId } satisfies PanelToBg);
  else requestTakeover();
};

const marginalia = createMarginalia(document.querySelector<HTMLSelectElement>("#marginalia-mode")!, document.getElementById("marginalia-rail")!);

async function bootPanel(): Promise<void> {
  // WHY: 用户关掉侧栏时若正停在未发草稿上，重开要先恢复那个空白页。主动切去其他会话时不抢回焦点。
  const key = isPopout ? null : await blankDraftKey;
  if (key) {
    const saved = await chrome.storage.session.get(key).catch(() => null);
    resumeBlankAtBoot = savedBlankDraft(saved?.[key])?.active === true;
  }
  armBootDecisionTimeout();
  connect();
}

void bootPanel();
