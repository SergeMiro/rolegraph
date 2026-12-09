import { describe, expect, it } from "vitest";
import { computeGate } from "../src/core/gate.ts";
import { StateSchema } from "../src/core/types.ts";
import { buildHtmlReport } from "../src/report-html.ts";

describe("html report", () => {
  const state = StateSchema.parse({
    version: 1,
    findings: [
      { id: "api_leak:client:DELETE:/api/users/:id", type: "api_leak", source: "matrix", role: "client", title: "client can call <script>alert(1)</script>", severity: "high", status: "open", firstSeen: "x", lastSeen: "x" },
      { id: "missing:route:/r", type: "missing", source: "spec", title: "gone", severity: "medium", status: "fixed", firstSeen: "x", lastSeen: "x" },
    ],
    matrix: [
      { role: "client", method: "DELETE", path: "/api/users/:id", expected: "deny", actual: 200, kind: "vertical", source: "guard" },
      { role: "admin", method: "DELETE", path: "/api/users/:id", expected: "allow", actual: 200, kind: "vertical", source: "guard" },
      { role: "client", method: "GET", path: "/api/orders/:id", expected: "deny", actual: 404, kind: "horizontal", source: "owner" },
    ],
    phases: { scan: "x" },
  });
  const html = buildHtmlReport({ state, gate: computeGate(state, "ok"), approval: "ok", graphs: [], roles: ["anonymous", "client", "admin"], generatedAt: "2026-12-01" });

  it("shows the verdict, the leak and both finding lists", () => {
    expect(html).toContain("Gate failed");
    expect(html).toContain('<td class="leak"');
    expect(html).toContain("Open findings (1)");
    expect(html).toContain("Fixed findings (1)");
    expect(html).toContain("GET /api/orders/:id"); // owner-check-only row still listed
  });
  it("escapes text that comes from the app under test and runs no script", () => {
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
  });
});

describe("report --format html", () => {
  it("writes rolegraph/report.html from the project state", async () => {
    const { mkdirSync, mkdtempSync, readFileSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { runCli } = await import("../src/agent/cli.ts");
    const root = mkdtempSync(join(tmpdir(), "rg-html-"));
    mkdirSync(join(root, "rolegraph"));
    writeFileSync(join(root, "rolegraph", "config.ts"), `export default { baseUrl: "http://localhost:1", roles: [{ name: "admin", login: { storageState: "s" } }] };\n`);
    const r = await runCli(["report", "--format", "html", "--cwd", root]);
    expect(r.code).toBe(0);
    expect(readFileSync(join(root, "rolegraph", "report.html"), "utf8")).toContain("Gate failed");
  });
});
