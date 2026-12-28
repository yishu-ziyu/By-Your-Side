import assert from "node:assert/strict";
import test from "node:test";
import { watchSelfUse, SELF_USE_KEY } from "./self-use.js";

test("模拟用户模式到点立刻通知，延期后旧定时器失效",async t=>{
  t.mock.timers.enable({apis:["Date","setTimeout"],now:1000});
  const before = Object.getOwnPropertyDescriptor(globalThis,"chrome");
  let change!: (changes:Record<string,{newValue:unknown}>,area:string)=>void;
  Object.defineProperty(globalThis,"chrome",{configurable:true,value:{storage:{
    local:{get:async()=>({[SELF_USE_KEY]:{until:2000}})}, onChanged:{addListener:(fn:typeof change)=>{change=fn;}},
  }}});
  t.after(()=>{if(before) Object.defineProperty(globalThis,"chrome",before); else Reflect.deleteProperty(globalThis,"chrome");});
  const states:boolean[]=[];
  const active=watchSelfUse(value=>states.push(value));
  await Promise.resolve();
  change({[SELF_USE_KEY]:{newValue:{until:3000}}},"local");
  t.mock.timers.tick(1000);
  assert.ok(active() && states.at(-1));
  t.mock.timers.tick(1000);
  assert.equal(active(),false);
  assert.equal(states.at(-1),false);
});
