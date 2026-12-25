import {isolatedReadContext} from '../isolated-read-context.js';
import { axTextEvidence } from '../ax-text-evidence.js';
import type { PageTextEvidence } from '../../../../shared/page-text-evidence.js';
import type {TranslationDisplayState} from '../../../../shared/page-translation.js';
import type {HostDrawnMark} from '../../../../shared/host-marks.js';
import {withObservedDocumentIdentity} from "../observation-document.js";
import {browserObservations,collectDecisionControls,readDecisionTree,decisionDialogs,selectObservationView} from '../browser-observation.js';
import type {BrowserObservation,BrowserControl} from '../../../../shared/browser-decision.js';
import {assertVoiceGridParams,locateVoiceGridLink,placeVoiceGridLink,type VoiceGridCell} from '../voice-grid.js';
import {listTabs} from './tabs.js';
import { sendCommand } from "../debugger.js";
import { LEAD_SESSION_ID } from "../../../../shared/protocol.js";
import { resolveReadableTab } from "../state.js";
import { oneLine } from "../util.js";
import { axTreeToText, withEditors, enclosingItem, itemTextOf, RANGE_INPUT_ROLES, repeatedItems, repeatedItemsAndTexts, type AxNodeLite, type RepeatedItems } from "../axtree.js";
import type { InputRangeReadout } from "../../../../shared/page-readout.js";
import { readInputRange } from "../../shared/range-input.js";
import { addAxRefs, clearAxSnapshot, recordAxSnapshot } from "../axstate.js";
import { recordLocatedNodes } from "../located-names.js";
import { forgetPage, freshLines, hasPageBaseline, knownItems, pageChangesSince, rememberPage } from "../page-changes.js";
import { withTimeout } from "../timeout.js";
import { assertNoPendingDialog } from "../page-events.js";
import { readCurrentDocument, waitForInteractive } from "./page-readiness.js";
import { SENSITIVE_FIELD_NAME } from "../../../../shared/trace-sanitize.js";
import { overlayHostSelector } from "../../shared/overlay.js";
import { ensureEffectScript, readOnBackendNode } from "./page-call.js";
import { readPdfTab } from "./pdf-text.js";

const URL_MOVED_DURING_READ = '读取期间页面地址已变化，请重新读取当前页面。';

const PAGE_MOVE_WAIT_MS = 4_000;
const LARGE_DOM_AX_LIMIT = 30_000;

async function readDomElementCount(tabId: number): Promise<number> {
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    injectImmediately: true,
    world: "ISOLATED",
    func: () => document.getElementsByTagName("*").length,
  }).catch(() => []);
  const count = results[0]?.result;
  return typeof count === "number" && Number.isFinite(count) ? count : 0;
}

interface SnapshotBody {
  text: string;
  tabId: number;
  documentId?: string;
  textEvidence?: PageTextEvidence;
  url?: string;
  translation?: TranslationDisplayState | null;
  marks?: HostDrawnMark[];
}

interface SnapshotRead extends SnapshotBody {
  controls?: BrowserControl[];
  truncated?: boolean;
  controlsTruncated?: boolean;
  dialogs?: string[];
  collectionComplete?: boolean;
  collectionLimitReached?: boolean;
}

