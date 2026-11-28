import { execFileSync } from "node:child_process";
import type { Graph, Inventory } from "./core/types.ts";
import { GraphSchema, InventorySchema } from "./core/types.ts";

/** Read an artifact as it is on another git ref; undefined when it did not exist there. */
export function atRef<T>(root: string, ref: string, relPath: string, parse: (raw: unknown) => T): T | undefined {
  try {
    const text = execFileSync("git", ["show", `${ref}:./${relPath}`], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    return parse(JSON.parse(text));
  } catch {
    return undefined;
  }
}

export const readInventoryAt = (root: string, ref: string) => atRef(root, ref, "testgraph/inventory.json", (r) => InventorySchema.parse(r));
export const readGraphAt = (root: string, ref: string, role: string) => atRef(root, ref, `testgraph/graph/${role}.json`, (r) => GraphSchema.parse(r));

export interface Diff {
  routes: { added: string[]; removed: string[]; guardChanged: { path: string; from: unknown; to: unknown }[] };
  endpoints: { added: string[]; removed: string[]; guardChanged: { endpoint: string; from: unknown; to: unknown }[] };
  actions: Record<string, { added: string[]; removed: string[] }>;
  untested: string[];
}

const actionKeys = (g?: Graph) => new Set((g?.states ?? []).flatMap((s) => s.actions.filter((a) => !a.skipped).map((a) => `${s.route} ${a.id}`)));

/** What changed between two versions of the inventory and the graphs; actions without a generated test listed apart. */
export function diffArtifacts(base: { inv?: Inventory; graphs: Record<string, Graph | undefined> }, head: { inv: Inventory; graphs: Record<string, Graph | undefined> }, testedEdges: Set<string>): Diff {
  const bi = base.inv ?? { routes: [], endpoints: [], serverActions: [] };
  const r0 = new Map(bi.routes.map((r) => [r.path, r.guard]));
  const r1 = new Map(head.inv.routes.map((r) => [r.path, r.guard]));
  const e0 = new Map(bi.endpoints.map((e) => [`${e.method} ${e.path}`, e.guard]));
  const e1 = new Map(head.inv.endpoints.map((e) => [`${e.method} ${e.path}`, e.guard]));
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const actions: Diff["actions"] = {};
  const untested: string[] = [];
  for (const role of [...new Set([...Object.keys(base.graphs), ...Object.keys(head.graphs)])].sort()) {
    const a0 = actionKeys(base.graphs[role]);
    const a1 = actionKeys(head.graphs[role]);
    const added = [...a1].filter((k) => !a0.has(k)).sort();
    const removed = [...a0].filter((k) => !a1.has(k)).sort();
    if (added.length || removed.length) actions[role] = { added, removed };
    for (const k of added) if (!testedEdges.has(`${role} ${k}`)) untested.push(`${role}: ${k}`);
  }
  return {
    routes: {
      added: [...r1.keys()].filter((k) => !r0.has(k)).sort(),
      removed: [...r0.keys()].filter((k) => !r1.has(k)).sort(),
      guardChanged: [...r1].filter(([k, g]) => r0.has(k) && !same(r0.get(k), g)).map(([path, to]) => ({ path, from: r0.get(path), to })),
    },
    endpoints: {
      added: [...e1.keys()].filter((k) => !e0.has(k)).sort(),
      removed: [...e0.keys()].filter((k) => !e1.has(k)).sort(),
      guardChanged: [...e1].filter(([k, g]) => e0.has(k) && !same(e0.get(k), g)).map(([endpoint, to]) => ({ endpoint, from: e0.get(endpoint), to })),
    },
    actions,
    untested,
  };
}

export function diffMarkdown(d: Diff, ref: string): string {
  const list = (xs: string[]) => (xs.length ? xs.map((x) => `- \`${x}\``).join("\n") : "_none_");
  const lines = [
    `### TestGraph diff against \`${ref}\``,
    "",
    `**Routes** added: ${d.routes.added.length}, removed: ${d.routes.removed.length}, permission changes: ${d.routes.guardChanged.length}`,
    list([...d.routes.added.map((x) => `+ ${x}`), ...d.routes.removed.map((x) => `- ${x}`), ...d.routes.guardChanged.map((x) => `~ ${x.path}: ${JSON.stringify(x.from)} → ${JSON.stringify(x.to)}`)]),
    "",
    `**Endpoints** added: ${d.endpoints.added.length}, removed: ${d.endpoints.removed.length}, permission changes: ${d.endpoints.guardChanged.length}`,
    list([...d.endpoints.added.map((x) => `+ ${x}`), ...d.endpoints.removed.map((x) => `- ${x}`), ...d.endpoints.guardChanged.map((x) => `~ ${x.endpoint}: ${JSON.stringify(x.from)} → ${JSON.stringify(x.to)}`)]),
    "",
    "**UI actions per role**",
    Object.keys(d.actions).length ? Object.entries(d.actions).map(([r, a]) => `- ${r}: +${a.added.length} / -${a.removed.length}`).join("\n") : "_no change_",
    "",
    `**New actions without a test** (${d.untested.length})`,
    list(d.untested),
  ];
  return lines.join("\n") + "\n";
}
