import { describe, expect, it } from "vitest";
import { computeGate } from "../src/core/gate.ts";
import type { Finding, Inventory } from "../src/core/types.ts";
import { fileOf, toJunit, toSarif } from "../src/export.ts";

const f = (id: string, status: Finding["status"] = "open", title = "t"): Finding => ({ id, type: id.split(":")[0] as Finding["type"], source: "matrix", title, detail: "d <&>", severity: "high", status, firstSeen: "x", lastSeen: "x" });
const inv: Inventory = {
  routes: [{ path: "/admin/reports", file: "app/admin/reports/page.tsx", guard: ["admin"] }],
  endpoints: [
    { method: "DELETE", path: "/api/users/:id", file: "app/api/users/[id]/route.ts", guard: "unknown" },
    { method: "GET", path: "/api/users", file: "app/api/users/route.ts", guard: ["admin"] },
  ],
  serverActions: [],
};

describe("exports", () => {
  it("maps findings to the files they are about", () => {
    expect(fileOf(f("api_leak:client:DELETE:/api/users/:id"), inv)).toBe("app/api/users/[id]/route.ts");
    expect(fileOf(f("missing:route:/admin/reports"), inv)).toBe("app/admin/reports/page.tsx");
    expect(fileOf(f("limit:server_action:app/actions.ts#save"), inv)).toBe("app/actions.ts");
    expect(fileOf(f("limit:client:maxStates"), inv)).toBe("rolegraph/inventory.json");
  });
  it("writes SARIF with one result per open finding and stable fingerprints", () => {
    const s = toSarif([f("api_leak:client:DELETE:/api/users/:id"), f("missing:route:/admin/reports", "fixed")], inv, "0.2.0") as {
      runs: { tool: { driver: { rules: { id: string }[] } }; results: { ruleId: string; level: string; partialFingerprints: { rolegraphId: string } }[] }[];
    };
    expect(s.runs[0]!.results).toHaveLength(1);
    expect(s.runs[0]!.results[0]).toMatchObject({ ruleId: "api_leak", level: "error", partialFingerprints: { rolegraphId: "api_leak:client:DELETE:/api/users/:id" } });
    expect(s.runs[0]!.tool.driver.rules.map((r) => r.id)).toEqual(["api_leak"]);
  });
  it("writes escaped JUnit with the gate as a test case", () => {
    const st = { version: 1 as const, findings: [], matrix: [], coverage: {}, llm: {}, phases: {} };
    const x = toJunit([f("api_leak:a", "open", 'a "b"'), f("missing:b", "fixed")], computeGate(st, "ok"));
    expect(x).toContain('tests="3" failures="2"');
    expect(x).toContain("a &quot;b&quot;");
    expect(x).toContain("d &lt;&amp;&gt;");
    expect(x).toContain('name="gate"><failure');
  });
});

describe("report --format sarif|junit", () => {
  it("writes both files under rolegraph/results", async () => {
    const { mkdirSync, mkdtempSync, readFileSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { runCli } = await import("../src/agent/cli.ts");
    const root = mkdtempSync(join(tmpdir(), "rg-exp-"));
    mkdirSync(join(root, "rolegraph"));
    writeFileSync(join(root, "rolegraph", "config.ts"), `export default { baseUrl: "http://localhost:1", roles: [{ name: "admin", login: { storageState: "s" } }] };\n`);
    expect((await runCli(["report", "--format", "sarif", "--cwd", root])).code).toBe(0);
    expect(JSON.parse(readFileSync(join(root, "rolegraph", "results", "rolegraph.sarif"), "utf8")).version).toBe("2.1.0");
    expect((await runCli(["report", "--format", "junit", "--cwd", root])).code).toBe(0);
    expect(readFileSync(join(root, "rolegraph", "results", "junit.xml"), "utf8")).toContain('name="gate"');
  });
});
