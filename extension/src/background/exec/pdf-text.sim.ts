import assert from "node:assert/strict";
import test from "node:test";
import type {PdfTabRead} from "../../shared/pdf-tab.js";

test("读取已展示的 PDF 优先拿同一文档的字节，临时页面和提交结果不按地址重发", async t => {
  const prev=globalThis.chrome;
  t.after(()=>{Object.assign(globalThis,{chrome:prev});});
  let url="https://viewer.example/a.pdf", doc="first", visible="", change=false;
  let encoded=btoa("%PDF-1.5\nVisible");
  const sent:PdfTabRead[]=[];
  Object.assign(globalThis,{chrome:{
    runtime:{sendMessage:async(msg:PdfTabRead)=>{sent.push(msg); if(change)doc="next";return {text:"parsed"};}},
    tabs:{get:async()=>({id:3,url})},
    scripting:{executeScript:async (arg:{target:{documentIds?:string[]}})=>[{documentId:doc, result:arg.target.documentIds ? encoded : {url,visible}}]},
  }});
  const {readPdfTab}=await import("./pdf-text.js");
  const source=async()=>({base64:encoded});
  assert.equal(await readPdfTab(3,source),"parsed");
  assert.equal(sent[0]?.base64,encoded);
  doc="temporary";url="blob:https://viewer.example/abc";
  assert.equal(await readPdfTab(3),"parsed");
  assert.equal(sent.at(-1)?.base64,encoded);
  const original = encoded;
  encoded=btoa("\xef\xbb\xbf"+atob(original));
  assert.equal(await readPdfTab(3),"parsed");
  assert.equal(sent.at(-1)?.base64,encoded);
  for (const invalid of [btoa("<html>no document</html>"),"!!invalid!",btoa(" ".repeat(1024)+atob(original))]) {
    encoded=invalid;
    const before=sent.length;
    await assert.rejects(readPdfTab(3),/截图/);
    assert.equal(sent.length,before);
  }
  encoded=original;
  doc="form";url="https://viewer.example/export";
  const unavailable=async()=>({});
  const count=sent.length;
  await assert.rejects(readPdfTab(3,unavailable),/截图/);
  assert.equal(sent.length,count);
  visible="可见的这一页";
  assert.match((await readPdfTab(3,unavailable))!,/可见的这一页/);
  assert.equal(sent.length,count);
  change=true;
  await assert.rejects(readPdfTab(3,source),/变化|刷新/);
});

test("同一文档先重读再得到原件时，正文与来源一起切换，不复用旧副本", async () => {
  const {openPdf} = await import("../../sidepanel/file-read/pdf-tab.js");
  const id = "shared-document", url = "https://example.invalid/report";
  const task = (title: string) => ({promise:Promise.resolve({numPages:1, title}),destroy:async()=>{}}) as never;
  const copy = await openPdf(id,url,undefined,true,async()=>task("from-web"));
  assert.equal(copy.original,false);
  const original = await openPdf(id,url,"JVBERi0x",false,async()=>task("from-browser"));
  assert.equal(original.original,true);
  assert.notEqual(original.doc,copy.doc);
  const again = await openPdf(id,url,undefined,true,async()=>assert.fail("应直接使用原件"));
  assert.equal(again.doc,original.doc);
  assert.equal(again.original,true);
});

test("并发翻页只创建一个解析任务", async () => {
  const {openPdf}=await import("../../sidepanel/file-read/pdf-tab.js");
  let calls=0;
  const load=async()=>{calls++;return {promise:Promise.resolve({numPages:2}),destroy:async()=>{}} as never;};
  const request=()=>openPdf("concurrent","https://example.invalid/pages","JVBERi0x",false,load);
  const [one,two]=await Promise.all([request(),request()]);
  assert.equal(calls,1);
  assert.equal(one.doc,two.doc);
});

test("file PDF 只在浏览器原有本地访问开关已开时读取，关闭后不传给解析器", async t => {
  const before=globalThis.chrome;
  t.after(()=>{Object.assign(globalThis,{chrome:before});});
  let allowed=false, probes=0, loads=0, parsed=0;
  const url="file:///example-only/template.pdf";
  Object.assign(globalThis,{chrome:{
    tabs:{get:async()=>({url})},
    extension:{isAllowedFileSchemeAccess:async()=>allowed},
    scripting:{executeScript:async()=>{probes++;return [{documentId:"temporary",result:{url,visible:""}}];}},
    runtime:{sendMessage:async()=>{parsed++;return {text:"example"};}},
  }});
  const {readPdfTab}=await import("./pdf-text.js");
  const load=async()=>{loads++;return {base64:"JVBERi0x"};};
  await assert.rejects(readPdfTab(1,load),/选择文件|选择这份文件/);
  assert.deepEqual([probes,loads,parsed],[0,0,0]);
  allowed=true;
  assert.equal(await readPdfTab(1,load),"example");
  await assert.rejects(readPdfTab(1,async()=>{allowed=false;return load();}),/选择文件|选择这份文件/);
  assert.equal(parsed,1);
});
