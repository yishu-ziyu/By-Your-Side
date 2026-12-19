import assert from "node:assert/strict";
import { test } from "node:test";
import { browserObservations } from "../browser-observation.js";

const cdpMethods: string[] = [];
let sendCommandImpl: (method: string, params?: Record<string, unknown>) => unknown = method => {
  throw new Error(`续读不应触发 ${method}`);
};

(globalThis as unknown as { chrome: unknown }).chrome = {
  runtime: {
    id: "ext-test-id",
    getURL: (p: string) => `chrome-extension://ext-test-id/${p}`,
  },
  debugger: {
    attach: async () => {},
    detach: async () => {},
    sendCommand: async (_target: unknown, method: string, params?: Record<string, unknown>) => {
      cdpMethods.push(method);
      return sendCommandImpl(method, params);
    },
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

test("decision snapshot 带 cursor 续读时直接切片返回而不重跑整页 snapshotTab", async () => {
  const controls = Array.from({ length: 120 }, (_, i) => ({
    ref: `@${i + 1}`,
    role: "button",
    name: `按钮 ${i + 1}`,
    disabled: false,
  }));
  const issued = browserObservations.issue(
    "lead",
    {
      tabId: 1,
      documentId: "doc-1",
      url: "https://list.example/items",
      text: "原始快照",
      controls: controls.slice(0, 100),
      truncated: false,
      textTruncated: false,
      controlsTruncated: false,
      collectedCount: 120,
      collectionComplete: true,
      generation: "gen-1",
      viewComplete: false,
      visibleCount: 100,
      hasMore: true,
      nextCursor: "gen-1:controls:100",
      dialogs: [],
      source: "accessibility",
    },
    { collectedControls: controls, collectedTabs: [], generation: "gen-1" },
  );

  cdpMethods.length = 0;
  const res = await snapshot({ tabId: 1, decision: true, cursor: issued.nextCursor }, "lead");
  assert.equal(cdpMethods.length, 0, "续读不应调用任何 CDP 采集命令");
  assert.equal(res.observation?.controls.length, 20);
  assert.equal(res.observation?.controls[0]?.ref, "@101");
  assert.equal(res.observation?.viewComplete, true);
  assert.equal(res.text, "原始快照");
});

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

  await snapshot({ tabId: 1 }, "lead");
  assert.equal(locatedRef(1, "密钥子按钮"), undefined, "未登记进 recordAxSnapshot 的受丢弃子树节点不应被索引");
  assert.equal(locatedRef(1, "提交"), 11, "受丢弃子树中的同名节点不应污染可见按钮定位名");
});
