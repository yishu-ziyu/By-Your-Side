import assert from "node:assert/strict";
import { test } from "node:test";
import { captureDirectLink, enableDownloadBodyCapture, handleDownloadBodyCapture, releaseDownloadBodyCapture } from "./download-capture.js";

test("响应准备失败时也必须把下载交还给浏览器，而且只交还一次", async t => {
  const commands: string[] = [];
  const previous = Object.getOwnPropertyDescriptor(globalThis, "chrome");
  Object.defineProperty(globalThis, "chrome", { configurable: true, value: { debugger: {
    sendCommand: async (_tab: unknown, method: string) => { commands.push(method); },
  } } });
  t.after(() => { if (previous) Object.defineProperty(globalThis, "chrome", previous); else Reflect.deleteProperty(globalThis, "chrome"); });
  await enableDownloadBodyCapture(2, "item");
  const url = "https://example.com/file";
  captureDirectLink(2, "item", url);
  await handleDownloadBodyCapture(2, { requestId: "a", request: {url}, responseStatusCode: 302, responseHeaders: [{ name: "location", value: "https://[" }] }, () => "item");
  await handleDownloadBodyCapture(2, { requestId: "b" }, () => { throw new Error("cancelled"); });
  await releaseDownloadBodyCapture(2, "item");
  assert.deepEqual(commands, ["Fetch.enable", "Fetch.continueResponse", "Fetch.continueResponse", "Fetch.disable"]);
});

test("动态导出不整体读响应，只按本次安全完成的下载读取一次原件",async t=>{
  const {takeDownloadBodyCapture}=await import("./download-capture.js");
  const url = "https://example.com/sheet", now=Date.now(), startTime=new Date(now).toISOString();
  const filename="/Downloads/本周 #1.csv";
  const item = {id:47,state:"complete",url,finalUrl:url,filename,exists:true,danger:"safe",fileSize:4,bytesReceived:4,totalBytes:4,startTime,endTime:startTime};
  const receipt = {chromeId:item.id,tabId:7,path:filename,bytes:item.fileSize,suggestedFilename:"本周 #1.csv",at:now};
  const commands:string[]=[], reads:string[]=[];
  let latest = {...item};
  let allowed=true, data="1,2\n", modified=now, changedDuringRead=false;
  const attempted = new Set<string>();
  const before=globalThis.chrome;
  Object.assign(globalThis,{chrome:{
    debugger:{sendCommand:async (_:unknown,m:string)=>{commands.push(m);}},
    downloads:{search:async (query:{id:number})=>{assert.equal(query.id,item.id);return [latest];}},
    extension:{isAllowedFileSchemeAccess:async()=>allowed},
  }});
  t.after(()=>{Object.assign(globalThis,{chrome:before});});
  t.mock.method(globalThis,"fetch",async (href:string)=>{
    reads.push(href);
    attempted.add(href);
    if (changedDuringRead) latest={...item,exists:false};
    const response=new Response(data,{headers:{"last-modified":new Date(modified).toUTCString()}});
    Object.defineProperty(response,"url",{value:href});
    return response;
  });
  const arm=async (digest?:string)=>{
    await enableDownloadBodyCapture(7,"export");
    await handleDownloadBodyCapture(7,{requestId:"csv",request:{url},responseStatusCode:200,responseHeaders:[
      {name:"Content-Type",value:"text/csv"},
      {name:"Content-Disposition",value:'attachment; filename="本周 #1.csv"'},
      ...(digest ? [{name:"Content-Digest",value:digest}] : []),
    ]},()=>"export");
    await releaseDownloadBodyCapture(7,"export");
  };
  const take=()=>takeDownloadBodyCapture("export",url,true,undefined,receipt);
  await arm();
  assert.ok(!commands.includes("Fetch.getResponseBody"));
  assert.ok(commands.includes("Fetch.continueResponse"));
  assert.equal((await take()).capturedFile?.dataBase64,btoa(data));
  assert.deepEqual(reads,["file:///Downloads/%E6%9C%AC%E5%91%A8%20%231.csv"]);
  assert.equal((await take()).capturedFile,undefined);
  for(const change of [{exists:false},{finalUrl:url+"/redirect"},{danger:"accepted"},{filename:"/Downloads/other.csv"},{fileSize:52_428_801},{startTime:new Date(now-20000).toISOString()}]){
    latest={...item,...change};
    await arm();
    assert.equal((await take()).capturedFile,undefined);
  }
  latest=item;
  allowed=false;
  await arm();
  assert.match((await take()).attachmentError??"",/选择文件|附上/);
  assert.equal(reads.length,1);
  allowed=true;
  await arm();
  changedDuringRead=true;
  assert.equal((await take()).capturedFile,undefined);
  changedDuringRead=false;
  latest=item;
  const beforeOtherFiles=reads.length;
  for (const name of ["report.lnk","document.url","alias.webloc","../elsewhere.csv"]){
    const path="/Downloads/"+name;
    latest={...item,filename:path};
    await arm();
    const blocked=await takeDownloadBodyCapture("export",url,true,undefined,{...receipt,path,suggestedFilename:name});
    assert.equal(blocked.capturedFile,undefined);
  }
  latest=item;
  await arm();
  for(const bytes of [47*1024*1024+1,48*1024*1024,50*1024*1024]) {
    const large=await takeDownloadBodyCapture("export",url,true,undefined,{...receipt,bytes});
    assert.equal(large.capturedFile,undefined);
    assert.match(large.attachmentError ?? "",/47 MiB.*选择文件/);
    assert.equal(reads.length,beforeOtherFiles);
    await arm();
  }
  const over=await takeDownloadBodyCapture("export",url,true,undefined,{...receipt,bytes:50*1024*1024+1});
  assert.match(over.attachmentError ?? "", /50 MiB/);
  await arm();
  await arm();
  assert.equal((await take()).capturedFile,undefined);
  assert.equal(reads.length,beforeOtherFiles);
  assert.equal(attempted.size,1);
  await arm("sha-256=:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=:");
  assert.equal((await take()).capturedFile,undefined);
  modified=now-5000;
  await arm();
  assert.equal((await take()).capturedFile,undefined);
  modified=now;
  data+="longer";
  await arm();
  assert.equal((await take()).capturedFile,undefined);
});

