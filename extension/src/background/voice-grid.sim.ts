import assert from 'node:assert/strict';
import { test } from 'node:test';

const URL_NOW = 'https://list.example/items';
let documentId = 'doc-1', url = URL_NOW, activeTab = 1;
let found: { target: number; url: string; layout: string } | null = null;

(globalThis as unknown as { chrome: unknown }).chrome = {
  runtime: { id: 'ext', getURL: (p: string) => `chrome-extension://ext/${p}` },
  debugger: {
    attach: async () => {}, detach: async () => {}, onEvent: { addListener() {} }, onDetach: { addListener() {} },
    sendCommand: async (_: unknown, method: string, params: { functionDeclaration?: string } = {}) => {
      if (method === 'Accessibility.getFullAXTree') return { nodes: tree() };
      if (method === 'DOM.getDocument') return { root: { nodeId: 1 } };
      if (method === 'DOM.querySelectorAll') return { nodeIds: [] };
      if (method === 'DOMSnapshot.captureSnapshot') return { strings: [], documents: [] };
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } };
      if (method === 'Page.createIsolatedWorld') return { executionContextId: 7 };
      if (method === 'Runtime.evaluate') return { result: found ? { objectId: 'grid' } : {} };
      if (method === 'Runtime.callFunctionOn' && params.functionDeclaration?.includes('this.element')) return { result: { objectId: 'link' } };
      if (method === 'Runtime.callFunctionOn') return { result: { value: { url: found!.url, layout: found!.layout } } };
      if (method === 'DOM.describeNode') return { node: { backendNodeId: found!.target } };
      return {};
    },
  },
  windows: { getLastFocused: async () => ({ id: 1, type: 'normal' }), get: async () => ({ id: 1, type: 'normal', focused: true }) },
  tabs: {
    get: async (id: number) => ({ id, windowId: 1, url, title: '清单', active: id === activeTab }),
    query: async (q: { active?: boolean }) => [{ id: q.active ? activeTab : 1, windowId: 1, url, title: '清单' }],
    onUpdated: { addListener() {} }, onRemoved: { addListener() {} },
  },
  scripting: { executeScript: async ({ func }: { func: () => unknown }) => [{ documentId, frameId: 0, result: String(func).includes('readyState')
    ? { url, readyState: 'complete' } : { x: 0, y: 0, width: 1200, height: 800, text: '', translation: null, marks: [] } }] },
};

const COUNT = 130;
let draft: string | null = null;

function tree() {
  const editor = draft === null ? [] : [{ nodeId: 'editor', parentId: 'root', backendDOMNodeId: 5, role: { value: 'generic' }, value: { value: draft }, properties: [{ name: 'editable', value: { value: 'richtext' } }, { name: 'focusable', value: { value: true } }] }];

  return [{ nodeId: 'root', role: { value: 'RootWebArea' } }, ...editor, ...Array.from({ length: COUNT }, (_, i) => ({
    nodeId: `n${i}`, parentId: 'root', backendDOMNodeId: 10 + i, role: { value: 'link' }, name: { value: `第${i}项` },
    properties: [{ name: 'url', value: { value: `https://list.example/${i}` } }],
  }))];
}

const { pickGridCell } = await import('./voice-grid.js');
const { snapshot } = await import('./exec/snapshot.js');
const { assertBrowserDecision } = await import('./browser-observation.js');

const view = { width: 1200, height: 800 };
const grid = (rows = 3, columns = 3) => Array.from({ length: rows * columns }, (_, i) => ({ left: 20 + i % columns * 220, top: 60 + Math.floor(i / columns) * 160, width: 200, height: 120 }));

test('规则网格按看到的行列选中，与链接在网页代码里的先后无关', () => {
  const boxes = grid();
  let seed = 7;

  for (let round = 0; round < 50; round++) {
    const order = boxes.map((box, i) => ({ box, i, key: seed = seed * 16807 % 2147483647 })).sort((a, b) => a.key - b.key);
    const picked = pickGridCell(order.map(o => o.box), view, 2, 3);
    assert.equal(order[picked!.target]!.i, 5);
    assert.equal(picked!.through.length, 6);
  }
});