export async function snapshot(
  params: { tabId?: number; scope?: "full_page" | "viewport"; decision?:boolean; cursor?: string; viewScopeId?: string; fresh?: boolean; voiceGrid?: VoiceGridCell },
  sessionId: string = LEAD_SESSION_ID,
): Promise<{ text: string; tabId: number; documentId?:string; textEvidence?:PageTextEvidence; url?:string; title?:string; translation?:TranslationDisplayState|null; marks?:HostDrawnMark[]; observation?:BrowserObservation }> {
  let tab = await resolveReadableTab(params.tabId, sessionId);

  if (tab.id == null) throw new Error("工作标签页无效");
  const tabId = tab.id;
  assertNoPendingDialog(tabId);

  if(params.decision&&params.scope==='viewport')throw new Error('DECISION_UNSUPPORTED: 决策观察需要完整控件树，不能退回 viewport DOM 身份。');

  assertVoiceGridParams(params);

  if (params.decision && params.fresh && params.cursor) throw new Error('DECISION_CURSOR: 新采集不能带续读游标。');

  if (params.decision && !params.fresh && (params.cursor || params.viewScopeId)) {
    const active = browserObservations.readActive(sessionId, tabId);

    if (!active) throw new Error('DECISION_CURSOR: 没有可续读的采集。');
    const [currentDoc, currentTab, viewport] = await Promise.all([
      readCurrentDocument(tabId),
      chrome.tabs.get(tabId),
      chrome.scripting.executeScript({ injectImmediately: true, target: { tabId }, world: 'ISOLATED', func: readDecisionViewport }),
    ]);

    if (!currentDoc?.documentId || active.page.documentId !== currentDoc.documentId || active.page.url !== currentTab.url || viewport[0]?.documentId !== currentDoc.documentId) {
      throw new Error('DECISION_STALE: 续读时页面身份已变化，请重新观察。');
    }

    const view = selectObservationView({
      collected: active.collected,
      tabs: active.collectedTabs,
      collectionComplete: active.page.collectionComplete ?? true,
      collectionLimitReached: active.page.collectionLimitReached,
      generation: active.generation,
      textTruncated: !!(active.page.textTruncated ?? active.page.truncated),
      cursor: params.cursor,
      viewScopeId: params.viewScopeId,
    });
    addAxRefs(tabId, active.collected.map(c => Number(c.ref.slice(1))).filter(n => Number.isSafeInteger(n)));
    const page: Omit<BrowserObservation, "id" | "observedAt"> = {
      tabId,
      documentId: active.page.documentId,
      url: active.page.url,
      text: active.page.text,
      controls: view.controls,
      truncated: view.truncated,
      textTruncated: view.textTruncated,
      controlsTruncated: view.controlsTruncated,
      collectedCount: view.collectedCount,
      collectionComplete: view.collectionComplete,
      generation: view.generation,
      viewComplete: view.viewComplete,
      visibleCount: view.visibleCount,
      hasMore: view.hasMore,
      dialogs: active.page.dialogs ?? [],
      source: 'accessibility',
      viewport: viewport[0]?.result,
      visibleText: viewport[0]?.result?.text,
      tabs: view.tabs,
      tabsTruncated: view.tabsTruncated,
      tabsHasMore: view.tabsHasMore,
      ...(view.collectionLimitReached ? { collectionLimitReached: true } : {}),
      ...(view.viewScopeId ? { viewScopeId: view.viewScopeId, viewScopeLabel: view.viewScopeLabel } : {}),
      ...(view.nextCursor ? { nextCursor: view.nextCursor } : {}),
      ...(view.scopes ? { scopes: view.scopes, scopesTruncated: view.scopesTruncated, scopesHasMore: view.scopesHasMore, ...(view.scopesNextCursor ? { scopesNextCursor: view.scopesNextCursor } : {}) } : {}),
      ...(view.tabsNextCursor ? { tabsNextCursor: view.tabsNextCursor } : {}),
    };
    const observation = browserObservations.issue(sessionId, page, { collectedControls: active.collected, collectedTabs: active.collectedTabs, generation: view.generation });

    return {
      text: active.page.text,
      tabId,
      documentId: active.page.documentId,
      url: active.page.url,
      ...(currentTab.title ? { title: currentTab.title } : {}),
      observation,
    };
  }

  const read = (seen: chrome.tabs.Tab) => withObservedDocumentIdentity(tabId, sessionId, async () => {
    const [result, display] = await Promise.all([
      snapshotTab(tabId, params.scope, params.decision),
      Promise.resolve().then(() => chrome.scripting.executeScript({ target: { tabId }, injectImmediately: true, world: 'ISOLATED', func: readPageDisplay })).then(r => r[0]?.result ?? null).catch(() => null),
    ]);
    const current=await chrome.tabs.get(tabId);

    if(current.id!==seen.id||current.url!==seen.url)throw new Error(URL_MOVED_DURING_READ);

    const snapshotValue: SnapshotRead = {...result,tabId};

    const iframeNotice = formatCrossOriginIframeNotice(display?.crossOriginIframes);

    if(iframeNotice) snapshotValue.text=`${snapshotValue.text}${iframeNotice}`;

    if(display?.translation) snapshotValue.translation=display.translation;

    if(display?.marks.length) snapshotValue.marks=display.marks;

    if(typeof current.url==='string') snapshotValue.url=current.url;

    return snapshotValue;
  });

  let captured: Awaited<ReturnType<typeof read>>;

  try {
    captured = await read(tab);
  } catch (error) {
    if (!(error instanceof Error) || (error.message !== URL_MOVED_DURING_READ && (error as {code?: unknown}).code !== 'STALE_DOCUMENT')) throw error;
    if ((await waitForInteractive(tabId, PAGE_MOVE_WAIT_MS)).readiness === 'timeout') throw error;
    tab = await chrome.tabs.get(tabId);
    assertNoPendingDialog(tabId);
    captured = await read(tab);
  }

  const {controls,truncated,controlsTruncated,dialogs,collectionComplete,collectionLimitReached,...value}=captured.value;
  const identified: SnapshotBody = {...value};

  if(captured.documentId) identified.documentId=captured.documentId;

  if(!params.decision)return identified;

  if(!captured.documentId||!value.url||!controls)throw new Error('DECISION_UNSUPPORTED: 缺少文档身份或结构化控件。');
  const gridLink=await locateVoiceGridLink(tabId,params.voiceGrid);
  const viewport=await chrome.scripting.executeScript({injectImmediately:true,target:{tabId},world:'ISOLATED',func:readDecisionViewport});

  if(viewport[0]?.documentId!==captured.documentId)throw new Error('DECISION_STALE: 页面在观察期间变化。');
  const tabs=(await listTabs(sessionId)).tabs.filter(t=>!t.url.startsWith(chrome.runtime.getURL('')));
  const generation = crypto.randomUUID();
  const viewInput = {
    collected: controls,
    tabs,
    collectionComplete: collectionComplete ?? !(controlsTruncated || false),
    collectionLimitReached,
    generation,
    textTruncated: !!truncated,
    cursor: params.cursor,
    viewScopeId: params.viewScopeId,
  };

  let view: ReturnType<typeof selectObservationView>;

  try {
    view = selectObservationView(viewInput);
  } catch (e) {
    if (!params.fresh || !params.viewScopeId) throw e;
    view = selectObservationView({ ...viewInput, viewScopeId: undefined });
  }

  addAxRefs(tabId, controls.map(c => Number(c.ref.slice(1))).filter(n => Number.isSafeInteger(n)));

  const page: Omit<BrowserObservation, "id" | "observedAt"> = {
    tabId,
    documentId:captured.documentId,
    url:value.url,
    text:value.text,
    controls:view.controls,
    truncated:view.truncated,
    textTruncated:view.textTruncated,
    controlsTruncated:view.controlsTruncated,
    collectedCount:view.collectedCount,
    collectionComplete:view.collectionComplete,
    generation:view.generation,
    viewComplete:view.viewComplete,
    visibleCount:view.visibleCount,
    hasMore:view.hasMore,
    dialogs:dialogs??[],
    source:'accessibility',
    viewport:viewport[0]?.result,
    visibleText:viewport[0]?.result?.text,
    tabs:view.tabs,
    tabsTruncated:view.tabsTruncated,
    tabsHasMore:view.tabsHasMore,
  };

  if(view.collectionLimitReached) page.collectionLimitReached=true;

  if(view.viewScopeId){
    page.viewScopeId=view.viewScopeId;
    page.viewScopeLabel=view.viewScopeLabel;
  }

  if(view.nextCursor) page.nextCursor=view.nextCursor;

  if(view.scopes){
    page.scopes=view.scopes;
    page.scopesTruncated=view.scopesTruncated;
    page.scopesHasMore=view.scopesHasMore;

    if(view.scopesNextCursor) page.scopesNextCursor=view.scopesNextCursor;
  }

  if(view.tabsNextCursor) page.tabsNextCursor=view.tabsNextCursor;

  const voiceGridLink=placeVoiceGridLink(page,params.voiceGrid,gridLink,controls);
  const observation=browserObservations.issue(sessionId,page,{collectedControls:controls,collectedTabs:tabs,generation:view.generation,voiceGridLink});
  const result: Awaited<ReturnType<typeof snapshot>> = {...identified,observation};

  if(tab.title) result.title=tab.title;

  return result;
}

