import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { APIRequest } from "playwright";
import type { NewFinding } from "../core/findings.ts";
import { log } from "../core/log.ts";
import type { Store } from "../core/store.ts";
import type { Expectation, Inventory, TestGraphConfig } from "../core/types.ts";
import { runMatrix } from "../matrix/run.ts";
import { applyEdit, type Mutant } from "./mutants.ts";

export interface MutationOptions {
  cfg: TestGraphConfig;
  store: Store;
  projectDir: string;
  inventory: Inventory;
  approved: Expectation[];
  request: APIRequest;
  mutants: Mutant[];
  /** dev server command with hot reload; {port} is replaced */
  command: string;
  port: number;
}

async function waitUp(url: string, ms = 120_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      await fetch(url, { signal: AbortSignal.timeout(5000) });
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  throw new Error(`dev server did not answer at ${url}`);
}

/**
 * Apply each mutant to the app source (served by a hot-reloading dev server), re-run the permission
 * checks for its routes/endpoints and compare with the unmutated baseline. A mutant is killed when the
 * checks report a finding the baseline did not have. Every file is restored, also on failure.
 */
export async function runMutation(o: MutationOptions): Promise<{ killed: string[]; survived: NewFinding[] }> {
  const baseUrl = `http://localhost:${o.port}`;
  const cfg: TestGraphConfig = { ...o.cfg, baseUrl };
  const server: ChildProcess = spawn(o.command.replace("{port}", String(o.port)), { cwd: o.projectDir, shell: true, stdio: "ignore", detached: true });
  const originals = new Map<string, string>();
  const restore = () => {
    for (const [f, text] of originals) writeFileSync(f, text);
  };
  const onSignal = () => {
    restore();
    process.exit(130);
  };
  process.once("SIGINT", onSignal);
  try {
    await waitUp(baseUrl);
    const probe = async (targets: Mutant["targets"]) => {
      const r = await runMatrix({ cfg, store: o.store, inventory: o.inventory, request: o.request, approved: o.approved, targets });
      return new Set(r.findings.map((f) => f.id));
    };
    const killed: string[] = [];
    const survived: NewFinding[] = [];
    const baselines = new Map<string, Set<string>>();
    for (const m of o.mutants) {
      if (!m.targets.length) continue;
      const key = JSON.stringify(m.targets);
      if (!baselines.has(key)) baselines.set(key, await probe(m.targets));
      const file = join(o.projectDir, m.file);
      const original = originals.get(file) ?? readFileSync(file, "utf8");
      originals.set(file, original);
      writeFileSync(file, applyEdit(original, m.edit));
      // give the dev server's file watcher a moment to see the change; the next request recompiles
      await new Promise((r) => setTimeout(r, 1500));
      let found: Set<string>;
      try {
        found = await probe(m.targets);
      } finally {
        writeFileSync(file, original);
        await new Promise((r) => setTimeout(r, 1500));
      }
      const base = baselines.get(key)!;
      const fresh = [...found].filter((id) => !base.has(id));
      log(`mutant ${m.id}: ${fresh.length ? `killed by ${fresh[0]}` : "SURVIVED"}`);
      if (fresh.length) killed.push(m.id);
      else
        survived.push({
          id: `survived_mutation:${m.id}`,
          type: "survived_mutation",
          source: "mutation",
          title: `No check catches: ${m.description} (${m.file}:${m.line})`,
          detail: `Affected: ${m.targets.map((t) => `${t.method} ${t.path}`).join(", ")}. Add an expectation, a fixture or a test that would fail on this change.`,
          severity: m.kind === "guard" ? "high" : "medium",
          verify: { kind: "mutation", mutant: m.id },
        });
    }
    return { killed, survived };
  } finally {
    restore();
    process.off("SIGINT", onSignal);
    if (server.pid) {
      try {
        process.kill(-server.pid, "SIGTERM");
      } catch {
        /* already gone */
      }
    }
  }
}
