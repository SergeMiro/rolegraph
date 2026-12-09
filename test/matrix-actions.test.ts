import { createServer, type Server } from "node:http";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { request } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Store } from "../src/core/store.ts";
import type { Inventory, RecordedRequest, RoleGraphConfig } from "../src/core/types.ts";
import { normalizeBody } from "../src/explore/driver.ts";
import { classifyAction, linkActions, readActionManifest } from "../src/matrix/actions.ts";
import { runMatrix } from "../src/matrix/run.ts";

describe("server action helpers", () => {
  it("classifies action responses", () => {
    expect(classifyAction(200, {})).toBe("allow");
    expect(classifyAction(200, { "x-action-redirect": "/login?next=/x;push" })).toBe("deny");
    expect(classifyAction(200, { "x-action-redirect": "/orders;push" })).toBe("allow");
    expect(classifyAction(303, { location: "/forbidden" })).toBe("deny");
    expect(classifyAction(403, {})).toBe("deny");
    expect(classifyAction(500, {})).toBe("threw");
    expect(classifyAction(409, {})).toBe("stale");
  });
  it("links recorded calls to scanned actions through the manifest", () => {
    const inv: Inventory = { routes: [], endpoints: [], serverActions: [{ name: "save", file: "app/actions.ts", guard: ["admin"] }, { name: "never", file: "app/actions.ts", guard: "public" }] };
    const req = (action: string): RecordedRequest => ({ role: "admin", method: "POST", path: "/p", url: "/p", action, body: "[]" });
    const r = linkActions(inv, [req("a1"), req("a1"), req("zz")], new Map([["a1", { filename: "apps/web/app/actions.ts", exportedName: "save" }]]));
    expect(r.targets.map((t) => [t.path, t.guard])).toEqual([["action:app/actions.ts#save", ["admin"]], ["action:zz", "unknown"]]);
    expect(r.untested.map((a) => a.name)).toEqual(["never"]);
  });
  it("reads the build manifest without its key", () => {
    const dir = mkdtempSync(join(tmpdir(), "rg-man-"));
    mkdirSync(join(dir, ".next", "server"), { recursive: true });
    writeFileSync(join(dir, ".next", "server", "server-reference-manifest.json"), JSON.stringify({ node: { a1: { workers: {}, filename: "app/a.ts", exportedName: "save" } }, edge: {}, encryptionKey: "secret" }));
    expect([...readActionManifest(dir)]).toEqual([["a1", { filename: "app/a.ts", exportedName: "save" }]]);
    expect(readActionManifest(join(dir, "nope")).size).toBe(0);
  });
  it("makes multipart bodies stable", () => {
    const a = normalizeBody("--abc\r\nx\r\n--abc--", "multipart/form-data; boundary=abc");
    expect(a).toEqual({ body: "--RoleGraphBoundary\r\nx\r\n--RoleGraphBoundary--", contentType: "multipart/form-data; boundary=RoleGraphBoundary" });
    expect(normalizeBody("[1]", "text/plain")).toEqual({ body: "[1]", contentType: "text/plain" });
  });
});