export async function snapshotTab(
  tabId: number,
  scope: "full_page" | "viewport" = "full_page",
  decision=false,
): Promise<{ text: string; tabId: number; textEvidence?:PageTextEvidence; controls?:BrowserControl[];truncated?:boolean;controlsTruncated?:boolean;dialogs?:string[];collectionComplete?:boolean;collectionLimitReached?:boolean }> {
  if (scope === "viewport") {
    const dom = await domSnapshot(tabId, scope);
    clearAxSnapshot(tabId);
    forgetPage(tabId);

    return {
      text: `[说明：scope=viewport 当前为简化 DOM 视口快照降级（仅覆盖当前视口，非全量 AX 树；视口内 iframe 仅占位未展开，不覆盖其内容）；以下 ref 为本次 DOM 快照编号，仅 domops 路径有效，旧 AX ref 已失效、请勿混用。如需全页 AX 树请用 scope=full_page]\n${dom.text}`,
      tabId,
    };
  }

  const pdf = decision ? null : await readPdfTab(tabId);

  if (pdf !== null) {
    clearAxSnapshot(tabId);
    forgetPage(tabId);

    return { text: pdf, tabId };
  }

  if (!decision) {
    const domCount = await readDomElementCount(tabId);
    // WHY: Chrome does not cancel in-flight DOMSnapshot.captureSnapshot / Accessibility.getFullAXTree after JS timeout; on huge DOMs (>30k nodes) they block the renderer and extension IPC for tens of seconds.
    if (domCount > LARGE_DOM_AX_LIMIT) {
      const dom = await domSnapshot(tabId, "viewport");
      clearAxSnapshot(tabId);
      forgetPage(tabId);

      return {
        text: `[回退：页面节点过多（${domCount} 个元素），已跳过全页无障碍树以免阻塞浏览器，以下为当前视口简化 DOM 快照；旧 AX ref 已失效，请用本次 ref，长文档定向查找可用 js 或 read_element]\n${dom.text}`,
        tabId,
      };
    }
  }

  try {
    // WHY: telling what an action changed needs to know whether the page was moving before it, so watching starts when the page is read, not at the first action.
    if (!decision) void ensureEffectScript(tabId).catch(() => {});
    const ax = await axSnapshot(tabId,decision);

    return decision?{...ax,tabId}:{text:ax.text,textEvidence:ax.textEvidence,tabId};
  } catch (e) {
    if(decision)throw new Error(`DECISION_UNSUPPORTED: 无法取得可靠控件树：${oneLine(e)}`);
    const dom = await domSnapshot(tabId, scope);
    clearAxSnapshot(tabId);
    forgetPage(tabId);

    return {
      text: `[回退：CDP 无障碍树快照不可用（${oneLine(e)}），以下为简化 DOM 快照；旧 AX ref 已失效，请用本次 ref]\n${dom.text}`,
      tabId,
    };
  }
}

