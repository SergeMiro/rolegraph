import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { NewFinding } from "../core/findings.ts";
import { matchTemplate } from "../core/paths.ts";
import type { Expectation, Graph, Inventory } from "../core/types.ts";
import { parseEndpointMatch } from "../matrix/expected.ts";

const SOURCE = /\.(tsx?|jsx?)$/;

/** Does a literal UI text appear anywhere in the app sources? (for action expectations) */
export function textInSources(dir: string, text: string): boolean {
  const walk = (d: string): boolean => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.name === "node_modules" || e.name.startsWith(".") || e.name === "testgraph") continue;
      const p = join(d, e.name);
      if (e.isDirectory() ? walk(p) : SOURCE.test(e.name) && readFileSync(p, "utf8").includes(text)) return true;
    }
    return false;
  };
  return walk(dir);
}

const sameEndpoint = (m: string, method: string, path: string) => {
  const p = parseEndpointMatch(m);
  return (!p.method || p.method === method) && (p.path === path || matchTemplate(path, [p.path]) === p.path);
};

/**
 * Three sources of truth: spec (approved expectations), code (inventory), runtime (graphs).
 * missing = promised but neither in code nor in the graph; unexpected = reachable by a role the spec does not allow;
 * undocumented = in code but covered by no expectation.
 */
export function matchSpec(expectations: Expectation[], inv: Inventory, graphs: Graph[], projectDir: string): NewFinding[] {
  const out: NewFinding[] = [];
  const allowed = new Map<string, Set<string>>();
  const allow = (key: string, roles: string[]) => {
    const s = allowed.get(key) ?? new Set<string>();
    roles.forEach((r) => s.add(r));
    allowed.set(key, s);
  };
  for (const e of expectations) {
    if (e.match.route) allow(`route:${e.match.route}`, e.allowedRoles);
    if (e.match.endpoint) allow(`endpoint:${e.match.endpoint}`, e.allowedRoles);
    if (e.match.action) allow(`action:${e.match.action}`, e.allowedRoles);
  }
  const seen = new Set<string>();
  for (const e of expectations) {
    const quote = `Spec: "${e.evidence}"`;
    if (e.match.route) {
      const route = e.match.route;
      const inCode = inv.routes.some((r) => r.path === route);
      const reachedBy = graphs.filter((g) => g.states.some((s) => s.route === route && !s.transient)).map((g) => g.role);
      if (!inCode && !reachedBy.length && !seen.has(`missing:route:${route}`)) {
        seen.add(`missing:route:${route}`);
        out.push({ id: `missing:route:${route}`, type: "missing", source: "spec", title: `"${e.feature}" (${route}) is in the spec but not implemented`, detail: quote, severity: "high", verify: { kind: "spec" } });
      }
      const ok = allowed.get(`route:${route}`)!;
      for (const role of reachedBy.filter((r) => !ok.has(r))) {
        out.push({ id: `unexpected:route:${role}:${route}`, type: "unexpected", source: "spec", role, title: `${role} can open ${route}; the spec allows ${[...ok].join(", ")}`, detail: quote, severity: "high", verify: { kind: "spec" } });
      }
    }
    if (e.match.endpoint) {
      const m = e.match.endpoint;
      if (!inv.endpoints.some((x) => sameEndpoint(m, x.method, x.path)) && !seen.has(`missing:endpoint:${m}`)) {
        seen.add(`missing:endpoint:${m}`);
        out.push({ id: `missing:endpoint:${m}`, type: "missing", source: "spec", title: `"${e.feature}" (${m}) is in the spec but no such endpoint exists`, detail: quote, severity: "high", verify: { kind: "spec" } });
      }
      // who may call it at runtime is the matrix' job (approved expectations feed the expected matrix)
    }
    if (e.match.action) {
      const text = e.match.action;
      const hits = graphs.flatMap((g) => g.states.filter((s) => !s.transient).flatMap((s) => s.actions.filter((a) => a.name === text).map((a) => ({ role: g.role, route: s.route, action: a }))));
      if (!hits.length && !textInSources(projectDir, text) && !seen.has(`missing:action:${text}`)) {
        seen.add(`missing:action:${text}`);
        out.push({ id: `missing:action:${text}`, type: "missing", source: "spec", title: `"${e.feature}" (action "${text}") is in the spec but not in the app`, detail: quote, severity: "high", verify: { kind: "spec" } });
      }
      const ok = allowed.get(`action:${text}`)!;
      for (const h of hits.filter((x) => !ok.has(x.role))) {
        // same id as the explore check, so one defect stays one finding
        out.push({ id: `unexpected:ui:${h.role}:${h.action.id.split("#")[0]}`, type: "unexpected", source: "spec", role: h.role, title: `${h.role} sees "${text}" on ${h.route}; the spec allows it for ${[...ok].join(", ")}`, detail: quote, severity: "medium", verify: { kind: "spec" } });
      }
    }
  }
  for (const r of inv.routes) {
    if (!expectations.some((e) => e.match.route === r.path)) {
      out.push({ id: `undocumented:route:${r.path}`, type: "undocumented", source: "spec", title: `Route ${r.path} (${r.file}) is not described in the spec`, detail: "Add an expectation with a spec quote, or remove the route.", severity: "low", verify: { kind: "spec" } });
    }
  }
  for (const ep of inv.endpoints) {
    if (!expectations.some((e) => e.match.endpoint && sameEndpoint(e.match.endpoint, ep.method, ep.path))) {
      out.push({ id: `undocumented:endpoint:${ep.method} ${ep.path}`, type: "undocumented", source: "spec", title: `Endpoint ${ep.method} ${ep.path} (${ep.file}) is not described in the spec`, detail: "Add an expectation with a spec quote, or remove the endpoint.", severity: "low", verify: { kind: "spec" } });
    }
  }
  const uniq = new Map(out.map((f) => [f.id, f]));
  return [...uniq.values()];
}
