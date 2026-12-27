import type { BrowserActionGuard, BrowserControl, BrowserObservation } from '../../../shared/browser-decision.js';
import { addAxRefs } from './axstate.js';
import { propValue, withEditors, type AxNodeLite } from './axtree.js';
import { sendCommand } from './debugger.js';
import { readCurrentDocument } from './exec/page-readiness.js';
import { recordLocatedNodes } from './located-names.js';
import { withObservedDocumentIdentity } from './observation-document.js';
import { locateVoiceGridLink, voiceGridControl, type VoiceGridCell, type VoiceGridLink } from './voice-grid.js';

const allowedRoles = new Set(['button', 'link', 'checkbox', 'radio', 'switch', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'treeitem', 'textbox', 'searchbox', 'combobox', 'spinbutton']);

function focusableGeneric(n: AxNodeLite, textName: (n: AxNodeLite) => string): boolean {
  if ((n.role?.value ?? '') !== 'generic') return false;
  const focusable = propValue(n, 'focusable');

  if (focusable !== true && focusable !== 'true') return false;
  const own = (n.name?.value ?? '').trim();

  return own.length > 0 || textName(n).length > 0;
}

const isBoolProp = (v: unknown): boolean => v === true || v === false || v === 'true' || v === 'false';

function applyControlProps(c: BrowserControl, n: AxNodeLite): void {
  const truth = (v: unknown) => v === true || v === 'true';

  for (const p of n.properties ?? []) {
    const v = p.value?.value;

    if (p.name === 'readonly' && isBoolProp(v)) c.readOnly = truth(v);
    else if (p.name === 'protected' && truth(v)) c.protected = true;
    else if (p.name === 'invalid' && v !== undefined) c.invalid = v === false || v === 'false' ? false : truth(v) ? true : String(v);
    else if ((p.name === 'selected' || p.name === 'expanded' || p.name === 'focused') && isBoolProp(v)) c[p.name] = truth(v);
    else if (p.name === 'checked' && (isBoolProp(v) || v === 'mixed')) c.checked = v === 'mixed' ? 'mixed' : truth(v);
    else if (p.name === 'url' && typeof v === 'string') c.url = v;
  }

  if (n.value?.value !== undefined && !c.protected) c.value = String(n.value.value);
}

export function decisionControls(nodes: readonly AxNodeLite[]): BrowserControl[] {
  const result: BrowserControl[] = [];
  const seenIndex = new Map<number, number>();
  const byId = new Map<string, AxNodeLite>();
  const childrenOf = new Map<string, AxNodeLite[]>();

  for (const n of nodes) {
    byId.set(n.nodeId, n);
    if (!n.parentId) continue;
    let list = childrenOf.get(n.parentId);

    if (!list) { list = []; childrenOf.set(n.parentId, list); }
    list.push(n);
  }

  const scopeRoles = new Set(['form', 'dialog', 'alertdialog', 'group', 'region', 'article', 'listitem', 'row', 'treeitem']);
  const visited = new Set<string>();

  const ancestor = (node: AxNodeLite, predicate: (parent: AxNodeLite) => boolean): AxNodeLite | undefined => {
    let current = node.parentId ? byId.get(node.parentId) : undefined;
    visited.clear();

    while (current && !visited.has(current.nodeId) && visited.size < 64) {
      visited.add(current.nodeId);

      if (predicate(current)) return current;
      current = current.parentId ? byId.get(current.parentId) : undefined;
    }

    return undefined;
  };

  const textNameCache = new Map<string, string>();
  const textName = (n: AxNodeLite): string => {
    const cached = textNameCache.get(n.nodeId);

    if (cached !== undefined) return cached;
    const parts: string[] = [];
    const stack = [...(childrenOf.get(n.nodeId) ?? [])];
    const seenText = new Set<string>([n.nodeId]);
    let guard = 0;

    while (stack.length > 0 && guard < 64) {
      guard += 1;
      const cur = stack.pop();

      if (!cur || seenText.has(cur.nodeId)) continue;
      seenText.add(cur.nodeId);
      const role = cur.role?.value ?? '';
      const t = (cur.name?.value ?? '').trim();

      if (role === 'StaticText' || role === 'text') {
        if (t) parts.push(t);
        continue;
      }

      for (const ch of childrenOf.get(cur.nodeId) ?? []) stack.push(ch);
    }

    const out = parts.join(' ').trim();
    textNameCache.set(n.nodeId, out);

    return out;
  };

  const effectiveName = (n: AxNodeLite): string => (n.name?.value ?? '').trim() || textName(n);
  const admitted = new Set<string>();
  const comboboxOptions = new Map<string, AxNodeLite[]>();

  for (const n of nodes) {
    const role = n.role?.value ?? '';

    if (role === 'option' && n.backendDOMNodeId) {
      const box = ancestor(n, p => p.role?.value === 'combobox');

      if (box) {
        let list = comboboxOptions.get(box.nodeId);

        if (!list) { list = []; comboboxOptions.set(box.nodeId, list); }
        list.push(n);
      }
    }

    if (!n.ignored && role === 'generic' && focusableGeneric(n, textName)) admitted.add(n.nodeId);
  }

  const decides = (n: AxNodeLite): boolean => allowedRoles.has(n.role?.value ?? '') || admitted.has(n.nodeId);
  const descendants = new Map<string, number>();

  for (const n of nodes) {
    if (n.ignored || !decides(n)) continue;
    let p = n.parentId ? byId.get(n.parentId) : undefined;
    visited.clear();

    while (p && !visited.has(p.nodeId) && visited.size < 64) {
      visited.add(p.nodeId);
      descendants.set(p.nodeId, (descendants.get(p.nodeId) ?? 0) + 1);
      p = p.parentId ? byId.get(p.parentId) : undefined;
    }
  }

  const truth = (v: unknown) => v === true || v === 'true';

  for (const n of nodes) {
    const id = n.backendDOMNodeId;
    const role = n.role?.value ?? '';

    if (n.ignored || !id || !decides(n)) continue;
    const prevIdx = seenIndex.get(id);
    if (prevIdx !== undefined) {
      if (result[prevIdx]!.role !== 'generic' || role === 'generic') continue;
    }

    const c: BrowserControl = { ref: `@${id}`, role, name: effectiveName(n), disabled: truth(propValue(n, 'disabled')) };
    applyControlProps(c, n);

    const scope = ancestor(n, p => scopeRoles.has((p.role?.value ?? '').toLowerCase())) ?? ancestor(n, p => {
      const parent = p.parentId ? byId.get(p.parentId) : undefined;

      return !!p.backendDOMNodeId && !!parent && !['RootWebArea', 'WebArea'].includes(parent.role?.value ?? '') && ['generic', 'none', 'presentation'].includes(p.role?.value ?? '') && (descendants.get(p.nodeId) ?? 0) > 1;
    });

    if (scope) {
      c.scopeId = scopeIdentity(scope);
      c.scopeLabel = `${scope.role?.value ?? 'group'} ${scope.name?.value ?? ''}`.trim();
    }

    if (role === 'combobox') {
      const options = comboboxOptions.get(n.nodeId);

      if (options?.length) {
        c.options = options.map(o => ({ ref: `@${o.backendDOMNodeId}`, label: o.name?.value ?? '', disabled: truth(propValue(o, 'disabled')) }));
      }
    }

    if (prevIdx !== undefined) result[prevIdx] = c;
    else {
      seenIndex.set(id, result.length);
      result.push(c);
    }
  }

  return result;
}

