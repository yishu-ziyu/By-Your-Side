import assert from "node:assert/strict";
import test from "node:test";
import {assertTransferable, protectedResult} from "./page-transfer.js";
import {confirmCopy} from "./send-confirm-copy.js";

test("跨页的敏感值不能进入目标页，普通编号和换行仍可复制",()=>{
  for(const s of ["验证码：123456","登录密码：示例口令","TestOnly-" + crypto.randomUUID(),"[redacted]"]) {
    assert.throws(()=>assertTransferable(s),/敏感/);
  }
  assert.doesNotThrow(()=>assertTransferable("订单编号 891012\n\n\n数量 123456"));
  const orderId = "CN" + Date.now();
  const trackingNumber = "1Z" + Date.now() + "AA";
  for (const text of ["订单编号：" + orderId, "tracking " + trackingNumber, new Date().toISOString()]) {
    assert.doesNotThrow(()=>assertTransferable(text));
    assert.equal(protectedResult("label",text),text);
  }
  assert.equal(protectedResult("orderId",orderId),orderId);
  assert.equal(protectedResult("trackingNumber",trackingNumber),trackingNumber);
  assert.equal(protectedResult("password",orderId),"[redacted]");
  const object=JSON.parse(JSON.stringify({nested:{password:"sample",total:72},title:"第 2 部分",one:"验证码：123456"},protectedResult));
  assert.equal(object.nested.password,"[redacted]");
  assert.equal(object.nested.total,72);
  assert.equal(object.title,"第 2 部分");
  assert.equal(object.one,"[redacted]");
});

test("语音跨站填写显示来源、目标和字数，与提交分开",()=>{
  const details=confirmCopy({kind:"fill",host:"target.example",recipient:"source.example",label:"备注",content:"15 个字符"});
  assert.match(details.headline,/target.example/);
  assert.match(details.headline,/source.example/);
  assert.match(details.impact!,/备注/);
  assert.match(details.impact!,/15/);
  assert.equal(details.yes,"允许填写");
});