/** A fake app: server actions behind the Next-Action header and one JSON endpoint that crashes on `{}`. */
describe("matrix replays recorded requests and server actions", () => {
  let server: Server;
  let base = "";
  const seen: { action?: string; body: string }[] = [];
  beforeAll(async () => {
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        const role = /role=(\w+)/.exec(req.headers.cookie ?? "")?.[1] ?? "anonymous";
        const action = req.headers["next-action"] as string | undefined;
        seen.push({ action, body });
        if (action === "a-save") return res.writeHead(200).end("ok"); // guard missing in the app: a leak
        if (action === "a-remove") return res.writeHead(role === "admin" ? 200 : 500).end(); // guard throws
        if (action) return res.writeHead(200).end();
        if (req.url === "/api/things" && req.method === "POST") {
          let name: unknown;
          try {
            name = (JSON.parse(body) as { name?: unknown }).name;
          } catch {
            /* not JSON */
          }
          if (!name) return res.writeHead(500).end(); // crashes on an empty body
          return res.writeHead(role === "admin" ? 201 : 403).end();
        }
        if (req.url === "/api/notes/5") return res.writeHead(403).end(); // nobody, not even its owner
        if (req.url === "/api/me") return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ id: 1, email: "a@x", passwordHash: "h" }));
        if (req.url === "/api/docs/7") return res.writeHead(200).end("{}"); // org-shared, but no tenant check: a leak
        res.writeHead(404).end();
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  afterAll(() => server.close());

  it("finds the unguarded action, accepts a throwing guard, flags unknown and never-called actions", async () => {
    const root = mkdtempSync(join(tmpdir(), "rg-act-"));
    const store = new Store(root);
    const cookie = (v: string) => ({ cookies: [{ name: "role", value: v, domain: "127.0.0.1", path: "/", expires: -1, httpOnly: false, secure: false, sameSite: "Lax" as const }], origins: [] });
    for (const r of ["admin", "client"]) {
      mkdirSync(join(root, "rolegraph", ".auth"), { recursive: true });
      writeFileSync(store.authFile(r), JSON.stringify(cookie(r)));
    }
    const cfg: RoleGraphConfig = { baseUrl: base, roles: [{ name: "admin", login: { storageState: "x" } }, { name: "client", login: { storageState: "x" } }] };
    const inventory: Inventory = {
      routes: [],
      endpoints: [{ method: "POST", path: "/api/things", file: "app/api/things/route.ts", guard: ["admin"] }],
      serverActions: ["save", "remove", "never"].map((name) => ({ name, file: "app/actions.ts", guard: ["admin"] })),
    };
    const rec = (action: string | undefined, path: string, body: string): RecordedRequest => ({ role: "admin", method: "POST", path, url: path, action, body, contentType: "text/plain;charset=UTF-8" });
    const requests = [rec("a-save", "/orders", '["x"]'), rec("a-remove", "/orders", "[1]"), rec("a-other", "/orders", "[]"), rec(undefined, "/api/things", '{"name":"n"}')];
    const actionManifest = new Map([
      ["a-save", { filename: "app/actions.ts", exportedName: "save" }],
      ["a-remove", { filename: "app/actions.ts", exportedName: "remove" }],
    ]);
    const r = await runMatrix({ cfg, store, inventory, request, requests, actionManifest });
    expect([...new Set(r.findings.map((f) => f.id))].sort()).toEqual([
      "api_leak:anonymous:POST:action:app/actions.ts#save",
      "api_leak:client:POST:action:app/actions.ts#save",
      "limit:server_action:app/actions.ts#never",
      "unspecified:POST:action:a-other",
    ]);
    expect(r.cells.filter((c) => c.kind === "action")).toHaveLength(9);
    // the recorded bodies were sent, not `{}`
    expect(seen.some((s) => s.action === "a-save" && s.body === '["x"]')).toBe(true);
    expect(seen.filter((s) => !s.action).every((s) => s.body === '{"name":"n"}')).toBe(true);
  });

  it("does not count 404-for-everyone or an owner locked out of its own resource as evidence", async () => {
    const root = mkdtempSync(join(tmpdir(), "rg-404-"));
    const store = new Store(root);
    mkdirSync(join(root, "rolegraph", ".auth"), { recursive: true });
    const cookie = (v: string) => ({ cookies: [{ name: "role", value: v, domain: "127.0.0.1", path: "/", expires: -1, httpOnly: false, secure: false, sameSite: "Lax" as const }], origins: [] });
    writeFileSync(store.authFile("client"), JSON.stringify(cookie("client")));
    writeFileSync(store.authFile("client", true), JSON.stringify(cookie("client")));
    const cfg: RoleGraphConfig = {
      baseUrl: base,
      roles: [{ name: "client", login: { storageState: "x" }, peer: { storageState: "y" } }],
      fixtures: { params: { id: "999" }, owned: { client: [{ path: "/api/notes/:id", params: { id: "5" } }] } },
    };
    const inventory: Inventory = {
      routes: [],
      endpoints: [
        { method: "GET", path: "/api/items/:id", file: "a.ts", guard: ["client"] },
        { method: "GET", path: "/api/notes/:id", file: "b.ts", guard: ["client"] },
      ],
      serverActions: [],
    };
    const ids = new Set((await runMatrix({ cfg, store, inventory, request })).findings.map((f) => f.id));
    expect(ids).toContain("limit:not_found:GET:/api/items/:id");
    expect(ids).toContain("limit:owner_fixture:client:/api/notes/:id");
    expect([...ids].filter((id) => id.startsWith("unexpected:matrix:") && id.endsWith("/api/items/:id"))).toEqual([]);
  });

  it("checks tenant isolation; a shared resource is open to the colleague but not to another organization", async () => {
    const root = mkdtempSync(join(tmpdir(), "rg-tenant-"));
    const store = new Store(root);
    mkdirSync(join(root, "rolegraph", ".auth"), { recursive: true });
    const cookie = (v: string) => ({ cookies: [{ name: "role", value: v, domain: "127.0.0.1", path: "/", expires: -1, httpOnly: false, secure: false, sameSite: "Lax" as const }], origins: [] });
    writeFileSync(store.authFile("client"), JSON.stringify(cookie("client")));
    writeFileSync(store.authFile("client", true), JSON.stringify(cookie("colleague")));
    writeFileSync(store.authFile("client", "tenant"), JSON.stringify(cookie("other")));
    const cfg: RoleGraphConfig = {
      baseUrl: base,
      roles: [{ name: "client", login: { storageState: "x" }, peer: { storageState: "y" }, tenant: { storageState: "z" } }],
      fixtures: { owned: { client: [{ path: "/api/docs/:id", params: { id: "7" }, shared: true }] } },
    };
    const inventory: Inventory = { routes: [], endpoints: [{ method: "GET", path: "/api/docs/:id", file: "d.ts", guard: ["client"] }], serverActions: [] };
    const r = await runMatrix({ cfg, store, inventory, request });
    expect(r.findings.filter((f) => f.type === "api_leak").map((f) => f.id)).toEqual(["api_leak:client@tenant:GET:/api/docs/:id"]);
    expect(r.cells.filter((c) => c.kind === "horizontal")).toEqual([]); // shared: the colleague is not checked
    expect(r.cells.filter((c) => c.kind === "tenant")).toHaveLength(1);
  });

  it("reports sensitive and hidden fields in JSON answers", async () => {
    const root = mkdtempSync(join(tmpdir(), "rg-fields-"));
    const store = new Store(root);
    mkdirSync(join(root, "rolegraph", ".auth"), { recursive: true });
    writeFileSync(store.authFile("client"), JSON.stringify({ cookies: [], origins: [] }));
    const cfg: RoleGraphConfig = { baseUrl: base, roles: [{ name: "client", login: { storageState: "x" } }], fields: { hidden: { "GET /api/me": { client: ["email"] } } } };
    const inventory: Inventory = { routes: [], endpoints: [{ method: "GET", path: "/api/me", file: "m.ts", guard: "public" }], serverActions: [] };
    const ids = [...new Set((await runMatrix({ cfg, store, inventory, request })).findings.map((f) => f.id))].sort();
    expect(ids).toEqual(["field_leak:anonymous:GET:/api/me:passwordHash", "field_leak:client:GET:/api/me:email", "field_leak:client:GET:/api/me:passwordHash"]);
  });
});
