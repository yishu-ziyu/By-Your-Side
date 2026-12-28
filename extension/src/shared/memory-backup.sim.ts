import assert from "node:assert/strict";
import test from "node:test";
import { backupFileName, parseBackup } from "./memory-backup.js";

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
test("同一秒产生的两个安装标识分别保留", () => {
  assert.notEqual(backupFileName(10001),backupFileName(10002));
});
