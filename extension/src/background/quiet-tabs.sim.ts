import assert from "node:assert/strict";
import test from "node:test";

test("并发后台静音记录不丢失，浏览器旧会话里的标签编号不会影响当前页", async () => {
  const key = "sideagent_quieted_tabs";
  const store: Record<string, number[]> = {};
  let activate!: (info: { tabId: number }) => void;
  const tabs = [1,2,3,4].map(id => ({id,active:false,mutedInfo:{muted:id===4}}));
  const noop = { addListener() {} };
  Object.assign(globalThis, {chrome: {
    tabs: {
      onUpdated: noop, onRemoved: noop, onActivated:{addListener(fn:typeof activate) { activate=fn; }},
      query: async()=>tabs, get: async (id:number)=>tabs[id-1],
      update: async (id:number, changes:{muted:boolean})=>{ tabs[id-1]!.mutedInfo.muted=changes.muted; },
    },
    storage: {
      session: {get: async()=>structuredClone(store), set: async(v:object)=>Object.assign(store,v)},
      local: {get: async()=>({[key]:[3]}), set:async()=>{}},
    },
  }});
  const { installQuietTabs, quietIfBackground } = await import("./quiet-tabs.js");
  installQuietTabs();
  await Promise.all([1,2,4].map(quietIfBackground));
  assert.deepEqual(tabs.map(t=>t.mutedInfo.muted), [true,true,false,true]);
  assert.deepEqual(store[key], [1,2]);
  Object.assign(tabs[1]!.mutedInfo, {reason:"user"});
  activate({tabId:2});
  activate({tabId:1});
  await quietIfBackground(4);
  assert.deepEqual(tabs.map(t=>t.mutedInfo.muted), [false,true,false,true]);
});
