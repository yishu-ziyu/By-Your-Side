import { strict as assert } from "node:assert";
import test from "node:test";
import { memoRange, memoReviewRows, memoReviewScope } from "../../../../shared/memo-scope.js";
import { collectionPreview } from "../../../../shared/site-collections.js";
import { memoCheckView, restrictMemoCheck } from "./memo-check.js";
import { probeMemos } from "./site-fetchers/flomo-view.js";

const url = "https://v.flomoapp.com/mine";

test("核对范围与数字格式、首读上限分开", () => {
  for (const [text, expected] of [
    ["只按图片数查前7条。请勿查看笔记内容。", 7],
    ["不要读取正文，只列最近三条的链接数。", 3],
    ["前13条里有图的有哪些？不要读正文。", 13],
    ["最近十二条的加粗数量",12],
    ["只要前两条的链接数",2],
    ["只看前２０条，别读正文",20],
    ["前五十条里有图的有哪些？不读取正文",20],
    ["不要打开笔记内容",5],
    ["第5条的链接是什么",undefined],
    ["读前七条的正文，整理成表格",undefined],
  ] as const) assert.equal(memoReviewRows(text),expected,text);
  assert.equal(memoRange("前0条"),undefined);
});

test("同一轮笔记和表单分别核对，切到表单时不沿用笔记索引", async () => {
  const rows=memoReviewRows("前8条不要读正文，再把我刚才改的表单核对一遍。");
  const calls: unknown[]=[];
  const read: Parameters<typeof memoCheckView>[3]=async (params,session)=>{
    calls.push([params,session]);
    return {tabId:35,url,sitePreview:"metadata only",totalChars:0,text:""};
  };
  assert.equal((await memoCheckView({id:35,url},rows,"scope",read))?.text,"metadata only");
  assert.equal(await memoCheckView({id:45,url:"https://example.org/form"},rows,"scope",read),null);
  assert.deepEqual(calls,[[{tabId:35,siteView:"index",pick:{memoRows:8}},"scope"]]);
  assert.equal(restrictMemoCheck(url,rows),true);
  assert.equal(restrictMemoCheck("https://example.org/form",rows),false);
  assert.equal(restrictMemoCheck(url,undefined),false);
  assert.throws(()=>restrictMemoCheck(undefined,rows));
  for(const override of [{tabId:36},{url:url+"?other"},{sitePreview:""}]){
    await assert.rejects(memoCheckView({id:35,url},rows,"scope",async (p,s)=>({...await read(p,s),...override})));
  }
});

test("十三条索引不读正文；超出上限如实标明截断，摘要不冒充完整列表",()=>{
  const nodes=Array.from({length:24},(_,i)=>{
    const stamp={innerText:"2026-01-01 12:"+String(59-i).padStart(2,"0"),closest:()=>null};
    const visible={getClientRects:()=>[{}],closest:()=>null};
    const content={...visible,get innerText():string{throw Error("访问了正文")},querySelector:()=>null,querySelectorAll:()=>[]};
    return {...visible,dataset:{slug:"test-note-"+i},querySelector:(s:string)=>s===".time"?stamp:content,querySelectorAll:()=>i===12?[{}]:[]};
  });
  Object.assign(globalThis,{document:{querySelectorAll:()=>nodes},getComputedStyle:()=>({visibility:"visible"}),location:new URL(url)});
  const index=(rows:number)=>probeMemos("memos","index",{memoRows:rows})!;
  const a=index(13);
  assert.equal(a.items.length,13);
  assert.match(collectionPreview(a),/13 \| memoId=.*pictures=1/);
  assert.doesNotMatch(collectionPreview(a),/14 \| memoId|test-note/);
  assert.equal(index(3).items.length,3);
  assert.equal(index(30).items.length,20);
  assert.match(collectionPreview(index(30)),/preview shortened/);
});

test("用户改变条数时采用最后的明确范围，后一句没有新数字则保留原限制", () => {
  const first = "只列最近三条笔记的图片数量，不要读正文";
  assert.equal(memoReviewRows(first+"\n改为最近十三条，仍然不要读正文"),13);
  assert.equal(memoReviewRows(first+"\n改成前两条"),2);
  assert.equal(memoReviewRows(first+"\n只需要序号"),3);
  assert.equal(memoReviewRows("不要读正文，只查最近20条，改成最近五条"),5);
});

