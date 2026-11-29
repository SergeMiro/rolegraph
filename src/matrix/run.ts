import { existsSync } from "node:fs";
import type { APIRequest, APIRequestContext } from "playwright";
import type { NewFinding } from "../core/findings.ts";
import { log } from "../core/log.ts";
import { fillTemplate } from "../core/paths.ts";
import { resetDb } from "../core/reset.ts";
import type { Store } from "../core/store.ts";
import { ANONYMOUS, type Access, type Endpoint, type Expectation, type Inventory, type MatrixCell, type RoleGraphConfig } from "../core/types.ts";
import { expectedAccess, expectedPageAccess } from "./expected.ts";

export const DANGEROUS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const DENY_REDIRECT = /login|signin|sign-in|forbidden|denied|unauthori/i;

/** 2xx allow · 401/403/404 deny · redirect to sign-in/forbidden deny · other 4xx allow (authorized, bad input) · 5xx error */
export function classify(status: number, location?: string): Access | "error" {
  if (status >= 500) return "error";
  if (status >= 200 && status < 300) return "allow";
  if (status >= 300 && status < 400) return location && DENY_REDIRECT.test(location) ? "deny" : "allow";
  if (status === 401 || status === 403 || status === 404) return "deny";
  return "allow";
}

export interface MatrixOptions {
  cfg: RoleGraphConfig;
  store: Store;
  inventory: Inventory;
  request: APIRequest;
  approved?: Expectation[];
  /** limit to these cells (verify) */
  only?: { role: string; method: string; path: string };
  /** limit to these endpoints/pages, every role (mutation probes) */
  targets?: { method: string; path: string }[];
}

export interface MatrixResult {
  cells: MatrixCell[];
  findings: NewFinding[];
}

export const cellKey = (c: Pick<MatrixCell, "role" | "method" | "path" | "kind">) => `${c.kind}:${c.role}:${c.method}:${c.path}`;

