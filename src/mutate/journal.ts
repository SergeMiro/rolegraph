import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { writeJson } from "../core/store.ts";

/**
 * Original text of every file a mutation run touches, written before the first edit. If the run dies
 * (SIGKILL, a crash, a CI cancel), the next RoleGraph command restores the files from it, so a removed guard
 * cannot stay in the app.
 */
export const journalFile = (root: string) => join(root, "rolegraph", ".jobs", "mutation-restore.json");

export function writeJournal(root: string, originals: Map<string, string>): void {
  writeJson(journalFile(root), Object.fromEntries(originals));
}

/** Restore files left mutated by a dead run. Returns the files written back. */
export function restorePending(root: string): string[] {
  const f = journalFile(root);
  if (!existsSync(f)) return [];
  const originals = JSON.parse(readFileSync(f, "utf8")) as Record<string, string>;
  const restored: string[] = [];
  for (const [file, text] of Object.entries(originals)) {
    if (!existsSync(file) || readFileSync(file, "utf8") !== text) {
      writeFileSync(file, text);
      restored.push(file);
    }
  }
  rmSync(f, { force: true });
  return restored;
}

export const clearJournal = (root: string) => rmSync(journalFile(root), { force: true });

/**
 * Run `probe` until `done(result)` or the delays run out. A dev server recompiles at its own pace: a fixed
 * pause makes a slow reload look like a surviving mutant.
 */
export async function probeUntil<T>(probe: () => Promise<T>, done: (r: T) => boolean, delaysMs: number[], sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))): Promise<T> {
  let r = await probe();
  for (const d of delaysMs) {
    if (done(r)) return r;
    await sleep(d);
    r = await probe();
  }
  return r;
}
