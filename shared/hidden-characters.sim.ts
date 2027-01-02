import assert from "node:assert/strict";
import test from "node:test";
import { cleanHidden, HiddenCharacterFilter, withoutHidden } from "./hidden-characters.js";

const ZWSP = String.fromCodePoint(0x200b), JOINER = String.fromCodePoint(0x200d), BOM = String.fromCodePoint(0xfeff);

function streamed(pieces: string[]): string {
  const filter = new HiddenCharacterFilter();

  return pieces.map(piece => filter.push(piece)).join("");
}

test("邮箱、网址、编号里夹的看不见字符要去掉，复制出来能用", () => {
  assert.equal(withoutHidden(`你的邮箱是 sm${ZWSP}oke@example.com。`), "你的邮箱是 smoke@example.com。");
  assert.equal(withoutHidden(`https://a.com/${BOM}x${ZWSP}${ZWSP}y`), "https://a.com/xy");
  assert.equal(withoutHidden(`abc${ZWSP}`), "abc");
});

test("真有用处的不动：表情、中文、泰文断行", () => {
  for (const text of [`👩${JOINER}💻 你好`, `中文${ZWSP}断行`, `ภาษา${ZWSP}ไทย`, "普通文字 abc-1"]) assert.equal(withoutHidden(text), text);
});

test("逐段吐字时，不管从哪里断开，拼起来都和整段处理的一样", () => {
  for (const text of [`邮箱 sm${ZWSP}oke@e${ZWSP}${BOM}x.com。`, `a${ZWSP}中${ZWSP}b`, `👩${JOINER}💻a${ZWSP}`, `${ZWSP}abc`]) {
    const units = [...text];
    for (let cut = 0; cut <= units.length; cut++) {
      for (let next = cut; next <= units.length; next++) {
        const pieces = [units.slice(0, cut), units.slice(cut, next), units.slice(next)].map(part => part.join(""));
        assert.equal(streamed(pieces), withoutHidden(text), JSON.stringify(pieces));
      }
    }
    assert.equal(streamed(units), withoutHidden(text));
  }
});

test("要填进网页的内容一起处理，层层嵌套也算；没有问题的原样返回", () => {
  const params = { target: "@1", value: `sm${ZWSP}oke@example.com`, steps: [{ text: `a${ZWSP}b` }], count: 3, empty: null };
  assert.deepEqual(cleanHidden(params), { target: "@1", value: "smoke@example.com", steps: [{ text: "ab" }], count: 3, empty: null });
  const clean = { a: ["x", { b: "中文" }] };
  assert.equal(cleanHidden(clean), clean);
  const withProto = JSON.parse(`{"__proto__":"a${ZWSP}b","keep":"ok"}`) as Record<string, unknown>;
  const cleanedProto = cleanHidden(withProto);
  assert.equal(Object.prototype.hasOwnProperty.call(cleanedProto, "__proto__"), true);
  assert.equal(cleanedProto["__proto__"], "ab");
});
