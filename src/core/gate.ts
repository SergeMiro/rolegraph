import type { State } from "./types.ts";

export type ApprovalStatus = "ok" | "missing" | "spec_changed" | "expectations_changed" | "flows_changed" | "not_required";

export interface GateResult {
  passed: boolean;
  exitCode: 0 | 1;
  reasons: string[];
  open: number;
}

/** Deterministic verdict: only code decides. LLM output never enters here. */
export function computeGate(state: State, approval: ApprovalStatus, phasesRequired: string[] = ["scan"]): GateResult {
  const reasons: string[] = [];
  const open = state.findings.filter((f) => f.status === "open");
  if (open.length) reasons.push(`${open.length} open finding${open.length === 1 ? "" : "s"}`);
  if (approval !== "ok" && approval !== "not_required") reasons.push(`approval: ${approval}`);
  for (const p of phasesRequired) if (!state.phases[p]) reasons.push(`phase not run: ${p}`);
  const passed = reasons.length === 0;
  return { passed, exitCode: passed ? 0 : 1, reasons, open: open.length };
}