test("同一次等待中样式表和其他响应不遮盖下载目标，过大附件保留下载结果", async t => {
  const previous=globalThis.chrome;
  const url="https://example.invalid/download";
  t.after(()=>{Object.assign(globalThis,{chrome:previous});});
  const fetched:string[]=[];
  Object.assign(globalThis,{chrome:{debugger:{
    sendCommand:async (_:unknown,method:string,args:{requestId:string})=>{
      if (method==="Fetch.getResponseBody") {
        fetched.push(args.requestId);
        return {body:"JVBERi0x",base64Encoded:true};
      }
    },
  }}});
  const {takeDownloadBodyCapture}=await import("./download-capture.js");
  for(const size of [6,50*1024*1024]) {
    const token = "size-"+size;
    await enableDownloadBodyCapture(8,token);
    const receive = (requestId:string,address:string,type:string,bytes:number,gzip=false)=>handleDownloadBodyCapture(8,{
      requestId,request:{url:address},responseStatusCode:200,responseHeaders:[
        {name:"Content-Type",value:type},{name:"Content-Length",value:String(bytes)},
        ...(gzip?[{name:"Content-Encoding",value:"gzip"}]:[]),
      ],
    },()=>token);
    await receive("css",url+".css","text/css",6,true);
    await receive("target-"+size,url,"application/pdf",size);
    await receive("page",url+".html","text/html",4);
    await releaseDownloadBodyCapture(8,token);
    const result=await takeDownloadBodyCapture(token,url,true,undefined);
    if (size===6) assert.equal(result.capturedFile?.mimeType,"application/pdf");
    else {
      assert.equal(result.capturedFile,undefined);
      assert.match(result.attachmentError ?? "",/已保存.*选择文件/);
      assert.ok(!fetched.includes("target-"+size));
    }
  }
});

