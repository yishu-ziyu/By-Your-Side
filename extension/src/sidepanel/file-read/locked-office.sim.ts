import assert from "node:assert/strict";
import { test } from "node:test";
import { FileReadError, readAttachmentFile } from "./index.js";

const OLE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

function office(name: string, stream: string): File {
  const bytes = new Uint8Array(20_000).map((_, i) => (i * 73 + (i >> 5)) & 255);
  bytes.set(OLE);
  [...stream].forEach((ch, i) => bytes.set([ch.charCodeAt(0), 0], 1024 + i * 2));

  return new File([bytes], name);
}

test("加了打开密码的 Office 文件：说清要去掉密码，不把乱码当正文", async () => {
  for (const name of ["合同.docx", "报价.xlsx", "方案.pptx"]) {
    await assert.rejects(readAttachmentFile(office(name, "EncryptedPackage"), "a"), (error: unknown) => error instanceof FileReadError && error.message.includes(name) && /密码/.test(error.message));
  }
});

test("改了后缀的旧版 Office 文件：提示另存为新格式", async () => {
  await assert.rejects(readAttachmentFile(office("旧稿.docx", "WordDocument"), "a"), (error: unknown) => error instanceof FileReadError && /另存为/.test(error.message) && !/密码/.test(error.message));
});