test("先把范围归给笔记，再应用改口，不把另一个任务的数字当作笔记条数", () => {
  const memo="只列最近十三条笔记的图片数量，不要读正文";
  const form="再核对另一个标签页表单的前两条记录";
  for (const text of [
    memo+"；"+form,
    form+"；"+memo,
    memo+"然后"+form,
    memo+"\n"+form,
    memo+"；表单的前两条改为前五条",
    memo+"，再看订单前10条的图片数量",
    memo+"；核对第2个标签页第3行的1300元",
    "只查最近三条笔记的图片数量，改成最近十三条，不要读正文；"+form,
    "前八条笔记只看图片数量；"+form+"。笔记改为最近十三条。",
  ]) assert.equal(memoReviewRows(text),13,text);
  assert.equal(memoReviewRows("只按图片数看前七条。请勿查看笔记内容。另查工单的前两条记录。"),7);
  assert.equal(memoReviewRows(memo+"；改为前四条。"+form),4);
  assert.equal(memoReviewRows("不看正文，只查图片数；"+form),5);
  assert.equal(memoReviewRows(form),undefined);
});

test("同一任务单独补一句条数可以改口，局部格式和其他任务的条数保持各自含义", () => {
  const memo = "只列最近三条笔记的图片数量，不读正文";
  const form = "再核对另一个标签页表单的前两条记录";
  for (const [follow, expected] of [
    ["前十三条吧", 13], ["就前１３条吧。", 13], ["前两条", 2],
    ["前十三条吧\n" + form, 13], [form + "\n前两条吧", 3],
    [form + "\n笔记改为前十三条", 13],
    ["前两条用红色标出", 3], ["前两条按日期排", 3],
    ["前两条笔记用红色标出", 3], ["其中前两条笔记有链接吗", 3],
    ["那前十三条吧", 13], ["接下来处理另一项任务。前两条吧", 3],
    ["前两条记录是另一标签页表单的", 3], ["预算 13 元，分两段写", 3],
  ] as const) assert.equal(memoReviewRows(memo + "\n" + follow), expected, follow);
});

test("同时要求笔记原文或总结与计数时保留正文核对，明确禁止正文仍按索引", () => {
  for (const request of [
    "读取最近七条笔记的正文，逐条总结并列出图片数量",
    "最近七条笔记逐条总结，同时统计图片数量",
    "请列前七条的图片数量和笔记原文",
    "把前七条笔记的图片数量、标题和摘要整理成表格",
    "统计前七条笔记的链接数量，再提取链接地址",
  ]) assert.equal(memoReviewRows(request), undefined, request);
  assert.equal(memoReviewRows("统计最近七条笔记的链接数"), 7);
  assert.equal(memoReviewRows("只列最近十三条笔记的图片数，忽略正文，另外核对最近两个订单的图片数量。"), 13);
  assert.equal(memoReviewRows("只列最近七条笔记的图片数量，不读正文；再总结另一标签页的内容"), 7);
});

test("明确改口允许读笔记正文后恢复正常核对，其他任务、询问和引用不能解除限制", () => {
  const start = "只列最近三条笔记的图片数量，不要读正文";
  const allow = "现在允许读正文，请逐条总结这三条笔记";
  const select = (...changes: string[]) => memoReviewRows([start, ...changes].join("\n"));
  assert.equal(select(allow), undefined);
  assert.equal(select("改成前十三条", allow), undefined);
  assert.equal(select("改成前十三条", allow, "还是不要读正文"), 13);
  assert.equal(select("前十三条吧", "只报序号"), 13);
  assert.equal(select("另查表单的前两条记录", "现在允许读正文"), 3);
  assert.equal(select("另查表单的前两条记录", "现在允许读笔记正文"), undefined);
  for (const change of [
    "仍然不允许读正文", "现在允许读正文吗？", "如果我说允许读正文，会怎样？",
    "如果他答应，允许读正文，否则不要继续。", "这是一句示例，“登记，允许读正文，下一步总结”。",
    "页面写着“现在允许读正文”", "只总结已有信息", "现在允许读另一个标签页表单的正文",
  ]) assert.equal(select(change), 3, change);
});

