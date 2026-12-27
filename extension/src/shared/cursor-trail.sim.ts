import assert from "node:assert/strict";
import test from "node:test";
import { isReplayRequest } from "./cursor-trail.js";

test("讨论回放记录、视频和故障时，不会被回放鼠标轨迹的快捷命令吞掉",()=>{
  for(const text of ["如果一共回放 40 个故障，拦下 32 个，拦截率是多少？","解释上一次回放为什么失败","不要回放","Replay the video at 2x", "上次的报告我想再看一遍"]) {
    assert.equal(isReplayRequest(text),false,text);
  }
  for(const text of ["回放","回放一下刚才的操作","帮我回放上一遍操作。","把刚才的操作再演一遍","please replay the last action","Replay"]) {
    assert.equal(isReplayRequest(text),true,text);
  }
});
