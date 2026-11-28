import { stringify } from "yaml";
import type { Graph } from "../core/types.ts";

/**
 * Draft transitions from exploration data: an action whose API call changes one entity (POST/PUT/PATCH on
 * /x/:id/...) is a candidate transition; a POST on the collection creates it. States are left for the human,
 * who completes the draft and approves it together with the expectations.
 */
export function deriveFlows(graphs: Graph[]): string {
  const byEntity = new Map<string, { role: string; route: string; action: string; endpoint: string; create: boolean }[]>();
  for (const g of graphs) {
    for (const s of g.states) {
      for (const a of s.actions) {
        if (a.id.includes("#") || a.outcome !== "ok") continue;
        for (const c of a.apiCalls) {
          if (!["POST", "PUT", "PATCH"].includes(c.method) || c.status >= 400) continue;
          const parts = c.path.split("/").filter(Boolean);
          const idAt = parts.findIndex((p) => p.startsWith(":"));
          const entity = (idAt > 0 ? parts[idAt - 1] : parts[parts.length - 1]) ?? c.path;
          const create = idAt < 0 && c.method === "POST";
          if (idAt < 0 && !create) continue;
          const list = byEntity.get(entity) ?? [];
          if (!list.some((x) => x.role === g.role && x.action === a.id)) list.push({ role: g.role, route: s.route, action: a.id, endpoint: `${c.method} ${c.path}`, create });
          byEntity.set(entity, list);
        }
      }
    }
  }
  const drafts = [...byEntity.entries()]
    .filter(([, ts]) => ts.length > 1 && ts.some((t) => t.create))
    .map(([entity, ts]) => ({
      entity,
      states: ["TODO"],
      observe: { route: "TODO: detail route", status: { by: "testid", value: "TODO: element that shows the state" } },
      transitions: ts.map((t) => ({
        name: t.create ? "create" : t.endpoint.split("/").pop() ?? t.action,
        role: t.role,
        route: t.route,
        action: t.action,
        from: t.create ? null : "TODO",
        to: "TODO",
        endpoint: t.endpoint,
      })),
    }));
  return "# Draft lifecycle transitions derived from the explored graphs. Fill the states, then a human approves.\n" + stringify(drafts);
}
