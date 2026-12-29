import assert from "node:assert/strict";
import test from "node:test";
import { withOperationOrigin } from "./operation-navigation.js";

test("站点做法发出导航前只放行本标签页的精确来源；退出后移除规则",async t=>{
  const before=Object.getOwnPropertyDescriptor(globalThis,"chrome");
  t.after(()=>{if(before) Object.defineProperty(globalThis,"chrome",before);else Reflect.deleteProperty(globalThis,"chrome");});
  type Rule=chrome.declarativeNetRequest.Rule;
  const rules = new Map<number,Rule>();
  let fail = false,failClear=false;
  const dnr={getSessionRules:async()=>[],updateSessionRules:async({addRules,removeRuleIds}:{addRules?:Rule[],removeRuleIds?:number[]})=>{
    if (failClear && removeRuleIds) {failClear=false;throw Error("remove");}
    if (fail && addRules) throw Error("无法设定");
    for (const id of removeRuleIds??[]) rules.delete(id);
    for (const rule of addRules??[]) rules.set(rule.id,rule);
  }};
  Object.assign(globalThis,{chrome:{declarativeNetRequest:dnr}});
  const site="https://example.org:8443";
  await assert.rejects(withOperationOrigin(42,site,site+"/begin",async()=>{
    assert.equal(rules.size,2);
    const allow=[...rules.values()].find(r=>r.action.type==="allow")!;
    const block=[...rules.values()].find(r=>r.action.type==="block")!;
    assert.deepEqual(block.condition.tabIds,[42]);assert.deepEqual(block.condition.resourceTypes,["main_frame"]);
    assert.ok(allow.priority! > block.priority!);
    const re=new RegExp(allow.condition.regexFilter!);
    assert.ok(re.test(site+"/next"));
    for(const s of ["https://example.org/","https://new.example.org:8443/","http://example.org:8443/","https://example.org:84433/"])assert.equal(re.test(s),false);
    await assert.rejects(withOperationOrigin(42,site,site,async()=>null));
    throw Error("abandoned");
  }),/abandoned/);
  assert.equal(rules.size,0);
  let dispatched=false;
  failClear=true;
  await withOperationOrigin(44,site,site,async()=>null);
  assert.equal(rules.size,0);
  fail=true;
  await assert.rejects(withOperationOrigin(43,site,site+"/",async()=>{dispatched=true;}));
  assert.equal(dispatched,false);
});
