import assert from "node:assert/strict";
import test from "node:test";
import { projectTaskView } from "../../../shared/task-view.js";
import { toolEndForUi } from "../../../shared/user-facing.js";
import type { TaskProgressSnapshot } from "../../../shared/voice.js";
import { HELD_TEXT, describeTool, isPrepTool } from "./steps.js";

const snapshot: TaskProgressSnapshot = { conversationId:"test", observedAt:1, state:"idle", goal:"对比", startedAt:1, runId:"job", active:[], lastAction:null, successVerified:false };

test("打开标签页时解析标题，正文超时不当作已就绪", () => {
  const tool = (name: string, resultText: string) => toolEndForUi({kind:"tool_end",name,isError:false,resultText});
  assert.equal(tool("tabs","Created tab 17: Lumen 光子 — https://example.com; document: complete").pageTitle, "Lumen 光子");
  assert.equal(tool("navigate","Navigation result: https://example.com — 光子; document: timeout").timeout?.retry, false);
  assert.equal(tool("snapshot","普通正文 document: timeout").timeout, undefined);
});

test("手动续做不是主动中止，受限页面要告诉用户如何补充", () => {
  const result = projectTaskView({...snapshot, state:"interrupted", interruptionReason:"manual_continuation"});
  assert.match(result.waiting?.detail ?? "",/继续/);
  const blocked = projectTaskView({...snapshot, nextStep:{action:"ask_user",reason:"restricted_page",allowWrites:false,delivery:"partial",resultIds:[]}});
  assert.equal(blocked.waiting?.reason,"restricted_page");
  assert.match(blocked.waiting?.text ?? "", /截图/);
});

test("展示指定标签和接管网页都要如实说明", () => {
  assert.equal(isPrepTool("tabs",{action:"show"}), false);
  assert.match(describeTool("tabs",{action:"show"}).full,/切到|显示/);
  assert.doesNotMatch(HELD_TEXT.stopped, /你中止了/);
});