const scopeIdentity = (n: AxNodeLite) => `${n.frameId ?? 'page'}:${n.backendDOMNodeId ?? `ax-${n.nodeId}`}`;

function decisionDialogs(nodes: readonly AxNodeLite[]): string[] {
  return nodes.flatMap(n => !n.ignored && ['dialog', 'alertdialog'].includes(n.role?.value ?? '') ? [`${scopeIdentity(n)}:${n.name?.value ?? ''}`] : []).sort();
}

async function readDecisionTree(tabId: number): Promise<AxNodeLite[]> {
  type Node = {
    backendNodeId?: number;
    children?: Node[];
    shadowRoots?: Node[];
    contentDocument?: Node;
  };

  const excludedPromise = (async () => {
    const { root } = await sendCommand<{ root: { nodeId: number } }>(tabId, 'DOM.getDocument', { depth: 0 });
    const { nodeIds } = await sendCommand<{ nodeIds: number[] }>(tabId, 'DOM.querySelectorAll', { nodeId: root.nodeId, selector: '[data-sideagent-overlay],[data-sideagent-ask]' });
    const excluded = new Set<number>();

    if (!nodeIds.length) return excluded;
    const described = await Promise.all(nodeIds.map(nodeId => sendCommand<{ node: Node }>(tabId, 'DOM.describeNode', { nodeId, depth: -1, pierce: true })));
    const visit = (n: Node) => {
      if (n.backendNodeId) excluded.add(n.backendNodeId);

      for (const c of [...n.children ?? [], ...n.shadowRoots ?? [], ...(n.contentDocument ? [n.contentDocument] : [])]) visit(c);
    };

    for (const { node } of described) visit(node);

    return excluded;
  })();

  const [excluded, tree] = await Promise.all([
    excludedPromise,
    sendCommand<{ nodes?: AxNodeLite[] }>(tabId, 'Accessibility.getFullAXTree'),
  ]);

  return withEditors((tree.nodes ?? []).filter(n => !n.backendDOMNodeId || !excluded.has(n.backendDOMNodeId)));
}

const editableRoles = new Set(['textbox', 'searchbox', 'combobox', 'spinbutton', 'checkbox', 'radio', 'switch']);

const comparedKeys = ['ref', 'role', 'name', 'value', 'disabled', 'checked', 'selected', 'expanded', 'focused', 'url', 'readOnly', 'protected', 'invalid', 'scopeId', 'scopeLabel'] as const;

interface Seen { observation: BrowserObservation; documentId: string; observedAt: number; controls: BrowserControl[]; dialogs: string[]; link: VoiceGridLink }

