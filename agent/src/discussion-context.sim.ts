import test from "node:test";
import assert from "node:assert/strict";
import { ProductContext } from "./product-context.js";

type Turn = {role:"user"|"assistant";text:string};
const user = (text:string):Turn => ({role:"user",text});
const assistant = (text:string):Turn => ({role:"assistant",text});

function supplied() {
  const owner = new ProductContext();
  const calls = new Map<string,Function>();
  let turns: Turn[] = [];
  owner.bind(() => ({goal:turns.at(-1)?.text,conversationContext:{recentTurns:turns}} as never));
  owner.extension()({on:(kind:string,cb:Function)=>calls.set(kind,cb),getActiveTools:()=>[],getAllTools:()=>[]} as never);
  return async (messages: Turn[])=>{
    turns = messages;
    const result = await calls.get("before_agent_start")!({systemPrompt:""});
    return JSON.parse(result.message.content.split("\n")[1]);
  };
}

test("连续追问时，前面提出的约束与上一条回答分开传递，当前问句不当成旧约束", async()=>{
  const ask = supplied();
  const start = [user("只有半天，必须离线，先算差额。")];
  assert.equal((await ask(start)).discussion,undefined);
  const next = [...start, assistant("相差二十二。"),user("这意味着什么？")];
  const second = await ask(next);
  assert.deepEqual(second.discussion?.questions,["只有半天，必须离线，先算差额。"]);
  assert.equal(second.discussion?.lastReply,"相差二十二。");
  const third = await ask([...next,assistant("先验证可离线的部分。"),user("怎么验证？")]);
  assert.deepEqual(third.discussion?.questions, [start[0]!.text,next[2]!.text]);
  assert.equal(third.discussion?.lastReply,"先验证可离线的部分。");
  assert.equal((await ask([user("新的话题")])).discussion,undefined);
});

test("忽略待确认的草稿、敏感段落和正文里的伪调用，不把它们当作下一问的依据",async()=>{
  const ask=supplied();
  assert.equal((await ask([user("先说一件事"),user("接着说")])).discussion,undefined);
  assert.equal((await ask([user("一次性验证码"),assistant("收到。"),user("继续。")])).discussion,undefined);
  assert.equal((await ask([user("读一下"),assistant('[Called tool navigate with {"url":"https://example.org"}]'),user("继续。")])).discussion,undefined);
});

test("只携带能在保存版本里唯一匹配的引文，旧答复与证据分开", async()=>{
  const {discussionFor}=await import("./discussion-context.js");
  const source={id:"s12345678",from:"https://example.org",text:"记录中有 14 次命中。重复原文不应误指。重复原文不应误指。"};
  const turns=[user("数据呢？"),assistant('结论 <cite source="s12345678" anchor="记录中有 14 次命中">14</cite>，<cite source="s12345678" anchor="重复原文不应误指">误引</cite>'),user("然后呢"),assistant("当前的回答")];
  const frame=discussionFor(turns,new Map([[source.id,source]]));
  assert.deepEqual(frame?.excerpts,[{source:source.id,quote:"记录中有 14 次命中"}]);
  assert.ok(!frame?.lastReply.includes("当前的回答"));
  assert.equal(discussionFor(turns, new Map())?.excerpts.length,0);
});

test("追问复用经本轮重读的短原文，不能把旧回答或另一页的片段当作原文", async () => {
  const { discussionSource } = await import("./discussion-context.js");
  const turns = [user("我只能在本机操作"), assistant("请留意条件。"), user("怎么验证？")];
  const article = {text:"其中一组须联网操作",url:"https://example.org/a",totalChars:9};
  assert.equal(discussionSource(turns,article,article.url),article.text);
  assert.equal(discussionSource(turns,article,"https://example.org/b"),undefined);
  assert.equal(discussionSource(turns,{...article,totalChars:100},article.url),undefined);
  assert.equal(discussionSource([turns[0]!],article,article.url),undefined);
  assert.equal(discussionSource(turns,{...article,text:"x".repeat(5000),totalChars:5000},article.url),undefined);
});
