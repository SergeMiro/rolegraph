import { spawn } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { NewFinding } from "../core/findings.ts";
import { log } from "../core/log.ts";
import { FINDING_TYPES, type FindingType } from "../core/types.ts";

export interface TestOutcome {
  id: string;
  title: string;
  file: string;
  status: "passed" | "failed" | "flaky" | "skipped";
  error?: string;
}

interface JsonSuite {
  title: string;
  file: string;
  specs?: { title: string; file: string; tests: { status: string; results: { status: string; error?: { message?: string } }[] }[] }[];
  suites?: JsonSuite[];
}

/** The finding id is embedded in every generated test title as "[id] ...". */
export const idOfTitle = (title: string) => /^\[([^\]]+)\]/.exec(title)?.[1];

export function parseReport(json: { suites?: JsonSuite[] }): TestOutcome[] {
  const out: TestOutcome[] = [];
  const walk = (s: JsonSuite) => {
    for (const spec of s.specs ?? []) {
      const id = idOfTitle(spec.title);
      if (!id) continue;
      for (const t of spec.tests) {
        // expected = passed, unexpected = failed on every retry, flaky = failed then passed
        const status = t.status === "expected" ? "passed" : t.status === "flaky" ? "flaky" : t.status === "skipped" ? "skipped" : "failed";
        const err = t.results.find((r) => r.error)?.error?.message;
        // eslint-disable-next-line no-control-regex -- strip ANSI colors from Playwright messages
        out.push({ id, title: spec.title, file: spec.file, status, error: err?.replace(/\u001b\[[0-9;]*m/g, "").split("\n").slice(0, 6).join("\n") });
      }
    }
    for (const c of s.suites ?? []) walk(c);
  };
  for (const s of json.suites ?? []) walk(s);
  return out;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Run the generated Playwright suite with the JSON reporter. `ids` limits the run to the tests of these findings. */
export async function runTests(projectDir: string, opts: { ids?: string[]; retries?: number } = {}): Promise<TestOutcome[]> {
  const cfgFile = join(projectDir, "rolegraph", "playwright.config.ts");
  if (!existsSync(cfgFile)) throw new Error("no generated tests; run `rolegraph generate` first");
  const out = join(projectDir, "rolegraph", "results", "report.json");
  rmSync(out, { force: true });
  const bin = join(projectDir, "node_modules", ".bin", "playwright");
  const args = ["test", "-c", "rolegraph/playwright.config.ts", `--retries=${opts.retries ?? 3}`];
  if (opts.ids?.length) args.push("--grep", opts.ids.map((id) => escapeRe(`[${id}]`)).join("|"));
  const local = existsSync(bin);
  log(`tests: playwright ${args.join(" ")}`);
  const code = await new Promise<number>((resolve, reject) => {
    const child = spawn(local ? bin : "npx", local ? args : ["playwright", ...args], {
      cwd: projectDir,
      // TG_JSON_OUT: playwright configs generated before the rename still read it
      env: { ...process.env, ROLEGRAPH_JSON_OUT: out, TG_JSON_OUT: out },
      stdio: ["ignore", "ignore", "inherit"],
    });
    child.on("error", reject);
    child.on("exit", (c) => resolve(c ?? 1));
  });
  if (!existsSync(out)) throw new Error(`playwright exited with ${code} and wrote no report`);
  const results = parseReport(JSON.parse(readFileSync(out, "utf8")) as { suites?: JsonSuite[] });
  const n = (s: TestOutcome["status"]) => results.filter((r) => r.status === s).length;
  log(`tests: ${n("passed")} passed, ${n("failed")} failed, ${n("flaky")} flaky`);
  return results;
}

/** Failed and flaky tests become findings; a flaky test still blocks the gate. */
export function findingsOf(results: TestOutcome[]): NewFinding[] {
  return results
    .filter((r) => r.status === "failed" || r.status === "flaky")
    .map((r) => {
      const prefix = r.id.split(":")[0] as FindingType;
      const parts = r.id.split(":");
      return {
        id: r.id,
        type: FINDING_TYPES.includes(prefix) ? prefix : "test_failure",
        source: "tests" as const,
        title: r.title.replace(/^\[[^\]]+\]\s*/, ""),
        detail: (r.status === "flaky" ? "FLAKY: failed, then passed on a retry. " : "") + (r.error ?? ""),
        role: prefix === "test_failure" ? parts[2] : parts[1],
        severity: prefix === "api_leak" || r.status === "failed" ? ("high" as const) : ("medium" as const),
        flaky: r.status === "flaky" || undefined,
        verify: { kind: "test" as const, file: r.file, title: r.title },
      };
    });
}
