import { strict as assert } from "node:assert";
import test from "node:test";
import { memoRange, memoReviewRows } from "../../../../shared/memo-scope.js";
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