const seenByTab = new Map<string, Seen>();
const latestLook = new Map<string, object>();
const MAX_SEEN = 256;
const SEEN_MAX_AGE_MS = 15_000;

export async function observeVoiceGrid(tabId: number, member: string, cell: VoiceGridCell): Promise<BrowserObservation | undefined> {
  const key = `${member}:${tabId}`;
  // WHY: looking again replaces the earlier look even when nothing is found or the two overlap, so a late click cannot use the old one.
  const look = {};
  latestLook.set(key, look);
  try {
    seenByTab.delete(key);
    const { value: nodes, documentId } = await withObservedDocumentIdentity(tabId, member, () => readDecisionTree(tabId));
    const { url } = await chrome.tabs.get(tabId);
    const link = await locateVoiceGridLink(tabId, cell);
    const controls = decisionControls(nodes);
    const control = link && voiceGridControl(controls, link);

    if (latestLook.get(key) !== look) return undefined;
    const refs = new Set(controls.map(c => Number(c.ref.slice(1))));
    addAxRefs(tabId, [...refs]);
    recordLocatedNodes(tabId, nodes.filter(n => n.backendDOMNodeId !== undefined && refs.has(n.backendDOMNodeId)));

    if (!documentId || !url || !control) return undefined;
    const observation: BrowserObservation = { id: crypto.randomUUID(), tabId, url, controls: [control], voiceGrid: { row: cell.row, column: cell.column, target: control.ref } };
    if (seenByTab.size >= MAX_SEEN && !seenByTab.has(key)) seenByTab.delete(seenByTab.keys().next().value!);
    seenByTab.set(key, { observation, documentId, observedAt: Date.now(), controls, dialogs: decisionDialogs(nodes), link });

    return observation;
  } finally {
    if (latestLook.get(key) === look) latestLook.delete(key);
  }
}

function takeSeen(member: string, operation: string, params: Record<string, unknown>): Seen {
  const guard = params.decisionGuard as BrowserActionGuard | null;
  const key = `${member}:${params.tabId}`;
  const seen = seenByTab.get(key);

  if (!seen || !guard || guard.observationId !== seen.observation.id || operation !== 'click' || guard.operation !== operation) {
    throw new Error('DECISION_STALE: 观察身份无效，未执行。');
  }

  seenByTab.delete(key);

  if (Date.now() - seen.observedAt > SEEN_MAX_AGE_MS) throw new Error('DECISION_STALE: 观察已过期，未执行。');

  if (guard.target !== seen.link.target || params.target !== seen.link.target || params.point !== undefined) {
    throw new Error('DECISION_INVALID: 目标不在当前候选中。');
  }

  if (params.force || params.position !== undefined || (params.button ?? 'left') !== 'left' || (params.clickCount ?? 1) !== 1) {
    throw new Error('DECISION_INVALID: 按行列选中的链接只支持普通单击。');
  }

  return seen;
}

function surroundingsChanged(before: Seen, nodes: readonly AxNodeLite[]): string | null {
  const target = before.controls.find(c => c.ref === before.link.target);
  const relevant = (c: BrowserControl) => c.ref === target?.ref || (!!target?.scopeId && c.scopeId === target.scopeId) || editableRoles.has(c.role);
  const expected = before.controls.filter(relevant);
  const actual = decisionControls(nodes).filter(relevant);

  if (expected.length !== actual.length || expected.some(c => {
    const a = actual.find(a => a.ref === c.ref);

    return !a || comparedKeys.some(k => c[k] !== a[k]) || JSON.stringify(c.options) !== JSON.stringify(a.options);
  })) return '目标或关联区域已变化';

  return JSON.stringify(before.dialogs) === JSON.stringify(decisionDialogs(nodes)) ? null : '对话框已变化';
}

export async function assertBrowserDecision(member: string, operation: string, params: Record<string, unknown>): Promise<void> {
  if (params.decisionGuard === undefined) return;
  const seen = takeSeen(member, operation, params);
  const { observation: { tabId, url, voiceGrid }, documentId, link } = seen;

  const samePage = async () => (await readCurrentDocument(tabId))?.documentId === documentId && (await chrome.tabs.get(tabId)).url === url;

  if (!await samePage()) throw new Error('DECISION_STALE: 页面文档或地址已变化，未执行。');
  const changed = surroundingsChanged(seen, await readDecisionTree(tabId));

  if (changed) throw new Error(`DECISION_STALE: ${changed}，请重新观察。`);
  const now = await locateVoiceGridLink(tabId, voiceGrid);

  if (now?.target !== link.target || now.url !== link.url || now.layout !== link.layout) {
    const reason = !now ? '视口内找不到明确的网格' : now.target !== link.target ? '链接已替换' : now.url !== link.url ? '地址已改变' : '排列已变化';
    throw new Error(`DECISION_STALE: ${reason}，未执行。`);
  }

  if (!await samePage()) throw new Error('DECISION_STALE: 读取期间换页，未执行。');
}
