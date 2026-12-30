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

test("否定需要是动作词，校对、识别和分别里的字不能充当禁止指令",()=>{
  for(const request of [
    "请分别读取最近七条笔记的正文并校对错别字，统计图片数量",
    "最近七条笔记，校对错别字并将正文缩短，另附配图数",
    "识别最近七条笔记的正文，再统计图片数",
    "给最近七条笔记写一份不超过三行的正文摘要，统计图片数量",
  ]) assert.equal(memoReviewRows(request),undefined,request);
  for(const deny of ["别再看笔记正文","最好别读取原文","请勿查看笔记内容","不要再读正文","无须阅读正文","别在这轮自动核对中读取正文"]) {
    assert.equal(memoReviewScope(["最近七条笔记",deny]).rows,7,deny);
  }
});

test("恢复普通标题、计数和正文时按最新目标执行",()=>{
  assert.equal(memoReviewScope(["只看标题","现在允许读正文"]).otherTitle,false);
  assert.equal(memoReviewScope(["只看标题","现在允许读取文章正文"]).otherTitle,false);
  assert.equal(memoReviewScope("仅阅读标题").otherTitle,true);
  assert.equal(memoReviewScope("另一标签页的标题就够了").otherTitle,true);
  assert.equal(memoReviewScope(["校对最近十三条笔记的错别字，同时统计图片数","只统计前两条"]).rows,2);
  assert.equal(memoReviewRows("只看前七条笔记的图片数量，结果用表格前两列展示"),7);
  assert.equal(memoReviewRows("校对最近七条笔记的错别字，同时只统计前两条的图片数"),undefined);
});

test("并行的局部统计不改变校对范围，改口则替换范围",async()=>{
  const {automaticReadScope}=await import("./memo-scope.js");
  const work="校对最近七条笔记的错别字";
  for (const extra of ["同时只统计前两条的图片数","其中只统计前两条的链接数","顺便只列前两条的配图数"]) {
    assert.equal(automaticReadScope([work,extra]).textRows,7,extra);
    assert.equal(automaticReadScope(work+"，"+extra).textRows,7,extra);
  }
  assert.equal(automaticReadScope([work,"改为只统计前两条"]).rows,2);
  assert.equal(automaticReadScope([work,"只统计前两条"]).rows,2);
  assert.equal(automaticReadScope([work,"改为校对前两条笔记"]).textRows,2);
});

test("输出表格中的列和示例记录不改变来源，限制编辑不等于禁止校对",async()=>{
  const {automaticReadScope}=await import("./memo-scope.js");
  for (const output of ["输出表格的前两条放日期","结果整理成表格，表格前两列放序号和时间","生成表格的前两列是日期和序号"]) {
    const q="最近十三条笔记，"+output+"，不读正文";
    assert.deepEqual(automaticReadScope(q),{rows:13,otherTitle:false},q);
  }
  assert.equal(automaticReadScope("最近十三条笔记，核对另一个标签页表格的前两条记录，不读正文").otherTitle,true);
  for(const operation of ["不要修改原文","无需更改笔记正文","别改正文","不改动正文"]) {
    assert.equal(automaticReadScope("校对最近七条笔记的错字，"+operation+"，同时统计图片数量").textRows,7,operation);
  }
  assert.equal(automaticReadScope("校对最近七条笔记，别改正文，也不要再读取正文").rows,7);
});

test("也不、也不能等连词和否定词合在一起，仍须保持不明确页面的限制",async()=>{
  const pages=[{tabId:56,url:"https://example.org/articles/18",title:"专栏文章"},{tabId:57,url:"https://example.org/forms/event",title:"报名表单"}];
  const task=original+"；"+article+"；再核对表单前两条记录";
  for (const deny of ["它也不能读正文","它也不读正文","它也不必读取正文","其中一个也不得查看正文"]) {
    assert.equal(memoReviewScope(task+"。"+deny,pages).otherTitle,true,deny);
    assert.equal(memoReviewScope("最近三条笔记，"+deny).rows,3,deny);
  }
});

