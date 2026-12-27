import assert from "node:assert/strict";
import { test } from "node:test";
import { replaceEditableText } from "./editable-text.js";

test("富文本编辑器声称成功却没有修改内容，写入和清空均不得报成功", () => {
  const editor = {
    innerText: "旧值", isConnected: true, focus() {},
    ownerDocument: { getSelection: () => ({ removeAllRanges() {}, addRange() {} }), createRange: () => ({ selectNodeContents() {} }), execCommand: () => true },
  } as unknown as HTMLElement;
  for (const next of ["新值", ""]) assert.throws(() => replaceEditableText(editor, next), /未确认/);
  replaceEditableText(editor, "旧值");
});
