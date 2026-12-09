import { ANONYMOUS, type Access, type Endpoint, type Expectation, type Guard, type MatrixCell } from "../core/types.ts";

/** A redirect here means "you may not": sign-in, forbidden, denied, unauthorized pages. */
export const DENY_REDIRECT = /login|signin|sign-in|forbidden|denied|unauthori/i;

export function accessFromGuard(guard: Guard, role: string): Access {
  if (guard === "public") return "allow";
  if (guard === "unknown") return "unknown";
  if (guard.includes(role)) return "allow";
  if (guard.includes("authenticated") && role !== ANONYMOUS) return "allow";
  return "deny";
}

/** "DELETE /api/users/:id" or "/api/users/:id" (any method). */
export function parseEndpointMatch(s: string): { method?: string; path: string } {
  const m = /^([A-Z]+)\s+(\S+)$/.exec(s.trim());
  return m ? { method: m[1], path: m[2]! } : { path: s.trim() };
}

export function expectationsFor(endpoint: Pick<Endpoint, "method" | "path">, approved: Expectation[]): Expectation[] {
  return approved.filter((e) => {
    if (!e.match.endpoint) return false;
    const m = parseEndpointMatch(e.match.endpoint);
    // both sides are templates: compare them literally (/api/requests/export is not /api/requests/:id)
    return (!m.method || m.method === endpoint.method) && m.path === endpoint.path;
  });
}

/**
 * Expected access for one cell. Priority: approved spec expectations, then the guard from the inventory.
 * No source → "unknown", which becomes an "unspecified" finding.
 */
export function expectedAccess(endpoint: Endpoint, role: string, approved: Expectation[]): Pick<MatrixCell, "expected" | "source"> {
  const exps = expectationsFor(endpoint, approved);
  if (exps.length) return { expected: exps.some((e) => e.allowedRoles.includes(role)) ? "allow" : "deny", source: "spec" };
  const a = accessFromGuard(endpoint.guard, role);
  return { expected: a, source: a === "unknown" ? "none" : "guard" };
}

/** Expected access to a page: approved expectations matching the route, then the page guard. */
export function expectedPageAccess(route: { path: string; guard: Guard }, role: string, approved: Expectation[]): Pick<MatrixCell, "expected" | "source"> {
  const exps = approved.filter((e) => e.match.route === route.path);
  if (exps.length) return { expected: exps.some((e) => e.allowedRoles.includes(role)) ? "allow" : "deny", source: "spec" };
  const a = accessFromGuard(route.guard, role);
  return { expected: a, source: a === "unknown" ? "none" : "guard" };
}