export async function runMatrix(o: MatrixOptions): Promise<MatrixResult> {
  const { cfg, store } = o;
  const roles = [ANONYMOUS, ...cfg.roles.map((r) => r.name)];
  const params = cfg.fixtures?.params ?? {};
  const contexts = new Map<string, APIRequestContext>();
  const ctx = async (key: string, file?: string) => {
    let c = contexts.get(key);
    if (!c) {
      if (file && !existsSync(file)) throw new Error(`missing session ${file}; run login first`);
      c = await o.request.newContext({ baseURL: cfg.baseUrl, storageState: file });
      contexts.set(key, c);
    }
    return c;
  };

  interface Job { role: string; endpoint: Endpoint; url?: string; kind: MatrixCell["kind"]; session: string; file?: string }
  const jobs: Job[] = [];
  const want = (role: string, e: Pick<Endpoint, "method" | "path">) =>
    (!o.only || (o.only.role === role && o.only.method === e.method && o.only.path === e.path)) &&
    (!o.targets || o.targets.some((t) => t.method === e.method && t.path === e.path));
  for (const e of o.inventory.endpoints) {
    for (const role of roles) {
      if (!want(role, e)) continue;
      jobs.push({ role, endpoint: e, url: fillTemplate(e.path, params), kind: "vertical", session: role, file: role === ANONYMOUS ? undefined : store.authFile(role) });
    }
  }
  // pages: every role opens every page (GET, no redirects followed)
  for (const r of o.inventory.routes) {
    const page = { method: "GET", path: r.path, file: r.file, guard: r.guard };
    for (const role of roles) {
      if (!want(role, page)) continue;
      jobs.push({ role, endpoint: page, url: fillTemplate(r.path, params), kind: "page", session: role, file: role === ANONYMOUS ? undefined : store.authFile(role) });
    }
  }
  // horizontal: the peer (user B) of a role requests resources owned by the primary user (A)
  for (const r of cfg.roles) {
    if (!r.peer) continue;
    for (const own of cfg.fixtures?.owned?.[r.name] ?? []) {
      const pages = o.inventory.routes.filter((x) => x.path === own.path).map((x) => ({ method: "GET", path: x.path, file: x.file, guard: x.guard }));
      for (const e of [...o.inventory.endpoints.filter((x) => x.path === own.path), ...pages]) {
        if (!want(r.name, e)) continue;
        jobs.push({ role: r.name, endpoint: e, url: fillTemplate(e.path, { ...params, ...own.params }), kind: "horizontal", session: `${r.name}.peer`, file: store.authFile(r.name, true) });
      }
    }
  }
  // safe requests first; every dangerous request gets a fresh DB
  jobs.sort((a, b) => Number(DANGEROUS.has(a.endpoint.method)) - Number(DANGEROUS.has(b.endpoint.method)));

  const cells: MatrixCell[] = [];
  const findings: NewFinding[] = [];
  const approved = o.approved ?? [];
  let dirty = false;
  for (const j of jobs) {
    const { method, path } = j.endpoint;
    const base =
      j.kind === "horizontal"
        ? { expected: "deny" as const, source: "owner" as const }
        : j.kind === "page"
          ? expectedPageAccess(j.endpoint, j.role, approved)
          : expectedAccess(j.endpoint, j.role, approved);
    if (!j.url) {
      cells.push({ role: j.role, method, path, kind: j.kind, ...base, actual: -1 });
      findings.push({
        id: `limit:fixture:${path}`,
        type: "limit",
        source: "matrix",
        title: `No fixture value for a dynamic segment of ${path}`,
        detail: "Add the parameter to fixtures.params in rolegraph/config.ts",
        severity: "medium",
      });
      continue;
    }
    if (DANGEROUS.has(method)) dirty = resetDb(cfg, store.root) || dirty;
    // dangerous calls get a throwaway context: a logout or cookie change must not leak into later requests
    const fresh = DANGEROUS.has(method);
    const c = fresh ? await o.request.newContext({ baseURL: cfg.baseUrl, storageState: j.file }) : await ctx(j.session, j.file);
    const res = await c.fetch(j.url, {
      method,
      data: DANGEROUS.has(method) ? {} : undefined,
      maxRedirects: 0,
      failOnStatusCode: false,
      timeout: 15_000,
    });
    const status = res.status();
    const got = classify(status, res.headers()["location"]);
    if (fresh) await c.dispose();
    cells.push({ role: j.role, method, path, kind: j.kind, ...base, actual: status, url: j.url });
    const where = `${method} ${j.url}`;
    const id = `${j.role}:${method}:${path}`;
    if (got === "error") {
      findings.push({
        id: `test_failure:matrix:${id}`,
        type: "test_failure",
        source: "matrix",
        role: j.role,
        title: `${where} returned ${status} for ${j.role}`,
        detail: "Server error during the permission check; a request with an empty body must be rejected, not crash.",
        severity: "high",
        verify: { kind: "matrix", role: j.role, method, path, horizontal: j.kind === "horizontal" },
      });
    } else if (base.expected === "deny" && got === "allow") {
      findings.push({
        id: `api_leak:${id}`,
        type: "api_leak",
        source: "matrix",
        role: j.role,
        title:
          j.kind === "horizontal"
            ? `A second ${j.role} reaches another ${j.role}'s resource: ${where} → ${status}`
            : `${j.role} can call ${method} ${path} (→ ${status}), expected deny (${base.source})`,
        detail: j.kind === "horizontal" ? "Owner check missing: user B got user A's resource." : `Expected from ${base.source === "spec" ? "approved spec expectations" : "the guard in code"}.`,
        severity: "high",
        verify: { kind: "matrix", role: j.role, method, path, horizontal: j.kind === "horizontal" },
      });
    } else if (base.expected === "allow" && got === "deny") {
      findings.push({
        id: `unexpected:matrix:${id}`,
        type: "unexpected",
        source: "matrix",
        role: j.role,
        title: `${j.role} is denied ${method} ${path} (→ ${status}), expected allow (${base.source})`,
        detail: "Either the permission is broken or the expectation is wrong.",
        severity: "medium",
        verify: { kind: "matrix", role: j.role, method, path, horizontal: false },
      });
    } else if (base.expected === "unknown") {
      findings.push({
        id: `unspecified:${method}:${path}`,
        type: "unspecified",
        source: "matrix",
        title: `Permission for ${method} ${path} is not described`,
        detail: "The guard could not be determined from code and no approved expectation covers it.",
        severity: "medium",
        verify: { kind: "spec" },
      });
    }
  }
  if (dirty) resetDb(cfg, store.root);
  await Promise.all([...contexts.values()].map((c) => c.dispose()));
  cells.sort((a, b) => (cellKey(a) < cellKey(b) ? -1 : 1));
  log(`matrix: ${cells.length} cells, ${findings.length} findings`);
  return { cells, findings };
}
