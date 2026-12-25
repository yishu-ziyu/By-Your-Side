import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const { build } = createRequire(path.join(root, "extension/package.json"))("esbuild") as {
  build: (options: Record<string, unknown>) => Promise<{ outputFiles: Array<{ text: string }> }>;
};
const loaded = new Map<string, Promise<unknown>>();

async function bundle(entry: string): Promise<unknown> {
  const pi = path.join(root, "node_modules/@earendil-works");
  const shims = path.join(root, "extension/src/inproc/shims");
  const fs = path.join(shims, "node-fs.ts");
  const out = await build({
    absWorkingDir: path.join(root, "extension"),
    entryPoints: [path.join(root, entry)],
    bundle: true,
    write: false,
    format: "esm",
    platform: "browser",
    target: "chrome120",
    define: { "process.env": "{}" },
    alias: {
      "@earendil-works/pi-ai": path.join(pi, "pi-ai/dist"),
      "@earendil-works/pi-agent-core": path.join(pi, "pi-agent-core/dist"),
      ws: path.join(shims, "ws.ts"),
      "node:crypto": path.join(shims, "node-crypto.ts"),
      "node:fs": fs,
      "node:fs/promises": fs,
      fs,
      "fs/promises": fs,
      "node:path": path.join(shims, "node-path.ts"),
      "node:os": path.join(shims, "node-os.ts"),
      "node:http": path.join(shims, "node-http.ts"),
    },
  });
  const dir = mkdtempSync(path.join(tmpdir(), "bys-sim-"));
  const file = path.join(dir, "module.mjs");

  try {
    writeFileSync(file, out.outputFiles[0]!.text);

    return await import(pathToFileURL(file).href);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// WHY: a bundle is several megabytes; as a data: URL it was held in memory many times over, and each test built the same one again.
export function loadBundled<T>(entry: string): Promise<T> {
  const known = loaded.get(entry) ?? bundle(entry);
  loaded.set(entry, known);

  return known as Promise<T>;
}
