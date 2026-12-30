import {strict as assert} from "node:assert";
import test from "node:test";
import { wrapPageContent } from "../../shared/untrusted.js";
import { FRESH_OBSERVATION_HEADER,ReadEvidence } from "./read-evidence.js";
import { memoReviewScope } from "../../shared/memo-scope.js";
import { GoalLedger } from "./goal-ledger.js";
import { seenThisRun } from "./fact-check.js";

const memo={url:"https://v.flomoapp.com/mine",tabId:35,title:"合成笔记"};
const form={url:"https://example.org/forms/1",tabId:88,title:"登记表单"};
const article={url:"https://example.org/articles/2",tabId:80,title:"一篇文章"};
const block=(page:typeof memo,text:string)=>[FRESH_OBSERVATION_HEADER,"[observation]",wrapPageContent(text,page)].join("\n");

test("改口后按页过滤历史读数、事实材料和引用，不改动原始记录与表单",()=>{
  const turns=["请总结笔记正文；核对登记表单；另看文章正文"];
  const filter=new ReadEvidence(()=>memoReviewScope(turns,[memo,form,article]));
  const old=block(memo,"旧笔记原文不应再带入"),allowed=block(form,"可用表单字段"),hidden=block(article,"不能复用的文章正文");
  const many=block(memo,"取了13条"),two=block(memo,"仅两条结构");
  const history=[{role:"user",content:"用户要求\n"+[old,allowed,hidden].join("\n")},{role:"user",content:[{type:"text",text:many+"\n"+two}]}];
  const original=JSON.stringify(history);
  const source={id:"s1234abcd",text:"旧笔记原文不应再带入",from:memo.url};
  const sources=new Map([[source.id,source]]);
  const ledger=new GoalLedger(sources,filter);
  ledger.record("page_at_start",old);
  ledger.recordWholeSource(memo.url,source.text);
  filter.issuedPage(memo,undefined,old);
  filter.issuedPage(memo,13,many);
  filter.issuedPage(memo,2,two);
  assert.equal(filter.sources(sources),sources);
  turns.push("最近十三条笔记，不要再读取笔记正文，只统计前两条","文章只看标题");
  const seen=seenThisRun(filter.messages(history),"用户要求");
  assert.match(seen.text,/可用表单字段/);
  assert.match(seen.text,/仅两条结构/);
  assert.doesNotMatch(seen.text,/旧笔记|取了13条|文章正文/);
  assert.equal(filter.sources(sources).get(source.id),undefined);
  assert.equal(JSON.stringify(history),original);
  const check=ledger.input({snapshot:null,goal:"核对",requestStartedAt:0,copies:[],files:[],lastReply:'<cite source="s1234abcd" anchor="旧笔记原文">摘录</cite>',tabId:35,page:null,userTookOver:false});
  assert.doesNotMatch(JSON.stringify(check),/旧笔记原文不应再带入/);
  assert.equal(check.sourceCitations?.documents.length,0);
  turns.push("现在允许读取笔记正文");
  assert.equal(filter.sources(sources).get(source.id),source);
  assert.equal(filter.visible(old),old);
});

test("正文仍获准但从十三条收窄到两条，先前的整段引用窗口不能被重用",async()=>{
  const {automaticReadScope}=await import("../../shared/memo-scope.js");
  const turns=["校对最近十三条笔记的正文"];
  const filter=new ReadEvidence(()=>automaticReadScope(turns));
  const earlier={id:"s1234aaaa",from:memo.url,text:"前十三条中的第七条是旧窗口内容"};
  const current={id:"s1234bbbb",from:memo.url,text:"只包含前两条的新窗口内容"};
  const all=new Map([[earlier.id,earlier],[current.id,current]]);
  const source=(x:typeof earlier)=>block(memo,`[source:${x.id}] ${x.text}`);
  filter.issuedSource(memo,earlier.text);
  filter.issuedPage(memo,"text:13",source(earlier));
  assert.equal(filter.sources(all).get(earlier.id),earlier);
  turns.push("改为只校对前两条笔记的正文");
  filter.issuedSource(memo,current.text);
  filter.issuedPage(memo,"text:2",source(current));
  assert.equal(filter.sources(all).get(earlier.id),undefined);
  assert.equal(filter.sources(all).get(current.id),current);
  assert.equal(filter.visible(source(earlier)),"");
  assert.equal(filter.visible(source(current)),source(current));
  assert.equal(all.size,2);
});

