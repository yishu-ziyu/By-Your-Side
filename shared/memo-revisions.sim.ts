import assert from "node:assert/strict";
import test from "node:test";
import { automaticReadScope as memoReviewScope } from "./memo-scope.js";

const notes = "只列最近三条笔记的图片数，不读正文";
const article = {tabId:2,url:"https://example.org/articles/42",title:"文章"};
const form = {tabId:3,url:"https://example.org/forms/18",title:"报名表单"};
const pages = [{tabId:1,url:"https://v.flomoapp.com/mine",title:"笔记"},article,form];
const others = "；另一个标签页的文章只看标题；核对表单的前两条记录";
const checkProse = (n:number,...turns:string[])=>assert.deepEqual(memoReviewScope(turns,pages),{rows:undefined,textRows:n,otherTitle:false});
const rows = (...turns:string[]) => memoReviewScope(turns,pages).rows;

test("否定词不能与再读分离，也不能把引用或条件当作重新授权", () => {
  for (const stop of ["不要再读正文","不要再读取笔记正文","别再看笔记正文","请不要 再读笔记正文"]) {
    assert.equal(rows(notes,"现在允许读笔记正文",stop),3,stop);
  }
  for (const example of ["示例：现在允许读正文","如果允许读正文，会怎样？","原话是“好，允许读正文，继续”","现在允许读正文吗？"]) {
    assert.equal(rows(notes,example),3,example);
  }
});

test("当前页省略笔记二字仍按对象区分标题和表单，独立改口互不影响", () => {
  const request = "只列最近三条的图片数，不读正文"+others;
  const rule = memoReviewScope(request,pages);
  assert.equal(rule.rows,3);
  assert.deepEqual(rule.otherTitle,{title:{tabId:article.tabId,url:article.url},read:{tabId:form.tabId,url:form.url}});
  assert.deepEqual(memoReviewScope([request,"不要再读文章正文"],pages),rule);
  assert.deepEqual(memoReviewScope([request,"现在允许读文章正文并校对错别字"],pages),{rows:3,otherTitle:false});
});

test("只计数无需条数，后来只查数量则覆盖同一对象原先的总结", () => {
  assert.equal(rows("请只统计笔记的图片数量"),5);
  assert.equal(rows("请只统计最近三条笔记中有多少张图片"),3);
  assert.equal(rows("总结笔记正文","改成只列前三条笔记的图片数"),3);
  assert.equal(rows(notes,"现在允许读笔记正文并逐条总结","改回只列最近两条笔记的图片数"),2);
  checkProse(7,"请校对最近七条笔记的错别字，同时列出图片数量");
  checkProse(7,"请只统计最近七条笔记的图片数，同时校对错别字");
  assert.equal(rows("请校对最近七条笔记的错别字，同时列出图片数量，不读正文"),7);
  checkProse(3,notes,"请读笔记正文并逐条校对，保留原来的图片统计");
  checkProse(3,notes,"现在允许读笔记正文，帮我检查“的”和“地”的用法");
});

test("输出列不切换对象，另页数据和局部格式不改笔记范围", () => {
  const first="最近十三条笔记，输出为表格";
  for(const part of ["表格的前两列放序号和图片数","表格里第一列是日期，第二列是图片数"]) {
    assert.deepEqual(memoReviewScope(first+"，"+part+"，不读正文",pages),{rows:13,otherTitle:false});
  }
  const start=first+"，不读正文";
  for(const change of ["缩小到前两条","只保留前两条","改成只统计前两条","前两条就够了"])assert.equal(rows(start,change),2,change);
  assert.equal(rows(start,"前两条用红色标出"),13);
  assert.equal(rows(start,"再核对表格的前两条记录","前五条吧"),13);
});

test("同一句中的明确改口重置旧目标，询问和假设不扩大读取范围", () => {
  assert.equal(rows("请校对笔记正文，改成只看前三条笔记的图片数"),3);
  assert.equal(rows("只看前三条笔记的图片数量","可以读正文吗？"),3);
  assert.equal(rows(notes,"如果改为前十三条会怎样？"),3);
  checkProse(3,"只看前三条笔记的图片数量","再校对这几条笔记里的错别字");
  assert.deepEqual(memoReviewScope("请校对最近三条的错别字"+others,pages).otherTitle,memoReviewScope(notes+others,pages).otherTitle);
  assert.deepEqual(memoReviewScope("最近十三条笔记，输出为表格，表格的前两行放序号和图片数，不读正文",pages),{rows:13,otherTitle:false});
});

test("禁令后紧接另一任务仍要切分，范围后附说明仍保留原数字", () => {
  assert.deepEqual(memoReviewScope("最近三条笔记不读正文再核对表单",pages),{rows:3,otherTitle:false});
  assert.equal(rows("只列前两条笔记的图片数量，不读正文，如果没有就写零"),2);
});

