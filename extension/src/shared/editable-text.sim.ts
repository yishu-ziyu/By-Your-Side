import assert from "node:assert/strict";
import test from "node:test";
import { lockedField } from "./editable-text.js";

const field = (readOnly: boolean, disabled: boolean) => ({ readOnly, matches: () => disabled }) as unknown as HTMLInputElement;

test("a field the user could not type into is not written behind the site's back", () => {
  assert.match(lockedField(field(true, false))!, /只读/);
  assert.match(lockedField(field(false, true))!, /不可用/);
  assert.equal(lockedField(field(false, false)), null);
});
