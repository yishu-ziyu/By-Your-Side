import { readingSurface } from "../../shared/reading-scope.js";
import {isolatedReadContext} from '../isolated-read-context.js';
import { axTextEvidence } from '../ax-text-evidence.js';
import type { PageTextEvidence } from '../../../../shared/page-text-evidence.js';
import type {TranslationDisplayState} from '../../../../shared/page-translation.js';
import type {HostDrawnMark} from '../../../../shared/host-marks.js';
import {withObservedDocumentIdentity} from "../observation-document.js";
import { observeVoiceGrid } from '../browser-observation.js';
import type { BrowserObservation } from '../../../../shared/browser-decision.js';
import { assertVoiceGridCell, type VoiceGridCell } from '../voice-grid.js';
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
import { waitForInteractive } from "./page-readiness.js";
import { SENSITIVE_FIELD_NAME } from "../../../../shared/trace-sanitize.js";
import { readFieldInPage } from "../../shared/field-read-in-page.js";
import { overlayHostSelector } from "../../shared/overlay.js";
import { ensureEffectScript, readOnBackendNode } from "./page-call.js";
import { memoCheckView } from "./memo-check.js";
import { pageText } from "./page-text.js";
import { isLocalPdfAddress, readPdfTab } from "./pdf-text.js";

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

