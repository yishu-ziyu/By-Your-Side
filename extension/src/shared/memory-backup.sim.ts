import assert from "node:assert/strict";
import test from "node:test";
import { backupFileName, collectBackup, parseBackup } from "./memory-backup.js";
import { checkMemoryRelations, upgradeLegacyRelations, type MemoryEntry } from "../../../shared/memory.js";

const parse = (documents:Record<string,string>) => parseBackup(JSON.stringify({format:"by-your-side-memory-backup",version:1,documents,storage:{}}));
const memories = JSON.stringify({format:3,rev:1,entries:[]});

test("恢复前检查文档内容，避免空对象或错误条目覆盖正常数据", () => {
  for (const [name,bad] of Object.entries({ memories:{format:3,entries:[{}]}, tasks:{format:1,tasks:[{}]}, "site-notes":{format:1,sites:{x:[{}]}}, "learned-operations":{format:1,operations:[{}]} })) {
    assert.equal(typeof parse({[name]:"{}"}),"string");
    assert.equal(typeof parse({[name]:JSON.stringify(bad)}),"string");
  }
});
test("旧备份只剔除已明确排除的文档", () => {
  const result = parse({memories,habits:"{}","pending-memory":"{}"});
  assert.ok(typeof result !== "string");
  assert.deepEqual(result.documents,{memories});
  assert.equal(typeof parse({memories,other:"{}"}),"string");
});
test("备份里的记忆关系对不上时，导入先修好，其他内容照常恢复", () => {
  const entry = (id:string,factId=id,replacedBy?:string,updatedAt=1) => ({id,factId,version:1,text:id,scope:{kind:"all"},sourceConversationId:"seed",createdAt:1,updatedAt,kind:"profile",useCount:0,formatVersion:3,...(replacedBy?{status:"replaced",replacedBy}:{status:"active"})});
  const tasks = JSON.stringify({format:1,tasks:[]});
  const restored = (...entries:unknown[]) => {
    const result = parse({memories:JSON.stringify({format:3,rev:7,entries}),tasks});
    assert.ok(typeof result !== "string");
    assert.equal(result.documents.tasks,tasks);
    const doc = JSON.parse(result.documents.memories!) as {rev:number;entries:MemoryEntry[]};
    assert.equal(doc.rev,7);
    checkMemoryRelations(doc.entries);
    return doc.entries.map(e => [e.id,e.factId,e.status]);
  };
  assert.deepEqual(restored(entry("a","f"),entry("b","f",undefined,9)),[["a","f","replaced"],["b","f","active"]]);
  assert.deepEqual(restored(entry("a","f","gone"),entry("b","f")),[["a","f","invalid"],["b","f","active"]]);
  assert.deepEqual(restored(entry("a","f","b"),entry("b","g")),[["a","f","invalid"],["b","g","active"]]);
  assert.deepEqual(restored(entry("a","f","b"),entry("b","f")),[["a","f","replaced"],["b","f","active"]]);
});
test("同一秒产生的两个安装标识分别保留", () => {
  assert.notEqual(backupFileName(10001),backupFileName(10002));
});

test("一条读不懂的旧任务不会让备份一直失败", async t => {
  const good = {id:"t1",conversationId:"c1",goal:"订票",revisions:[],hosts:[],outcome:"complete",summary:"好了",unfinished:[],startedAt:1,endedAt:2};
  const stored = new Map<string,unknown>([["memories",memories],["tasks",JSON.stringify({format:1,tasks:[good,{...good,id:"t2",goal:"长".repeat(601)}]})]]);
  const request = <T,>(result:T) => { const r = {result,onsuccess:null as null|(()=>void),onerror:null}; queueMicrotask(() => r.onsuccess?.()); return r; };
  const db = { transaction: () => { const tx = {oncomplete:null as null|(()=>void),objectStore:() => ({getAllKeys:() => request([...stored.keys()]),getAll:() => request([...stored.values()])})}; setTimeout(() => tx.oncomplete?.(),5); return tx; }, close() {} };
  const saved = ["chrome","navigator","indexedDB"].map(name => [name,Object.getOwnPropertyDescriptor(globalThis,name)] as const);
  t.after(() => { for (const [name,value] of saved) if (value) Object.defineProperty(globalThis,name,value); else Reflect.deleteProperty(globalThis,name); });
  Object.defineProperty(globalThis,"indexedDB",{configurable:true,value:{open:() => request(db)}});
  Object.defineProperty(globalThis,"navigator",{configurable:true,value:{locks:{request:(_:string,run:() => unknown) => run()}}});
  Object.defineProperty(globalThis,"chrome",{configurable:true,value:{runtime:{getManifest:() => ({version:"0"})},storage:{local:{get:async () => ({})}}}});
  const backup = await collectBackup();
  assert.deepEqual((JSON.parse(backup.documents.tasks!) as {tasks:{id:string}[]}).tasks.map(task => task.id),["t1"]);
  assert.equal(backup.documents.memories,memories);
  const lost = String(stored.get("tasks"));
  stored.set("tasks",JSON.stringify({format:1,tasks:[{...good,goal:"长".repeat(601)}]}));
  await assert.rejects(collectBackup(),/保留上一份备份/);
  stored.set("tasks",JSON.stringify({format:1,tasks:[]}));
  assert.deepEqual((JSON.parse((await collectBackup()).documents.tasks!) as {tasks:unknown[]}).tasks,[]);
  stored.set("tasks",lost);
  const older = parse({memories,tasks:String(stored.get("tasks"))});
  assert.ok(typeof older !== "string");
  assert.deepEqual(older.documents,backup.documents);
});

test("替换链很长的坏备份也能很快修好", () => {
  const entry = (i:number) => ({id:"m"+i,factId:"f",version:1,text:"t",scope:{kind:"all"},sourceConversationId:"seed",createdAt:i,updatedAt:i,kind:"profile",useCount:0,formatVersion:3,...(i<9999?{status:"replaced",replacedBy:"m"+(i+1)}:{status:"active"})});
  const started = performance.now();
  for (const format of [3,2]) {
    const entries = [...Array.from({length:10_000},(_,i) => entry(i)),{...entry(9999),id:"extra",updatedAt:1}].map(({factId,formatVersion,...rest}) => format === 3 ? {...rest,factId,formatVersion} : {...rest,formatVersion:2});
    const result = parse({memories:JSON.stringify({format,rev:1,entries})});
    assert.ok(typeof result !== "string");
    const read = (JSON.parse(result.documents.memories!) as {entries:MemoryEntry[]}).entries;
    checkMemoryRelations(format === 3 ? read : upgradeLegacyRelations(read.map(item => ({...item,factId:item.id,formatVersion:3}))));
  }
  assert.ok(performance.now()-started < 8000);
});
