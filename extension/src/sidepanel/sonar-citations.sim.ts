import assert from "node:assert/strict";
import test from "node:test";
import { citationValues } from "./sonar-citations.js";

test("dates and ordinals are never split into bare citation numbers", () => {
  const prose = "他自己确认的状态是「寒假攻坚 + 准备开放协作」：12 月 18 日他发长文说 \"spending the winter break on lily\"（video-simplifier-exploration 第 3 稿），12 月 14 日演示了闭环。";
  const values = citationValues(prose);
  assert.equal(values.includes("18"), false, `unexpected bare date day in ${JSON.stringify(values)}`);
  assert.equal(values.includes("12"), false, `unexpected bare date month in ${JSON.stringify(values)}`);
  assert.equal(values.includes("14"), false, `unexpected bare date day in ${JSON.stringify(values)}`);
});

test("numbers attached to non-metric units, timestamps, versions or identifiers are rejected", () => {
  const prose = "Aiden Bai @aidenybai 18h 前发布了 v18，图标 18px，时间 18:30，路径 /post/18，2026-12-18 更新。";
  const values = citationValues(prose);
  assert.equal(values.includes("18"), false, `unexpected unit-stripped number in ${JSON.stringify(values)}`);
});

test("genuine metric and identifier numbers remain extractable", () => {
  const prose = "毛利率为62.4%，研发支出4,120M。活动编号是 6459。";
  const values = citationValues(prose);
  assert.deepEqual(values, ["62.4%", "4,120M", "6459"]);
});
