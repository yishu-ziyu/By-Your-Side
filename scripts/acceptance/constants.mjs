import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

export function extensionIdFromKey(key) {
  const der = Buffer.from(key, "base64");
  const hash = createHash("sha256").update(der).digest();

  return [...hash.subarray(0, 16)]
    .map((b) => String.fromCharCode(97 + (b >> 4)) + String.fromCharCode(97 + (b & 15)))
    .join("");
}

export function sideagentExtensionId() {
  const manifest = JSON.parse(readFileSync(join(repoRoot, "extension/manifest.json"), "utf8"));

  if (!manifest.key) throw new Error("extension/manifest.json 缺少 key 字段，无法确定扩展 ID");

  return extensionIdFromKey(manifest.key);
}
