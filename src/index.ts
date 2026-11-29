export type * from "./core/types.ts";
import type { RoleGraphConfig } from "./core/types.ts";

/** Identity helper for typed rolegraph/config.ts files. */
export function defineConfig(config: RoleGraphConfig): RoleGraphConfig {
  return config;
}
