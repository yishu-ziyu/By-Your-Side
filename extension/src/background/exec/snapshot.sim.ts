import assert from "node:assert/strict";
import { test } from "node:test";

let sendCommandImpl: (method: string, params?: Record<string, unknown>) => unknown = method => {
  throw new Error(`没料到会调用 ${method}`);
};

(globalThis as unknown as { chrome: unknown }).chrome = {
  runtime: {
    id: "ext-test-id",
    getURL: (p: string) => `chrome-extension://ext-test-id/${p}`,
  },
  debugger: {
    attach: async () => {},
    detach: async () => {},
    sendCommand: async (_target: unknown, method: string, params?: Record<string, unknown>) => sendCommandImpl(method, params),
    onEvent: { addListener: () => {} },
    onDetach: { addListener: () => {} },
  },
  tabs: {
    get: async (id: number) => ({ id, url: "https://list.example/items", title: "清单" }),
    query: async () => [{ id: 1, url: "https://list.example/items", title: "清单" }],
    onUpdated: { addListener: () => {} },
    onRemoved: { addListener: () => {} },
  },
  scripting: {
    executeScript: async (details: { func: () => unknown }) => {
      const fnText = details.func.toString();
      if (fnText.includes("readyState")) {
        return [{ documentId: "doc-1", result: { url: "https://list.example/items", readyState: "complete" } }];
      }
      if (fnText.includes("getElementsByTagName")) {
        return [{ documentId: "doc-1", result: 10 }];
      }
      if (fnText.includes("__bysTranslation")) {
        return [{ documentId: "doc-1", result: { translation: null, marks: [], crossOriginIframes: { total: 0, items: [] } } }];
      }
      return [{ documentId: "doc-1", result: { x: 0, y: 0, width: 1280, height: 800, text: "items" } }];
    },
  },
};

const { snapshot } = await import("./snapshot.js");
const { locatedRef } = await import("../located-names.js");

test("axSnapshot 仅将实际登记进 recordAxSnapshot 的 ref 写入定位名表", async () => {
  sendCommandImpl = (method, params) => {
    if (method === "Accessibility.getFullAXTree") {
      return {
        nodes: [
          { nodeId: "root", role: { value: "RootWebArea" }, childIds: ["ok-btn", "secret-box"] },
          { nodeId: "ok-btn", parentId: "root", backendDOMNodeId: 11, role: { value: "button" }, name: { value: "提交" } },
          { nodeId: "secret-box", parentId: "root", backendDOMNodeId: 50, role: { value: "textbox" }, name: { value: "密码" }, childIds: ["secret-child", "secret-dup"] },
          { nodeId: "secret-child", parentId: "secret-box", backendDOMNodeId: 77, role: { value: "button" }, name: { value: "密钥子按钮" } },
          { nodeId: "secret-dup", parentId: "secret-box", backendDOMNodeId: 88, role: { value: "button" }, name: { value: "提交" } },
        ],
      };
    }
    if (method === "DOMSnapshot.captureSnapshot") return { strings: [], documents: [] };
    if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "frame-1" } } };
    if (method === "Page.createIsolatedWorld") return { executionContextId: 91 };
    if (method === "Runtime.evaluate") return {};
    if (method === "DOM.resolveNode") return { object: { objectId: `obj-${params?.backendNodeId}` } };
    if (method === "Runtime.callFunctionOn") return { result: { value: [true] } };
    return {};
  };

  const regular = await snapshot({ tabId: 1 }, "lead");
  assert.equal(regular.textEvidence, undefined, "常规工具快照不应构建或传输无人消费的 textEvidence");
  const withEvidence = await snapshot({ tabId: 1, includeTextEvidence: true }, "lead");
  assert.ok(withEvidence.textEvidence, "预读显式请求 includeTextEvidence 时应返回完整无障碍文本证据");
  assert.equal(locatedRef(1, "密钥子按钮"), undefined, "未登记进 recordAxSnapshot 的受丢弃子树节点不应被索引");
  assert.equal(locatedRef(1, "提交"), 11, "受丢弃子树中的同名节点不应污染可见按钮定位名");
});

