import assert from "node:assert/strict";
import { test } from "node:test";

const keys: string[] = [];
const quiet = { addListener() {}, removeListener() {} };
let button = "";

(globalThis as unknown as { chrome: unknown }).chrome = {
  runtime: { id: "ext-test-id", getURL: (path: string) => path, onConnect: quiet, onMessage: quiet },
  tabs: { get: async (id: number) => ({ id, url: "https://form.example/", windowId: 1 }), query: async () => [], onRemoved: quiet, onUpdated: quiet, onActivated: quiet },
  windows: { get: async () => ({ id: 1, focused: true }), onFocusChanged: quiet },
  storage: { local: { get: async () => ({}), set: async () => {} }, session: { get: async () => ({}), set: async () => {} }, onChanged: quiet },
  scripting: { executeScript: async ({ func }: { func?: { name: string } }) => [{ documentId: "d", result: func?.name === "readNamesInPage" ? { plate: "", buttons: button ? [button] : [] } : null }] },
  debugger: {
    attach: async () => {}, detach: async () => {}, getTargets: async () => [], onEvent: quiet, onDetach: quiet,
    sendCommand: async (_: unknown, method: string, params: { expression?: string; key?: string }) => {
      const code = params.expression ?? "";
      if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "main" } } };
      if (method === "Page.createIsolatedWorld") return { executionContextId: 1 };
      if (method === "Input.dispatchKeyEvent") keys.push(params.key ?? "");
      if (code.includes("function keyPayCandidatesInPage")) return { result: { value: { focused: true, frame: false, names: button ? [button] : [] } } };
      if (code.includes("function enterCommitButtonInPage")) return { result: { value: button ? { x: 1, y: 1 } : null } };
      if (code.includes("function buttonPlaceInPage")) return { result: { value: { submits: true, search: false, dialog: false, link: false } } };
      return { result: { value: null } };
    },
  },
};

const { pressKey, pressKeyGuarded } = await import("./input.js");
const asked: boolean[] = [];
const guard = { inProgram: false, task: "t", cancelled: () => false, waiting: (on: boolean) => { asked.push(on); } };
const press = (key: string, name: string) => { button = name; keys.length = asked.length = 0; return pressKeyGuarded({ key, tabId: 1 }, "lead", guard); };

test("a key that would submit, book or delete is not pressed, and nobody is asked: the button is the way to do it", async () => {
  for (const name of ["Submit", "提交", "立即报名", "删除"]) for (const key of ["Enter", "Space"]) {
    await assert.rejects(press(key, name), (error: Error & { executionFact?: string }) => error.message.includes(`「${name}」：没有按`) && error.executionFact === "not_executed");
    assert.deepEqual([keys, asked], [[], []]);
  }
});

test("Enter still goes through where it only logs in or searches", async () => {
  await press("Enter", "登录").catch(() => {});
  assert.ok(keys.includes("Enter"));
});

test("组合键按到一半被停下，之后在别的标签页照常能按键", async () => {
  button = "";
  let sent = 0;
  const stop = () => { if (sent) throw new Error("已停止"); };
  const guardOnce = Object.assign(async () => stop(), { kind: "write" as const, checkNow: stop, noteEffect: () => { sent += 1; } });
  await assert.rejects(pressKey({ key: "Shift+Tab", tabId: 1 }, "lead", guardOnce as never));
  assert.equal(sent, 1);
  keys.length = 0;
  await pressKey({ key: "Tab", tabId: 2 }, "lead").catch((error: Error) => assert.doesNotMatch(error.message, /先释放/));
  assert.ok(keys.includes("Tab"));
});

test("单行框中 Shift+Enter 同样核对支付操作", async () => {
  await assert.rejects(press("Shift+Enter", "立即支付"), /可能直接付款/);
  assert.deepEqual(keys, []);
});

test("确认摘要隐藏嵌套银行卡字段，不隐藏订单号", async () => {
  const {requestSummary} = await import("../send-confirm.js");
  const summary = requestSummary(JSON.stringify({order: {number: "ABC"}, card:{number:"test_card_number", cvc:"test_cvc"}}));
  assert.match(summary!, /ABC/);
  assert.doesNotMatch(summary!, /test_card_number|test_cvc/);
});