test("同一范围、同一网页的重复索引只带一次，保留改口文字及变化后的读数",()=>{
  const view=new ReadEvidence(()=>({rows:13,otherTitle:false}));
  const first=block(memo,"同一批十三条结构"), changed=block(memo,"第十三条的图片数变了");
  view.issuedPage(memo,13,first);
  view.issuedPage(memo,13,changed);
  const history=[{role:"user",content:"只看数量\n"+first},{role:"user",content:"不要再读取笔记正文\n"+first},{role:"user",content:changed}];
  const visible=view.messages(history);
  assert.equal(visible[0]?.content.trim(),"只看数量");
  assert.equal(visible[1]?.content,history[1]?.content);
  assert.equal(visible[2]?.content,changed);
  assert.ok(history[0]?.content.includes(first));
  assert.equal(view.messages(visible)[1]?.content,visible[1]?.content);
});

test("核对等待时收到新的许可、条数或页面限制，之前的校对批次作废",()=>{
  const turns=["核对最近十三条笔记的图片数，不读正文"];
  const view=new ReadEvidence(()=>memoReviewScope(turns));
  for(const change of ["改为只统计前两条","现在允许读取笔记正文","另一页文章只看标题"]) {
    const valid=view.watch();
    assert.equal(valid(),true);
    turns.push(change);
    assert.equal(valid(),false,change);
  }
});

test("三条图片计数后只允许前两条正文，沿用已取得的计数，不复用第三条正文",async()=>{
  const {automaticReadScope}=await import("../../shared/memo-scope.js");
  const turns=["只统计最近三条笔记的图片数，不读正文。"];
  const evidence=new ReadEvidence(()=>automaticReadScope(turns));
  const counts=block(memo,"图片数 2、0、3");
  const extra=block(memo,"第三条的旧正文");
  const both=block(memo,"第一、二条正文");
  evidence.issuedPage(memo,3,counts);
  evidence.issuedPage(memo,"text:3",extra);
  evidence.issuedPage(memo,"text:2",both);
  turns.push("只读前两条笔记的正文，请校对里面的错别字，列出错误及正确写法。");
  assert.equal(automaticReadScope(turns).textRows,2);
  assert.equal(evidence.visible(counts),counts);
  assert.equal(evidence.visible(extra),"");
  assert.equal(evidence.visible(both),both);
  turns.push("改为只统计前两条，不读正文");
  assert.equal(evidence.visible(counts),"");
  assert.equal(evidence.visible(both),"");
  turns.splice(1,2,"改成只读前两条笔记的正文");
  assert.equal(evidence.visible(counts),"");
});

test("重启后保留获准工具的作者证据，不把撤回的自动观察算作读过",async()=>{
  const {goalCheckRecord}=await import("./goal-check.js");
  const view=new ReadEvidence(()=>({rows:2,otherTitle:false}));
  const history=[
    {role:"toolResult",toolName:"snapshot",content:"Authors: Alice B. Johnson, Élodie Dupont, Sean O’Connor."},
    {role:"user",content:block(memo,"Former authors: Heidi Reed, Norman Miller, Carla Santos.")},
  ];
  const ledger=new GoalLedger(undefined,view);
  ledger.restore(history);
  const result=(lastReply:string)=>goalCheckRecord(ledger.input({snapshot:null,goal:"核对文章作者，同时只统计前两条笔记的图片数，不读笔记正文",requestStartedAt:0,copies:[],files:[],lastReply,tabId:71,page:{title:"文章",url:article.url,text:"正文暂时折叠"},userTookOver:false})).notInReads;
  assert.deepEqual(result("Authors: Alice Johnson, Elodie Dupont, Sean O'Connor."),[]);
  assert.deepEqual(result("Former authors: Heidi Reed, Norman Miller, Carla Santos."),["Heidi Reed","Norman Miller","Carla Santos"]);
});