async function readAxPage(tabId: number, decision = false, budget?: number) {
  const zeroSizeRead = readZeroSizeNodes(tabId);
  const overlayRead = ownOverlayHosts(tabId);
  const result = decision?{nodes:await readDecisionTree(tabId)}:await withTimeout(
    sendCommand<{ nodes?: AxNodeLite[] }>(tabId, "Accessibility.getFullAXTree"),
    8_000,
    "Accessibility.getFullAXTree 8 秒内没有返回",
  );

  if ((result.nodes ?? []).length === 0) throw new Error("Accessibility.getFullAXTree 返回空树");
  const nodes = withEditors(withoutSubtrees(result.nodes!, await overlayRead));
  let contextIdPromise: Promise<number> | undefined;
  const getContextId = () => (contextIdPromise ??= isolatedReadContext(tabId));
  const [secret, ranges, zeroSize] = await Promise.all([
    readSecretFields(tabId, nodes, getContextId),
    readInputRanges(tabId, nodes, getContextId),
    zeroSizeRead,
  ]);
  const { found, items } = repeatedItemsAndTexts(nodes, zeroSize);

  return { nodes, secret, zeroSize, found, ...axTreeToText(nodes, budget, ranges, secret, zeroSize, items) };
}

const MAX_FRAMES = 3;
const FRAME_TEXT_MAX = 6_000;
const FRAMES_TIMEOUT_MS = 2_000;

// WHY: what sits in an embedded frame of the same site showed as one empty line, so it had to be dug out with scripts. Lines there carry no @N, since a click by @N measures from the frame's own corner; the locators below already reach into such frames.
async function readFrames(tabId: number, nodes: readonly AxNodeLite[]): Promise<string> {
  const owners = nodes.flatMap(n => !n.ignored && n.role?.value === "Iframe" && n.backendDOMNodeId !== undefined ? [{ id: n.backendDOMNodeId, name: String(n.name?.value ?? "").slice(0, 60) }] : []).slice(0, MAX_FRAMES);
  const parts = await Promise.all(owners.map(async ({ id, name }) => {
    const open = await readOnBackendNode<boolean>(tabId, id, "function() { const box = this.getBoundingClientRect(); return !!this.contentDocument && box.width >= 40 && box.height >= 20; }");
    const frameId = open ? (await sendCommand<{ node: { frameId?: string } }>(tabId, "DOM.describeNode", { backendNodeId: id })).node.frameId : undefined;

    if (!frameId) return "";
    const inside = withEditors((await sendCommand<{ nodes?: AxNodeLite[] }>(tabId, "Accessibility.getFullAXTree", { frameId })).nodes ?? []);
    const context = () => isolatedReadContext(tabId, frameId);
    const [secret, ranges] = await Promise.all([readSecretFields(tabId, inside, context), readInputRanges(tabId, inside, context)]);
    const lines = axTreeToText(inside, FRAME_TEXT_MAX, ranges, secret).shown.map(line => "  ".repeat(line.depth) + line.body);

    return lines.length > 1 ? `\n[Inside iframe${name ? ` ${JSON.stringify(name)}` : ""}, part of this page. No @N here: act on these by name, e.g. loc=role:button[name="…"], text=…, or loc=css:…]\n${lines.join("\n")}` : "";
  }).map(part => part.catch(() => "")));

  return parts.join("");
}

const MAX_CHANGED_ROOTS = 12;

export async function readPageChanges(tabId: number, roots: ReadonlyArray<{ sel: string; field?: true }>, opts: { scrub: (body: string) => string; current: () => boolean }): Promise<{ text: string; refs: number[] } | null> {
  if (!hasPageBaseline(tabId)) return null;

  if (!roots.length) return { text: "", refs: [] };
  const objectGroup = `bys-page-changes-${crypto.randomUUID()}`;
  const contextId = await isolatedReadContext(tabId);
  const nodes = new Map<string, AxNodeLite>();
  const inFields = new Set<number>();

  try {
    await Promise.all(roots.slice(0, MAX_CHANGED_ROOTS).map(async root => {
      const found = await sendCommand<{ result?: { objectId?: string } }>(tabId, "Runtime.evaluate", { expression: `document.querySelector(${JSON.stringify(root.sel)})`, contextId, objectGroup }).catch(() => undefined);

      if (!found?.result?.objectId) return;
      const described = await sendCommand<{ node: { backendNodeId: number } }>(tabId, "DOM.describeNode", { objectId: found.result.objectId }).catch(() => undefined);

      if (!described) return;
      const sub = await sendCommand<{ nodes?: AxNodeLite[] }>(tabId, "Accessibility.queryAXTree", { backendNodeId: described.node.backendNodeId }).catch(() => ({ nodes: [] }));

      for (const n of sub.nodes ?? []) {
        nodes.set(n.nodeId, n);

        if (root.field && n.backendDOMNodeId !== undefined) inFields.add(n.backendDOMNodeId);
      }
    }));
  } finally {
    void sendCommand(tabId, "Runtime.releaseObjectGroup", { objectGroup }).catch(() => {});
  }

  const list = withEditors(withoutSubtrees([...nodes.values()], await ownOverlayHosts(tabId)));
  const getContextId = () => Promise.resolve(contextId);
  const [secret, ranges] = await Promise.all([
    readSecretFields(tabId, list, getContextId),
    readInputRanges(tabId, list, getContextId),
  ]);
  const { entries } = axTreeToText(list, undefined, ranges, secret);
  const lines = entries.map(line => line.ref !== undefined && inFields.has(line.ref) ? { ...line, inField: true } : line);
  const found = repeatedItems(list);
  const fresh = (freshLines(tabId, lines) ?? []).flatMap(line => line.ref === undefined ? [] : [line.ref]);
  const items = await withTimeout(readItems(tabId, fresh, list, found), ITEM_TIMEOUT_MS, "读所在那一项超时").catch(() => new Map<number, string>());

  if (!opts.current()) return null;
  const changes = pageChangesSince(tabId, lines, opts.scrub, items, found);

  if (changes) addAxRefs(tabId, changes.refs);

  return changes;
}