export async function snapshot(
  params: import("../../../../shared/automatic-read.js").ReviewOptions & { reviewSourceUrl?: string; tabId?: number; scope?: "full_page" | "viewport"; voiceGrid?: VoiceGridCell; includeTextEvidence?: boolean },
  sessionId: string = LEAD_SESSION_ID,
): Promise<{ text: string; tabId: number; documentId?:string; textEvidence?:PageTextEvidence; url?:string; translation?:TranslationDisplayState|null; marks?:HostDrawnMark[]; observation?:BrowserObservation }> {
  let tab = await resolveReadableTab(params.tabId, sessionId);

  if (tab.id == null) throw new Error("工作标签页无效");
  const tabId = tab.id;
  if (params.reviewSourceUrl !== undefined && tab.url !== params.reviewSourceUrl) throw new Error(URL_MOVED_DURING_READ);
  assertNoPendingDialog(tabId);

  if (params.voiceGrid) {
    assertVoiceGridCell(params.voiceGrid);
    const observation = await observeVoiceGrid(tabId, sessionId, params.voiceGrid);

    return { text: "", tabId, ...(observation ? { observation } : {}) };
  }

  const read = (seen: chrome.tabs.Tab) => withObservedDocumentIdentity(tabId, sessionId, async (before) => {
    const memo = await memoCheckView(seen, params.reviewMemoRows, sessionId, pageText, params.reviewOtherTitle, params.reviewMemoTitle, params.reviewMemoTextRows);
    if (memo) return memo;
    const [result, display] = await Promise.all([
      snapshotTab(tabId, params.scope, sessionId, params.includeTextEvidence === true, { seenTab: seen, contentType: before?.contentType, domCount: before?.domCount }),
      Promise.resolve().then(() => chrome.scripting.executeScript({ target: { tabId }, injectImmediately: true, world: 'ISOLATED', func: readPageDisplay })).then(r => r[0]?.result ?? null).catch(() => null),
    ]);
    const current=await chrome.tabs.get(tabId);

    if(current.id!==seen.id||current.url!==seen.url)throw new Error(URL_MOVED_DURING_READ);

    const snapshotValue: SnapshotBody = {...result,tabId};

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
    if (params.reviewSourceUrl !== undefined || params.reviewMemoTextRows !== undefined || params.reviewMemoRows !== undefined || params.reviewMemoTitle || params.reviewOtherTitle || !(error instanceof Error) || (error.message !== URL_MOVED_DURING_READ && (error as {code?: unknown}).code !== 'STALE_DOCUMENT')) throw error;
    if ((await waitForInteractive(tabId, PAGE_MOVE_WAIT_MS)).readiness === 'timeout') throw error;
    tab = await chrome.tabs.get(tabId);
    assertNoPendingDialog(tabId);
    captured = await read(tab);
  }

  return captured.documentId ? { ...captured.value, documentId: captured.documentId } : captured.value;
}

export async function snapshotTab(
  tabId: number,
  scope: "full_page" | "viewport" = "full_page",
  sessionId: string = LEAD_SESSION_ID,
  includeTextEvidence = false,
  preProbed?: { seenTab?: { url?: string }; contentType?: string; domCount?: number },
): Promise<{ text: string; tabId: number; textEvidence?:PageTextEvidence }> {
  if (scope === "viewport") {
    const dom = await domSnapshot(tabId, scope);
    clearAxSnapshot(tabId);
    forgetPage(tabId);

    return {
      text: `[说明：scope=viewport 当前为简化 DOM 视口快照降级（仅覆盖当前视口，非全量 AX 树；视口内 iframe 仅占位未展开，不覆盖其内容）；以下 ref 为本次 DOM 快照编号，仅 domops 路径有效，旧 AX ref 已失效、请勿混用。如需全页 AX 树请用 scope=full_page]\n${dom.text}`,
      tabId,
    };
  }

  // WHY: skip shownPdf executeScript + chrome.tabs.get when the document identity probe already confirmed a non-local, non-PDF contentType.
  const knownNonPdf = !isLocalPdfAddress(preProbed?.seenTab?.url ?? "") && Boolean(preProbed?.contentType && preProbed.contentType !== "application/pdf");
  const pdf = knownNonPdf ? null : await readPdfTab(tabId, undefined, preProbed?.seenTab);

  if (pdf !== null) {
    clearAxSnapshot(tabId);
    forgetPage(tabId);

    return { text: pdf, tabId };
  }

  const domCount = typeof preProbed?.domCount === "number" && Number.isFinite(preProbed.domCount)
    ? preProbed.domCount
    : await readDomElementCount(tabId);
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

  try {
    // WHY: telling what an action changed needs to know whether the page was moving before it, so watching starts when the page is read, not at the first action.
    void ensureEffectScript(tabId).catch(() => {});
    return { ...await axSnapshot(tabId, sessionId, includeTextEvidence), tabId };
  } catch (e) {
    const dom = await domSnapshot(tabId, scope);
    clearAxSnapshot(tabId);
    forgetPage(tabId);

    return {
      text: `[回退：CDP 无障碍树快照不可用（${oneLine(e)}），以下为简化 DOM 快照；旧 AX ref 已失效，请用本次 ref]\n${dom.text}`,
      tabId,
    };
  }
}

async function readAxPage(tabId: number, budget?: number) {
  const zeroSizeRead = readZeroSizeNodes(tabId);
  const [result, boundary] = await Promise.all([
    withTimeout(sendCommand<{ nodes?: AxNodeLite[] }>(tabId, "Accessibility.getFullAXTree"), 8_000, "Accessibility.getFullAXTree 8 秒内没有返回"),
    pageBoundary(tabId),
  ]);

  if ((result.nodes ?? []).length === 0) throw new Error("Accessibility.getFullAXTree 返回空树");
  const nodes = withEditors(inReadingSurface(result.nodes!, boundary));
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

export async function readPageChanges(tabId: number, roots: ReadonlyArray<{ sel: string; field?: true }>, opts: { sessionKey:string; scrub: (body: string) => string; current: () => boolean }): Promise<{ text: string; refs: number[] } | null> {
  if (!hasPageBaseline(tabId,opts.sessionKey)) return null;

  if (!roots.length) return { text: "", refs: [] };
  const objectGroup = `bys-page-changes-${crypto.randomUUID()}`;
  const contextId = await isolatedReadContext(tabId);
  const nodes = new Map<string, AxNodeLite>();
  const inFields = new Set<number>();

  try {
    await Promise.all(roots.slice(0, MAX_CHANGED_ROOTS).map(async root => {
      const found = await sendCommand<{ result?: { objectId?: string } }>(tabId, "Runtime.evaluate", { expression: `(() => { const el = document.querySelector(${JSON.stringify(root.sel)}); return el && (${readingSurface.toString()})().contains(el) ? el : null; })()`, contextId, objectGroup }).catch(() => undefined);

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

  const list = withEditors(withoutSubtrees([...nodes.values()], (await pageBoundary(tabId)).overlays));
  const getContextId = () => Promise.resolve(contextId);
  const [secret, ranges] = await Promise.all([
    readSecretFields(tabId, list, getContextId),
    readInputRanges(tabId, list, getContextId),
  ]);
  const { entries } = axTreeToText(list, undefined, ranges, secret);
  const lines = entries.map(line => line.ref !== undefined && inFields.has(line.ref) ? { ...line, inField: true } : line);
  const found = repeatedItems(list);
  const fresh = (freshLines(tabId, lines, opts.sessionKey) ?? []).flatMap(line => line.ref === undefined ? [] : [line.ref]);
  const items = await withTimeout(readItems(tabId, fresh, list, found, opts.sessionKey), ITEM_TIMEOUT_MS, "读所在那一项超时").catch(() => new Map<number, string>());

  if (!opts.current()) return null;
  const changes = pageChangesSince(tabId, lines, opts.scrub, items, found, opts.sessionKey);

  if (changes) addAxRefs(tabId, changes.refs);

  return changes;
}

const MAX_ITEM_LOOKUPS = 8;
const ITEM_TIMEOUT_MS = 300;

export async function readItems(tabId: number, refs: readonly number[], nodes: readonly AxNodeLite[], found: RepeatedItems, sessionKey = ""): Promise<Map<number, string>> {
  const known = knownItems(tabId,sessionKey);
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

  const mapped = (ref:number) => found.byRef.has(ref) || known.byRef.has(ref);
  const ordered = [...refs.filter(mapped), ...refs.filter(ref => !mapped(ref))];
  await Promise.all(ordered.slice(0, MAX_ITEM_LOOKUPS).map(async ref => {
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

async function axSnapshot(tabId: number, sessionId: string, includeTextEvidence = false): Promise<{ text: string; textEvidence?: PageTextEvidence }> {
  const { nodes, secret, zeroSize, found, text, backendIds, shown } = await readAxPage(tabId);
  // WHY: only pre-observation fallback consumes textEvidence; omitting it on regular tool/arrival snapshots avoids building, IPC-shipping, and OPFS-persisting up to 3,000 duplicate fragments.
  const textEvidence = includeTextEvidence ? axTextEvidence(withoutSecretText(nodes, secret)) : undefined;
  rememberPage(tabId, shown, found, sessionId);
  recordAxSnapshot(tabId, backendIds);
  const registered = new Set(backendIds);
  recordLocatedNodes(tabId, nodes.filter(n => n.backendDOMNodeId !== undefined && registered.has(n.backendDOMNodeId) && zeroSize.get(n.backendDOMNodeId) !== false));
  const frames = await withTimeout(readFrames(tabId, nodes), FRAMES_TIMEOUT_MS, "读内嵌框超时").catch(() => "");

  return textEvidence ? { text: text + frames, textEvidence } : { text: text + frames };
}

interface PageBoundary {
  modal?: number;
  overlays: Set<number>;
}

async function pageBoundary(tabId: number): Promise<PageBoundary> {
  const objectGroup = `bys-page-boundary-${crypto.randomUUID()}`;

  try {
    const expression = `[(${readingSurface.toString()})().modal, ...document.querySelectorAll(${JSON.stringify(overlayHostSelector())})]`;
    const list = await sendCommand<{ result?: { objectId?: string }; exceptionDetails?: unknown }>(tabId, "Runtime.evaluate", { expression, objectGroup, contextId: await isolatedReadContext(tabId) });
    if (list.exceptionDetails) throw new Error("无法确定页面的前台内容。");

    if (!list.result?.objectId) return { overlays: new Set() };
    const { result } = await sendCommand<{ result: Array<{ name: string; value?: { objectId?: string } }> }>(tabId, "Runtime.getProperties", { objectId: list.result.objectId, ownProperties: true });
    const boundary: PageBoundary = { overlays: new Set() };
    await Promise.all(result.map(async ({ name, value }) => {
      if (!/^\d+$/.test(name) || !value?.objectId) return;
      const { node } = await sendCommand<{ node: { backendNodeId: number } }>(tabId, "DOM.describeNode", { objectId: value.objectId });
      if (name === "0") boundary.modal = node.backendNodeId;
      else boundary.overlays.add(node.backendNodeId);
    }));
    return boundary;
  } finally {
    void sendCommand(tabId, "Runtime.releaseObjectGroup", { objectGroup }).catch(() => {});
  }
}

function subtreeIds(nodes: AxNodeLite[], hosts: Set<number>): Set<string> {
  const byId = new Map(nodes.map(n => [n.nodeId, n]));
  const ids = new Set<string>();
  const stack = nodes.filter(n => n.backendDOMNodeId !== undefined && hosts.has(n.backendDOMNodeId)).map(n => n.nodeId);
  while (stack.length) {
    const id = stack.pop()!;
    if (ids.has(id)) continue;
    ids.add(id);
    stack.push(...(byId.get(id)?.childIds ?? []));
  }
  return ids;
}

function withoutSubtrees(nodes: AxNodeLite[], hosts: Set<number>): AxNodeLite[] {
  if (!hosts.size) return nodes;
  const drop = subtreeIds(nodes, hosts);
  return nodes.filter(node => !drop.has(node.nodeId));
}

export function inReadingSurface(nodes: AxNodeLite[], boundary: PageBoundary): AxNodeLite[] {
  const visible = withoutSubtrees(nodes, boundary.overlays);
  if (boundary.modal === undefined) return visible;
  const keep = subtreeIds(visible, new Set([boundary.modal]));
  if (!keep.size) throw new Error("页面的前台内容已变化，请重新读取。");
  return visible.filter(node => keep.has(node.nodeId));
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

async function askNodes<T>(tabId: number, ids: readonly number[], functionDeclaration: string, args: readonly unknown[], getContextId: () => Promise<number>): Promise<Map<number, T>> {
  const answers = new Map<number, T>();

  if (!ids.length) return answers;
  const objectGroup = `bys-ask-nodes-${crypto.randomUUID()}`;

  try {
    await withTimeout((async () => {
      const executionContextId = await getContextId();
      const resolved = (await Promise.all(ids.map(id => sendCommand<{ object?: { objectId?: string } }>(tabId, "DOM.resolveNode", { backendNodeId: id, objectGroup, executionContextId })
        .then(node => node.object?.objectId ? [{ id, objectId: node.object.objectId }] : [], () => [])))).flat();

      if (!resolved.length) return;

      const response = await sendCommand<{ result?: { value?: T[] } }>(tabId, "Runtime.callFunctionOn", {
        objectId: resolved[0]!.objectId, functionDeclaration, arguments: [...args.map(value => ({ value })), ...resolved.map(({ objectId }) => ({ objectId }))], returnByValue: true,
      });

      response.result?.value?.forEach((answer, i) => answers.set(resolved[i]!.id, answer));
    })(), 3_000, "页面元素 3 秒内没有回答");
  } catch {
  } finally {
    await sendCommand(tabId, "Runtime.releaseObjectGroup", { objectGroup }).catch(() => {});
  }

  return answers;
}

async function readInputRanges(tabId: number, nodes: readonly AxNodeLite[], getContextId: () => Promise<number> = () => isolatedReadContext(tabId)): Promise<Map<number, InputRangeReadout>> {
  const byId = new Map(nodes.map(n => [n.nodeId, n]));
  const insideDateTime = (n: AxNodeLite) => ["InputTime", "Date", "DateTime"].includes(byId.get(n.parentId ?? "")?.role?.value ?? "");

  const ids = nodes
    .flatMap(n => !n.ignored && n.backendDOMNodeId !== undefined && RANGE_INPUT_ROLES.has(n.role?.value ?? "") && !insideDateTime(n) ? [n.backendDOMNodeId] : [])
    .slice(0, MAX_RANGE_INPUTS);
  const answers = await askNodes<InputRangeReadout | null>(tabId, ids, `function(...elements){return elements.map(${readInputRange.toString()});}`, [], getContextId);

  return new Map([...answers].flatMap(([id, readout]) => readout ? [[id, readout] as const] : []));
}

const FIELD_ROLES = new Set(["textbox", "searchbox", "spinbutton", "combobox"]);

// WHY: a field stays hidden unless the page answers that it holds no secret.
async function readSecretFields(tabId: number, nodes: readonly AxNodeLite[], getContextId: () => Promise<number> = () => isolatedReadContext(tabId)): Promise<Set<number>> {
  const ids = nodes.flatMap(n => !n.ignored && n.backendDOMNodeId !== undefined && FIELD_ROLES.has(n.role?.value ?? "") ? [n.backendDOMNodeId] : []);
  const answers = await askNodes<boolean>(tabId, ids, `function(sensitiveName, ...elements){const read = ${readFieldInPage.toString()}; return elements.map(el => !!read.call(el, null, 0, sensitiveName)?.sensitive);}`, [SENSITIVE_FIELD_NAME.source], getContextId);

  return new Set(ids.filter(id => answers.get(id) !== false));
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
  type Block={element:HTMLElement;output?:HTMLElement;unplaced?:boolean;segments:Array<{node:Text;original:string;translation?:string}>};

  const state=(globalThis as typeof globalThis & {__bysTranslationState?:{token:string;url:string;mode:'bilingual'|'translated';fontFamily:'original'|'songti';color:string;blocks:Map<HTMLElement,Block>}}).__bysTranslationState;
  const url=new URL(location.href);url.hash='';

  if(!state||state.url!==url.href)return {translation:null,marks,crossOriginIframes};
  const blocks=[...state.blocks.values()].filter(b=>!b.unplaced&&b.segments.every(s=>s.translation!==undefined));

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
