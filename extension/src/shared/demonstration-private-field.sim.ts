import assert from "node:assert/strict";
import { test } from "node:test";
import { FakeElement, h, installFakePage } from "../testing/fake-page.js";
import { DEMONSTRATION_GUARDS } from "../../../shared/demonstrated-skill.js";
import { resolveTargetSelector } from "./target.js";

test("示范过的步骤重放时，驼峰写法的秘密栏也交给用户自己填", () => {
  const field = (id: string) => h("input", { type: "text", id });
  const resolve = (id: string) => {
    const el = Object.assign(field(id), { type: "text", form: null, labels: [], placeholder: "" });
    const body = h("body", {}, el);
    installFakePage(body);
    Object.assign(document, { getElementsByTagName: (tag: string) => body.querySelectorAll(tag) });
    Object.assign(globalThis, { HTMLInputElement: FakeElement, HTMLSelectElement: class {}, HTMLButtonElement: class {}, HTMLAnchorElement: class {}, location: { origin: "https://a.example", pathname: "/p", href: "https://a.example/p" } });
    const step = { action: "fill", path: "/p", target: { tag: "input", label: "", attribute: { key: "id", value: id } } };
    return resolveTargetSelector("demonstration", JSON.stringify({ site: "https://a.example", step }), DEMONSTRATION_GUARDS);
  };
  assert.ok(resolve("keyword"));
  for (const id of ["userPin", "smsOtp", "passWord"]) assert.throws(() => resolve(id), /亲自/, id);
});
