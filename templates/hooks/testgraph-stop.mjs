#!/usr/bin/env node
// Stop hook for Claude Code and Codex: the agent may not finish while `testgraph gate` fails.
// Both tools read {"decision":"block","reason":...} from stdout and continue with the reason as the next prompt.
// Docs: https://code.claude.com/docs/en/hooks (Stop) · https://learn.chatgpt.com/docs/hooks (Stop)
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const MAX_BLOCKS = Number(process.env.TESTGRAPH_STOP_MAX ?? 5);
let input = {};
try {
  input = JSON.parse(readFileSync(0, "utf8") || "{}");
} catch {
  /* no input */
}
const cwd = input.cwd ?? process.cwd();
const counter = join(cwd, "testgraph", ".jobs", "stop-hook-blocks");
const allow = (msg) => {
  rmSync(counter, { force: true });
  process.stdout.write(JSON.stringify(msg ? { systemMessage: msg } : {}) + "\n");
  process.exit(0);
};

const run = (args) => spawnSync("npx", ["--no-install", "testgraph", ...args], { cwd, encoding: "utf8" });
const gate = run(["gate"]);
if (gate.status === 0) allow();
if (gate.status !== 1) allow(`testgraph gate could not run (exit ${gate.status}); not blocking.`);

// loop guard: our own counter, on top of stop_hook_active and the tools' caps
const blocks = existsSync(counter) ? Number(readFileSync(counter, "utf8")) || 0 : 0;
if (input.stop_hook_active && blocks >= MAX_BLOCKS) allow(`testgraph gate still fails after ${blocks} attempts; a human should look.`);
mkdirSync(join(cwd, "testgraph", ".jobs"), { recursive: true });
writeFileSync(counter, String(blocks + 1));

let reason = "testgraph gate fails.";
try {
  const g = JSON.parse(gate.stdout);
  const next = JSON.parse(run(["next", "--limit", "5"]).stdout);
  if (next.humanRequired) allow(`testgraph: ${next.humanRequired}`);
  reason = [
    `testgraph gate fails: ${g.reasons.join("; ")}.`,
    ...next.findings.map((f) => `- ${f.id}: ${f.title} → ${f.then}`),
    "Fix the application code (never the files in testgraph/), re-check with `testgraph verify --id <id>`, then run `testgraph gate`.",
  ].join("\n");
} catch {
  /* keep the short reason */
}
process.stdout.write(JSON.stringify({ decision: "block", reason }) + "\n");