const MAX_ITEM_LOOKUPS = 8;
const ITEM_TIMEOUT_MS = 300;

async function readItems(tabId: number, refs: readonly number[], nodes: readonly AxNodeLite[], found: RepeatedItems): Promise<Map<number, string>> {
  const known = knownItems(tabId);
  const isItem = (id: number) => found.items.has(id) || known.items.has(id);
  const out = new Map<number, string>();
  const reads = new Map<number, Promise<AxNodeLite[] | undefined>>();
  const readItem = (item: number) => {
    let read = reads.get(item);

    if (!read) {
      read = sendCommand<{ nodes?: AxNodeLite[] }>(tabId, "Accessibility.queryAXTree", { backendNodeId: item }).then(sub => sub.nodes, () => undefined);
      reads.set(item, read);
    }

    return read;
  };

  await Promise.all(refs.slice(0, MAX_ITEM_LOOKUPS).map(async ref => {
    const remembered = found.byRef.get(ref) ?? known.byRef.get(ref);
    let item = remembered?.item ?? enclosingItem(nodes, ref, isItem);
    const from = remembered?.from ?? 0;

    if (item === undefined) {
      const partial = await sendCommand<{ nodes?: AxNodeLite[] }>(tabId, "Accessibility.getPartialAXTree", { backendNodeId: ref, fetchRelatives: true }).catch(() => undefined);

      item = partial?.nodes ? enclosingItem(partial.nodes, ref, isItem) : undefined;
    }

    if (item === undefined) return;
    const sub = itemTextOf(nodes, item, ref, from) === undefined ? await readItem(item) : nodes;
    const text = sub ? itemTextOf(sub, item, ref, from) : undefined;

    if (text) out.set(ref, text);
  }));

  return out;
}

async function axSnapshot(tabId: number,decision=false): Promise<{ text: string;textEvidence:PageTextEvidence;controls:BrowserControl[];truncated:boolean;controlsTruncated:boolean;dialogs:string[];collectionComplete:boolean;collectionLimitReached:boolean }> {
  const { nodes, secret, zeroSize, found, text, backendIds, truncated, shown } = await readAxPage(tabId, decision);
  const textEvidence=axTextEvidence(withoutSecretText(nodes, secret));
  rememberPage(tabId, shown, found);
  const indexLocated = (registered: readonly number[]) => {
    const registeredRefs = new Set(registered);
    recordLocatedNodes(tabId, nodes.filter(n => n.backendDOMNodeId !== undefined && registeredRefs.has(n.backendDOMNodeId) && zeroSize.get(n.backendDOMNodeId) !== false));
  };

  if(!decision){
    recordAxSnapshot(tabId, backendIds);
    indexLocated(backendIds);
    const frames = await withTimeout(readFrames(tabId, nodes), FRAMES_TIMEOUT_MS, "读内嵌框超时").catch(() => "");

    return {text: text + frames,textEvidence,controls:[],truncated,controlsTruncated:false,dialogs:[],collectionComplete:true,collectionLimitReached:false};
  }

  const collected = collectDecisionControls(nodes);
  collected.controls = collected.controls.filter(c => zeroSize.get(Number(c.ref.slice(1))) !== false);
  const registered = [...backendIds, ...collected.controls.map(c => Number(c.ref.slice(1))).filter(n => Number.isSafeInteger(n))];
  recordAxSnapshot(tabId, registered);
  indexLocated(registered);

  return {
    text,
    textEvidence,
    controls: collected.controls,
    truncated,
    controlsTruncated: !collected.collectionComplete,
    dialogs: decisionDialogs(nodes),
    collectionComplete: collected.collectionComplete,
    collectionLimitReached: collected.collectionLimitReached,
  };
}

async function ownOverlayHosts(tabId: number): Promise<Set<number>> {
  const objectGroup = `bys-own-overlay-${crypto.randomUUID()}`;

  try {
    const list = await sendCommand<{ result?: { objectId?: string } }>(tabId, "Runtime.evaluate", { expression: `[...document.querySelectorAll(${JSON.stringify(overlayHostSelector())})]`, objectGroup });

    if (!list.result?.objectId) return new Set();
    const { result } = await sendCommand<{ result: Array<{ name: string; value?: { objectId?: string } }> }>(tabId, "Runtime.getProperties", { objectId: list.result.objectId, ownProperties: true });
    const hosts = result.flatMap(p => /^\d+$/.test(p.name) && p.value?.objectId ? [p.value.objectId] : []);

    return new Set(await Promise.all(hosts.map(async objectId => (await sendCommand<{ node: { backendNodeId: number } }>(tabId, "DOM.describeNode", { objectId })).node.backendNodeId)));
  } catch {
    return new Set();
  } finally {
    void sendCommand(tabId, "Runtime.releaseObjectGroup", { objectGroup }).catch(() => {});
  }
}

