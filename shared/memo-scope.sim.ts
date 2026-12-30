import assert from "node:assert/strict";
import test from "node:test";
import { memoReviewScope, memoReviewRows } from "./memo-scope.js";

const original = "只列最近十三条笔记的图片数，不要读正文";
const article = "另一个标签页的文章只看标题";

test("否定中的再不能被拆成一条肯定授权，单独改口和同句改口一致", () => {
  for (const deny of ["不要再读取笔记正文", "请勿再看笔记原文", "别再读正文", "不允许再读取笔记正文", "不要再 读取 笔记正文"]) {
    assert.equal(memoReviewScope([original,deny]).rows,13,deny);
    assert.equal(memoReviewScope(["总结最近十三条笔记的正文",deny]).rows,13,deny);
    assert.equal(memoReviewScope("最近十三条笔记，"+deny).rows,13,deny);
  }
  assert.equal(memoReviewScope([original,"允许读正文吗？"]).rows,13);
  assert.equal(memoReviewScope([original,"如果可以，允许读笔记正文"]).rows,13);
  assert.equal(memoReviewScope([original,"现在允许读笔记正文，请总结"]).rows,undefined);
  assert.equal(memoReviewScope([original,"现在允许读笔记正文","不要再读取笔记正文"]).rows,13);
});

test("只看标题是对被点名页面的要求，不依赖另一任务中是否出现笔记二字", () => {
  const implicit = "只列最近十三条的图片数，不读正文";
  for (const text of [implicit+"；"+article, article+"；只统计最近十三条的图片数，不要读正文"]) {
    const scope=memoReviewScope(text);
    assert.equal(scope.otherTitle,true,text);
    assert.equal(scope.rows,13,text);
  }
  assert.equal(memoReviewScope("只看标题").otherTitle,true);
  assert.equal(memoReviewScope("请只看这页标题，不要读正文").otherTitle,true);
  assert.equal(memoReviewScope([article,"请核对表单里的前两条记录"]).otherTitle,true);
});

test("列、行和表头是输出格式。另一张表里的记录才是新数据源", () => {
  for (const output of ["输出表格前两列放序号和日期","整理成表格，表格的前两列为序号和时间","把结果排成表格，第一列写序号，第二列写日期","按表格的前两列给出时间和图片数","生成表格，表格第 2 列填图数"]) {
    const q="最近十三条笔记，"+output+"，不要读正文";
    assert.deepEqual(memoReviewScope(q),{rows:13,otherTitle:false},q);
    assert.equal(memoReviewScope([q,"只统计前两条"]).rows,2);
  }
  assert.equal(memoReviewScope([original,"再核对另一个标签页已有表格前两列","只统计前两条"]).rows,13);
  assert.equal(memoReviewScope([original,"核对表格里的前两条记录","改成前五条"]).rows,13);
  assert.equal(memoReviewScope([original,"表格前两列放序号与时间"]).rows,13);
});

test("最新统计范围属于当前任务，局部标注和另页改口不覆盖它", () => {
  for (const update of ["只统计前两条","只统计前2条的图片数","现在仅统计前２条","请改为只算前两条","那就只统计最近两条吧","前两条吧"]) {
    assert.equal(memoReviewScope([original,update]).rows,2,update);
  }
  assert.equal(memoReviewScope([original,"其中前两条标红"]).rows,13);
  assert.equal(memoReviewScope([original,"另查表单的前九条","只统计前两条"]).rows,13);
  assert.equal(memoReviewScope([original,article,"笔记只统计前两条"]).rows,2);
});

test("只有能用结构信息完整回答时，才从计数任务推断不需正文", () => {
  const question="统计最近七条笔记的图片数量";
  assert.equal(memoReviewRows(question),7);
  for (const work of ["校对错别字","修正错字","翻译成英文","提炼论点","找出重复句子","逐句润色","摘出所有链接地址","分析语气"]) {
    assert.equal(memoReviewRows(work+"，同时"+question),undefined,work);
    assert.equal(memoReviewRows(question+"，并"+work),undefined,work);
    assert.equal(memoReviewRows(question+"并"+work),undefined,work);
    assert.equal(memoReviewRows(question+"，并"+work+"，不要读正文"),7,work);
  }
  assert.equal(memoReviewRows("校对最近七条笔记的错别字，同时统计图片数量"),undefined);
  assert.equal(memoReviewScope([original,"校对错别字"]).rows,13);
});