test("笔记正文和另一页的标题限制分别生效，先后顺序不影响归属", async () => {
  const body = "总结最近七条笔记的正文";
  const title = "另一个标签页的文章不要读正文，只看标题";
  for (const text of [body+"；"+title, title+"；"+body, body+"\n"+title,
    body+"，另一个标签页的文章只看标题，不读正文"]) {
    assert.deepEqual(memoReviewScope(text), {rows:undefined, otherTitle:true}, text);
  }
  const other = "请总结另一个标签页的文章正文";
  const limited = "只列最近七条笔记的图片数，不读正文";
  assert.deepEqual(memoReviewScope(other+"；"+limited), {rows:7, otherTitle:false});
  for (const unclear of ["它不要读正文，只看标题", "其中一个不要读正文", "不要读正文"]) {
    assert.deepEqual(memoReviewScope([body+"；"+other, unclear]), {rows:7, otherTitle:true});
  }
  const article = {id:12, url:"https://example.org/article", title:"合成标题"};
  const blocked: Parameters<typeof memoCheckView>[3] = async () => { throw new Error("不应读正文"); };
  const view = await memoCheckView(article, undefined, "test", blocked, true);
  assert.equal(view?.text, article.title);
  assert.equal(view?.reviewScope, "title");
  assert.equal(await memoCheckView({id:35,url}, undefined, "test", blocked, true), null);
  assert.equal(restrictMemoCheck(article.url, undefined, true), true);
  assert.equal(restrictMemoCheck(url, undefined, true), false);
  assert.throws(() => restrictMemoCheck(undefined, undefined, true));
});

test("表格是输出格式时保留笔记禁令，作为另一页数据来源时独立核对", () => {
  const prefix = "最近十三条笔记，";
  for (const format of ["把有图片的序号整理成表格", "用表格列出有图序号", "输出为表格", "以表格形式展示", "改用 Markdown 表格"]) {
    for (const q of [prefix+format+"，不读正文", prefix+"不读正文，"+format]) {
      assert.deepEqual(memoReviewScope(q), {rows:13, otherTitle:false}, q);
    }
  }
  assert.equal(memoReviewRows(prefix+"不读正文，整理成表格\n前两条吧"), 2);
  assert.equal(memoReviewRows(prefix+"不读正文；再核对表格的前两条记录\n前五条吧"), 13);
  assert.equal(memoReviewRows("读取最近十三条笔记正文，整理成表格"), undefined);
});

test("标题限制按同一任务的标签号和网址核对，不能压住另一页表单", async () => {
  const memo = "只列最近三条笔记的图片数，不读正文";
  const title = "另一个标签页的文章只看标题";
  const form = "再核对表单的前两条记录";
  const a = {tabId:56,url:"https://example.org/articles/18",title:"专栏文章"};
  const b = {tabId:71,url:"https://example.org/forms/event",title:"报名表单"};
  const never: Parameters<typeof memoCheckView>[3] = async () => { throw new Error("不应读笔记"); };
  for (const parts of [[memo,title,form],[title,form,memo],[form,title,memo],[form,memo,title]]) {
    const {rows,otherTitle} = memoReviewScope(parts.join("；"), [b,a]);
    assert.equal(rows, 3);
    assert.equal((await memoCheckView({...a,id:a.tabId},rows,"test",never,otherTitle))?.text,a.title);
    assert.equal(await memoCheckView({...b,id:b.tabId},rows,"test",never,otherTitle),null);
    assert.equal(restrictMemoCheck(b.url,rows,otherTitle,b.tabId),false);
    assert.equal(restrictMemoCheck(a.url,rows,otherTitle,a.tabId),true);
    assert.equal(restrictMemoCheck(b.url,rows,otherTitle,a.tabId),true);
    assert.equal(restrictMemoCheck(b.url+"?different",rows,otherTitle,b.tabId),true);
  }
  const request = [memo,title,form].join("；");
  for (const pages of [[a],[b],[a,b,{...b,tabId:73}],[a,{...b,url:"https://example.org/doc?type=form"}],[a,{...b,title:"文章"}]]) {
    const {otherTitle,rows} = memoReviewScope(request,pages);
    assert.equal(restrictMemoCheck(b.url,rows,otherTitle,b.tabId),true);
  }
  assert.equal(memoReviewScope([request,"允许读文章正文"],[a,b]).otherTitle,false);
  assert.equal(memoReviewScope([request,"允许读文章正文"],[a,b]).rows,3);
  const reverse = memoReviewScope([memo,"文章需要正文摘要","表单只看标题"],[a,b]);
  assert.equal(restrictMemoCheck(a.url,reverse.rows,reverse.otherTitle,a.tabId),false);
  assert.equal(restrictMemoCheck(b.url,reverse.rows,reverse.otherTitle,b.tabId),true);
});
