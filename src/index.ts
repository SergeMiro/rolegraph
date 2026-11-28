export type * from "./core/types.ts";
import type { TestGraphConfig } from "./core/types.ts";

/** Identity helper for typed testgraph/config.ts files. */
export function defineConfig(config: TestGraphConfig): TestGraphConfig {
  return config;
}
