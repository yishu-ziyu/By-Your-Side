import assert from "node:assert/strict";
import { test } from "node:test";
import { xmlPieces } from "./xml-pieces.js";
import type { ZipReader } from "./zip.js";

const part = (chunks: Array<string | null>, elementsLeft = 1_000_000) => ({ cut: new Set<string>(), elementsLeft, async *textOf() { yield* chunks; } }) as unknown as ZipReader;
const slices = (text: string, size: number) => text.match(new RegExp(`[^]{1,${size}}`, "g"))!;

async function piecesOf(zip: ZipReader, container?: string): Promise<string[]> {
  const out: string[] = [];
  for await (const piece of xmlPieces(zip, "p", container)) out.push(piece);

  return out;
}

test("分段后每段都补全外层标签，内容不重不漏", async () => {
  const rows = Array.from({ length: 50_000 }, (_, i) => `<x:row a='1>"2'><!-- </x:row> --><x:c/><![CDATA[<x:row>]]>${i}</x:row>`);
  const open = '<?xml version="1.0"?><x:sheet xmlns:x="u"><x:data k="v">';
  const pieces = await piecesOf(part(slices(`${open}${rows.join("")}</x:data><x:end/></x:sheet>`, 997)), "data");
  assert.ok(pieces.length > 3);
  for (const piece of pieces) assert.match(piece, /^(<\?xml[^>]*>)?<x:sheet xmlns:x="u"><x:data k="v">[^]*<\/x:data>(<x:end\/>)?<\/x:sheet>$/);
  assert.equal(pieces.map(piece => /<x:data k="v">([^]*)<\/x:data>/.exec(piece)![1]).join(""), rows.join(""));
});

test("读到上限时补上结尾标签，不留半个字符引用", async () => {
  assert.deepEqual(await piecesOf(part(["<a><b>一&amp;二&am", null])), ["<a><b>一&amp;二</b></a>"]);
  const zip = part(["<a><b>1</b><b>2</b><b>3</b></a>"], 3);
  assert.deepEqual(await piecesOf(zip), ["<a><b>1</b><b>2</b></a>"]);
  assert.deepEqual([...zip.cut], ["p"]);
});

test("没写完整的内容原样交出，由解析报损坏；带文档类型声明的直接报损坏", async () => {
  assert.deepEqual(await piecesOf(part(["<a><b>1"])), ["<a><b>1"]);
  await assert.rejects(piecesOf(part(["<!DOCTYPE a []><a/>"])), /已损坏/);
});
