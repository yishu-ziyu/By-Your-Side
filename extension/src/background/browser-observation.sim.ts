import assert from "node:assert/strict";
import { test } from "node:test";
import { collectDecisionControls } from "./browser-observation.js";

test("同一 backendDOMNodeId 对应不同 role 的合法 AX 节点不触发假截断", () => {
  const result = collectDecisionControls([
    {
      nodeId: "ax-1",
      backendDOMNodeId: 101,
      role: { value: "generic" },
      name: { value: "城市选择" },
      properties: [{ name: "focusable", value: { value: true } }],
    },
    {
      nodeId: "ax-2",
      backendDOMNodeId: 101,
      role: { value: "button" },
      name: { value: "城市选择" },
    },
  ]);

  assert.equal(result.collectionComplete, true);
  assert.equal(result.controls.length, 1);
  assert.equal(result.controls[0]?.role, "button");
});

test("同一 backendDOMNodeId 派生不同 axNodeId 不触发假截断，完全重复键仍判不完整", () => {
  const multi = collectDecisionControls([
    { nodeId: "ax-a", backendDOMNodeId: 202, role: { value: "combobox" }, name: { value: "部门" } },
    { nodeId: "ax-b", backendDOMNodeId: 202, role: { value: "textbox" }, name: { value: "部门" } },
  ]);
  assert.equal(multi.collectionComplete, true);

  const sameIdDiffNode = collectDecisionControls([
    { nodeId: "ax-c", backendDOMNodeId: 303, role: { value: "button" }, name: { value: "确定" } },
    { nodeId: "ax-d", backendDOMNodeId: 303, role: { value: "button" }, name: { value: "确定" } },
  ]);
  assert.equal(sameIdDiffNode.collectionComplete, true);

  const exactDup = collectDecisionControls([
    { nodeId: "ax-dup", backendDOMNodeId: 404, role: { value: "button" }, name: { value: "提交" } },
    { nodeId: "ax-dup", backendDOMNodeId: 404, role: { value: "button" }, name: { value: "提交" } },
  ]);
  assert.equal(exactDup.collectionComplete, false);
});
