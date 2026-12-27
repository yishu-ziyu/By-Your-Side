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