test("只说本页不读正文时不依赖网站名称，假设中的另一页不能获得读取许可",async()=>{
  const {automaticReadScope}=await import("./memo-scope.js");
  const a={tabId:2,title:"合成文章",url:"https://example.org/articles/x"};
  const b={tabId:3,title:"登记表单",url:"https://example.org/forms/schedule"};
  const m={tabId:4,title:"浮墨",url:"https://v.flomoapp.com/mine"};
  for (const task of ["这页不要再读正文","标题就好，不要看正文","不要读取正文"]) {
    assert.equal(automaticReadScope(task,[a,b],a).otherTitle,true,task);
    const notes=automaticReadScope(task,[m],m);
    assert.equal(task.includes("标题") ? notes.memoTitle : notes.rows, task.includes("标题") ? true : 5, task);
  }
  assert.equal(automaticReadScope("只看本页标题；例如核对另一张表单的前两条记录",[a,b],a).otherTitle,true);
  assert.deepEqual(automaticReadScope("只看本页标题；再核对表单的前两条记录",[a,b],a).otherTitle,
    {title:{tabId:a.tabId,url:a.url},read:{tabId:b.tabId,url:b.url}});
});

test("标题范围能识别带指示词的页面名，且不截断同时要求的正文", async()=>{
  const {automaticReadScope}=await import("./memo-scope.js");
  const {windowForPage}=await import("./automatic-read.js");
  const a={title:"文章",tabId:9,url:"https://example.org/articles/night"};
  const f={title:"报名表单",tabId:8,url:"https://example.org/forms/1"};
  for(const q of ["只看这篇文章的标题","请仅查看当前页面的标题","只读取当前网页的标题","我只要这个页面的标题","只读该文章标题","只看另一标签页的文章标题"]) {
    const policy=automaticReadScope(q+"；核对另一页表单的前两条记录",[f,a],a);
    assert.equal(windowForPage(policy,a.tabId,a.url),"title",q);
    assert.equal(windowForPage(policy,f.tabId,f.url),undefined,q);
  }
  for(const task of ["只看这篇文章的标题和正文","只读这篇文章的标题、正文","只看文章标题与正文"]) {
    assert.equal(automaticReadScope(task,[a],a).otherTitle,false,task);
  }
});

test("重复指向输出表格的行不另起输入任务，明确核对另一页的表格仍可独立操作",()=>{
  for(const text of ["表格的前两条标红","这张表格的前两条加粗","表格中前两条用蓝色","表格里的前两条记录单列"]) {
    assert.deepEqual(memoReviewScope("最近十三条笔记，整理成表格，"+text+"，不读正文"),{rows:13,otherTitle:false},text);
  }
  assert.deepEqual(memoReviewScope(["最近十三条笔记，整理成表格","表格中前两条标红，不读正文"]),{rows:13,otherTitle:false});
  assert.deepEqual(memoReviewScope("总结最近十三条笔记，整理成表格，再核对另一标签页表格的前两条记录，不读正文"),{rows:undefined,otherTitle:true});
});

test("标题、结构和正文权限按同一目标的直接改口切换，示例不扩大范围",async()=>{
  const {automaticReadScope}=await import("./memo-scope.js");
  const title="只看笔记标题";
  for (const count of ["改为只统计最近两条笔记的图片数","现在只统计前两条的链接数量","改成只看前两条笔记的图片数量"]) {
    assert.deepEqual(automaticReadScope([title,count]),{rows:2,otherTitle:false},count);
  }
  assert.equal(automaticReadScope([title,"再看表单前两条记录"]).memoTitle,true);
  assert.equal(automaticReadScope([title,"例如只统计前两条的图片数"]).memoTitle,true);
  for(const allow of ["现在允许读全文了","现在允许读取笔记全文","可以看笔记内容","现在可以读笔记文字"]) {
    assert.equal(automaticReadScope([original,allow]).textRows,13,allow);
  }
  for(const other of ["现在允许读全文吗？","如果允许读全文了","不要再读全文了","允许查看表单全文"]) {
    assert.equal(automaticReadScope([original,other]).rows,13,other);
  }
});

test("不仅读和不要跳过不等于禁止读取，指向同一任务的明确禁令仍然有效",async()=>{
  const {automaticReadScope}=await import("./memo-scope.js");
  for (const task of ["不仅读最近七条笔记的正文，还要统计图片数","读取最近七条笔记，不要跳过正文","最近七条笔记的正文不能忽略","最近七条笔记不只要看正文，还要校对"]) {
    assert.equal(automaticReadScope(task).textRows,7,task);
    assert.equal(automaticReadScope(task+"，不要读取正文").rows,7,task);
  }
  assert.equal(automaticReadScope("最近七条笔记，跳过正文").rows,7);
});

