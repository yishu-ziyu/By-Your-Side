import {test} from "node:test";
import assert from "node:assert/strict";
import {siteMethodsFor, siteMethodHint} from "../../shared/site-methods.js";
import {canUsePageIndex, sitePage, sitePreview} from "../../shared/site-views.js";
import type {SiteCollection} from "../../shared/site-collections.js";
import {redactCredentialText} from "../../shared/untrusted.js";
import {runSiteMethod} from "./site-methods.js";

const flomo="https://v.flomoapp.com/mine";
const ref = "memo-95e4abcd274c4a7e";
const zhihu="https://www.zhihu.com/question/454/answer/987";
function host(source:string, next = source, page = sitePage(source), current=source) {
  const calls:Array<{name:string,args:Record<string,unknown>}>=[];
  const view={kind:"collection",page,url:current,items:[{id:"1",title:"Selected body"}],
    facts:{},heading:"test",scope:"visible",comments:[{id:"c",title:"A scoped comment"}]};
  return {calls,check(){},async call(name:string,args:Record<string,unknown>){
    calls.push({name,args});
    if(name==="list_tabs")return {tabs:[{id:4,working:true,url:calls.length===1?source:next}]};
    assert.equal(name,"page_text");
    const selection=args.pick as {position?:number}|undefined;
    return {tabId:4,siteView: selection?.position ? {...view,items:[{id:ref,position:selection.position,title:"Selected body"}]} : view};
  }};
}

test("restrict reads to the memo web app; keep intentional save available elsewhere",()=>{
  const ids=(s:string)=>siteMethodsFor(s).map(m=>m.id);
  assert.deepEqual(ids(flomo),["flomo.read","flomo.find","flomo.add-memo"]);
  assert.ok(!ids("https://help.flomoapp.com/mine").includes("flomo.read"));
  assert.equal(canUsePageIndex("https://v.flomoapp.com/login"),false);
  assert.equal(sitePage("https://www.zhihu.com/question/454"),"zhQuestion");
  assert.equal(sitePage(zhihu),"zhAnswer");
  assert.equal(sitePage("https://zhuanlan.zhihu.com/p/151"),"zhArticle");
  assert.equal(sitePage("https://www.zhihu.com/search?q=math"),"zhSearch");
  for(const s of ["https://zhihu.com.evil.example/question/454","https://v.flomoapp.com.invalid/mine","https://www.zhihu.com/signin"])assert.equal(sitePage(s),null);
  assert.match(siteMethodHint(zhihu)!,/zhihu.read/);
});

test("Flomo filters execute on the tab and only the requested memo section reaches the program",async()=>{
  const h=host(flomo+"?filter=private");
  const found=await runSiteMethod({id:"flomo.read",position:2,section:"bold"},h);
  assert.deepEqual(h.calls.map(c=>c.name),["list_tabs","page_text","list_tabs"]);
  assert.equal(found.sourceUrl,flomo);
  assert.equal(found.text,"Selected body");
  assert.equal(found.position,2);
  assert.equal(found.items,undefined);
  assert.deepEqual(h.calls[1]?.args.pick,{section:"bold",position:2});
  assert.doesNotMatch(JSON.stringify(found),/private|scoped comment/);
  const search=host(flomo);
  const filters={query:"topic",tag:"#books",from:"2025-01-01",until:"2025-12-31"};
  await runSiteMethod({id:"flomo.find",...filters},search);
  assert.deepEqual(search.calls[1]?.args.pick,filters);
});

test("invalid memo selection fails before any note content is read",async()=>{
  for (const options of [
    {id:"flomo.read"}, {id:"flomo.read",position:0},{id:"flomo.read",position:1.5},
    {id:"flomo.find"},{id:"flomo.find",tag:"#"},{id:"flomo.find",query:" "},
    {id:"flomo.find",from:"2025-02-30"},{id:"flomo.find",until:"2024-01-01",from:"2024-12-31"},
  ]){
    const h=host(flomo);
    await assert.rejects(runSiteMethod(options,h),/INVALID_ARGUMENT/);
    assert.ok(!h.calls.some(x=>x.name==="page_text"));
  }
});

test("wrong page or changed URL never substitutes a different item",async()=>{
  const params={id:"flomo.read",position:1};
  await assert.rejects(runSiteMethod(params,host(zhihu)),/INVALID_ARGUMENT/);
  await assert.rejects(runSiteMethod(params,host(flomo,flomo+"?tag=other")),/IDENTITY_CHANGED/);
  assert.equal((await runSiteMethod(params,host(flomo,flomo,"zhAnswer"))).status,"unavailable");
  assert.equal((await runSiteMethod({id:"zhihu.read"},host(zhihu,zhihu,"zhAnswer",zhihu+"7"))).status,"unavailable");
});