function withoutSubtrees(nodes: AxNodeLite[], hosts: Set<number>): AxNodeLite[] {
  if (hosts.size === 0) return nodes;
  const byId = new Map(nodes.map(n => [n.nodeId, n]));
  const drop = new Set<string>();
  const stack = nodes.filter(n => n.backendDOMNodeId !== undefined && hosts.has(n.backendDOMNodeId)).map(n => n.nodeId);

  while (stack.length) {
    const id = stack.pop()!;

    if (drop.has(id)) continue;
    drop.add(id);
    stack.push(...(byId.get(id)?.childIds ?? []));
  }

  return nodes.filter(n => !drop.has(n.nodeId));
}

async function readZeroSizeNodes(tabId: number): Promise<Map<number, boolean>> {
  const zero = new Map<number, boolean>();
  const sized = new Set<number>();

  try {
    const snap = await withTimeout(
      sendCommand<{ strings?: string[]; documents?: Array<{ nodes?: { backendNodeId?: number[]; nodeName?: number[]; attributes?: number[][] }; layout?: { nodeIndex?: number[]; bounds?: number[][] } }> }>(tabId, "DOMSnapshot.captureSnapshot", { computedStyles: [] }),
      3_000,
      "布局盒子读取 3 秒内没有返回",
    );

    const strings = snap.strings ?? [];

    for (const doc of snap.documents ?? []) {
      const ids = doc.nodes?.backendNodeId ?? [];
      const bounds = doc.layout?.bounds ?? [];

      const keepsRef = (index: number) => {
        const tag = strings[doc.nodes?.nodeName?.[index] ?? -1];

        if (tag === "SELECT") return true;
        const attrs = doc.nodes?.attributes?.[index] ?? [];

        for (let a = 0; tag === "INPUT" && a + 1 < attrs.length; a += 2) {
          if (strings[attrs[a]!] === "type") return strings[attrs[a + 1]!]?.toLowerCase() === "file";
        }

        return false;
      };

      doc.layout?.nodeIndex?.forEach((index, i) => {
        const box = bounds[i];
        const id = ids[index];

        if (!box || id === undefined) return;

        if (box[2] === 0 || box[3] === 0) zero.set(id, keepsRef(index)); else sized.add(id);
      });
    }

    for (const id of sized) zero.delete(id);
  } catch {
    zero.clear();
  }

  return zero;
}

const MAX_RANGE_INPUTS = 40;

async function readInputRanges(tabId: number, nodes: readonly AxNodeLite[], getContextId: () => Promise<number> = () => isolatedReadContext(tabId)): Promise<Map<number, InputRangeReadout>> {
  const ranges = new Map<number, InputRangeReadout>();
  const byId = new Map(nodes.map(n => [n.nodeId, n]));
  const insideDateTime = (n: AxNodeLite) => ["InputTime", "Date", "DateTime"].includes(byId.get(n.parentId ?? "")?.role?.value ?? "");

  const ids = nodes
    .flatMap(n => !n.ignored && n.backendDOMNodeId !== undefined && RANGE_INPUT_ROLES.has(n.role?.value ?? "") && !insideDateTime(n) ? [n.backendDOMNodeId] : [])
    .slice(0, MAX_RANGE_INPUTS);

  if (!ids.length) return ranges;
  const objectGroup = `bys-range-inputs-${crypto.randomUUID()}`;

  try {
    await withTimeout((async () => {
      const executionContextId = await getContextId();
      const resolved = (await Promise.all(ids.map(id => sendCommand<{ object?: { objectId?: string } }>(tabId, "DOM.resolveNode", { backendNodeId: id, objectGroup, executionContextId })
        .then(node => node.object?.objectId ? { id, objectId: node.object.objectId } : null, () => null))))
        .filter((r): r is { id: number; objectId: string } => r !== null);

      if (!resolved.length) return;

      const response = await sendCommand<{ result?: { value?: Array<InputRangeReadout | null> } }>(tabId, "Runtime.callFunctionOn", {
        objectId: resolved[0]!.objectId,
        functionDeclaration: `function(...elements){return elements.map(${readInputRange.toString()});}`,
        arguments: resolved.map(r => ({ objectId: r.objectId })),
        returnByValue: true,
      });

      response.result?.value?.forEach((readout, i) => { if (readout) ranges.set(resolved[i]!.id, readout); });
    })(), 3_000, "范围输入框读取 3 秒内没有返回");
  } catch {
  } finally {
    await sendCommand(tabId, "Runtime.releaseObjectGroup", { objectGroup }).catch(() => {});
  }

  return ranges;
}

const FIELD_ROLES = new Set(["textbox", "searchbox", "spinbutton", "combobox"]);

