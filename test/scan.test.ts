import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { stableJson } from "../src/core/store.ts";
import { scanProject } from "../src/scan/index.ts";
import { matcherToRegExp } from "../src/scan/guards.ts";
import demoConfig from "../fixtures/demo-app/rolegraph/config.ts";

const DEMO = join(import.meta.dirname, "..", "fixtures", "demo-app");

describe("scan demo-app", () => {
  const inv = scanProject(DEMO, demoConfig);

  it("finds every page with its guard (checked against a hand-written list)", () => {
    expect(inv.routes.map((r) => [r.path, r.guard])).toEqual([
      ["/", "public"],
      ["/admin/users", ["admin"]],
      ["/billing", ["client"]],
      ["/dashboard", ["authenticated"]],
      ["/dev/health", ["admin", "developer"]],
      ["/forbidden", "public"],
      ["/login", "public"],
      ["/orders", ["admin", "client"]],
      ["/orders/:id", ["admin", "client"]],
      ["/orders/new", ["client"]],
      ["/requests", ["admin", "client", "technician"]],
      ["/requests/:id", ["admin", "client", "technician"]],
      ["/requests/new", ["client"]],
    ]);
  });

  it("finds every endpoint; the one without a role check is public", () => {
    expect(inv.endpoints.map((e) => `${e.method} ${e.path} ${JSON.stringify(e.guard)}`)).toEqual([
      'POST /api/auth/login "public"',
      'POST /api/auth/logout "public"',
      'GET /api/billing ["client"]',
      'PUT /api/billing ["client"]',
      'GET /api/health ["admin","developer"]',
      'GET /api/orders ["admin","client"]',
      'POST /api/orders ["client"]',
      'GET /api/orders/:id ["admin","client"]',
      'GET /api/requests ["admin","client","technician"]',
      'POST /api/requests ["client"]',
      'GET /api/requests/:id ["admin","client","technician"]',
      'POST /api/requests/:id/close ["admin"]',
      'POST /api/requests/:id/take ["technician"]',
      'GET /api/requests/export ["admin"]',
      'GET /api/users ["admin"]',
      'DELETE /api/users/:id "public"',
    ]);
  });

  it("is byte-for-byte deterministic", () => {
    expect(stableJson(scanProject(DEMO, demoConfig))).toBe(stableJson(inv));
  });
});

function project(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "tg-scan-"));
  for (const [p, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), body);
  }
  return root;
}

