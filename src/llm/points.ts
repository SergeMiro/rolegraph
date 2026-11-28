import { z } from "zod";
import { ExpectationSchema, type Expectation, type Finding, type Inventory } from "../core/types.ts";
import type { Llm } from "./llm.ts";

/** Point 1: spec → expectation drafts. Every entry still has to pass verifyEvidence and a human approval. */
export async function specToExpectations(llm: Llm, spec: string, roles: string[], inv: Inventory): Promise<Expectation[] | undefined> {
  const r = await llm.ask(
    "spec",
    [
      "Extract every feature and permission the spec promises as expectations.",
      "Return {\"expectations\": [{feature, allowedRoles, evidence, match}]}.",
      "allowedRoles: only names from `roles` (use \"anonymous\" for visitors who are not signed in).",
      "evidence: an exact, verbatim sentence or clause copied from the spec (it is checked character by character).",
      "match: {route} or {endpoint: \"METHOD /path\"} from the inventory, or {action: visible button text}; for promised pages missing from the inventory use the path the spec names.",
    ].join(" "),
    { spec, roles, routes: inv.routes.map((x) => x.path), endpoints: inv.endpoints.map((x) => `${x.method} ${x.path}`) },
    z.object({ expectations: z.array(z.unknown()) }),
    32000,
  );
  if (!r) return undefined;
  // keep the valid entries, drop malformed ones instead of failing the whole draft
  return r.expectations.flatMap((e) => {
    const p = ExpectationSchema.safeParse(e);
    return p.success ? [p.data] : [];
  });
}

/** Point 1b: lifecycle flows from the spec, starting from transitions observed in the graphs. Validated by the caller. */
export async function specToFlows(llm: Llm, spec: string, roles: string[], candidates: string): Promise<unknown[] | undefined> {
  const r = await llm.ask(
    "spec",
    [
      "Describe the entity lifecycles the spec promises as flows.",
      "Return {\"flows\": [{entity, states, observe: {route, status: {by: \"testid\"|\"role\"|\"css\", value, name?}}, transitions: [{name, role, route, action, from, to, endpoint}]}]}.",
      "Use only roles from `roles`. Take route, action and endpoint values from `observed` (they exist in the app); from is null for the transition that creates the entity.",
    ].join(" "),
    { spec, roles, observed: candidates },
    z.object({ flows: z.array(z.unknown()) }),
    16000,
  );
  return r?.flows;
}

export const TRIAGE_LABELS = ["real_bug", "flaky_env", "test_bug", "spec_gap"] as const;

/** Point 3: label open findings. Labels only reorder `next`; the gate never reads them. */
export async function triage(llm: Llm, findings: Finding[]): Promise<Record<string, (typeof TRIAGE_LABELS)[number]>> {
  if (!findings.length) return {};
  const r = await llm.ask(
    "triage",
    `Label each finding as one of ${TRIAGE_LABELS.join(", ")}. Return {"labels": {"<finding id>": "<label>"}}.`,
    findings.map((f) => ({ id: f.id, type: f.type, title: f.title, detail: f.detail.slice(0, 500), flaky: f.flaky })),
    z.object({ labels: z.record(z.string(), z.enum(TRIAGE_LABELS)) }),
    4000,
  );
  if (!r) return {};
  const ids = new Set(findings.map((f) => f.id));
  return Object.fromEntries(Object.entries(r.labels).filter(([id]) => ids.has(id)));
}

/** Point 4: a short human summary for the report. Marked advisory there. */
export async function reportSummary(llm: Llm, facts: unknown): Promise<string | undefined> {
  const r = await llm.ask(
    "report",
    "Write a short summary (max 8 bullet points, markdown) of what is broken and what to fix first. Return {\"summary\": string}.",
    facts,
    z.object({ summary: z.string().max(4000) }),
    4000,
  );
  return r?.summary;
}
