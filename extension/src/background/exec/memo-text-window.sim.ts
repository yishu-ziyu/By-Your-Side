import {strict as assert} from "node:assert";
import test from "node:test";
import {probeMemos} from "./site-fetchers/flomo-view.js";

test("允许校对七条笔记时只接触前七条正文，计数不接触正文，单条读取不受影响",()=>{
  const read:number[]=[];
  const nodes=Array.from({length:22},(_,i)=>{
    const stamp={innerText:"2026-01-01 10:"+String(59-i),closest:()=>null};
    const visible={getClientRects:()=>[{}],closest:()=>null};
    const content={...visible,get innerText(){read.push(i+1);return "正文-"+(i+1)+" 这是一段测试材料。";},querySelector:()=>null,querySelectorAll:()=>[]};
    return {...visible,dataset:{slug:"artificial-"+i},querySelector:(s:string)=>s===".time"?stamp:content,querySelectorAll:()=>[]};
  });
  Object.assign(globalThis,{document:{querySelectorAll:()=>nodes},getComputedStyle:()=>({visibility:"visible"}),location:new URL("https://v.flomoapp.com/mine")});
  assert.equal(probeMemos("memos","index",{memoRows:7})?.items.length,7);
  assert.deepEqual(read,[]);
  const text=probeMemos("memos","read",{section:"text",memoRows:7});
  assert.deepEqual(read,[1,2,3,4,5,6,7]);
  assert.equal(text?.items.length,7);
  assert.ok(text?.items[6]?.title.includes("正文-7"));
  read.length=0;
  assert.equal(probeMemos("memos","read",{position:18,section:"text"})?.items[0]?.position,18);
  assert.deepEqual(read,[18]);
});

test("有限正文只能通过带条数的快照核对，不能再补读页面全部元素",async()=>{
  const {restrictMemoCheck,memoCheckView}=await import("./memo-check.js");
  const notes={id:31,url:"https://v.flomoapp.com/mine"};
  const form="https://example.org/forms/rsvp";
  assert.equal(restrictMemoCheck(notes.url,undefined,false,notes.id,false,7),true);
  assert.equal(restrictMemoCheck(form,undefined,false,49,false,7),false);
  assert.equal(restrictMemoCheck(notes.url,undefined,false,notes.id),false);
  assert.throws(()=>restrictMemoCheck(undefined,undefined,false,notes.id,false,7));
  const view=await memoCheckView(notes,undefined,"session",async params=>{
    assert.equal(params.reviewMemoTextRows,7);
    assert.equal(params.reviewSourceUrl,notes.url);
    return {tabId:31,url:notes.url,text:"前七条",totalChars:3,reviewScope:"text" as const};
  },false,false,7);
  assert.equal(view?.text,"前七条");
});

test("正文条数或页面身份不匹配时不采用普通整页结果",async()=>{
  const {memoCheckView}=await import("./memo-check.js");
  const tab={id:35,url:"https://v.flomoapp.com/mine"};
  for(const invalid of [{reviewScope:undefined},{tabId:36},{url:tab.url+"?other"},{text:""}]) {
    await assert.rejects(memoCheckView(tab,undefined,"test",async()=>({tabId:35,url:tab.url,text:"整页",totalChars:2,reviewScope:"text" as const,...invalid}),false,false,2));
  }
});