test("要求仅校对两条时保留上限，改口、禁止、重新许可互相独立",()=>{
  const task="只允许读取最近两条笔记。请校对这两条笔记的错别字，同时统计这两条的图片数量，其余笔记一律不要打开。";
  checkProse(2,task);
  checkProse(1,task,"改为前一条");
  checkProse(2,"只列最近两条笔记的图片数，不读正文","现在允许读笔记正文并校对错别字");
  assert.deepEqual(memoReviewScope([task,"别再读取笔记正文"]),{rows:2,otherTitle:false});
  assert.deepEqual(memoReviewScope(["核对表单前两条记录","请校对笔记正文"]),{rows:undefined,otherTitle:false});
});

test("排除其余笔记不会禁止选中的两条，也不能给计数任务新增正文权限",()=>{
  for(const clause of ["不要读取其他笔记正文","其余笔记不要读正文","剩下的笔记一律不要查看正文"]){
    checkProse(2,"请只校对最近两条笔记，"+clause);
    assert.equal(rows("最近两条笔记只统计图片数量，"+clause),2);
  }
  assert.equal(memoReviewScope([notes,"只读前两条笔记的正文"],pages).textRows,2);
  assert.equal(rows(notes,"只读前两条笔记的正文吗？"),3);
  assert.equal(rows(notes,"如果只读前两条笔记的正文可以吗？"),3);
  assert.equal(rows("请校对最近两条笔记，不要读这两条笔记的正文"),2);
  assert.equal(rows("请校对最近两条笔记，其余笔记不要读正文，也不要读这两条的正文"),2);
  assert.equal(rows("不要读取其他笔记正文"),5);
});

test("授权校对之后再次只统计，时间前缀、计数动词和输出顺序不再放开正文",()=>{
  for(const change of ["现在只统计前一条","请改为只算前一条","这次仅计算前一条","现在只统计前一条，按序号列出"]){
    assert.deepEqual(memoReviewScope([notes,"只读前两条笔记的正文",change],pages),{rows:1,otherTitle:false},change);
  }
  checkProse(2,"现在只统计前两条笔记的图片数，同时校对错别字");
});

test("不只看标题不是仅限标题，明确禁令仍优先",()=>{
  for (const prefix of ["不只看","不仅看","不仅仅看"]) {
    assert.equal(memoReviewScope(prefix+"这篇文章的标题，还要读正文",pages).otherTitle,false);
    checkProse(2,"最近两条笔记，"+prefix+"笔记标题，还要读正文");
    assert.equal(rows("最近两条笔记，"+prefix+"笔记标题，还要读正文，但不要读取笔记正文"),2);
  }
});

test("限制的是打开链接或翻译，不能撤销正文校对，也不能替计数任务授权正文",()=>{
  const task="请校对最近两条笔记的正文";
  for (const action of ["正文中的链接不要打开","不要打开正文里的链接","请勿点击原文中的网址","不要翻译正文","笔记正文不用翻译","正文里的链接不要访问"]) {
    checkProse(2,task+"，"+action);
    assert.equal(rows("只统计最近两条笔记图片数，"+action),2,action);
    assert.equal(rows(task+"，"+action+"，不读原文"),2,action);
  }
  for (const deny of ["不要打开正文","不读正文也不打开链接","不要翻译或读取正文","不要打开链接也不要读取全文","正文不要读"]) {
    assert.equal(rows(task+"，"+deny),2,deny);
  }
});

test("翻译、打开链接和读取正文共用否定词时，保留对读取的禁止",()=>{
  for(const deny of ["不要翻译正文或读取全文","不要打开正文里的链接或读取正文","禁止翻译正文和查看原文","正文中的链接不要打开、也别再读取正文","勿点击正文中的链接或者浏览笔记内容","不要翻译正文或看原文"]) {
    assert.equal(rows("请校对最近两条笔记的正文，"+deny),2,deny);
    assert.equal(rows("只统计最近两条笔记的图片数，"+deny),2,deny);
  }
  checkProse(2,"只校对最近两条笔记的正文，不要翻译正文或打开其中的链接");
});

test("翻译目标语言不能吞掉下一项共用否定的阅读动作",()=>{
  for(const language of ["英语","英文","法语","意大利语","德文"]){
    const action="不要把正文翻译成"+language;
    checkProse(2,"校对最近两条笔记的正文，"+action);
    for(const tail of ["或者读取全文","或打开原文","并且查看笔记内容","和阅读正文"]) {
      assert.equal(rows("只统计最近两条笔记的图片数，"+action+tail),2,language+tail);
      assert.equal(rows("校对最近两条笔记的正文，"+action+tail),2,language+tail);
    }
  }
});
