import { execSync } from "node:child_process";
import { join } from "node:path";
import type { RoleGraphConfig } from "./types.ts";

/** Run the configured DB reset hook. Returns false when none is configured. */
export function resetDb(cfg: RoleGraphConfig, root: string): boolean {
  if (!cfg.reset) return false;
  execSync(cfg.reset.command, { cwd: join(root, cfg.reset.cwd ?? cfg.appDir ?? "."), stdio: ["ignore", "ignore", "pipe"] });
  return true;
}
