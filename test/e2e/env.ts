import { inject } from "vitest";
import { join } from "node:path";
import { Engine } from "../../src/engine.ts";

export const DEMO = join(import.meta.dirname, "..", "..", "fixtures", "demo-app");

/** Point the demo config and its reset hook at the e2e server and DB. */
export function demoEngine(): Engine {
  process.env.DEMO_URL = inject("demoUrl");
  process.env.DEMO_DB = inject("demoDb");
  process.env.ROLEGRAPH_CHANNEL ??= "chrome";
  process.env.ROLEGRAPH_QUIET = "1";
  return new Engine(DEMO);
}