async function readSecretFields(tabId: number, nodes: readonly AxNodeLite[], getContextId: () => Promise<number> = () => isolatedReadContext(tabId)): Promise<Set<number>> {
  const ids = nodes.flatMap(n => !n.ignored && n.backendDOMNodeId !== undefined && FIELD_ROLES.has(n.role?.value ?? "") ? [n.backendDOMNodeId] : []);
  const secret = new Set(ids);

  if (!ids.length) return secret;
  const objectGroup = `bys-secret-fields-${crypto.randomUUID()}`;

  try {
    await withTimeout((async () => {
      const executionContextId = await getContextId();
      const resolved = (await Promise.all(ids.map(id => sendCommand<{ object?: { objectId?: string } }>(tabId, "DOM.resolveNode", { backendNodeId: id, objectGroup, executionContextId })
        .then(node => node.object?.objectId ? { id, objectId: node.object.objectId } : null, () => null))))
        .filter((r): r is { id: number; objectId: string } => r !== null);

      if (!resolved.length) return;

      const response = await sendCommand<{ result?: { value?: boolean[] } }>(tabId, "Runtime.callFunctionOn", {
        objectId: resolved[0]!.objectId,
        functionDeclaration: `function(sensitiveName, ...elements){return elements.map(el => (${isSecretFieldInPage.toString()})(el, sensitiveName));}`,
        arguments: [{ value: SENSITIVE_FIELD_NAME.source }, ...resolved.map(r => ({ objectId: r.objectId }))],
        returnByValue: true,
      });

      response.result?.value?.forEach((isSecret, i) => { if (isSecret === false) secret.delete(resolved[i]!.id); });
    })(), 3_000, "敏感栏判定 3 秒内没有返回");
  } catch {
  } finally {
    await sendCommand(tabId, "Runtime.releaseObjectGroup", { objectGroup }).catch(() => {});
  }

  return secret;
}

function isSecretFieldInPage(el: Element, sensitiveName: string): boolean {
  const field = el as HTMLElement & HTMLInputElement;
  const tag = field.tagName.toLowerCase();

  if (!(tag === "input" || tag === "textarea" || field.isContentEditable)) return false;

  if (tag === "input" && field.type === "password") field.setAttribute("data-bys-was-password", "");
  const by = field.getAttribute("aria-labelledby");
  const name = field.getAttribute("aria-label")
    || (by ? by.split(/\s+/).map((id) => field.ownerDocument.getElementById(id)?.textContent ?? "").join(" ") : "")
    || ("labels" in field && field.labels?.[0]?.textContent) || "";
  const normalize = (text: string) => text.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_\-.]+/g, " ").toLowerCase();

  return (tag === "input" && (field.type === "password" || field.hasAttribute("data-bys-was-password")))
    || /one-time-code|cc-(number|csc|exp)/i.test(String(field.getAttribute("autocomplete") ?? ""))
    || new RegExp(sensitiveName, "i").test([field.getAttribute("name"), field.id, name, field.getAttribute("placeholder"), field.getAttribute("aria-label"), field.getAttribute("title")].map((part) => normalize(String(part ?? ""))).join(" "));
}

function withoutSecretText(nodes: readonly AxNodeLite[], secret: ReadonlySet<number>): AxNodeLite[] {
  if (!secret.size) return [...nodes];
  const byId = new Map(nodes.map(n => [n.nodeId, n]));
  const drop = new Set<string>();
  const stack = nodes.filter(n => n.backendDOMNodeId !== undefined && secret.has(n.backendDOMNodeId)).flatMap(n => n.childIds ?? []);

  while (stack.length) {
    const id = stack.pop()!;

    if (drop.has(id)) continue;
    drop.add(id);
    stack.push(...(byId.get(id)?.childIds ?? []));
  }

  return nodes.filter(n => !drop.has(n.nodeId));
}

async function domSnapshot(tabId: number, scope: "full_page" | "viewport"): Promise<{ text: string }> {
  await chrome.scripting.executeScript({
    injectImmediately: true,
    target: { tabId },
    files: ["content-snapshot.js"],
    world: "ISOLATED",
  });

  const results = await chrome.scripting.executeScript({
    injectImmediately: true,
    target: { tabId },
    world: "ISOLATED",
    func: (s: string) => {
      const snap = window.__sideagent?.snapshot;

      if (!snap) throw new Error("snapshot 脚本未注入");

      return snap(s);
    },
    args: [scope],
  });

  const text = results[0]?.result;

  if (typeof text !== "string") throw new Error("snapshot 未返回文本");

  return { text };
}

function readDecisionViewport():{x:number;y:number;width:number;height:number;text:string}{
 const pieces:string[]=[];let size=0,count=0;
 const walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);
 const range=document.createRange();
 const visibleParent=new Map<Element,boolean>();
 const isParentVisible=(parent:Element):boolean=>{
  const cached=visibleParent.get(parent);
  if(cached!==undefined)return cached;
  let ok=true;
  if(parent.closest('script,style,noscript,template,[aria-hidden="true"],[inert],[data-sideagent-overlay],[data-sideagent-ask]'))ok=false;
  else if(parent.checkVisibility?.({checkOpacity:true,checkVisibilityCSS:true})===false)ok=false;
  else{
   const style=getComputedStyle(parent);
   if(style.visibility==='hidden'||style.display==='none'||style.opacity==='0')ok=false;
  }
  visibleParent.set(parent,ok);
  return ok;
 };

 while(walker.nextNode()&&count++<3000&&size<6000){
  const node=walker.currentNode,parent=node.parentElement,text=node.textContent?.trim();

  if(!parent||!text||!isParentVisible(parent))continue;
  range.selectNodeContents(node);

  let inView=false;
  const rects=range.getClientRects();
  for(let i=0;i<rects.length;i++){
   const r=rects[i]!;
   if(r.width>0&&r.height>0&&r.bottom>0&&r.right>0&&r.top<innerHeight&&r.left<innerWidth){inView=true;break;}
  }
  if(!inView)continue;
  pieces.push(text);size+=text.length;
 }

 return {x:scrollX,y:scrollY,width:innerWidth,height:innerHeight,text:pieces.join('\n').slice(0,6000)};
}

