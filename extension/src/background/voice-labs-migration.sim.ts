import test from "node:test";
import assert from "node:assert/strict";
import { migrateVoiceLabs } from "./voice-labs-migration.js";
import { PTT_LAB_KEY, VOICE_CHAT_LAB_KEY } from "../shared/voice-labs.js";
import { INPROC_VOICE_KEY } from "../inproc/shared.js";
import { PTT_KEY } from "../shared/ptt.js";

test("迁移只恢复明确使用过的网页语音，不用共享服务配置猜测快捷键",async t=>{
  const before = Object.getOwnPropertyDescriptor(globalThis,"chrome");
  t.after(()=>{ if(before) Object.defineProperty(globalThis,"chrome",before); else Reflect.deleteProperty(globalThis,"chrome"); });
  const migrate = async (old: Record<string,unknown>, used: boolean) => {
    const data={...old};
    Object.assign(globalThis,{chrome:{storage:{local:{get:async()=>({...data}),set:async(patch:object)=>Object.assign(data,patch)}}}});
    await migrateVoiceLabs(async()=>used);
    return data;
  };
  assert.equal((await migrate({},true))[PTT_LAB_KEY],true);
  assert.equal((await migrate({[PTT_LAB_KEY]:false},true))[PTT_LAB_KEY],false);
  assert.equal((await migrate({[INPROC_VOICE_KEY]:"configured"},false))[PTT_LAB_KEY],false);
  assert.equal((await migrate({[PTT_KEY]:"AltRight"},false))[PTT_LAB_KEY],true);
  assert.equal((await migrate({},true))[VOICE_CHAT_LAB_KEY],false);
  const data: Record<string,unknown>={};
  Object.assign(globalThis,{chrome:{storage:{local:{get:async()=>({...data}),set:async(patch:object)=>Object.assign(data,patch)}}}});
  await migrateVoiceLabs(async()=>{throw Error("history unavailable")});
  assert.equal(PTT_LAB_KEY in data,false);
  await migrateVoiceLabs(async()=>true);
  assert.equal(data[PTT_LAB_KEY],true);
});
