import assert from "node:assert/strict";
import { test } from "node:test";
import { loadBundled } from "../../scripts/checks/bundled.js";
import type { AgentLoop, ModelPort } from "./agent-loop.js";

test("备用模型缺失或切换失败时只交付一次原错误，不在原模型上继续", async () => {
  const { withModelFailover } = await loadBundled<typeof import("./agent-loop.js")>("agent/src/agent-loop.ts");
  for (const available of [true, false]) {
    const failure = { role: "assistant", stopReason: "error", errorMessage: "failed to fetch", content: [] };
    let listener!: (event: unknown) => void;
    let continued = 0;
    const inner = {
      model: { provider: "first", id: "one", contextWindow: 1000 },
      agent: { state: { messages: [failure] }, continue: async () => continued++ },
      subscribe: (fn: typeof listener) => { listener = fn; return () => {}; },
      prompt: async () => listener({ type: "agent_end", messages: [failure] }),
      setModel: async () => { throw new Error("unavailable"); },
    };
    const backup = { provider: "second", id: "two" };
    const models = { getModel: () => backup, getAvailable: async () => available ? [backup] : [] };
    const loop = withModelFailover(inner as unknown as AgentLoop, models as unknown as ModelPort, "second/two", () => {});
    const events: string[] = [];
    loop.subscribe(event => { events.push(event.type); });
    await loop.prompt("ask");
    assert.equal(continued, 0);
    assert.equal(inner.agent.state.messages[0], failure);
    assert.equal(events.filter(type => type === "agent_end").length, 1);
  }
});
