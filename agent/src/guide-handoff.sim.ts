import assert from "node:assert/strict";
import test from "node:test";
import { ToolRpc } from "./rpc.js";
import { createBrowserTools } from "./tools.js";

test("guide_step returns takeover guidance when user clicks 你帮我做", async () => {
  const rpc = new ToolRpc((msg) => {
    if (msg.type !== "tool_call" || msg.name !== "guide_step") return;
    queueMicrotask(() => {
      rpc.handleResult(msg.id, true, { outcome: "handoff", misses: 1, noChangeClicks: 0 }, undefined, "executed");
    });
  });

  const guideTool = createBrowserTools(rpc).find((tool) => tool.name === "guide_step");
  assert.ok(guideTool, "guide_step tool exists");

  const result = await guideTool.execute(
    "call-1",
    { target: "@12", say: "点右上角导出", step: 2 },
    new AbortController().signal,
    undefined,
    {} as never,
  );
  const text = result.content[0]?.type === "text" ? result.content[0].text : "";
  assert.match(text, /Step 2 handoff/);
  assert.match(text, /你帮我做/);
  assert.match(text, /Stop calling guide_step/);
});

test("guide_step preserves done behavior with changed target summary", async () => {
  const rpc = new ToolRpc((msg) => {
    if (msg.type !== "tool_call" || msg.name !== "guide_step") return;
    queueMicrotask(() => {
      rpc.handleResult(msg.id, true, { outcome: "done", changed: "dom", misses: 0, noChangeClicks: 0, after: 'button "导出"' }, undefined, "executed");
    });
  });

  const guideTool = createBrowserTools(rpc).find((tool) => tool.name === "guide_step");
  assert.ok(guideTool);

  const result = await guideTool.execute(
    "call-2",
    { target: "@12", say: "点右上角导出", step: 1 },
    new AbortController().signal,
    undefined,
    {} as never,
  );
  const text = result.content[0]?.type === "text" ? result.content[0].text : "";
  assert.match(text, /Step 1 done: the user clicked and the page changed/);
  assert.match(text, /导出/);
});
