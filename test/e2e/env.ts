import { inject } from "vitest";
import { Engine } from "../../src/engine.ts";

import { DEMO } from "./copy.ts";

export { DEMO };

/** Point the demo config and its reset hook at the e2e server and DB. */
export function demoEngine(): Engine {
  process.env.DEMO_URL = inject("demoUrl");
  process.env.DEMO_DB = inject("demoDb");
  process.env.ROLEGRAPH_CHANNEL ??= "chrome";
  process.env.ROLEGRAPH_QUIET = "1";
  return new Engine(DEMO);
}