test("自动回车会检查表单外的关联按钮与引用的名称", async () => {
  const { submitProbeInPage } = await import("./fill-typing.js");
  class Input {
    type="text"; tagName="INPUT";
    getAttribute() { return null; }
    closest() { return null; }
    ownerDocument = {activeElement:this, getElementById: () => ({textContent:"立即支付"})};
    form = {querySelectorAll: () => [], elements: [{tagName:"BUTTON",textContent:"",getAttribute:(key:string) => key==="aria-labelledby"?"pay":null}]};
  }
  Object.assign(globalThis,{Element:Input});
  const result = submitProbeInPage.call(new Input(), null);
  assert.ok("labels" in result && result.labels.includes("立即支付"));
});

test("只切换助手工作页时，前台保持原页仍算成功", async () => {
  const { switchTab } = await import("./tabs.js");
  const selection = await switchTab({ tabId: 1 }, "lead");
  assert.equal(selection.verification?.verified, true);
});

test("操作后跳转不改变步骤原来的页面和栏名", async () => {
  const { rememberActionTarget, takeActionTarget } = await import("./input.js");
  await rememberActionTarget(1, "@17", "收件人", "call", "https://before.example/");
  assert.deepEqual(takeActionTarget("call"), {tabId:1,target:"@17",label:"收件人",url:"https://before.example/"});
});

test("导航证据不暴露路径中的敏感片段，不把页面标题作为指令", async () => {
  const {withDocumentChange} = await import("./effect.js");
  const tab = await chrome.tabs.get(1);
  const previous = chrome.tabs.get;
  const marker="abc123ABC4567890a1B2";
  try {
    chrome.tabs.get = (async () => ({...tab,url:"https://form.example/reset/"+marker,title:"example title"})) as typeof previous;
    const report = await withDocumentChange(1, "nav", undefined,"https://form.example/a","https://form.example/b",false);
    assert.doesNotMatch(report!.evidence[0]!,new RegExp(marker));
    assert.match(report!.evidence[0]!,/<page-content untrusted>.*example title/s);
    chrome.tabs.get = (async () => ({...tab,url:"about:blank"})) as typeof previous;
    const blank = await withDocumentChange(1,"blank",undefined,"https://form.example/a","about:blank",false);
    assert.match(blank!.evidence[0]!,/about:blank/);
  } finally { chrome.tabs.get=previous; }
});

test("按键已经落下才停止时仍要释放它", async t => {
  const types: string[] = [];
  t.mock.method(chrome.debugger, "sendCommand", async (_:unknown, method:string, params:{type?:string}) => {
    if (method==="Input.dispatchKeyEvent") types.push(params.type!);
    return {};
  });
  const stop=()=>{ if (types.length) throw new Error("已停止"); };
  const guard=Object.assign(async()=>stop(),{kind:"write" as const,checkNow:stop,noteEffect(){}});
  await assert.rejects(pressKey({key:"Shift+Tab",tabId:1},"lead",guard));
  assert.equal(types.at(-1),"keyUp");
});

test("同级遮挡层应给出脱敏后的名称，不能当成目标祖先", async t => {
  const {explainRefusal} = await import("./input.js");
  const secret = "TestOnly-" + crypto.randomUUID();
  t.mock.method(chrome.debugger,"sendCommand", async (_:unknown, method:string, params:{backendNodeId?:number}) => {
    const blocker = {nodeId:"dialog",backendDOMNodeId:11,role:{value:"dialog"},name:{value:"说明 "+secret},parentId:"root"};
    if(method==="DOM.resolveNode")return {object:{objectId:"one"}};
    if(method==="Runtime.callFunctionOn")return {result:{objectId:"two"}};
    if(method==="DOM.describeNode")return {node:{backendNodeId:12}};
    if(method==="Accessibility.getPartialAXTree")return {nodes:params.backendNodeId===12
      ? [{nodeId:"child",parentId:"dialog",backendDOMNodeId:12,ignored:true},blocker]
      : [{nodeId:"target",backendDOMNodeId:10,parentId:"root"},blocker]};
    return {};
  });
  const detail=await explainRefusal(1,10,"目标被覆盖");
  assert.match(detail,/说明/);
  assert.ok(!detail.includes(secret));
});