test("引号修饰字段名称时保留字段，引用整条指令不改变当前许可",async()=>{
  const {automaticReadScope}=await import("./memo-scope.js");
  for (const field of ["“正文”","「笔记正文」","『笔记内容』","\"原文\"","‘全文’","'正文'"]) {
    assert.equal(automaticReadScope("只列最近两条笔记的图片数，不要读"+field).rows,2,field);
    assert.equal(automaticReadScope(["校对最近两条笔记","不要再读取"+field]).rows,2,field);
  }
  assert.equal(automaticReadScope("只看“标题”").otherTitle,true);
  assert.equal(automaticReadScope("只看这篇文章的「标题」").otherTitle,true);
  for(const quote of ["原话是“现在允许读正文”","“现在允许阅读正文”","网页写着「允许读全文」"]) {
    assert.equal(automaticReadScope(["只看前两条笔记的图片数",quote]).rows,2,quote);
    assert.equal(automaticReadScope([original,quote]).rows,13,quote);
  }
  assert.equal(automaticReadScope([original,"现在允许读笔记正文，帮我检查“的”和“地”的用法"]).textRows,13);
});

test("重述同一份笔记不会结束输出表格，重复提及表格也不接管笔记限制",()=>{
  for(const clause of ["笔记日期放第一列","把笔记时间写在表头","笔记的图片数放第二列，笔记日期放第一列"]) {
    assert.deepEqual(memoReviewScope("最近十三条笔记，整理成表格，"+clause+"，表格的前两条标红，不读正文"),{rows:13,otherTitle:false});
  }
  assert.deepEqual(memoReviewScope("总结最近十三条笔记，整理成表格，笔记日期放第一列，另查已有表格的前两条记录，不读正文"),{rows:undefined,otherTitle:true});
});

test("校对时禁止打开链接、下载附件或翻译不禁止读正文，正文禁读仍优先",async()=>{
  const {automaticReadScope}=await import("./memo-scope.js");
  const work="请校对最近两条笔记的正文";
  for (const other of [
    "正文中的链接不要打开","不要打开正文中的链接","不要点击正文里的任何链接","原文链接请勿访问",
    "正文里的图片不用下载","不要下载正文中的附件","正文不要翻译","不要翻译正文","请不要把正文翻译成英语",
    "只校对不要重写原文","不要直接修改笔记正文","不翻译正文也不打开链接","正文里不要打开外部网址",
  ]) {
    assert.equal(automaticReadScope(work+"，"+other).textRows,2,other);
    assert.equal(automaticReadScope([work,other]).textRows,2,other);
    assert.equal(automaticReadScope([original,other]).rows,13,other);
    assert.equal(automaticReadScope(work+"，"+other+"，也不能读正文").rows,2,other);
  }
  for (const ban of ["不要打开笔记正文","原文不要看","正文不要再读取","不要读取正文和链接","这两条的正文不要查看",
    "不要自动加载这两条笔记的正文","不要把笔记正文发送给模型","请跳过正文","笔记正文无需阅读",
    "不要点击链接也不要读取正文","不翻译也不看正文","不允许在核对时读取正文","不要把正文带入核对"]) {
    assert.equal(automaticReadScope(work+"，"+ban).rows,2,ban);
  }
});

test("非读取动作中的指示词和局部数量不会改变校对范围，合并禁止阅读时仍须禁读",async()=>{
  const {automaticReadScope}=await import("./memo-scope.js");
  const work="请校对最近两条笔记的正文";
  for(const text of ["不要修改这两条笔记的正文","不要修改任何原文","不要改动这两条笔记正文","请不要翻译这些笔记的原文","不要修改前一条笔记的正文","这两条笔记的正文不要重写","不要更改任何一条笔记的原文","不要修改原文内容","请不要编辑我提供的笔记正文"]) {
    assert.equal(automaticReadScope(work+"，"+text).textRows,2,text);
    assert.equal(automaticReadScope(["只统计最近两条笔记的图片数",text]).rows,2,text);
  }
  for(const text of ["不要修改这两条笔记的正文或查看全文","不要修改或读取这两条笔记的正文","不要重写这些笔记的原文，也不允许看正文","不要修改任何原文和打开正文"]) {
    assert.equal(automaticReadScope(work+"，"+text).rows,2,text);
  }
});