test('行列会数错的版面一律不选', () => {
  const pick = (boxes: ReturnType<typeof grid>, row = 2, column = 3) => pickGridCell(boxes, view, row, column);
  const change = (index: number, patch: object) => grid().map((box, i) => i === index ? { ...box, ...patch } : box);

  assert.equal(pick(grid(1, 3), 1), null, '单行');
  assert.equal(pick(grid(3, 1), 2, 1), null, '单列');
  assert.equal(pick(grid().filter((_, i) => i !== 1)), null, '首行缺一格');
  assert.equal(pick(grid().filter((_, i) => i !== 4)), null, '中间缺一格');
  assert.equal(pick(change(5, { top: 235 })), null, '错位');
  assert.equal(pick(change(5, { height: 150 })), null, '大小不一');
  assert.equal(pick(grid().map(b => ({ ...b, top: b.top - 90 }))), null, '首行只露出一半');
  assert.equal(pick(grid(4).filter((_, i) => i < 3 || i > 5)), null, '中间整行不是链接');
  assert.equal(pick([...grid(), { left: 20, top: 5, width: 640, height: 50 }]), null, '上方还有大横幅');
  assert.equal(pick([...grid(), ...grid().map(b => ({ left: 800 + b.left / 5, top: b.top / 4, width: 40, height: 28 }))]), null, '两个网格');
  assert.equal(pick(grid(), 4, 1), null, '超出范围');
  assert.equal(pick(grid(6), 6, 1), null, '目标行没有完整露出');
});

async function observe() {
  documentId = 'doc-1'; url = URL_NOW; activeTab = 1;
  found = { target: 125, url: 'https://list.example/115', layout: 'A' };

  return (await snapshot({ tabId: 1, voiceGrid: { row: 2, column: 3 } }, 'lead')).observation!;
}

const click = (observationId: string, target: string, extra = {}) =>
  assertBrowserDecision('lead', 'click', { tabId: 1, target, ...extra, decisionGuard: { observationId, operation: 'click', target } });

test('选中的链接一定在返回的控件里，版面没变时放行一次', async () => {
  const seen = await observe();
  assert.deepEqual(seen.voiceGrid, { row: 2, column: 3, target: '@125' });
  assert.ok(seen.controls.some(c => c.ref === '@125'));
  await click(seen.id, '@125');
  await assert.rejects(click(seen.id, '@125'), /DECISION_STALE/);
});

test('点击前位置、链接、页面、前台任一变化都拒绝', async () => {
  const changes: Record<string, () => void> = {
    位置: () => { found!.layout = 'B'; },
    同位置换成别的链接: () => { found!.target = 126; },
    同一元素换了网址: () => { found!.url = 'https://list.example/other'; },
    无法确认: () => { found = null; },
    换文档: () => { documentId = 'doc-2'; },
    换网址: () => { url = 'https://list.example/next'; },
    切到别的标签页: () => { activeTab = 2; },
  };

  for (const [name, change] of Object.entries(changes)) {
    const seen = await observe();
    change();
    await assert.rejects(click(seen.id, '@125'), /DECISION_STALE/, name);
  }

  for (const extra of [{ force: true }, { button: 'right' }, { clickCount: 2 }, { position: [1, 1] }]) {
    const seen = await observe();
    await assert.rejects(click(seen.id, '@125', extra), /DECISION_INVALID/);
  }
});

test('又看了一次却没找到：前一次的凭证作废；旁边没发出的草稿变了也不点', async () => {
  const seen = await observe();
  const place = found;
  found = null;
  assert.equal((await snapshot({ tabId: 1, voiceGrid: { row: 2, column: 3 } }, 'lead')).observation, undefined);
  found = place;
  await assert.rejects(click(seen.id, '@125'), /DECISION_STALE/);

  const early = snapshot({ tabId: 1, voiceGrid: { row: 2, column: 3 } }, 'lead');
  const late = await observe();
  assert.equal((await early).observation, undefined, '两次重叠时只认后一次');
  await click(late.id, '@125');

  draft = '写到一半';
  await click((await observe()).id, '@125');
  const again = await observe();
  draft = '又写了几个字';
  await assert.rejects(click(again.id, '@125'), /DECISION_STALE/);
  draft = null;
});

test('不在前台或链接与控件对不上时，不返回行列目标', async () => {
  const look = async () => (await snapshot({ tabId: 1, voiceGrid: { row: 1, column: 1 } }, 'lead')).observation;
  await observe();
  activeTab = 2;
  assert.equal(await look(), undefined);
  activeTab = 1;
  found = { target: 125, url: 'https://list.example/other', layout: 'A' };
  assert.equal(await look(), undefined);
  await assert.rejects(snapshot({ tabId: 1, voiceGrid: { row: 0, column: 1 } }, 'lead'), /DECISION_INVALID/);
});

test("没找到行列时保留当前快照种类，找到后只登记该链接", async () => {
  const {clearAxSnapshot, snapshotRefKind, isAxRef} = await import("./axstate.js");
  const {observeVoiceGrid} = await import("./browser-observation.js");
  draft=null;
  clearAxSnapshot(1);
  found=null;
  assert.equal(await observeVoiceGrid(1,"lead",{row:2,column:3}),undefined);
  assert.equal(snapshotRefKind(1),"dom");
  await observe();
  assert.ok(isAxRef(1,125));
  assert.equal(isAxRef(1,11),false);
});