test("下载途中转到直接写明的本机或内网地址就停下，转到其他公开网址照常继续", async t => {
  const previous = globalThis.chrome;
  const commands: string[] = [];
  Object.assign(globalThis, { chrome: { debugger: { sendCommand: async (_: unknown, method: string) => { commands.push(method); } } } });
  t.after(() => { Object.assign(globalThis, { chrome: previous }); });
  const redirect = async (location: string) => {
    commands.length = 0;
    await enableDownloadBodyCapture(9, "go");
    captureDirectLink(9, "go", "https://example.com/file#part");
    await handleDownloadBodyCapture(9, { requestId: "r", request: { url: "https://example.com/file" }, responseStatusCode: 302, responseHeaders: [{ name: "Location", value: location }] }, () => "go");
    const answer = commands.filter(name => name !== "Fetch.enable");
    await releaseDownloadBodyCapture(9, "go");
    return answer;
  };
  assert.deepEqual(await redirect("http://192.168.0.10/file"), ["Fetch.failRequest"]);
  assert.deepEqual(await redirect("http://localhost:3000/file"), ["Fetch.failRequest"]);
  assert.deepEqual(await redirect("https://cdn.example.net/file"), ["Fetch.continueResponse"]);
});

test("下载用的临时标签页从不把收到的内容当网页显示，也不接收别的本机或内网地址的内容", async t => {
  const previous = globalThis.chrome;
  let answer: { method: string; attached: boolean } | undefined;
  Object.assign(globalThis, { chrome: { debugger: { sendCommand: async (_: unknown, method: string, args?: { responseHeaders?: Array<{ name: string; value: string }> }) => {
    if (method.startsWith("Fetch.") && !/enable|disable/.test(method)) answer = { method, attached: Boolean(args?.responseHeaders?.some(h => h.name === "Content-Disposition" && h.value.startsWith("attachment"))) };
  } } } });
  t.after(() => { Object.assign(globalThis, { chrome: previous }); });
  const receive = async (url: string, status: number, location = "", page = "https://example.com/", asked = url) => {
    await enableDownloadBodyCapture(9, "tab");
    captureDirectLink(9, "tab", asked, undefined, page);
    await handleDownloadBodyCapture(9, { requestId: "r", request: { url }, responseStatusCode: status, responseHeaders: [{ name: "Content-Type", value: "text/html" }, ...(location ? [{ name: "Location", value: location }] : [])] }, () => "tab");
    await releaseDownloadBodyCapture(9, "tab");
    return answer;
  };
  const saved = { method: "Fetch.continueResponse", attached: true };
  const stopped = { method: "Fetch.failRequest", attached: false };

  assert.deepEqual(await receive("https://example.com/file", 200, "", undefined, "https://example.com/file#part"), saved);
  assert.deepEqual(await receive("https://example.com/other", 200, "", undefined, "https://example.com/file"), saved);
  assert.deepEqual(await receive("https://example.com/file", 300), saved);
  assert.deepEqual(await receive("https://example.com/file", 300, "https://example.com/next"), saved);
  assert.deepEqual(await receive("http://192.168.0.10/export.csv", 200, "", undefined, "https://example.com/file"), stopped);
  assert.deepEqual(await receive("https://example.com/file", 302, "http://localhost:9222/list", "http://localhost:3000/"), stopped);
  assert.deepEqual(await receive("https://example.com/file", 302, "http://localhost:3000/list", "http://localhost:3000/"), { method: "Fetch.continueResponse", attached: false });
  assert.deepEqual(await receive("http://localhost:3000/file", 302, "http://localhost:8000/list", "http://localhost:3000/"), { method: "Fetch.continueResponse", attached: false });
});
