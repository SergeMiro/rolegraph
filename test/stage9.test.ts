import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Graph, Inventory } from "../src/core/types.ts";
import { diffArtifacts, diffMarkdown } from "../src/diff.ts";
import { applyEdit, generateMutants } from "../src/mutate/mutants.ts";

function project(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "tg-mut-"));
  for (const [p, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), body);
  }
  return root;
}

describe("mutants", () => {
  const root = project({
    "app/api/x/route.ts": `import { z } from "zod";
const Body = z.object({ name: z.string().min(3), email: z.string().email() });
export async function GET() { const u = await requireRole("admin"); return Response.json(u); }
export async function POST(req: Request) {
  const u = await requireRole("admin", "client");
  if (!u) return Response.json({}, { status: 400 });
  if (u) { log(); return Response.json({}, { status: 400 }); }
  return Response.json(Body.parse(await req.json()));
}`,
  });
  const inv: Inventory = { routes: [], endpoints: [{ method: "GET", path: "/api/x", file: "app/api/x/route.ts", guard: ["admin"] }, { method: "POST", path: "/api/x", file: "app/api/x/route.ts", guard: ["admin", "client"] }], serverActions: [] };
  const ms = generateMutants(root, inv, ["admin", "client", "tech"]);

  it("guard mutants admit every role and target their handler", () => {
    const g = ms.filter((m) => m.kind === "guard");
    expect(g.map((m) => m.targets)).toEqual([[{ method: "GET", path: "/api/x" }], [{ method: "POST", path: "/api/x" }]]);
    const src = `const u = await requireRole("admin");`;
    expect(applyEdit(src, { start: src.indexOf('"admin"'), end: src.indexOf('"admin"') + 7, text: '"admin", "client", "tech"' })).toBe(`const u = await requireRole("admin", "client", "tech");`);
  });
  it("validation mutants remove only early 400 returns", () => {
    expect(ms.filter((m) => m.kind === "validation").map((m) => m.line)).toEqual([6]);
  });
  it("zod mutants drop refinements", () => {
    expect(ms.filter((m) => m.kind === "zod").map((m) => m.description)).toEqual(["drop .min(...) from a zod schema", "drop .email(...) from a zod schema"]);
  });
});

describe("diff", () => {
  const inv = (routes: Inventory["routes"]): Inventory => ({ routes, endpoints: [], serverActions: [] });
  const g = (ids: string[]): Graph => ({ role: "admin", start: "s", states: [{ id: "s", role: "admin", route: "/", url: "/", title: "", path: [], actions: ids.map((id) => ({ id, kind: "button", name: id, locator: { by: "css", value: id }, destructive: false, apiCalls: [], outcome: "ok" })) }] });
  it("reports added routes, permission changes and untested actions", () => {
    const d = diffArtifacts(
      { inv: inv([{ path: "/a", file: "a", guard: ["admin"] }]), graphs: { admin: g(["button:A"]) } },
      { inv: inv([{ path: "/a", file: "a", guard: "public" }, { path: "/b", file: "b", guard: ["admin"] }]), graphs: { admin: g(["button:A", "button:B", "button:C"]) } },
      new Set(["admin / button:B"]),
    );
    expect(d.routes.added).toEqual(["/b"]);
    expect(d.routes.guardChanged).toEqual([{ path: "/a", from: ["admin"], to: "public" }]);
    expect(d.actions.admin?.added).toEqual(["/ button:B", "/ button:C"]);
    expect(d.untested).toEqual(["admin: / button:C"]);
    expect(diffMarkdown(d, "main")).toContain("~ /a");
  });
});
