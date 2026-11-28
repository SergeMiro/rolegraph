import { existsSync, readFileSync } from "node:fs";
import { parse } from "yaml";
import { z } from "zod";
import { ANONYMOUS, LocatorSchema, type TestGraphConfig } from "../core/types.ts";

export const TransitionSchema = z.object({
  name: z.string().min(1),
  role: z.string(),
  /** route template of the state where the action is, e.g. /requests/:id */
  route: z.string(),
  /** action id in the role's graph, e.g. "button:Take in work" or "form:Submit request" */
  action: z.string(),
  /** null = the transition creates the entity */
  from: z.string().nullable(),
  to: z.string(),
  /** API behind the action, e.g. "POST /api/requests/:id/take" (used by negative API tests) */
  endpoint: z.string().optional(),
});
export type Transition = z.infer<typeof TransitionSchema>;

export const FlowSchema = z.object({
  entity: z.string().min(1),
  states: z.array(z.string()).min(1),
  /** where every role reads the current state: detail route + locator of the status text */
  observe: z.object({ route: z.string(), status: LocatorSchema }),
  transitions: z.array(TransitionSchema).min(1),
});
export type Flow = z.infer<typeof FlowSchema>;

export function loadFlows(file: string, cfg: TestGraphConfig): Flow[] {
  if (!existsSync(file)) return [];
  const list = z.array(FlowSchema).safeParse(parse(readFileSync(file, "utf8")) ?? []);
  if (!list.success) throw new Error(`invalid ${file}: ${list.error.message}`);
  for (const f of list.data) {
    const err = flowError(f, cfg);
    if (err) throw new Error(`invalid ${file}: ${err}`);
  }
  return list.data;
}

/** Semantic checks beyond the schema: known roles and states, a creating transition. */
export function flowError(f: Flow, cfg: TestGraphConfig): string | undefined {
  const roles = new Set([ANONYMOUS, ...cfg.roles.map((r) => r.name)]);
  for (const t of f.transitions) {
    if (!roles.has(t.role)) return `${f.entity}.${t.name} uses unknown role ${t.role}`;
    for (const s of [t.from, t.to]) if (s !== null && !f.states.includes(s)) return `${f.entity}.${t.name} uses unknown state ${s}`;
  }
  if (!f.transitions.some((t) => t.from === null)) return `${f.entity} has no creating transition (from: null)`;
  return undefined;
}

/** Every simple path from creation to a state with no outgoing transition. */
export function lifecyclePaths(f: Flow): Transition[][] {
  const out: Transition[][] = [];
  const walk = (path: Transition[], state: string) => {
    const next = f.transitions.filter((t) => t.from === state && !path.includes(t));
    if (!next.length) return out.push(path);
    for (const t of next) walk([...path, t], t.to);
  };
  for (const c of f.transitions.filter((t) => t.from === null)) walk([c], c.to);
  return out;
}

/** The shortest chain of transitions that brings a new entity into `state`. */
export function chainTo(f: Flow, state: string): Transition[] | undefined {
  for (const p of lifecyclePaths(f)) {
    const i = p.findIndex((t) => t.to === state);
    if (i >= 0) return p.slice(0, i + 1);
  }
  return undefined;
}