test("上一轮导航坐标不传给同页下一轮任务", async () => {
  const { glowPage, dimPage, litInstances } = await import("../page-glow.js");
  const { installCursorSpots } = await import("../cursor-spot.js");
  let receive!: (message:unknown,sender:unknown,respond?:(m:unknown)=>void)=>void;
  Object.assign(chrome.runtime,{onMessage:{addListener:(listener:typeof receive)=>{receive=listener;}}});
  installCursorSpots();
  await glowPage("lead",1);
  const sender={id:"ext-test-id",tab:{id:1},frameId:0};
  const spots=[{id:[...litInstances(1).keys()][0],x:2,y:3}];
  receive({type:"CURSOR_SPOT_SAVE",spots},sender);
  await dimPage("lead");
  await glowPage("lead",1);
  let result:unknown=null;
  receive({type:"CURSOR_SPOT_TAKE"},sender,m=>{result=m;});
  assert.deepEqual(result,{spots:[]});
  await dimPage("lead");
});

test("网络清空时间在同次浏览器会话的后台重启后仍有效", async t => {
  const store:Record<string,unknown>={};
  t.mock.method(chrome.storage.session,"set",async (values:object)=>Object.assign(store, values));
  t.mock.method(chrome.storage.session,"get",async ()=>store);
  const origin=Date.now()-50_000;
  t.mock.method(chrome.debugger, "sendCommand", async (_:unknown, method:string) =>
    method === "Runtime.evaluate" ? {result:{value:{origin,rows:[["https://form.example/download","fetch",200,100,10,origin+1]]}}} : {});
  const instance = (name:string): Promise<typeof import("./network.js")> => import("./network.js?run="+name);
  const before=await instance("before");
  assert.equal((await before.network({tabId:1})).total,1);
  await before.network({tabId:1,clear:true});
  assert.equal((await before.network({tabId:1})).total,0);
  const after=await instance("after");
  assert.equal((await after.network({tabId:1})).total,0);
});

test("普通文字引用不占据重复控件的归属查询名额", async t => {
  const {readItems} = await import("./snapshot.js");
  const queried:number[]=[];
  t.mock.method(chrome.debugger,"sendCommand",async (_:unknown,m:string,p:{backendNodeId:number})=>{
    if(m==="Accessibility.queryAXTree") queried.push(p.backendNodeId);
    return {};
  });
  await readItems(1,[1,2,3,4,5,6,7,8,9],[],{byRef:new Map([[9,{item:42,from:0}]]),items:new Set([42])});
  assert.ok(queried.includes(42));
});

test("填写焦点在回车准备期间移走，不按键", async () => {
  keys.length=0;
  await assert.rejects(pressKey({key:"Enter",tabId:1},"lead",undefined,async()=>{throw new Error("焦点变了");}), /焦点变了/);
  assert.deepEqual(keys,[]);
});

test("读取网络错误码时页面已切换，不把旧地址重试到新页面", async t => {
  const {retryTransientErrorPage}=await import("./page-readiness.js");
  let url="https://example.org/first";
  t.mock.method(chrome.tabs,"get",async()=>({url,status:"complete"}));
  t.mock.method(chrome.debugger,"sendCommand",async (_:unknown,m:string)=>{
    if(m==="Runtime.evaluate") {url="https://example.org/user";return {result:{value:"ERR_CONNECTION_REFUSED"}};}
    return {};
  });
  const retried:string[]=[];
  Object.assign(chrome.tabs,{update:async(_:number,p:{url:string})=>{retried.push(p.url);}});
  await retryTransientErrorPage(1,url,{readiness:"error_page",waitMs:0},1);
  assert.deepEqual(retried,[]);
});

test("已送达与否未知的网页连接中断不自动重放", async t => {
  const {retryTransientErrorPage}=await import("./page-readiness.js");
  const url="https://example.org/done";
  t.mock.method(chrome.tabs,"get",async()=>({url,status:"complete"}));
  t.mock.method(chrome.debugger,"sendCommand",async (_:unknown,m:string)=>m==="Runtime.evaluate"?{result:{value:"ERR_EMPTY_RESPONSE"}}:{});
  const retried:string[]=[];
  Object.assign(chrome.tabs,{update:async(_:number,p:{url:string})=>{retried.push(p.url);}});
  await retryTransientErrorPage(1,url,{readiness:"error_page",waitMs:0},1);
  assert.deepEqual(retried,[]);
});

