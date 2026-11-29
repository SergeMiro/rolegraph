import { existsSync, readFileSync } from "node:fs";
import { parse } from "yaml";
import { z } from "zod";
import { ANONYMOUS, ExpectationSchema, type Expectation, type RoleGraphConfig } from "../core/types.ts";

/** Load and validate expectations.yaml. Roles outside config.ts (plus "anonymous") are rejected. */
export function loadExpectations(file: string, cfg: RoleGraphConfig): Expectation[] {
  if (!existsSync(file)) return [];
  const raw: unknown = parse(readFileSync(file, "utf8")) ?? [];
  const list = z.array(ExpectationSchema).safeParse(raw);
  if (!list.success) throw new Error(`invalid ${file}: ${list.error.message}`);
  const roles = new Set([ANONYMOUS, ...cfg.roles.map((r) => r.name)]);
  for (const e of list.data) {
    const bad = e.allowedRoles.filter((r) => !roles.has(r));
    if (bad.length) throw new Error(`invalid ${file}: "${e.feature}" uses unknown role(s) ${bad.join(", ")}`);
  }
  return list.data;
}
