import assert from "node:assert/strict";
import test from "node:test";
import { commitOf, type ButtonPlace } from "./commit-label.js";
import { GUARDED_LABEL, isPayLabel, isSendLabel } from "./mark-actions.js";

const place = (over: Partial<ButtonPlace> = {}): ButtonPlace => ({ submits: false, search: false, dialog: false, link: false, ...over });
const kind = (label: string, over?: Partial<ButtonPlace>) => commitOf([label], place(over))?.kind ?? null;

test("submitting, deleting and closing an account ask first", () => {
  for (const label of ["删除", "确认删除", "永久删除", "注销账号", "确认注销", "清空回收站", "Delete", "Delete account", "Permanently delete", "Close account", "Deactivate my account"]) assert.equal(kind(label), "delete", label);
  for (const label of ["提交", "提交预订", "确认提交", "提交订单", "Submit", "Submit order"]) assert.equal(kind(label), "submit", label);
  for (const label of ["确认申请", "立即报名", "预订", "注册", "Register", "Book now", "Complete booking"]) assert.equal(kind(label, { submits: true }), "submit", label);
});

test("searching, opening a form and undoable buttons do not ask", () => {
  for (const label of ["注销", "删除线", "提交记录", "提交历史", "Submitted", "Submissions", "下一步", "保存", "登录", "加入购物车", "搜索", "立即报名", "注册", "Close", "Booking details", ""]) assert.equal(kind(label), null, label);
  assert.equal(kind("submit", { link: true }), null);
  assert.equal(kind("Submit", { submits: true, search: true }), null);
  assert.equal(kind("注册", { link: true }), null);
});

test("a delete link still asks, and any of the button's names counts", () => {
  assert.equal(kind("删除", { link: true }), "delete");
  assert.deepEqual(commitOf(["×", "删除这条评论"], place()), { kind: "delete", label: "删除这条评论" });
});

test("translation leaves alone every label the confirmation step recognises", () => {
  const guarded = new RegExp(GUARDED_LABEL, "i");
  for (const label of ["Yes, delete my account permanently", "Complete your purchase and start learning", "Pay $20 now and keep the chart", "订阅全年 ¥99 立即购买", "Send message", "发布动态", "Reply", "确认提交", "Book now", "注销账号"]) {
    assert.ok(isPayLabel(label) || isSendLabel(label) || commitOf([label], place({ submits: true })), label);
    assert.ok(guarded.test(label), label);
  }
  for (const label of ["1:22 What Good Rag does", "Order of operations explained step by step", "登录后看不到课程怎么办？", "How do refunds work?"]) assert.ok(!guarded.test(label), label);
});
