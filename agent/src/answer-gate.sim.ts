import assert from "node:assert/strict";
import test from "node:test";
import type { AgentUiEvent } from "../../shared/protocol.js";
import { AnswerGate } from "./answer-gate.js";

const note = (message: string): AgentUiEvent => ({ kind: "notice", message });

function setup() {
  const shown: string[] = [];
  const gate = new AnswerGate(event => { if (event.kind === "notice") shown.push(event.message); });

  return { gate, shown };
}

test("核对期间留住的回答，放行时按顺序各显示一次", () => {
  const { gate, shown } = setup();
  gate.runStarted();
  gate.held!.push(note("一"), note("二"));
  let finished = 0;
  const check = gate.startCheck(() => { finished += 1; });
  assert.deepEqual(shown, []);
  gate.release();
  assert.equal(check.held, null, "放行后不再留新的回答");
  gate.settle();
  gate.settle();
  assert.deepEqual(shown, ["一", "二"]);
  assert.equal(finished, 1);
});

test("重答没接上时，把原来的回答还给用户并收尾；已经换了下一轮就不插手", () => {
  const { gate, shown } = setup();
  let finished = 0;
  const failed = gate.continueRun(() => { finished += 1; }, () => { shown.push("原回答"); });
  gate.continueFailed(failed);
  gate.continueFailed(failed);
  assert.deepEqual(shown, ["原回答"]);
  assert.equal(finished, 1);

  const stale = gate.continueRun(() => { finished += 1; }, () => { shown.push("不该出现"); });
  gate.runStarted();
  gate.continueFailed(stale);
  assert.deepEqual(shown, ["原回答"]);
  assert.equal(finished, 1);
});

test("重答那一轮没给出新回答，才拿出原来的；给了就不重复显示", () => {
  for (const answered of [true, false]) {
    const { gate, shown } = setup();
    gate.continueRun(() => {}, () => { shown.push("原回答"); });
    gate.runStarted();
    gate.runEnded(answered);
    gate.runEnded(answered);
    assert.deepEqual(shown, answered ? [] : ["原回答"]);
  }
});

test("上一轮还在核对就开始新一轮，先把上一轮收好", () => {
  const { gate, shown } = setup();
  gate.runStarted();
  gate.held!.push(note("上一轮"));
  let finished = 0;
  const check = gate.startCheck(() => { finished += 1; });
  gate.runStarted();
  assert.deepEqual(shown, ["上一轮"]);
  assert.equal(finished, 1);
  assert.equal(gate.isCurrent(check), false);
});
