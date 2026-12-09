import type { GateResult } from "./core/gate.ts";
import type { State } from "./core/types.ts";

const esc = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");

/** Markdown report built by code. The optional LLM section is labelled advisory and never changes the verdict. */
export function buildReport(state: State, gate: GateResult, approval: string, llmSummary?: string): string {
  const open = state.findings.filter((f) => f.status === "open");
  const fixed = state.findings.filter((f) => f.status === "fixed");
  const cov = state.coverage;
  const pct = (a?: number, b?: number) => (a !== undefined && b ? `${a}/${b} (${Math.round((100 * a) / b)}%)` : "—");
  const lines = [
    "# RoleGraph report",
    "",
    `**Verdict: ${gate.passed ? "PASSED" : "FAILED"}**${gate.reasons.length ? ` — ${gate.reasons.join("; ")}` : ""}`,
    "",
    `Spec approval: \`${approval}\``,
    "",
    "| Coverage | |",
    "|---|---|",
    `| Routes visited | ${pct(cov.routes?.visited, cov.routes?.total)} |`,
    `| Role × endpoint cells checked | ${pct(cov.endpoints?.checked, cov.endpoints?.total)} |`,
    `| Graph actions covered | ${pct(cov.actions?.covered, cov.actions?.total)} |`,
    `| Lifecycle transitions covered | ${pct(cov.transitions?.covered, cov.transitions?.total)} |`,
    "",
    `## Open findings (${open.length})`,
    "",
  ];
  if (open.length) {
    lines.push("| Severity | Type | Id | What |", "|---|---|---|---|");
    for (const f of [...open].sort((a, b) => a.severity.localeCompare(b.severity) || a.id.localeCompare(b.id))) {
      lines.push(`| ${f.severity} | ${f.type}${f.flaky ? " (flaky)" : ""} | \`${esc(f.id)}\` | ${esc(f.title)} |`);
    }
  } else lines.push("None.");
  lines.push("", `Fixed findings: ${fixed.length}.`);
  if (llmSummary) {
    lines.push("", "## Summary (LLM, advisory — not part of the verdict)", "", llmSummary.trim());
  }
  return lines.join("\n") + "\n";
}
