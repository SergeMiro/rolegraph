import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { applyFindings } from "../src/core/findings.ts";
import { computeGate } from "../src/core/gate.ts";
import { StateSchema, type Inventory } from "../src/core/types.ts";
import { affected } from "../src/incremental.ts";
import { buildReport } from "../src/report.ts";

describe("report", () => {
  it("verdict, coverage and open findings come from code; the LLM part is labelled advisory", () => {
    const st = StateSchema.parse({ version: 1, findings: [], phases: { scan: "x" }, coverage: { routes: { visited: 12, total: 13 } } });
    applyFindings(st, "matrix", [{ id: "api_leak:client:GET:/x", type: "api_leak", source: "matrix", title: "client reads | x", detail: "", severity: "high" }]);
    const md = buildReport(st, computeGate(st, "ok"), "ok", "- fix it");
    expect(md).toContain("**Verdict: FAILED** — 1 open finding(s)");
    expect(md).toContain("| Routes visited | 12/13 (92%) |");
    expect(md).toContain("`api_leak:client:GET:/x` | client reads \\| x |");
    expect(md).toContain("## Summary (LLM, advisory — not part of the verdict)");
    expect(buildReport(st, computeGate(st, "ok"), "ok")).not.toContain("advisory");
  });
});

describe("incremental mapping", () => {
  it("follows imports (with tsconfig aliases) from pages and handlers to changed files", () => {
    const root = mkdtempSync(join(tmpdir(), "tg-inc-"));
    const files: Record<string, string> = {
      "tsconfig.json": JSON.stringify({ compilerOptions: { baseUrl: ".", paths: { "@/*": ["./*"] }, jsx: "react-jsx" } }),
      "app/a/page.tsx": 'import { Form } from "@/components/Form"; export default function A() { return <Form /> }',
      "app/b/page.tsx": "export default function B() { return null }",
      "app/api/x/route.ts": 'import { check } from "../../../lib/check"; export async function GET() { return check() }',
      "components/Form.tsx": "export function Form() { return null }",
      "lib/check.ts": "export const check = () => new Response()",
      "proxy.ts": "export function proxy() {}",
    };
    for (const [p, b] of Object.entries(files)) {
      mkdirSync(dirname(join(root, p)), { recursive: true });
      writeFileSync(join(root, p), b);
    }
    const inv: Inventory = {
      routes: [{ path: "/a", file: "app/a/page.tsx", guard: "public" }, { path: "/b", file: "app/b/page.tsx", guard: "public" }],
      endpoints: [{ method: "GET", path: "/api/x", file: "app/api/x/route.ts", guard: "public" }],
      serverActions: [],
    };
    expect(affected(root, root, inv, ["components/Form.tsx"])).toEqual({ routes: ["/a"], endpoints: [], unmapped: [] });
    expect(affected(root, root, inv, ["lib/check.ts"])).toEqual({ routes: [], endpoints: [{ method: "GET", path: "/api/x" }], unmapped: [] });
    expect(affected(root, root, inv, ["proxy.ts"]).unmapped).toEqual(["proxy.ts"]);
  });
});