test("只向模型提供当前弹层里的文字和控件，排除背景与扩展浮层", async () => {
  const { inReadingSurface } = await import("./snapshot.js");
  const tree = [
    { nodeId: "root", backendDOMNodeId: 1, childIds: ["background", "dialog"] },
    { nodeId: "background", backendDOMNodeId: 2, childIds: ["long"] },
    { nodeId: "long", backendDOMNodeId: 3 },
    { nodeId: "dialog", backendDOMNodeId: 4, childIds: ["post", "overlay"] },
    { nodeId: "post", backendDOMNodeId: 5, childIds: ["content"] },
    { nodeId: "content", backendDOMNodeId: 6 },
    { nodeId: "overlay", backendDOMNodeId: 7, childIds: ["other"] },
    { nodeId: "other", backendDOMNodeId: 8 },
  ];
  const overlays = new Set([7]);
  assert.deepEqual(inReadingSurface(tree, { modal: 4, overlays }).map(n => n.nodeId), ["dialog", "post", "content"]);
  assert.throws(() => inReadingSurface(tree, { modal: 9, overlays }), /前台内容已变化/);
});

test("超过 300 张重复卡片时仍保留每项消歧注记，且严格守住 MAX_ITEM_NODES=500 含 InlineTextBox 边界与属性渲染", async () => {
  const { axTreeToText, repeatedItemsAndTexts, withEditors } = await import("../axtree.js");
  type Node = import("../axtree.js").AxNodeLite;
  const nodes: Node[] = [];
  let nextId = 1;
  const add = (parentId: string | undefined, role: string, name?: string, backendDOMNodeId?: number, properties?: Node["properties"], description?: string): string => {
    const nodeId = String(nextId++);
    const node: Node = {
      nodeId,
      ...(parentId ? { parentId } : {}),
      childIds: [],
      ...(backendDOMNodeId !== undefined ? { backendDOMNodeId } : {}),
      role: { value: role },
      ...(name !== undefined ? { name: { value: name } } : {}),
      ...(description !== undefined ? { description: { value: description } } : {}),
      ...(properties ? { properties } : {}),
    };
    nodes.push(node);
    if (parentId) nodes[Number(parentId) - 1]!.childIds!.push(nodeId);
    return nodeId;
  };

  const root = add(undefined, "RootWebArea", "大列表 PR", 1);
  const main = add(root, "main", "", 2);
  let bid = 100;

  let card419CopyRef = -1;
  for (let i = 0; i < 420; i++) {
    const card = add(main, "article", "", bid++);
    const title = `Card #${i} unique summary`;
    const st = add(card, "StaticText", title, bid++);
    add(st, "InlineTextBox", title);
    const copyRef = bid++;
    if (i === 419) card419CopyRef = copyRef;
    const copyBtn = add(card, "button", "Copy", copyRef, [{ name: "expanded", value: { value: false } }, { name: "disabled", value: { value: true } }]);
    const copySt = add(copyBtn, "StaticText", "Copy", bid++);
    add(copySt, "InlineTextBox", "Copy");
    const replyBtn = add(card, "button", "Reply", bid++);
    const replySt = add(replyBtn, "StaticText", "Reply", bid++);
    add(replySt, "InlineTextBox", "Reply");
  }

  // WHY: 1 huge card with 260 StaticText + 260 InlineTextBox (> 500 total nodes) must still hit MAX_ITEM_NODES and omit item disambiguation.
  const hugeCard = add(main, "article", "", bid++);
  const hugeBtnRef = bid++;
  const hugeBtn = add(hugeCard, "button", "Copy", hugeBtnRef);
  add(hugeBtn, "StaticText", "Copy", bid++);
  for (let k = 0; k < 260; k++) {
    const st = add(hugeCard, "StaticText", `Huge line ${k}`, bid++);
    add(st, "InlineTextBox", `Huge line ${k}`);
  }

  const iconBtnRef = bid++;
  add(main, "button", "\uE001", iconBtnRef);
  const truncLinkRef = bid++;
  add(main, "link", "Read full architecture...", truncLinkRef, [{ name: "url", value: { value: "https://site.example/arch" } }], "Read full architecture guide and limits");

  const prepared = withEditors(nodes);
  const { items } = repeatedItemsAndTexts(prepared);
  assert.equal(items.size, 840, "420 张正常卡片 × 2 个同名按钮均应产出所在项注记，不被旧 300 上限截断");
  assert.equal(items.get(card419CopyRef)?.text, "Card #419 unique summary");
  assert.equal(items.has(hugeBtnRef), false, "含 InlineTextBox 超过 500 节点的超大容器不应被当成列表单卡");

  const rendered = axTreeToText(prepared, 120_000, new Map(), new Set(), new Map(), items);
  assert.match(rendered.text, /— in item "Card #0 unique summary"/);
  assert.match(rendered.text, new RegExp(`\\[ref=${iconBtnRef}\\] button "\\[图标\\]"`));
  assert.match(rendered.text, /"Read full architecture\.\.\." full="Read full architecture guide and limits" url=https:\/\/site\.example\/arch/);
  assert.match(rendered.text, /button "Copy" disabled — in item "Card #0 unique summary"/);
});
