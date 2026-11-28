import { existsSync, readFileSync } from "node:fs";
import { z } from "zod";
import { sha256 } from "../core/hash.ts";
import { writeJson } from "../core/store.ts";
import type { Field, StateNode } from "../core/types.ts";
import type { Llm } from "../llm/llm.ts";
import { satisfies, type Resolver } from "./forms.ts";

const PlansSchema = z.object({
  /** state id → action ids in the order to try them */
  states: z.record(z.string(), z.array(z.string())).default({}),
  /** field+error hash → value proposed by the resolver */
  values: z.record(z.string(), z.string()).default({}),
});
type Plans = z.infer<typeof PlansSchema>;

/**
 * Everything the LLM said during exploration, stored in testgraph/plans.json (committed).
 * A second run with an unchanged UI is answered from here: zero LLM calls.
 */
export class PlanCache {
  private file: string;
  private data: Plans;
  dirty = false;
  constructor(file: string) {
    this.file = file;
    this.data = existsSync(file) ? PlansSchema.parse(JSON.parse(readFileSync(file, "utf8"))) : { states: {}, values: {} };
  }
  getPlan(id: string) {
    return this.data.states[id];
  }
  setPlan(id: string, order: string[]) {
    this.data.states[id] = order;
    this.dirty = true;
  }
  getValue(k: string) {
    return this.data.values[k];
  }
  setValue(k: string, v: string) {
    this.data.values[k] = v;
    this.dirty = true;
  }
  save() {
    if (this.dirty) writeJson(this.file, this.data);
    this.dirty = false;
  }
}

/** Point 2a: one call per new state. Invented action ids are dropped; missing ones keep their default order. */
export async function planState(llm: Llm | undefined, cache: PlanCache, state: StateNode): Promise<string[] | undefined> {
  const cached = cache.getPlan(state.id);
  if (cached) return cached;
  if (!llm) return undefined;
  const actions = state.actions.filter((a) => !a.skipped).map((a) => ({ id: a.id, kind: a.kind, name: a.name, destructive: a.destructive }));
  if (actions.length < 2) return undefined;
  const r = await llm.ask(
    "explore",
    "Order these UI actions so the most feature-revealing ones come first (forms that create data, then buttons, then navigation). Return {\"order\": [action ids]} using only the given ids.",
    { route: state.route, title: state.title, actions },
    z.object({ order: z.array(z.string()) }),
    2000,
  );
  if (!r) return undefined;
  const known = new Set(actions.map((a) => a.id));
  const order = [...new Set(r.order.filter((id) => known.has(id)))];
  cache.setPlan(state.id, order);
  return order;
}

const fieldKey = (f: Field, error?: string) => sha256(JSON.stringify([f.key, f.type, f.pattern, f.min, f.max, f.minLength, f.maxLength, f.options, error ?? ""])).slice(0, 16);

/** Point 2b: Resolver for fillForm — a value for a field heuristics cannot satisfy or the server rejected. */
export function llmResolver(llm: Llm | undefined, cache: PlanCache): Resolver {
  return async ({ field, error, attempt }) => {
    const k = fieldKey(field, error);
    const cached = cache.getValue(k);
    if (cached !== undefined && attempt <= 1) return cached;
    if (!llm) return undefined;
    const r = await llm.ask(
      "explore",
      "Propose one realistic value for this form field that satisfies its constraints and the server error, if any. Return {\"value\": string}.",
      { field: { label: field.label, type: field.type, required: field.required, pattern: field.pattern, min: field.min, max: field.max, minLength: field.minLength, maxLength: field.maxLength, options: field.options }, serverError: error },
      z.object({ value: z.string() }),
      500,
    );
    if (!r || !satisfies(field, r.value)) return undefined;
    cache.setValue(k, r.value);
    return r.value;
  };
}
