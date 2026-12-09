import { existsSync, readFileSync } from "node:fs";
import { parse } from "yaml";
import { z } from "zod";

/**
 * rolegraph/waivers.yaml: findings a human accepted for a while, with a reason. Approved under the same lock
 * as the expectations (`rolegraph approve`), owned through CODEOWNERS, and every waiver expires.
 */
export const WaiverSchema = z.object({
  id: z.string().min(1),
  reason: z.string().min(3),
  /** last day the waiver holds, YYYY-MM-DD */
  until: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "until must be YYYY-MM-DD"),
});
export type Waiver = z.infer<typeof WaiverSchema>;

export function loadWaivers(file: string): Waiver[] {
  if (!existsSync(file)) return [];
  const raw: unknown = parse(readFileSync(file, "utf8")) ?? [];
  const parsed = z.array(WaiverSchema).safeParse(raw);
  if (!parsed.success) throw new Error(`invalid ${file}: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  return parsed.data;
}

/** Ids waived today; expired waivers are returned so they can be reported, and no longer apply. */
export function activeWaivers(list: Waiver[], today = new Date().toISOString().slice(0, 10)): { active: Set<string>; expired: Waiver[] } {
  const active = new Set<string>();
  const expired: Waiver[] = [];
  for (const w of list) {
    if (w.until >= today) active.add(w.id);
    else expired.push(w);
  }
  return { active, expired };
}
