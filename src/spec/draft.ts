import { stringify } from "yaml";
import { ANONYMOUS, type Guard, type Inventory } from "../core/types.ts";

const rolesOf = (g: Guard, roles: string[]): string[] =>
  g === "public" ? [ANONYMOUS, ...roles] : g === "unknown" ? [] : g.includes("authenticated") ? [...roles] : g.filter((r) => roles.includes(r));

/** Template expectations from the inventory: one entry per route and endpoint, roles from the guard, evidence empty. */
export function draftFromInventory(inv: Inventory, roles: string[]): string {
  const entries = [
    ...inv.routes.map((r) => ({ feature: `Page ${r.path}`, allowedRoles: rolesOf(r.guard, roles), evidence: "", match: { route: r.path } })),
    ...inv.endpoints.map((e) => ({ feature: `${e.method} ${e.path}`, allowedRoles: rolesOf(e.guard, roles), evidence: "", match: { endpoint: `${e.method} ${e.path}` } })),
  ];
  return (
    "# Draft generated from the code (guards). Fill `evidence` with verbatim spec quotes, fix roles,\n" +
    "# then rename to expectations.yaml and ask a human to run `rolegraph approve`.\n" +
    stringify(entries)
  );
}
