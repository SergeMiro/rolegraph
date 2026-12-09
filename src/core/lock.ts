import { closeSync, mkdirSync, openSync, readFileSync, rmSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";

const lockFile = (root: string) => join(root, "rolegraph", ".jobs", "lock");

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};

/**
 * One state-changing command at a time per project: two commands would reset the same DB and overwrite
 * state.json. A lock left by a dead process is taken over. Returns the release function.
 */
export function acquireLock(root: string, command: string): () => void {
  const f = lockFile(root);
  mkdirSync(dirname(f), { recursive: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(f, "wx");
      writeSync(fd, JSON.stringify({ pid: process.pid, command, startedAt: new Date().toISOString() }));
      closeSync(fd);
      return () => rmSync(f, { force: true });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      let held: { pid?: number; command?: string } = {};
      try {
        held = JSON.parse(readFileSync(f, "utf8")) as typeof held;
      } catch {
        /* half-written lock: treat as stale */
      }
      if (held.pid && held.pid !== process.pid && alive(held.pid)) {
        throw new Error(`another rolegraph command is running in this project (pid ${held.pid}: ${held.command}); wait for it or check \`rolegraph job\``, { cause: e });
      }
      rmSync(f, { force: true }); // stale: its process is gone
    }
  }
  throw new Error(`cannot take the lock ${f}`);
}

export async function withLock<T>(root: string, command: string, fn: () => Promise<T>): Promise<T> {
  const release = acquireLock(root, command);
  try {
    return await fn();
  } finally {
    release();
  }
}