test("新生成与历史里的讨论材料都按当前许可筛选，保留表单引文及用户自己说的话",async()=>{
  const {ProductContext}=await import("./product-context.js");
  const {RUN_CONTEXT_HEADER}=await import("./context-fit.js");
  const {automaticReadScope}=await import("../../shared/memo-scope.js");
  const items=[
    {id:"s1234abcd",from:memo.url,text:"第七条笔记的合成引文只供校对。"},
    {id:"s4321abcd",from:form.url,text:"表单上的合成说明文字仍然有效。"},
  ];
  const sources=new Map(items.map(x=>[x.id,x]));
  const turns=["校对最近十三条笔记的正文，同时核对表单"];
  const view=new ReadEvidence(()=>automaticReadScope(turns),sources);
  view.issuedSource(memo,items[0]!.text);
  const cites=items.map((x,i)=>'<cite source="'+x.id+'" anchor="'+x.text+'">摘录'+i+'</cite>').join("");
  const user="我写下的原话需要保留";
  const product=new ProductContext();
  product.sources=sources;
  product.reads=view;
  const handlers=new Map<string,Function>();
  product.extension()({on:(name:string,fn:Function)=>handlers.set(name,fn),getAllTools:()=>[],getActiveTools:()=>[]} as never);
  product.bind(()=>({goal:turns.at(-1),conversationContext:{recentTurns:[{role:"user",text:turns[0]},{role:"assistant",text:cites},{role:"user",text:user}]}} as never));
  const project=async()=>RUN_CONTEXT_HEADER+"\n\n"+(await handlers.get("before_agent_start")!({systemPrompt:""})).message.content;
  const original=await project();
  assert(original.includes(items[0]!.text));
  turns.push("现在只统计前两条笔记，不读正文");
  const current=await project();
  const history=[{role:"user",content:original},{role:"assistant",content:cites},{role:"user",content:user}];
  const visible=view.messages(history);
  for (const text of [current,visible[0]!.content,visible[1]!.content]){
    assert(!text.includes(items[0]!.text));
    assert(text.includes(items[1]!.text));
    assert(text.includes("摘录0"));
  }
  assert.equal(visible[2]!.content,user);
  assert.equal(history[0]!.content,original);
  turns.push("现在允许读笔记正文");
  assert.equal(automaticReadScope(turns).textRows,2);
  assert(!(await project()).includes(items[0]!.text));
  turns.push("改为校对最近十三条笔记的正文");
  assert.equal(automaticReadScope(turns).textRows,13);
  assert((await project()).includes(items[0]!.text));
});

test("投影已撤销的引用时只去掉来源属性，保留标签、独立来源和代码示例",()=>{
  const hidden={id:"s1234abcd",from:memo.url,text:"第七条笔记的合成摘录"};
  const kept={id:"sabcde123",from:form.url,text:"完整保留表单的来源"};
  const view=new ReadEvidence(()=>({rows:2,otherTitle:false}),new Map([[hidden.id,hidden],[kept.id,kept]]));
  const node='<cite node="figure" source="s1234abcd" anchor="第七条笔记的合成摘录"></cite>';
  const formRef='<cite source="sabcde123" anchor="完整保留表单的来源">登记</cite>';
  const prose='<cite source="s1234abcd" anchor="第七条笔记的合成摘录">比较</cite>';
  assert.equal(view.assistantText(prose+node+formRef),"比较"+formRef);
  assert.equal(view.assistantText(node.replace("></cite>","/>")),"");
  const example="模板："+"`"+prose+"`";
  assert.equal(view.assistantText(example),example);
});

test("图文引用共用相同的属性解析，撤回后引号与空格写法不影响来源过滤",()=>{
  const source={id:"s1234abcd",from:memo.url,text:"第七条笔记中的旧合成摘录"};
  const keep={id:"s66667777",from:form.url,text:"另一张表单的合成摘录"};
  const view=new ReadEvidence(()=>({rows:2,otherTitle:false}),new Map([[source.id,source],[keep.id,keep]]));
  for(const tag of [
    "<cite node='tip' source='s1234abcd' anchor='第七条笔记中的旧合成摘录'></cite>",
    '<cite node = "tip" source = "s1234abcd" anchor = "第七条笔记中的旧合成摘录"></cite>',
    "<cite source='s1234abcd' node='tip' anchor='第七条笔记中的旧合成摘录' />",
  ]) {
    assert.equal(view.assistantText(tag),"");
    const permitted=tag.replace(source.text,keep.text).replace(source.id,keep.id);
    assert.equal(view.assistantText(permitted),permitted);
  }
});