interface CrossOriginIframeItem {
  src: string;
  title?: string;
  width: number;
  height: number;
}

interface CrossOriginIframeSummary {
  total: number;
  items: CrossOriginIframeItem[];
}

function formatCrossOriginIframeNotice(info: CrossOriginIframeSummary | undefined): string {
  if (!info || !info.items.length) return "";

  const listed = info.items.map(frame => {
    const meta = frame.title ? `title=${JSON.stringify(frame.title)}, ${frame.width}x${frame.height}` : `${frame.width}x${frame.height}`;
    return `${frame.src || "unknown"} (${meta})`;
  });
  const more = info.total > info.items.length ? `; +${info.total - info.items.length} more` : "";

  return `\n[Cross-origin iframes on this page (DOM/fill tools cannot read or type inside cross-origin iframes; if the user wants to fill a payment or embedded third-party form inside one, tell them directly instead of clicking repeatedly): ${listed.join("; ")}${more}]`;
}

function readPageDisplay():{translation:TranslationDisplayState|null;marks:HostDrawnMark[];crossOriginIframes:CrossOriginIframeSummary} {
  const marks = window.__sideagent?.marksState?.() ?? [];
  const readCrossOriginIframes = (): CrossOriginIframeSummary => {
    const items: CrossOriginIframeItem[] = [];
    let total = 0;

    for (const frame of document.querySelectorAll("iframe")) {
      if (frame.closest("[data-sideagent-overlay],[data-sideagent-ask]")) continue;
      if (frame.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) === false) continue;
      const style = getComputedStyle(frame);
      if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse" || style.opacity === "0") continue;
      if (frame.getClientRects().length === 0) continue;
      const box = frame.getBoundingClientRect();
      const width = Math.round(box.width);
      const height = Math.round(box.height);
      if (width < 80 || height < 40) continue;

      const hasSrcdoc = frame.hasAttribute("srcdoc");
      const rawSrc = frame.getAttribute("src")?.trim() ?? "";
      let src = hasSrcdoc ? "srcdoc" : (!rawSrc ? "about:blank" : "");
      let crossOrigin = false;

      if (!hasSrcdoc && rawSrc) {
        try {
          const parsed = new URL(rawSrc, document.baseURI);
          if (parsed.protocol === "http:" || parsed.protocol === "https:") {
            src = `${parsed.origin}${parsed.pathname}`.slice(0, 240);
            if (parsed.origin !== location.origin) crossOrigin = true;
          } else if (parsed.protocol === "about:") {
            src = `about:${parsed.pathname}`.slice(0, 240);
          } else if (parsed.protocol === "blob:") {
            src = (parsed.origin && parsed.origin !== "null" ? `blob:${parsed.origin}` : "blob:").slice(0, 240);
          } else {
            src = parsed.protocol;
          }
        } catch {
          src = "";
        }
      }

      if (!crossOrigin) {
        try {
          const doc = frame.contentDocument;
          // WHY: Chromium returns null for cross-origin iframe.contentDocument instead of throwing; probing contentWindow.document detects cross-origin redirects and opaque sandboxed frames.
          if (!doc && frame.contentWindow) void frame.contentWindow.document;
        } catch {
          crossOrigin = true;
        }
      }

      if (!crossOrigin) continue;
      total += 1;
      if (items.length < 5) {
        const title = (frame.getAttribute("title") || frame.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim().slice(0, 120);
        items.push(title ? { src, title, width, height } : { src, width, height });
      }
    }

    return { total, items };
  };
  const crossOriginIframes = readCrossOriginIframes();
  type Block={element:HTMLElement;output?:HTMLElement;segments:Array<{node:Text;original:string;translation?:string}>};

  const state=(globalThis as typeof globalThis & {__bysTranslation?:{token:string;url:string;mode:'bilingual'|'translated';fontFamily:'original'|'songti';color:string;blocks:Map<HTMLElement,Block>}}).__bysTranslation;
  const url=new URL(location.href);url.hash='';

  if(!state||state.url!==url.href)return {translation:null,marks,crossOriginIframes};
  const blocks=[...state.blocks.values()].filter(b=>b.segments.every(s=>s.translation!==undefined));

  const displayValid=blocks.length>0&&blocks.every(b=>{
    if(!b.element.isConnected||!b.segments.every(s=>s.node.isConnected&&b.element.contains(s.node)&&s.node.data===(state.mode==='translated'?s.translation:s.original)))return false;
    const target=state.mode==='bilingual'?b.output:b.element;

    if(!target?.isConnected)return false;

    if(state.mode==='bilingual'&&target.textContent!==b.segments.map(s=>s.translation).join(''))return false;
    const style=getComputedStyle(target);

    if(style.display==='none'||style.visibility==='hidden'||target.getClientRects().length===0)return false;

    return state.fontFamily!=='songti'||/Songti SC|STSong|SimSun/.test(style.fontFamily);
  });

  return {translation:{document:state.token,mode:state.mode,fontFamily:state.fontFamily,color:state.color,translated:blocks.length,displayValid},marks,crossOriginIframes};
}
