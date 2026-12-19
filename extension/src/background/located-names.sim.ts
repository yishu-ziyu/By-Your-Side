import assert from "node:assert/strict";
import { test } from "node:test";

(globalThis as unknown as { chrome: unknown }).chrome = {
  tabs: {
    onUpdated: { addListener: () => {} },
    onRemoved: { addListener: () => {} },
  },
};

const mod = await import("./located-names.js");

test("recordLocatedNodes 直接索引超过 40 字的结构化控件名而不截断", () => {
  const longName = "下载 2026 年第四季度华东大区销售业绩与退货明细汇总报表（含各省门店同比环比及财务核对终版）";
  assert.ok(longName.length > 40);
  mod.recordLocatedNodes(11, [
    { nodeId: "n1", backendDOMNodeId: 777, role: { value: "button" }, name: { value: longName } },
    { nodeId: "n2", backendDOMNodeId: 888, role: { value: "button" }, name: { value: "保存" } },
    { nodeId: "n3", backendDOMNodeId: 889, role: { value: "button" }, name: { value: "保存" } },
    { nodeId: "n4", backendDOMNodeId: 900, ignored: true, role: { value: "button" }, name: { value: "隐藏按钮" } },
  ]);

  assert.equal(mod.locatedRef(11, longName), 777);
  assert.equal(mod.locatedRef(11, "保存"), undefined);
  assert.equal(mod.locatedRef(11, "隐藏按钮"), undefined);
});

test("recordLocatedNames 继续兼容短 DOM 回退文本", () => {
  mod.recordLocatedNames(12, '[ref=42] button "提交订单"');
  assert.equal(mod.locatedRef(12, "提交订单"), 42);
});
