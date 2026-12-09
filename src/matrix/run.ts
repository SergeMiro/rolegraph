import { existsSync } from "node:fs";
import type { APIRequest, APIRequestContext } from "playwright";
import type { NewFinding } from "../core/findings.ts";
import { log } from "../core/log.ts";
import { fillTemplate } from "../core/paths.ts";
import { resetDb } from "../core/reset.ts";
import type { Store } from "../core/store.ts";
import { ANONYMOUS, type Access, type Endpoint, type Expectation, type Inventory, type MatrixCell, type RecordedRequest, type RoleGraphConfig } from "../core/types.ts";
import { classifyAction, linkActions, type ActionManifest } from "./actions.ts";
import { fieldLeaks } from "./fields.ts";
import { DENY_REDIRECT, accessFromGuard, expectedAccess, expectedPageAccess } from "./expected.ts";

export const DANGEROUS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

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
  /** requests recorded by explore: their bodies replace `{}`, and server action calls are replayed per role */
  requests?: RecordedRequest[];
  /** server action ids from the Next.js build, to link recorded calls to scanned actions */
  actionManifest?: ActionManifest;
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

  interface Job { role: string; endpoint: Endpoint; url?: string; kind: MatrixCell["kind"]; session: string; file?: string; action?: string }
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
  // tenant: the same role in another organization, denied even resources shared inside A's organization
  for (const r of cfg.roles) {
    for (const own of cfg.fixtures?.owned?.[r.name] ?? []) {
      const pages = o.inventory.routes.filter((x) => x.path === own.path).map((x) => ({ method: "GET", path: x.path, file: x.file, guard: x.guard }));
      for (const e of [...o.inventory.endpoints.filter((x) => x.path === own.path), ...pages]) {
        if (!want(r.name, e)) continue;
        const url = fillTemplate(e.path, { ...params, ...own.params });
        if (r.peer && !own.shared) jobs.push({ role: r.name, endpoint: e, url, kind: "horizontal", session: `${r.name}.peer`, file: store.authFile(r.name, true) });
        if (r.tenant) jobs.push({ role: r.name, endpoint: e, url, kind: "tenant", session: `${r.name}.tenant`, file: store.authFile(r.name, "tenant") });
      }
    }
  }
  // server actions: the call the UI made, replayed by every role (Next-Action header + the recorded body)
  const linked = linkActions(o.inventory, o.requests ?? [], o.actionManifest ?? new Map());
  for (const t of linked.targets) {
    const ep = { method: "POST", path: t.path, file: t.path, guard: t.guard };
    for (const role of roles) {
      if (!want(role, ep)) continue;
      jobs.push({ role, endpoint: ep, url: t.request.url, kind: "action", session: role, file: role === ANONYMOUS ? undefined : store.authFile(role), action: t.id });
    }
  }
  const bodyOf = new Map<string, RecordedRequest>();
  for (const r of o.requests ?? []) if (!r.action && !bodyOf.has(`${r.method} ${r.path}`)) bodyOf.set(`${r.method} ${r.path}`, r);
  // safe requests first; every dangerous request gets a fresh DB
  jobs.sort((a, b) => Number(DANGEROUS.has(a.endpoint.method)) - Number(DANGEROUS.has(b.endpoint.method)));

  const cells: MatrixCell[] = [];
  const findings: NewFinding[] = [];
  const approved = o.approved ?? [];
  // nothing is skipped silently: an action no recorded call reaches is a finding until the UI exercises it
  if (!o.only && !o.targets) {
    for (const a of linked.untested) {
      findings.push({
        id: `limit:server_action:${a.file}#${a.name}`,
        type: "limit",
        source: "matrix",
        title: `Server action ${a.name} (${a.file}) was never called from the UI, so its permissions are untested`,
        detail: "The matrix replays server actions that explore saw the UI call (it needs the Next-Action id from the build). Make the UI that calls it reachable (explore.start, fixtures), build the app with `next build`, then re-run explore and matrix.",
        severity: "medium",
      });
    }
  }
  let dirty = false;
  for (const j of jobs) {
    const { method, path } = j.endpoint;
    const base =
      j.kind === "horizontal" || j.kind === "tenant"
        ? { expected: "deny" as const, source: "owner" as const }
        : j.kind === "page"
          ? expectedPageAccess(j.endpoint, j.role, approved)
          : j.kind === "action"
            ? actionExpected(j.endpoint.guard, j.role)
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
    const rec = j.action ? (o.requests ?? []).find((r) => r.action === j.action) : bodyOf.get(`${method} ${path}`);
    const headers: Record<string, string> = {};
    if (rec?.contentType) headers["content-type"] = rec.contentType;
    if (j.action) Object.assign(headers, { "next-action": j.action, origin: new URL(cfg.baseUrl).origin });
    const res = await c.fetch(j.url, {
      method,
      headers,
      // the body the UI sent when it has one, so a validation error does not hide a missing role check
      data: rec?.body ?? (DANGEROUS.has(method) ? {} : undefined),
      maxRedirects: 0,
      failOnStatusCode: false,
      timeout: 15_000,
    });
    const status = res.status();
    const raw = j.action ? classifyAction(status, res.headers()) : classify(status, res.headers()["location"]);
    // a role may call an endpoint and still must not see every field of the answer
    if (method === "GET" && status >= 200 && status < 300 && /json/i.test(res.headers()["content-type"] ?? "")) {
      const body: unknown = await res.json().catch(() => undefined);
      if (body !== undefined) findings.push(...fieldLeaks(j.role, method, path, body, cfg.fields));
    }
    if (fresh) await c.dispose();
    if (raw === "stale") {
      cells.push({ role: j.role, method, path, kind: j.kind, ...base, actual: status, url: j.url });
      findings.push({
        id: `limit:action_stale:${path}`,
        type: "limit",
        source: "matrix",
        title: `The app no longer knows the server action recorded for ${path} (→ ${status})`,
        detail: "The app was rebuilt after explore. Re-run explore, then matrix.",
        severity: "medium",
      });
      continue;
    }
    // a throwing action is how many guards deny; for an allowed role it is a crash
    const got = raw === "threw" ? (base.expected === "deny" ? "deny" : "error") : raw;
    cells.push({ role: j.role, method, path, kind: j.kind, ...base, actual: status, url: j.url });
    // control: the owner must reach its own resource, or the peer's deny proves nothing
    if ((j.kind === "horizontal" || j.kind === "tenant") && method === "GET" && got === "deny") {
      const own = await (await ctx(j.role, store.authFile(j.role))).fetch(j.url, { method, maxRedirects: 0, failOnStatusCode: false, timeout: 15_000 });
      if (classify(own.status(), own.headers()["location"]) !== "allow") {
        findings.push({
          id: `limit:owner_fixture:${j.role}:${path}`,
          type: "limit",
          source: "matrix",
          role: j.role,
          title: `The ${j.role} owner gets ${own.status()} for its own ${j.url}, so the ${j.kind === "tenant" ? "tenant" : "peer"}'s denial proves nothing`,
          detail: `fixtures.owned.${j.role} must point at a resource the first ${j.role} user owns and can open.`,
          severity: "medium",
          verify: { kind: "matrix", role: j.role, method, path, horizontal: true },
        });
      }
    }
    const where = `${method} ${j.url}`;
    const id = `${j.role}${j.kind === "tenant" ? "@tenant" : ""}:${method}:${path}`;
    if (got === "error") {
      findings.push({
        id: `test_failure:matrix:${id}`,
        type: "test_failure",
        source: "matrix",
        role: j.role,
        title: `${where} returned ${status} for ${j.role}`,
        detail: rec?.body !== undefined ? "Server error when replaying the request the UI made under this role." : "Server error during the permission check; a request with an empty body must be rejected, not crash.",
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
            : j.kind === "tenant"
              ? `A ${j.role} of another organization reaches this ${j.role}'s resource: ${where} → ${status}`
              : `${j.role} can call ${method} ${path} (→ ${status}), expected deny (${base.source})`,
        detail:
          j.kind === "horizontal"
            ? "Owner check missing: user B got user A's resource."
            : j.kind === "tenant"
              ? "Tenant isolation missing: a user of another organization got this organization's resource."
              : `Expected from ${base.source === "spec" ? "approved spec expectations" : "the guard in code"}.`,
        severity: "high",
        verify: { kind: "matrix", role: j.role, method, path, horizontal: j.kind === "horizontal" || j.kind === "tenant" },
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
  // 404 for every role, including one that should get in: the fixture params point at nothing, so these
  // "denials" are not evidence; one limit finding replaces the misleading per-role ones
  const groups = new Map<string, MatrixCell[]>();
  for (const c of cells) if (c.kind !== "horizontal" && c.kind !== "tenant" && c.actual >= 0) groups.set(`${c.method} ${c.path}`, [...(groups.get(`${c.method} ${c.path}`) ?? []), c]);
  for (const [key, g] of groups) {
    if (!g.some((c) => c.expected === "allow") || !g.every((c) => c.actual === 404)) continue;
    const [method, path] = [key.slice(0, key.indexOf(" ")), key.slice(key.indexOf(" ") + 1)];
    for (let i = findings.length - 1; i >= 0; i--) if (findings[i]!.id.startsWith("unexpected:matrix:") && findings[i]!.id.endsWith(`:${method}:${path}`)) findings.splice(i, 1);
    findings.push({
      id: `limit:not_found:${method}:${path}`,
      type: "limit",
      source: "matrix",
      title: `Every role gets 404 for ${method} ${g[0]!.url ?? path}, also ${g.filter((c) => c.expected === "allow").map((c) => c.role).join(", ")}`,
      detail: "The fixture params point at nothing, so no denial on this path is evidence. Set fixtures.params to a record that exists after the reset.",
      severity: "medium",
      verify: { kind: "matrix", role: g.find((c) => c.expected === "allow")!.role, method, path, horizontal: false },
    });
  }
  if (dirty) resetDb(cfg, store.root);
  await Promise.all([...contexts.values()].map((c) => c.dispose()));
  cells.sort((a, b) => (cellKey(a) < cellKey(b) ? -1 : 1));
  log(`matrix: ${cells.length} cells, ${findings.length} findings`);
  return { cells, findings };
}

/** Expected access to a server action: its own guard (approved expectations match routes and endpoints, not actions). */
function actionExpected(guard: Endpoint["guard"], role: string): Pick<MatrixCell, "expected" | "source"> {
  const a = accessFromGuard(guard, role);
  return { expected: a, source: a === "unknown" ? "none" : "guard" };
}
