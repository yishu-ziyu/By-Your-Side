import { readdir } from "node:fs/promises";
import path from "node:path";

export async function filesUnder(repo, dir, match) {
  const out = [];

  for (const entry of await readdir(path.join(repo, dir), { withFileTypes: true })) {
    const rel = path.posix.join(dir, entry.name);

    if (entry.isDirectory()) {
      if (entry.name !== "vendor") out.push(...await filesUnder(repo, rel, match));
    } else if (match.test(entry.name) && !entry.name.endsWith(".sim.ts")) out.push(rel);
  }

  return out;
}
