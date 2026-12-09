import type { State } from "./types.ts";

export type ApprovalStatus = "ok" | "missing" | "spec_changed" | "expectations_changed" | "flows_changed" | "waivers_changed" | "not_required";

export interface GateResult {
  passed: boolean;
  exitCode: 0 | 1;
  reasons: string[];
  open: number;
  /** open findings an approved, unexpired waiver accepts; they do not block */
  waived: number;
}

/** Phases that must have run before the gate can pass. A human can narrow this in config `gate.require`. */
export const REQUIRED_PHASES = ["scan", "matrix", "explore", "tests", "spec"];

/** Deterministic verdict: only code decides. LLM output never enters here. */
export function computeGate(state: State, approval: ApprovalStatus, phasesRequired: string[] = REQUIRED_PHASES, waived: Set<string> = new Set()): GateResult {
  const reasons: string[] = [];
  const all = state.findings.filter((f) => f.status === "open");
  const open = all.filter((f) => !waived.has(f.id));
  if (open.length) reasons.push(`${open.length} open finding${open.length === 1 ? "" : "s"}`);
  if (approval !== "ok" && approval !== "not_required") reasons.push(`approval: ${approval}`);
  for (const p of phasesRequired) if (!state.phases[p]) reasons.push(`phase not run: ${p}`);
  const passed = reasons.length === 0;
  return { passed, exitCode: passed ? 0 : 1, reasons, open: open.length, waived: all.length - open.length };
}
