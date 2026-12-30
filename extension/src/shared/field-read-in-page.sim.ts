import assert from "node:assert/strict";
import { test } from "node:test";
import { SENSITIVE_FIELD_NAME } from "../../../shared/trace-sanitize.js";
import { readFieldInPage } from "./field-read-in-page.js";

class Field {
  tagName: string;
  isContentEditable: boolean;
  innerText: string;
  placeholder = "";
  ownerDocument = { getElementById: () => null };
  selectedOptions = [{ text: "4829", value: "4829" }];
  labels: { textContent: string }[];
  constructor(tag: string, readonly type: string, private readonly attrs: Record<string, string> = {}, label = "", readonly value = "482913") {
    this.isContentEditable = tag === "div";
    this.tagName = tag.toUpperCase();
    this.innerText = value;
    this.labels = label ? [{ textContent: label }] : [];
  }
  get id() { return this.attrs.id ?? ""; }
  getAttribute(name: string) { return this.attrs[name] ?? null; }
  hasAttribute(name: string) { return name in this.attrs; }
  setAttribute(name: string, value: string) { this.attrs[name] = value; }
  getRootNode() { return {}; }
}

Object.assign(globalThis, { Element: Field });
// WHY: built from source text, the way it reaches the page, so a use of anything outside the function throws here.
const inPage = new Function("__name", `return (${readFieldInPage})`)((fn: unknown) => fn) as (this: Field, target: null, max: number, sensitiveName: string) => { sensitive?: true; value?: string } | null;
const read = (field: Field) => inPage.call(field, null, 500, SENSITIVE_FIELD_NAME.source);

test("what sits in a password or code field never comes back, however the field says what it is", () => {
  for (const field of [
    new Field("input", "password"), new Field("input", "text", { "data-bys-was-password": "" }), new Field("input", "text", { autocomplete: "one-time-code" }), new Field("input", "text", { name: "otpCode" }),
    new Field("input", "text", {}, "短信验证码"), new Field("input", "text", {}, "To keep your account safe please type in the security code"), new Field("textarea", "", { id: "card-number" }), new Field("div", "", { "aria-label": "银行卡号" }),
  ]) {
    const got = read(field);
    assert.equal(got?.sensitive, true, field.tagName + JSON.stringify(field.labels));
    assert.doesNotMatch(JSON.stringify(got), /4829/);
  }
});

test("an identifier that spells the kind of secret with hyphens still counts", () => {
  for (const attrs of [{ name: "cc-number" }, { id: "cc-csc" }, { name: "one-time-code" }] as Record<string, string>[]) {
    assert.equal(read(new Field("input", "text", attrs, "Number"))?.sensitive, true, JSON.stringify(attrs));
  }
  assert.equal(read(new Field("input", "text", { id: "cc-recipients" }, "Cc"))?.value, "482913", "邮件抄送栏不是秘密栏");
});

test("an ordinary field reads back as it is", () => {
  for (const field of [new Field("input", "text", {}, "姓名"), new Field("input", "text", { name: "shippingAddress" }), new Field("textarea", "", { placeholder: "说说感受" })]) assert.equal(read(field)?.value, "482913");
});

test("a secret field counts however its words are joined or cased", () => {
  const hidden: Array<[Record<string, string>, string]> = [
    [{ name: "code" }, "One-time code"], [{ "aria-label": "One-time code" }, ""], [{ name: "passWord" }, ""], [{ name: "passCode" }, ""], [{ id: "passWd" }, ""], [{ name: "one_time_pass" }, "One-time"],
    [{ name: "PINCode" }, ""], [{ name: "ccNumber" }, ""], [{ autocomplete: "current-password" }, ""],
  ];
  for (const [attrs, label] of hidden) assert.equal(read(new Field("input", "text", attrs, label))?.sensitive, true, JSON.stringify(attrs) + label);
  for (const label of ["One-time donation", "One time payment amount (USD)"]) assert.equal(read(new Field("input", "text", {}, label))?.value, "482913", label);
  for (const attrs of [{ name: "oneTimeAmount" }, { name: "phoneTime" }, { name: "accNumber" }, { autocomplete: "cc-name" }, { name: "cc_recipients" }] as Record<string, string>[]) {
    assert.equal(read(new Field("input", "text", attrs))?.value, "482913", JSON.stringify(attrs));
  }
});

test("a dropdown named for a secret is marked so, and its choice still reads for the assistant to pick one", () => {
  const marked = inPage.call(new Field("select", "select-one", { name: "card_number" }, "付款账户"), null, 500, SENSITIVE_FIELD_NAME.source) as { secret?: true; sensitive?: true; value?: string };
  assert.deepEqual([marked.secret, marked.sensitive, marked.value], [true, undefined, "4829"]);
  const typed = inPage.call(new Field("input", "text", { name: "otpCode" }), null, 500, SENSITIVE_FIELD_NAME.source) as { secret?: true; sensitive?: true };
  assert.deepEqual([typed.secret, typed.sensitive], [true, true]);
  const plain = inPage.call(new Field("select", "select-one", { name: "country" }, "国家"), null, 500, SENSITIVE_FIELD_NAME.source) as { secret?: true };
  assert.equal(plain.secret, undefined);
});

test("a one-time secret stays hidden whatever punctuation its label carries", () => {
  for (const label of ["One-time (6-digit) code", "One-time: code", "One-time, 6-digit code", "One-time recovery phrase", "one-time login"]) {
    assert.equal(read(new Field("input", "text", { name: "field1" }, label))?.sensitive, true, label);
  }
  for (const label of ["One-time donation", "Select one time slot", "Choose one timezone", "Cc"]) {
    assert.equal(read(new Field("input", "text", { id: "cc-recipients" }, label))?.value, "482913", label);
  }
});

test("one-time said of an ordinary field leaves what was typed readable", () => {
  for (const label of ["One-time delivery date", "One-time reminder time", "One-time order quantity", "One-time shipping address", "One-time announcement", "One-time tip", "One-time transfer", "One-time event time zone"]) {
    assert.equal(read(new Field("input", "text", { name: "field1" }, label))?.value, "482913", label);
  }
  assert.equal(read(new Field("textarea", "", { placeholder: "Write a one-time message" }))?.value, "482913", "消息正文");
  for (const label of ["one-time login", "One-time verification", "One-time passphrase"]) assert.equal(read(new Field("input", "text", {}, label))?.sensitive, true, label);
});
