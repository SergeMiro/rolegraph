import { mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { journalFile, probeUntil, restorePending, writeJournal } from "../src/mutate/journal.ts";

describe("mutation journal", () => {
  it("restores files a dead run left mutated", () => {
    const root = mkdtempSync(join(tmpdir(), "rg-j-"));
    const src = join(root, "route.ts");
    writeFileSync(src, "await requireRole('admin')");
    writeJournal(root, new Map([[src, "await requireRole('admin')"]]));
    writeFileSync(src, "await requireRole('admin', 'client')"); // the mutant; then the process was killed
    expect(restorePending(root)).toEqual([src]);
    expect(readFileSync(src, "utf8")).toBe("await requireRole('admin')");
    expect(existsSync(journalFile(root))).toBe(false);
    expect(restorePending(root)).toEqual([]);
  });
  it("re-probes until the server shows the change, then gives up", async () => {
    const slept: number[] = [];
    const sleep = async (ms: number) => void slept.push(ms);
    let n = 0;
    expect(await probeUntil(async () => ++n, (r) => r >= 3, [10, 20, 40], sleep)).toBe(3);
    expect(slept).toEqual([10, 20]);
    n = 0;
    expect(await probeUntil(async () => ++n, () => false, [10, 20], sleep)).toBe(3);
  });
});