test("讨论摘要、历史摘要和核对上下文都不重新展开已撤回的图中引文",async()=>{
  const { ProductContext }=await import("./product-context.js");
  const { RUN_CONTEXT_HEADER }=await import("./context-fit.js");
  const source={id:"s44445555",from:memo.url,text:"之前校对的第七条笔记内容"};
  const store=new Map([[source.id,source]]);
  const view=new ReadEvidence(()=>({rows:2,otherTitle:false}),store);
  const answer='<sketch id="old" name="前一次摘录" />\n<cite node="old" source="s44445555" anchor="'+source.text+'"></cite>';
  const goal="只统计前两条笔记的图片，不读正文";
  const snapshot={goal,conversationContext:{recentTurns:[{role:"user",text:"校对笔记"},{role:"assistant",text:answer},{role:"user",text:goal}]}} as never;
  const owner=new ProductContext();
  owner.sources=store;
  owner.reads=view;
  owner.bind(()=>snapshot);
  const hooks=new Map<string,Function>();
  owner.extension()({on:(name:string,fn:Function)=>hooks.set(name,fn),getAllTools:()=>[],getActiveTools:()=>[]} as never);
  const current=(await hooks.get("before_agent_start")!({systemPrompt:""})).message.content;
  const historic=RUN_CONTEXT_HEADER+"\n"+JSON.stringify({task:{goal},conversationHistory:[],discussion:{lastReply:answer,excerpts:[]}});
  const restored=view.messages([{role:"user",content:historic}])[0]!.content;
  const check=new GoalLedger(store,view).input({snapshot,goal,requestStartedAt:0,copies:[],files:[],lastReply:answer,tabId:memo.tabId,page:null,userTookOver:false});
  for(const text of [current,restored,JSON.stringify(check)]){
    assert(text.includes("前一次摘录"));
    assert(!text.includes(source.text));
  }
});

test("引文中的代码片段不打断引用；外层代码块内的示例仍原样保留", async()=>{
  const { citationEvidence }=await import("./answer-sources.js");
  const inline=String.fromCharCode(96);
  const source={id:"s1234abcd",from:memo.url,text:"合成笔记说明使用 "+inline+"Widget"+inline+" 组件显示提示。"};
  const store=new Map([[source.id,source]]);
  const turns=["校对笔记的正文"];
  const view=new ReadEvidence(()=>memoReviewScope(turns),store);
  const cite='<cite node="tip" source="'+source.id+'" anchor="'+source.text+'"></cite>';
  const answer='<sketch id="tip" name="提示" />\n'+cite;
  assert.equal(citationEvidence(answer,store).documents[0]?.id,source.id);
  assert.equal(view.assistantText(answer),answer);
  turns.push("不要再读取笔记正文");
  assert.equal(view.assistantText(answer),'<sketch id="tip" name="提示" />\n');
  for(const fence of [inline.repeat(3),"~~~"]){
    const demo=fence+"\n"+cite+"\n"+fence;
    assert.equal(view.assistantText(demo+"\n"+cite),demo+"\n");
  }
  const prose='<cite source="'+source.id+'" anchor="'+source.text+'">摘录</cite>';
  assert.equal(view.assistantText(prose),"摘录");
});

test("行中围栏符号不会遮掉后续引文，示例里的同类短标记不会提前结束代码块",async()=>{
  const {filterSourceCites}=await import("../../shared/answer-source.js");
  const hide=(v:string)=>filterSourceCites(v,()=>false);
  for(const fence of ["~~~",String.fromCharCode(96).repeat(3)]){
    const cite='<cite source="s1234abcd" anchor="旧摘录含 '+fence+' 标记">标签</cite>';
    const prose="说明使用 "+fence+" 作为分隔符。\n";
    assert.equal(hide(prose+cite),prose+"标签");
    for(const newline of ["\n","\r\n"]){
      const code=["  "+fence+fence+"ts",cite,fence,cite," "+fence+fence+"  ",""].join(newline);
      assert.equal(hide(code+cite),code+"标签");
      assert.equal(hide(code+cite+newline+code),code+"标签"+newline+code);
    }
  }
});
