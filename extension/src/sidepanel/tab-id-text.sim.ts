import assert from "node:assert/strict";
import test from "node:test";
import { hideTabIdText } from "./tab-id-text.js";

test("含长数字的代码或正文保持缩进、制表符和字面空格", () => {
  const code = 'if size == 1234567:\n    print("a  b")\n\t\tpass';
  assert.equal(hideTabIdText(code), code);
  assert.equal(hideTabIdText('a  b (tab: 1234567)'), 'a  b');
});
