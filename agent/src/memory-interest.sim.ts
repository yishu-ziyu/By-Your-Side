import assert from "node:assert/strict";
import { test } from "node:test";
import { memoryDocument } from "../../scripts/acceptance/fixtures/memory-document.js";
import { MemoryRuntime } from "./memory-runtime.js";
import { MemoryStore } from "./memory-store.js";

test("一句话里要记两个兴趣：两个都存下，同一个不重复存，写错的可以改了再记", async () => {
  const store = new MemoryStore(memoryDocument());
  const runtime = new MemoryRuntime(store, "c", () => {}, undefined as never);
  runtime.beginUserTurn("我对命令行工具、向量数据库和对象存储都感兴趣，帮我记下来", { tabId: 1, title: "", url: "https://a.example/" } as never, []);
  const note = (topic: string) => runtime.tools()[0]!.execute("c", { action: "interest", topic }, new AbortController().signal, undefined, undefined as never);
  await assert.rejects(note("见 https://a.example/"), /INVALID_ARGUMENT/);
  await Promise.all([note("命令行工具"), note("命令行工具")]);
  await note("向量数据库");
  await note("对象存储");
  assert.deepEqual((await store.list()).map(entry => entry.text).sort(), ["对向量数据库感兴趣", "对命令行工具感兴趣", "对对象存储感兴趣"].sort());
});

test("原话带敏感内容时不把原话存作兴趣来源",async()=>{
  const store=new MemoryStore(memoryDocument());
  const runtime=new MemoryRuntime(store,"c",()=>{},undefined as never);
  runtime.beginUserTurn("帮我记下来，API key 的保管办法",{tabId:1,title:"",url:"https://a.example/"} as never,[]);
  await runtime.tools()[0]!.execute("c",{action:"interest",topic:"开发工具"},new AbortController().signal,undefined,undefined as never);
  assert.deepEqual(await store.list(),[]);
});
