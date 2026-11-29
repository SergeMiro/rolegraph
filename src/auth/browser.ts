import { chromium, type Browser } from "playwright";
import type { RoleGraphConfig } from "../core/types.ts";

/** One explicit browser choice from config. No silent fallback to another browser. */
export async function launchBrowser(cfg: RoleGraphConfig): Promise<Browser> {
  try {
    return await chromium.launch({ channel: cfg.browser?.channel || undefined, headless: cfg.browser?.headless ?? true });
  } catch (e) {
    const which = cfg.browser?.channel ? `channel "${cfg.browser.channel}"` : "bundled chromium (run `npx playwright install chromium`)";
    throw new Error(`cannot launch ${which}: ${(e as Error).message.split("\n")[0]}`, { cause: e });
  }
}
