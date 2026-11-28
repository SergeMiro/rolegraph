import type { Finding, State } from "./types.ts";

export type NewFinding = Omit<Finding, "status" | "firstSeen" | "lastSeen">;

/**
 * Merge the findings of one check run into state.
 * Findings of the same source that match `scope` and were not reproduced become "fixed".
 * Findings can never be closed any other way.
 */
export function applyFindings(
  state: State,
  source: Finding["source"],
  found: NewFinding[],
  scope: (f: Finding) => boolean = () => true,
  now = new Date().toISOString(),
): void {
  const byId = new Map(state.findings.map((f) => [f.id, f]));
  const seen = new Set<string>();
  for (const nf of found) {
    if (seen.has(nf.id)) continue;
    seen.add(nf.id);
    const old = byId.get(nf.id);
    if (old) Object.assign(old, nf, { status: "open", lastSeen: now, triage: old.triage });
    else {
      const f: Finding = { ...nf, status: "open", firstSeen: now, lastSeen: now };
      state.findings.push(f);
      byId.set(f.id, f);
    }
  }
  for (const f of state.findings) {
    if (f.source === source && f.status === "open" && !seen.has(f.id) && scope(f)) {
      f.status = "fixed";
      f.lastSeen = now;
    }
  }
}

export function openFindings(state: State): Finding[] {
  return state.findings.filter((f) => f.status === "open");
}
