import { createHash } from "node:crypto";
import { lstat, readFile, readdir } from "node:fs/promises";
import { join, relative, sep } from "node:path";

export async function buildFingerprint(dist) {
  const hash = createHash("sha256");
  if (!(await lstat(dist)).isDirectory()) throw new Error("找不到扩展构建目录");
  async function visit(dir) {
    const entries = await readdir(dir, { withFileTypes: true });
    entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await visit(path);
      else if (entry.isFile()) {
        const name = relative(dist, path).split(sep).join("/");
        const digest = createHash("sha256").update(await readFile(path)).digest("hex");
        hash.update(JSON.stringify([name, digest])).update("\n");
      } else throw new Error("扩展构建含无法核对的文件");
    }
  }
  await visit(dist);
  return hash.digest("hex");
}