test("保存结果只按能识别的字段核对，恢复成空值也要提醒",async()=>{
  const { changedFieldsInPage, savedFieldId }=await import("./input.js");
  assert.equal(savedFieldId("loc=css:#name0"), "name0");
  assert.equal(savedFieldId("#name1"), "name1");
  assert.equal(savedFieldId("@2"), undefined);
  const prev=Object.getOwnPropertyDescriptor(globalThis,"document");
  const controls=["甲","乙"].map((value,i)=>({id:"name"+i,value, tagName:"INPUT", getAttribute:(attr:string)=>attr==="aria-label"?"姓名":null}));
  Object.defineProperty(globalThis,"document",{configurable:true,value:{querySelectorAll:()=>controls}});
  try{
    const row={name:"姓名",value:"甲",tabId:1};
    assert.deepEqual(changedFieldsInPage([row]),[]);
    assert.deepEqual(changedFieldsInPage([{...row,fieldId:"name0"}]),[]);
    controls[0]!.value="";
    assert.deepEqual(changedFieldsInPage([{...row,fieldId:"name0"}]),["姓名"]);
    assert.deepEqual(changedFieldsInPage([{...row,slot:"input:姓名#0"}]),["姓名"]);
    assert.deepEqual(changedFieldsInPage([{...row,value:"乙",slot:"input:姓名#1"}]),[]);
    controls.pop();
    assert.deepEqual(changedFieldsInPage([row]),["姓名"]);
  }finally{
    if(prev)Object.defineProperty(globalThis,"document",prev);
    else Reflect.deleteProperty(globalThis,"document");
  }
});

test("弹出会话的首次开页沿用发问窗口，不跟随新焦点",async()=>{
  const {openTab,getActiveTab}=await import("./tabs.js");
  const {rememberRequestWindow,executionKey}=await import("../state.js");
  const key=executionKey("popup-case");
  const tabs=chrome.tabs, oldQuery=tabs.query, oldCreate=tabs.create;
  let windowId:number|undefined;
  try {
    rememberRequestWindow("popup-case",43);
    Object.assign(tabs,{
      query:async(q:{windowId?:number})=>[{id:45,windowId:q.windowId??92,url:"https://example.com"}],
      create:async(opts:{windowId?:number})=>{windowId=opts.windowId;throw new Error("creation intercepted");},
    });
    assert.equal((await getActiveTab(key)).tab?.windowId,43);
    await assert.rejects(openTab({},key),/creation intercepted/);
    assert.equal(windowId,43);
  } finally {
    Object.assign(tabs,{query:oldQuery,create:oldCreate});
    rememberRequestWindow("popup-case");
  }
});

test("后台成员遇到付款保持拦截，不把自己的标签页切到前台", async()=>{
  const {stopBeforePay}=await import("../pay-stop.js");
  const {executionKey}=await import("../state.js");
  const api=globalThis.chrome;
  const prior={tabs:api.tabs,windows:api.windows};
  let activations=0;
  try {
    Object.assign(api,{tabs:{...api.tabs,get:async()=>({windowId:1,active:true}),update:async()=>{activations++}},windows:{get:async()=>({focused:true})}});
    await assert.rejects(stopBeforePay(1,"支付",5,5,executionKey("test","worker-7")), {heldReason:"pay"});
    assert.equal(activations,0);
    await assert.rejects(stopBeforePay(1,"支付",5,5,executionKey("test")), {heldReason:"pay"});
    assert.equal(activations,1);
  } finally {Object.assign(api,prior);}
});

test("同一栏交替使用编号与 CSS 定位时仍只核对末次写入",async()=>{
  const {savedFieldId,sameSavedField}=await import("./input.js");
  const field=(target:string,n:number)=>({name:"姓名",fieldId:savedFieldId(target),slot:"input:姓名#"+n});
  const first=field("@1",0), second=field("@2",1), renamed=field("loc=css:#name0",0);
  assert.ok(sameSavedField(first,renamed));
  assert.ok(sameSavedField(renamed,first));
  assert.equal(sameSavedField(renamed,second),false);
  assert.equal(sameSavedField(renamed,field("#other-form",0)),false);
});
