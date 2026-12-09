import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";
import { describe, expect, it } from "vitest";
import type { Expectation, Graph, Inventory } from "../src/core/types.ts";
import { draftFromInventory } from "../src/spec/draft.ts";
import { loadExpectations } from "../src/spec/expectations.ts";
import { humanAtTerminal } from "../src/spec/human.ts";
import { matchSpec } from "../src/spec/match.ts";
import { writeFileSync } from "node:fs";

const inv: Inventory = {
  routes: [
    { path: "/requests", file: "app/requests/page.tsx", guard: ["admin", "technician"] },
    { path: "/secret", file: "app/secret/page.tsx", guard: ["admin"] },
  ],
  endpoints: [{ method: "GET", path: "/api/x/:id", file: "app/api/x/[id]/route.ts", guard: "public" }],
  serverActions: [],
};
const graph = (role: string, route: string, action?: string): Graph => ({
  role,
  start: "s",
  states: [{ id: "s", role, route, url: route, title: "", path: [], actions: action ? [{ id: `button:${action}`, kind: "button", name: action, locator: { by: "role", value: "button", name: action }, destructive: false, apiCalls: [], outcome: "ok" }] : [] }],
});
const exp = (p: Partial<Expectation> & { match: Expectation["match"] }): Expectation => ({ feature: "f", allowedRoles: ["admin"], evidence: "q", ...p });

describe("matchSpec", () => {
  const dir = mkdtempSync(join(tmpdir(), "tg-src-"));
  const found = matchSpec(
    [
      exp({ feature: "Reports", match: { route: "/admin/reports" } }),
      exp({ feature: "Requests", allowedRoles: ["admin", "technician"], match: { route: "/requests" } }),
      exp({ feature: "Export", match: { action: "Export" } }),
      exp({ feature: "X", match: { endpoint: "GET /api/x/:id" } }),
      exp({ feature: "Gone", match: { endpoint: "POST /api/gone" } }),
    ],
    inv,
    [graph("admin", "/requests", "Export"), graph("technician", "/requests", "Export"), graph("client", "/requests")],
    dir,
  ).map((f) => f.id).sort();

  it("missing: promised but neither in code nor graph", () => {
    expect(found).toContain("missing:route:/admin/reports");
    expect(found).toContain("missing:endpoint:POST /api/gone");
  });
  it("unexpected: reachable by a role the spec does not allow", () => {
    expect(found).toContain("unexpected:route:client:/requests");
    expect(found).toContain("unexpected:ui:technician:button:Export");
    expect(found).not.toContain("unexpected:ui:admin:button:Export");
  });
  it("undocumented: in code, covered by no expectation", () => {
    expect(found).toContain("undocumented:route:/secret");
    expect(found.filter((f) => f.startsWith("undocumented:endpoint"))).toEqual([]);
  });
});

describe("expectations file", () => {
  it("rejects roles outside config", () => {
    const f = join(mkdtempSync(join(tmpdir(), "tg-")), "e.yaml");
    writeFileSync(f, "- feature: a\n  allowedRoles: [hacker]\n  evidence: some quote here\n  match: { route: / }\n");
    expect(() => loadExpectations(f, { baseUrl: "x", roles: [{ name: "admin", login: { storageState: "s" } }] })).toThrow(/unknown role/);
  });
  it("draft has one entry per route and endpoint with roles from guards", () => {
    const d = parse(draftFromInventory(inv, ["admin", "technician", "client"])) as Expectation[];
    expect(d).toHaveLength(3);
    expect(d[0]).toMatchObject({ allowedRoles: ["admin", "technician"], evidence: "", match: { route: "/requests" } });
    expect(d[2]!.allowedRoles).toEqual(["anonymous", "admin", "technician", "client"]);
  });
});

describe("humanAtTerminal", () => {
  it("refuses agent environments", () => {
    expect(humanAtTerminal({ CLAUDECODE: "1" })).toEqual({ ok: false, why: "agent environment detected (CLAUDECODE)" });
  });
});
