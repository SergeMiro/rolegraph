import { execSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { Engine } from "../../src/engine.ts";
import { approve } from "../../src/spec/approval.ts";
import { DemoCopy } from "./copy.ts";

describe("stage 9: mutations, diff, red PR", () => {
  const copy = new DemoCopy(3106);
  afterAll(() => copy.dispose());
  const engine = () => {
    Object.assign(process.env, copy.env(), { DEMO_MUTATION_PORT: "3107", ROLEGRAPH_CHANNEL: process.env.ROLEGRAPH_CHANNEL ?? "chrome", ROLEGRAPH_QUIET: "1" });
    return new Engine(copy.dir);
  };

  it("removing the role check of any endpoint is caught", async () => {
    await copy.start();
    const e = engine();
    await e.scan();
    const r = await e.mutate(["guard"]);
    expect(r.mutants).toBeGreaterThan(20);
    // every guard mutant in an API route is killed by the permission checks
    expect(r.survived.filter((id) => id.includes(":app/api/"))).toEqual([]);
    expect(r.killed).toBe(r.mutants - r.survived.length);
  });

  it("a PR adding a route without a spec expectation is red and the diff names it", async () => {
    const e = engine();
    writeFileSync(join(copy.dir, ".gitignore"), "node_modules\n.next\n*.db*\nrolegraph/state.json\nrolegraph/.auth\n");
    execSync("git init -q && git add -A && git -c user.email=t@t -c user.name=t commit -qm base", { cwd: copy.dir });
    mkdirSync(join(copy.dir, "app/admin/audit"), { recursive: true });
    writeFileSync(join(copy.dir, "app/admin/audit/page.tsx"), 'import { requireRole } from "@/lib/auth";\nexport default async function Audit() { await requireRole("admin"); return <h1>Audit log</h1>; }\n');
    await e.scan();
    const d = await e.diff("HEAD");
    expect(d.routes.added).toEqual(["/admin/audit"]);
    expect(d.markdown).toContain("+ /admin/audit");
    approve(e.specFile, e.expectationsFile, e.lockFile, "e2e-human", e.flowsFile);
    await e.spec();
    const open = e.store.readState().findings.filter((f) => f.status === "open").map((f) => f.id);
    expect(open).toContain("undocumented:route:/admin/audit");
    expect(e.gate().exitCode).toBe(1);
  });

  it("incremental re-checks only what the change can affect", async () => {
    const e = engine();
    const r = await e.incremental("HEAD");
    expect(r.full).toBe(false);
    expect(r.changed).toEqual(["app/admin/audit/page.tsx"]);
    expect(r.routes).toEqual(["/admin/audit"]);
    expect(r.roles).toEqual(["admin"]);
  });
});
