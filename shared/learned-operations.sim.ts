import assert from "node:assert/strict";
import test from "node:test";
import { Value } from "typebox/value";
import type { TSchema } from "typebox";
import { isJsonSchema, schemaMatches, type JsonSchema } from "./learned-operations.js";

const random = (seed: number) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };

test("the small schema check agrees with the full validation library on every allowed keyword", () => {
  const next = random(20261225), pick = <T,>(list: readonly T[]) => list[Math.floor(next() * list.length)]!, chance = (p: number) => next() < p;
  const names = ["a", "b", "c"];
  const some = <T,>(make: () => T) => Array.from({ length: Math.floor(next() * 3) }, make);
  const schema = (depth: number): JsonSchema => {
    const kind = pick(["object", "array", "string", "number", "integer", "boolean", "null", "any", "types", "anyOf"]), deep = depth < 3 ? depth + 1 : 9;
    if (deep === 9 || kind === "any") return pick([{}, { type: "string" }, { type: "integer" }]);
    if (kind === "types") return { type: [pick(["string", "null", "object"]), pick(["number", "integer", "array"])] };
    if (kind === "anyOf") return { anyOf: [schema(deep), schema(deep)] };
    if (kind === "array") return { type: "array", ...(chance(0.7) ? { items: schema(deep) } : {}), ...(chance(0.4) ? { minItems: 1 } : {}), ...(chance(0.4) ? { maxItems: 2 } : {}) };
    if (kind === "string") return { type: "string", ...(chance(0.4) ? { minLength: 1 } : {}), ...(chance(0.4) ? { maxLength: 2 } : {}) };
    if (kind === "number" || kind === "integer") return { type: kind, ...(chance(0.5) ? { minimum: 0 } : {}), ...(chance(0.5) ? { maximum: 2 } : {}) };
    if (kind !== "object") return { type: kind };
    return { ...(chance(0.8) ? { type: "object" } : {}), properties: Object.fromEntries(some(() => [pick(names), schema(deep)])), ...(chance(0.5) ? { required: [pick(names)] } : {}),
      ...(chance(0.6) ? { additionalProperties: chance(0.6) ? false : schema(deep) } : {}), ...(chance(0.2) ? { minProperties: 1 } : {}), ...(chance(0.2) ? { maxProperties: 2 } : {}) };
  };
  const value = (depth: number): unknown => depth < 3 && chance(0.5)
    ? chance(0.6) ? Object.fromEntries(some(() => [pick(names), value(depth + 1)])) : some(() => value(depth + 1))
    : pick(["", "x", "三个字", "😀", 0, 1, 1.5, -1, 3, true, false, null]);
  let matched = 0;

  for (let i = 0; i < 20_000; i++) {
    const rule = schema(0), data = value(0), expected = Value.Check(rule as TSchema, data);
    assert.equal(isJsonSchema(rule), true, JSON.stringify(rule));
    assert.equal(schemaMatches(rule, data), expected, JSON.stringify({ rule, data }));
    if (expected) matched++;
  }
  assert.ok(matched > 2_000, String(matched));
});