test("Zhihu scopes headings and comments to the displayed answer",async()=>{
  const h=host(zhihu);
  const read=await runSiteMethod({id:"zhihu.read",query:"2.1"},h);
  assert.deepEqual(h.calls[1]?.args.pick,{query:"2.1"});
  assert.doesNotMatch(JSON.stringify(read),/scoped comment/);
  const other=host(zhihu);
  const thread=await runSiteMethod({id:"zhihu.comments"},other);
  assert.equal(other.calls[1]?.args.siteView,"discussion");
  assert.match(JSON.stringify(thread),/scoped comment/);
  assert.doesNotMatch(JSON.stringify(thread),/Selected body/);
});

test("short answer excerpt fits. Large text and memo body are not appended to an index",()=>{
  const sample:SiteCollection={kind:"collection",page:"zhAnswer",url:zhihu,heading:"Title",facts:{author:"Writer"},items:[{id:"H2",title:"Intro"}],scope:"index",excerpt:"selected passage"};
  assert.match(sitePreview(sample),/selected passage/);
  const big=sitePreview({...sample,excerpt:"full text".repeat(1000)});
  assert.match(big,/Intro/);
  assert.doesNotMatch(big,/full text/);
  assert.doesNotMatch(sitePreview({...sample,url:flomo,page:"memos"}),/selected passage/);
});

test("Zhihu long reads expose the offset needed to fetch the rest of the same selection", async () => {
  const article = "https://zhuanlan.zhihu.com/p/326";
  const pieces = ["a".repeat(7000), "the last paragraph"];
  const runtime = {
    check() {},
    async call(name: string, args: Record<string,unknown>) {
      if (name === "list_tabs") return {tabs:[{id:4,working:true,url:article}]};
      const pick = args.pick as {offset?:number;query?:string};
      assert.equal(pick.query, "Chapter 2");
      const view = {kind:"collection",page:"zhArticle",url:article,heading:"Example",facts:{},items:[],scope:"Selection"};
      if (!pick.offset) return {tabId:4,siteView:{...view,excerpt:pieces[0],nextOffset:7000}};
      assert.equal(pick.offset, 7000);
      return {tabId:4,siteView:{...view,excerpt:pieces[1]}};
    },
  };
  const request = {id:"zhihu.read",query:"Chapter 2"};
  const first = await runSiteMethod(request, runtime);
  assert.equal(first.nextOffset, 7000);
  const last = await runSiteMethod({...request,offset:first.nextOffset},runtime);
  assert.equal(last.nextOffset, undefined);
  assert.equal(String(first.excerpt)+last.excerpt, pieces.join(""));
});

test("an invalid memo request cannot broaden a field read to a list of excerpts", async () => {
  for (const params of [
    {id:"flomo.find",position:2,tag:"work"}, {id:"flomo.find",section:"links",query:"topic"},
    {id:"flomo.read",position:1,query:"topic"},
  ]) {
    const h = host(flomo);
    await assert.rejects(runSiteMethod(params,h), /INVALID_ARGUMENT/);
    assert.ok(!h.calls.some(c=>c.name==="page_text"));
  }
});

test("flomo follows a matching memo after a reorder and refuses a different memo on continuation", async () => {
  const calls: unknown[] = [];
  let moved = false;
  const runtime = {
    check() {},
    async call(name: string, args:Record<string,unknown>) {
      if(name==="list_tabs")return {tabs:[{id:4,url:flomo,working:true}]};
      const pick=args.pick as {memoId?:string;offset?:number;query?:string};
      calls.push(pick);
      const pos = moved ? 3 : 2;
      const item = {id:ref,position:pos,title:"Original",nextOffset:6500};
      const row = pick.offset ? {...item,id:"memo-1b4afae1e6bf4f03",title:"Other memo"} : item;
      return {tabId:4,siteView:{kind:"collection",page:"memos",url:flomo,items:[row],heading:"flomo",facts:{},scope:"Loaded"}};
    },
  };
  const list=await runSiteMethod({id:"flomo.find",query:"Original"},runtime);
  const [hit]=JSON.parse(redactCredentialText(JSON.stringify(list))).items as [{id:string}];
  assert.equal(hit.id,ref);
  moved = true;
  const first=await runSiteMethod({id:"flomo.read",memoId:hit.id},runtime);
  assert.equal(first.text,"Original");
  assert.equal(first.position,3);
  assert.equal(first.memoId,ref);
  const next=await runSiteMethod({id:"flomo.read",memoId:first.memoId,offset:first.nextOffset},runtime);
  assert.equal(next.status,"unavailable");
  assert.equal(next.text,undefined);
  assert.deepEqual(calls,[{query:"Original"},{memoId:ref},{memoId:ref,offset:6500}]);
});

test("flomo needs one selector and never continues an earlier memo by rank alone", async () => {
  for(const args of [{position:1,offset:6500},{position:1,memoId:ref},{memoId:"2"},{memoId:""}]) {
    const h=host(flomo);
    await assert.rejects(runSiteMethod({id:"flomo.read",...args},h),/INVALID_ARGUMENT/);
    assert.ok(!h.calls.some(c=>c.name==="page_text"));
  }
});
