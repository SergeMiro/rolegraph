import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { APIRequest } from "playwright";
import type { NewFinding } from "../core/findings.ts";
import { log } from "../core/log.ts";
import type { Store } from "../core/store.ts";
import type { Expectation, Inventory, RoleGraphConfig } from "../core/types.ts";
import { runMatrix } from "../matrix/run.ts";
import { clearJournal, probeUntil, restorePending, writeJournal } from "./journal.ts";
import { applyEdit, type Mutant } from "./mutants.ts";

export interface MutationOptions {
  cfg: RoleGraphConfig;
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
  const root = o.store.root;
  const left = restorePending(root);
  if (left.length) log(`mutate: restored ${left.length} file(s) left mutated by an earlier run`);
  const baseUrl = `http://localhost:${o.port}`;
  const cfg: RoleGraphConfig = { ...o.cfg, baseUrl };
  const server: ChildProcess = spawn(o.command.replace("{port}", String(o.port)), { cwd: o.projectDir, shell: true, stdio: "ignore", detached: true });
  const originals = new Map<string, string>();
  const restore = () => {
    for (const [f, text] of originals) writeFileSync(f, text);
    clearJournal(root);
  };
  // any way the process ends must put the guards back; SIGKILL is covered by the journal on the next run
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
  const onSignal = (sig: NodeJS.Signals) => {
    restore();
    process.exit(128 + (sig === "SIGINT" ? 2 : sig === "SIGTERM" ? 15 : 1));
  };
  for (const s of signals) process.once(s, onSignal);
  try {
    await waitUp(baseUrl);
    const probe = async (targets: Mutant["targets"]) => {
      const r = await runMatrix({ cfg, store: o.store, inventory: o.inventory, request: o.request, approved: o.approved, targets, requests: o.store.readRequests() });
      return new Set(r.findings.map((f) => f.id));
    };
    const killed: string[] = [];
    const survived: NewFinding[] = [];
    const baselines = new Map<string, Set<string>>();
    for (const m of o.mutants) {
      if (!m.targets.length) continue;
      const key = JSON.stringify(m.targets);
      if (!baselines.has(key)) baselines.set(key, await probe(m.targets));
      const base = baselines.get(key)!;
      const isNew = (found: Set<string>) => [...found].some((id) => !base.has(id));
      const file = join(o.projectDir, m.file);
      const original = originals.get(file) ?? readFileSync(file, "utf8");
      originals.set(file, original);
      writeJournal(root, originals); // before the edit: a killed run is undone by the next one
      writeFileSync(file, applyEdit(original, m.edit));
      // the dev server recompiles at its own pace: look again before calling a mutant a survivor
      await sleep(1500);
      let found: Set<string>;
      try {
        found = await probeUntil(() => probe(m.targets), isNew, [3000, 6000]);
      } finally {
        writeFileSync(file, original);
      }
      // and wait until the original is served again, so the next mutant is not judged against this one
      await sleep(1500);
      await probeUntil(() => probe(m.targets), (f) => !isNew(f), [3000, 6000]);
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
    for (const s of signals) process.off(s, onSignal);
    if (server.pid) {
      try {
        process.kill(-server.pid, "SIGTERM");
      } catch {
        /* already gone */
      }
    }
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
