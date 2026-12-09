import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { acquireLock, withLock } from "../src/core/lock.ts";

describe("project lock", () => {
  it("lets one command run at a time and releases on exit", async () => {
    const root = mkdtempSync(join(tmpdir(), "rg-lock-"));
    const release = acquireLock(root, "explore");
    // the same pid re-entering is a stale lock from this process's view, so simulate another live process
    writeFileSync(join(root, "rolegraph", ".jobs", "lock"), JSON.stringify({ pid: process.ppid, command: "explore" }));
    expect(() => acquireLock(root, "matrix")).toThrow(/another rolegraph command is running.*explore/);
    release();
    await expect(withLock(root, "matrix", async () => 7)).resolves.toBe(7);
    acquireLock(root, "scan")(); // free again after withLock
  });
  it("takes over a lock whose process is gone", () => {
    const root = mkdtempSync(join(tmpdir(), "rg-lock-"));
    mkdirSync(join(root, "rolegraph", ".jobs"), { recursive: true });
    writeFileSync(join(root, "rolegraph", ".jobs", "lock"), JSON.stringify({ pid: 2 ** 22 + 12345, command: "explore" }));
    expect(() => acquireLock(root, "matrix")()).not.toThrow();
  });
});
