import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** The installed rolegraph version: package.json above this file (src/core/ in the repo, dist/ in the package). */
export const VERSION: string = (() => {
  for (let d = dirname(fileURLToPath(import.meta.url)), i = 0; i < 4; d = dirname(d), i++) {
    const f = join(d, "package.json");
    if (!existsSync(f)) continue;
    const p = JSON.parse(readFileSync(f, "utf8")) as { name?: string; version?: string };
    if (p.name === "rolegraph" && p.version) return p.version;
  }
  return "0.0.0";
})();
