import { controlOrMetaKey } from "./pointer-input.js";

export const POINT_SHORTCUT_KEY = "sideagent_point_shortcut";

export interface PointShortcut {
  mod: boolean;
  alt: boolean;
  shift: boolean;
  code: string;
}

export const DEFAULT_POINT_SHORTCUT: PointShortcut = {
  mod: true,
  alt: false,
  shift: false,
  code: "KeyJ",
};

export interface PointKeyEventLike {
  code: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  repeat?: boolean;
  isComposing?: boolean;
}

const MODIFIER_CODES = new Set([
  "MetaLeft",
  "MetaRight",
  "ControlLeft",
  "ControlRight",
  "AltLeft",
  "AltRight",
  "ShiftLeft",
  "ShiftRight",
  "CapsLock",
]);

const FUNCTION_KEY_RE = /^F(?:[1-9]|1[0-9])$/;

const CODE_LABELS: Record<string, string> = {
  Slash: "/",
  Backslash: "\\",
  Period: ".",
  Comma: ",",
  Semicolon: ";",
  Quote: "'",
  Backquote: "`",
  BracketLeft: "[",
  BracketRight: "]",
  Minus: "-",
  Equal: "=",
  Space: "空格",
};

function isFunctionCode(code: string): boolean {
  return FUNCTION_KEY_RE.test(code);
}

function isUsableCode(code: string): boolean {
  if (!code || MODIFIER_CODES.has(code)) return false;
  if (/^Key[A-Z]$/.test(code) || /^Digit[0-9]$/.test(code)) return true;
  if (isFunctionCode(code)) return true;

  return Object.prototype.hasOwnProperty.call(CODE_LABELS, code);
}

function codeGlyph(code: string): string {
  if (/^Key([A-Z])$/.test(code)) return code.slice(3);
  if (/^Digit([0-9])$/.test(code)) return code.slice(5);

  return CODE_LABELS[code] ?? code;
}

export function isMacPlatform(platform = ""): boolean {
  return controlOrMetaKey(platform) === "Meta";
}

export function parsePointShortcut(raw: unknown): PointShortcut {
  if (!raw || typeof raw !== "object") return { ...DEFAULT_POINT_SHORTCUT };
  const candidate = raw as Record<string, unknown>;
  const code = typeof candidate.code === "string" ? candidate.code : "";
  const mod = candidate.mod === true;
  const alt = candidate.alt === true;
  const shift = candidate.shift === true;

  if (!isUsableCode(code)) return { ...DEFAULT_POINT_SHORTCUT };
  if (!mod && !alt && !isFunctionCode(code)) return { ...DEFAULT_POINT_SHORTCUT };

  return { mod, alt, shift, code };
}

export function isDefaultPointShortcut(shortcut: PointShortcut): boolean {
  return shortcut.mod === DEFAULT_POINT_SHORTCUT.mod
    && shortcut.alt === DEFAULT_POINT_SHORTCUT.alt
    && shortcut.shift === DEFAULT_POINT_SHORTCUT.shift
    && shortcut.code === DEFAULT_POINT_SHORTCUT.code;
}

export function recordPointShortcut(
  event: PointKeyEventLike,
  platform = "",
): { ok: true; shortcut: PointShortcut } | { ok: false; error: string } | null {
  if (MODIFIER_CODES.has(event.code)) return null;
  const mac = isMacPlatform(platform);
  const mod = mac ? event.metaKey : event.ctrlKey;
  const wrongPrimary = mac ? event.ctrlKey && !event.metaKey && !event.altKey : event.metaKey && !event.ctrlKey && !event.altKey;

  if (wrongPrimary) {
    return { ok: false, error: mac ? "Mac 上请搭配 ⌘ 或 ⌥ 按键。" : "请搭配 Ctrl 或 Alt 按键。" };
  }

  if (!isUsableCode(event.code)) {
    return { ok: false, error: "这个按键不支持设为指认快捷键，请换字母、数字、符号或 F1–F19。" };
  }

  if (!mod && !event.altKey && !isFunctionCode(event.code)) {
    return { ok: false, error: mac ? "请加上 ⌘ 或 ⌥ 组合键（或按 F1–F19），以免挡住平时打字。" : "请加上 Ctrl 或 Alt 组合键（或按 F1–F19），以免挡住平时打字。" };
  }

  return {
    ok: true,
    shortcut: { mod, alt: event.altKey, shift: event.shiftKey, code: event.code },
  };
}

export function matchesPointShortcut(
  event: PointKeyEventLike,
  shortcut: PointShortcut,
  platform = "",
): boolean {
  if (event.repeat || event.isComposing) return false;
  const mac = isMacPlatform(platform);
  const modPressed = mac ? event.metaKey : event.ctrlKey;
  const extraCtrlOrMeta = mac ? event.ctrlKey : event.metaKey;

  if (extraCtrlOrMeta) return false;

  return modPressed === shortcut.mod
    && event.altKey === shortcut.alt
    && event.shiftKey === shortcut.shift
    && event.code === shortcut.code;
}

export function formatPointShortcut(shortcut: PointShortcut, platform = ""): string {
  const mac = isMacPlatform(platform);
  const glyph = codeGlyph(shortcut.code);

  if (mac) {
    return `${shortcut.mod ? "⌘" : ""}${shortcut.alt ? "⌥" : ""}${shortcut.shift ? "⇧" : ""}${glyph}`;
  }

  const parts: string[] = [];
  if (shortcut.mod) parts.push("Ctrl");
  if (shortcut.alt) parts.push("Alt");
  if (shortcut.shift) parts.push("Shift");
  parts.push(glyph);

  return parts.join("+");
}

export interface PointRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface AimCandidate {
  id: string;
  label: string;
  text: string;
  rect: PointRect;
  isTable?: boolean;
  isGraphic?: boolean;
  hasInputs?: boolean;
}
