/**
 * Records a real RoleGraph run on an isolated copy of the demo app for the GitHub Pages site:
 * find → fix → verify → gate. Writes site/data/run.json. Needs Chrome (ROLEGRAPH_CHANNEL=chrome) or Playwright's Chromium.
 *
 *   node scripts/site-data.ts
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Engine } from "../src/engine.ts";
import { toMermaid } from "../src/explore/mermaid.ts";
import { approve } from "../src/spec/approval.ts";
import { DemoCopy } from "../test/e2e/copy.ts";
import { startFakeLlm } from "../test/e2e/fake-llm-server.ts";
import { fixFor } from "../test/e2e/fixes.ts";

const ROOT = join(import.meta.dirname, "..");
const OUT = join(ROOT, "site", "data", "run.json");
process.env.ROLEGRAPH_CHANNEL ??= "chrome";

const copy = new DemoCopy(3110);
const llm = await startFakeLlm();
const transcript: { cmd: string; ms: number; out: unknown }[] = [];
const t0 = Date.now();
try {
  // The human part, scripted for this recording only: approve the expectations, configure an LLM.
  const rg = (f: string) => join(copy.dir, "rolegraph", f);
  writeFileSync(rg("config.ts"), readFileSync(rg("config.ts"), "utf8").replace("  browser:", `  llm: { provider: "openai", model: "stand-in", baseUrl: ${JSON.stringify(llm.url)} },\n  browser:`));
  approve(join(copy.dir, "SPEC.md"), rg("expectations.yaml"), rg("approval.lock.json"), "site-recording", rg("flows.yaml"));
  Object.assign(process.env, copy.env(), { OPENAI_API_KEY: "stand-in" });
  await copy.start();

  const engine = new Engine(copy.dir);
  const run = async <T>(cmd: string, fn: () => Promise<T> | T): Promise<T> => {
    const start = Date.now();
    const out = await fn();
    transcript.push({ cmd, ms: Date.now() - start, out });
    process.stderr.write(`site-data: ${cmd} done in ${Math.round((Date.now() - start) / 1000)}s\n`);
    return out;
  };

  await run("rolegraph scan", () => engine.scan().then(({ inventory: _, ...rest }) => rest));
  await run("rolegraph matrix", () => engine.matrix());
  await run("rolegraph explore", () => engine.explore());
  await run("rolegraph generate", () => engine.generate());
  await run("rolegraph test", () => engine.test().then(({ coverage: _, ...rest }) => rest));
  await run("rolegraph spec", () => engine.spec());
  await run("rolegraph flows", () => engine.flows());
  await run("rolegraph status", () => engine.status());
  await run("rolegraph gate", () => engine.gate());

  const cfg = await engine.config();
  const roles = engine.roleNames(cfg);
  const state = engine.store.readState();
  const before = {
    gate: engine.gate(),
    status: engine.status(),
    next: engine.next(50),
    findings: state.findings.filter((f) => f.status === "open"),
    matrix: state.matrix,
  };
  const graphs = roles.map((r) => {
    const g = engine.store.readGraph(r);
    if (!g) throw new Error(`no graph for ${r}`);
    return {
      role: r,
      mermaid: toMermaid(g),
      states: g.states.map((s) => ({
        id: s.id.slice(0, 6),
        route: s.route,
        url: s.url,
        transient: s.transient,
        actions: s.actions.map((a) => ({ name: a.name, kind: a.kind, outcome: a.outcome, skipped: a.skipped, calls: a.apiCalls.map((c) => `${c.method} ${c.path} → ${c.status}`) })),
      })),
    };
  });

  // The agent part: next → fix → verify, then a clean CI run.
  const agent: { step: string; detail: string }[] = [];
  const applied = new Set<string>();
  for (const f of before.next.findings) {
    const fix = fixFor(f.id);
    if (!fix) {
      agent.push({ step: "no fix", detail: f.id });
      continue;
    }
    if (applied.has(fix.name)) continue;
    fix.apply(copy);
    applied.add(fix.name);
    agent.push({ step: "fix", detail: fix.name });
  }
  await copy.start();
  for (const f of before.next.findings) {
    const v = await run(`rolegraph verify --id ${f.id}`, () => engine.verify(f.id));
    agent.push({ step: "verify", detail: `${f.id} → ${v.status}` });
  }
  const ci = await run("rolegraph ci", () => engine.ci());
  agent.push({ step: "gate", detail: ci.gate.passed ? "passed (exit 0)" : `failed: ${ci.gate.reasons.join(", ")}` });

  const data = {
    version: (JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { version: string }).version,
    browser: `local ${process.env.ROLEGRAPH_CHANNEL === "chrome" ? "Chrome" : "Chromium"} via Playwright`,
    llm: "scripted OpenAI-compatible stand-in (only fills the INN field and orders exploration); approval scripted for this recording",
    durationMs: Date.now() - t0,
    spec: readFileSync(join(copy.dir, "SPEC.md"), "utf8"),
    inventory: engine.store.readInventory(),
    roles,
    graphs,
    before,
    agent,
    after: { gate: ci.gate, status: engine.status() },
    transcript,
  };
  mkdirSync(join(ROOT, "site", "data"), { recursive: true });
  // The published run carries no clock time: ISO timestamps are cut to the date.
  const dateOnly = (_k: string, v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(v) ? v.slice(0, 10) : v);
  writeFileSync(OUT, JSON.stringify(data, dateOnly, 1) + "\n");
  process.stderr.write(`site-data: wrote ${OUT}; before: ${before.gate.open} open, after: gate ${ci.gate.passed ? "passed" : "failed"}\n`);
} finally {
  await copy.dispose();
  await llm.close();
}