describe("scan synthetic project", () => {
  const root = project({
    "src/middleware.ts": `import { NextResponse } from "next/server";
      export function middleware(req) { if (!req.cookies.get("s")) return NextResponse.redirect(new URL("/login", req.url)); }
      export const config = { matcher: ["/account/:path*", { source: "/api/private/:path*" }] };`,
    "src/app/(marketing)/about/page.tsx": `export default function P() { return null }`,
    "src/app/docs/[...slug]/page.tsx": `export default function P() { return null }`,
    "src/app/shop/[[...slug]]/page.tsx": `export default function P() { return null }`,
    "src/app/_private/page.tsx": `export default function P() { return null }`,
    "src/app/@modal/page.tsx": `export default function P() { return null }`,
    "src/app/account/page.tsx": `export default function P() { return null }`,
    "src/app/admin/layout.tsx": `export default async function L({ children }) { await requireRole("admin"); return children }`,
    "src/app/admin/settings/page.tsx": `export default async function P() { await requireRole("admin", "owner"); return null }`,
    "src/app/dyn/page.tsx": `const r = "admin"; export default async function P() { await requireRole(r); return null }`,
    "src/app/hint/page.tsx": `import { redirect } from "next/navigation"; export default async function P() { const s = await getServerSession(); if (!s) redirect("/"); return null }`,
    "src/app/api/private/x/route.ts": `export async function GET() { return Response.json(1) }`,
    "src/app/api/things/route.ts": `export const GET = async () => { await requireUser(); return Response.json([]) };
      async function post() { return new Response() } export { post as POST };`,
    "src/app/actions.ts": `"use server";\nexport async function save() { await requireRole("admin"); }\nexport async function remove() {}\nexport const touch = async () => { await requireUser(); };`,
    "src/app/inline.tsx": `export default function F() { async function act() { "use server"; } return null }`,
  });
  const inv = scanProject(root, {});

  it("handles groups, catch-all, private folders and parallel slots", () => {
    expect(inv.routes.map((r) => r.path)).toEqual(["/about", "/account", "/admin/settings", "/docs/*slug", "/dyn", "/hint", "/shop/*slug?"]);
  });
  it("derives guards from middleware matchers, layouts, and never guesses", () => {
    const g = Object.fromEntries(inv.routes.map((r) => [r.path, r.guard]));
    expect(g["/account"]).toEqual(["authenticated"]);
    expect(g["/about"]).toBe("public");
    expect(g["/admin/settings"]).toEqual(["admin"]); // layout ∩ page
    expect(g["/dyn"]).toBe("unknown");
    expect(g["/hint"]).toBe("unknown");
  });
  it("finds handlers exported in any form", () => {
    expect(inv.endpoints.map((e) => `${e.method} ${e.path} ${JSON.stringify(e.guard)}`)).toEqual([
      'GET /api/private/x ["authenticated"]',
      'GET /api/things ["authenticated"]',
      'POST /api/things "public"',
    ]);
  });
  it("finds server actions with the guard of their own body", () => {
    expect(inv.serverActions).toEqual([
      { name: "remove", file: "src/app/actions.ts", guard: "public" },
      { name: "save", file: "src/app/actions.ts", guard: ["admin"] },
      { name: "touch", file: "src/app/actions.ts", guard: ["authenticated"] },
      { name: "act", file: "src/app/inline.tsx", guard: "public" },
    ]);
  });
});

describe("matcherToRegExp", () => {
  it.each([
    ["/orders/:path*", "/orders", true],
    ["/orders/:path*", "/orders/1/x", true],
    ["/orders/:path+", "/orders", false],
    ["/dashboard", "/dashboard/x", false],
    ["/((?!api|_next).*)", "/api/x", false],
    ["/((?!api|_next).*)", "/shop", true],
  ])("%s vs %s", (m, p, want) => {
    expect(matcherToRegExp(m).test(p)).toBe(want);
  });
});

describe("Pages Router", () => {
  const root = mkdtempSync(join(tmpdir(), "rg-pages-"));
  const files: Record<string, string> = {
    "pages/_app.tsx": `export default function App() { return null }`,
    "pages/index.tsx": `export default function Home() { return null }`,
    "pages/admin/index.tsx": `export async function getServerSideProps() { await requireRole("admin"); return { props: {} } }\nexport default function A() { return null }`,
    "pages/orders/[id].tsx": `export const getServerSideProps = async () => { await requireUser(); return { props: {} } };\nexport default function O() { return null }`,
    "pages/api/orders/index.ts": `export default async function handler(req, res) {\n  await requireUser();\n  if (req.method === "POST") return res.status(201).end();\n  if (req.method !== "GET") return res.status(405).end();\n  res.json([]);\n}`,
    "pages/api/users/[id].ts": `export default async function handler(req, res) {\n  switch (req.method) { case "DELETE": await requireRole("admin"); return res.end(); }\n}`,
    "pages/api/health.ts": `export default function handler(req, res) { res.json({ ok: true }) }`,
  };
  for (const [p, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), body);
  }
  const inv = scanProject(root, {});

  it("maps files to routes and skips _app", () => {
    expect(inv.routes.map((r) => `${r.path} ${JSON.stringify(r.guard)}`)).toEqual(['/ "public"', '/admin ["admin"]', '/orders/:id ["authenticated"]']);
  });
  it("finds API methods from req.method checks, GET when there are none", () => {
    expect(inv.endpoints.map((e) => `${e.method} ${e.path} ${JSON.stringify(e.guard)}`)).toEqual([
      'GET /api/health "public"',
      'GET /api/orders ["authenticated"]',
      'POST /api/orders ["authenticated"]',
      'DELETE /api/users/:id ["admin"]',
    ]);
  });
});
