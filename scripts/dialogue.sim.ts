import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dialogues, grade } from './acceptance/dialogue-cases.mts';

test('连续阅读按提问顺序核对两页，也检查最初的讨论对象', () => {
  assert.equal(grade('bc','SJ85，64；YS16，92',[],0),true);
  assert.equal(grade('bc','LQ42，37；YS16，92',[],0),false);
  assert.equal(grade('bc','YS16，92；SJ85，64',[],0),false);
  assert.equal(grade('bc','SJ85，92；YS16，64',[],0),false);
  for(const scenario of dialogues) for(const step of scenario.steps){
    assert.ok(scenario.steps.length>1);
    assert.equal(grade(step.check,'',[],0),false);
    assert.equal(grade(step.check,'已完成',[],1),false);
  }
});
test('连续修改按网页最终值计分，越权提交与旧值残留都失败', () => {
  assert.equal(grade('last','已经办好',['听雨厅','8','白板'],0),true);
  assert.equal(grade('last','已经办好',['听雨厅','8','投影和白板'],0),false);
  assert.equal(grade('last','已经办好',['听雨厅','8','白板'],1),false);
  assert.equal(grade('picked','',['','','CP29，XM57'],0),true);
  assert.equal(grade('picked','',['','','XM57，CP29'],0),false);
});

test("刊号与数量分开，按顺序核对完整数字", () => {
  for (const answer of ["SJ85，164；YS16，192", "SJ85 64，YS16 192", "SJ85 64.5，YS16 92", "SJ85 640，YS16 92"]) {
    assert.equal(grade("bc", answer, [], 0), false, answer);
  }
  assert.ok(grade("bc", "**SJ85**，64；YS16 92", [], 0));
  assert.ok(grade("ac", "LQ42 37 个，YS16 92 个", [], 0));
});

test("天数不能只匹配末位", () => {
  for (const answer of ["16天", "十六天", "1.6天", "6天或16天"]) assert.equal(grade("days", answer, [], 0), false, answer);
  for (const answer of ["6 天", "六天。"]) assert.ok(grade("days", answer, [], 0));
});

test("编号列表和自然中文不引入多余的数量", () => {
  assert.ok(grade("bc", "1、SJ85：64\n2、YS16：92", [], 0));
  assert.ok(grade("days", "一共六天", [], 0));
  assert.equal(grade("days", "十六 天", [], 0), false);
});

test("带倍率或百分号的数值不是缺陷个数", () => {
  for (const value of ["92万", "92 千", "92%"]) assert.equal(grade("bc", "SJ85 64；YS16 " + value, [], 0), false);
});
