import assert from "node:assert/strict";
import test from "node:test";
import { AnswerSources } from "./answer-sources.js";

test("示意来源起始标签收齐后即可核对，任意两段切分与逐字追加都和整段一致", () => {
  const doc = { id: "s1234abcd", text: "悬停或聚焦时显示简短提示。", from: "https://example.org/tip" };
  const start = '<sketch id="tip" name="提示" />\n<cite node="tip" source="s1234abcd" anchor="悬停或聚焦时显示简短提示">';
  const whole = start + "</cite>";

  for (let i = 0; i < start.length; i++) {
    const store = new AnswerSources();
    store.restore([doc]);
    assert.deepEqual(store.cited(start.slice(0, i)), []);
    assert.deepEqual(store.cited(start), [doc], `断在 ${i}`);
    assert.deepEqual(store.cited(whole), [doc]);
  }
  const store = new AnswerSources();
  store.restore([doc]);
  for (let i = 1; i <= whole.length; i++) assert.deepEqual(store.cited(whole.slice(0, i)), i < start.length ? [] : [doc]);
});
