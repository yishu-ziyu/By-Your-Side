import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_POINT_SHORTCUT,
  formatPointShortcut,
  isDefaultPointShortcut,
  matchesPointShortcut,
  parsePointShortcut,
  recordPointShortcut,
} from "./point-mode.js";

test("custom point shortcut records, parses, formats and matches without blocking plain typing", () => {
  assert.equal(formatPointShortcut(DEFAULT_POINT_SHORTCUT, "MacIntel"), "⌘J");
  assert.equal(formatPointShortcut(DEFAULT_POINT_SHORTCUT, "Win32"), "Ctrl+J");
  assert.equal(isDefaultPointShortcut(parsePointShortcut(null)), true);

  const plainKey = recordPointShortcut({ code: "KeyJ", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false }, "MacIntel");
  assert.ok(plainKey && !plainKey.ok, "bare letter key must be rejected");

  const modifierOnly = recordPointShortcut({ code: "MetaLeft", metaKey: true, ctrlKey: false, altKey: false, shiftKey: false }, "MacIntel");
  assert.equal(modifierOnly, null, "modifier press alone waits for companion key");

  const combos = [
    { ev: { code: "Slash", metaKey: false, ctrlKey: false, altKey: true, shiftKey: false }, macLabel: "⌥/", winLabel: "Alt+/" },
    { ev: { code: "Space", metaKey: false, ctrlKey: false, altKey: true, shiftKey: false }, macLabel: "⌥空格", winLabel: "Alt+空格" },
    { ev: { code: "KeyK", metaKey: true, ctrlKey: false, altKey: false, shiftKey: true }, macLabel: "⌘⇧K", winLabel: "Ctrl+Shift+K" },
    { ev: { code: "F8", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false }, macLabel: "F8", winLabel: "F8" },
  ];

  for (const item of combos) {
    const rec = recordPointShortcut(item.ev, "MacIntel");
    assert.ok(rec && rec.ok);
    const roundTripped = parsePointShortcut(JSON.parse(JSON.stringify(rec.shortcut)));
    assert.deepEqual(roundTripped, rec.shortcut);
    assert.equal(formatPointShortcut(roundTripped, "MacIntel"), item.macLabel);
    assert.equal(matchesPointShortcut(item.ev, roundTripped, "MacIntel"), true);
    assert.equal(matchesPointShortcut({ ...item.ev, repeat: true }, roundTripped, "MacIntel"), false);
    assert.equal(matchesPointShortcut({ ...item.ev, isComposing: true }, roundTripped, "MacIntel"), false);
  }
});
