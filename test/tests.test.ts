import { describe, expect, it } from "vitest";
import type { Graph } from "../src/core/types.ts";
import { formsSpec, matrixSpec, roleSpec, templateRegex } from "../src/tests/generate.ts";
import { findingsOf, idOfTitle, parseReport } from "../src/tests/run.ts";

const graph: Graph = {
  role: "client",
  start: "a",
  states: [
    {
      id: "aaaaaaaaaaaaaaaa", role: "client", route: "/orders/new", url: "/orders/new", title: "", path: [{ kind: "goto", url: "/orders/new" }],
      actions: [
        {
          id: "form:Place order", kind: "form", name: "Place order", locator: { by: "css", value: "main > form" }, destructive: false, outcome: "ok",
          values: { quantity: "1", notes: "tg-abc123" }, effect: "tg-abc123", target: "bbbbbbbbbbbbbbbb",
          fields: [
            { key: "quantity", label: "Quantity", type: "number", required: true, min: 0, max: 20, locator: { by: "css", value: "main > form [name=quantity]" } },
            { key: "notes", label: "Notes", type: "textarea", required: false, locator: { by: "css", value: "main > form [name=notes]" } },
          ],
          apiCalls: [{ method: "POST", path: "/api/orders", status: 201 }],
        },
        { id: "form:Place order#quantity=min(0)", kind: "form", name: "Place order", locator: { by: "css", value: "main > form" }, destructive: false, outcome: "error", values: { quantity: "0" }, apiCalls: [{ method: "POST", path: "/api/orders", status: 500 }] },
        { id: "button:Log out", kind: "button", name: "Log out", locator: { by: "role", value: "button", name: "Log out" }, destructive: false, skipped: "ignored", outcome: "not_run", apiCalls: [] },
      ],
    },
    { id: "bbbbbbbbbbbbbbbb", role: "client", route: "/orders/:id", url: "/orders/4", title: "", path: [{ kind: "goto", url: "/orders/4" }], actions: [] },
  ],
};

describe("generate", () => {
  it("one test per executed edge with checks from strongest to weakest", () => {
    const spec = roleSpec(graph)!;
    expect(spec).toContain('[test_failure:explore:client:/orders/new:form:Place order]');
    expect(spec).toContain('[test_failure:explore:client:/orders/new:form:Place order#quantity=min(0)]');
    expect(spec).not.toContain("Log out");
    const first = spec.split("\ntest(")[1]!;
    expect(first.indexOf("toContainText")).toBeLessThan(first.indexOf("POST /api/orders succeeds"));
    expect(first.indexOf("POST /api/orders succeeds")).toBeLessThan(first.indexOf("healthy("));
  });
  it("is deterministic and stamps the graph hash", () => {
    expect(roleSpec(structuredClone(graph))).toBe(roleSpec(graph));
    expect(roleSpec(graph)!.split("\n")[0]).toMatch(/sha256:[0-9a-f]{16}/);
  });
  it("negative cases for every constrained field", () => {
    const spec = formsSpec(graph)!;
    expect(spec).toContain("quantity:empty");
    expect(spec).toContain("quantity:below-min");
    expect(spec).toContain("quantity:above-max");
  });
  it("permission tests for deny cells", () => {
    const spec = matrixSpec(
      { baseUrl: "http://x", roles: [{ name: "client", login: { storageState: "s" } }], fixtures: { params: { id: "1" } } },
      { routes: [], endpoints: [{ method: "DELETE", path: "/api/users/:id", file: "f", guard: ["admin"] }], serverActions: [] },
      [],
    )!;
    expect(spec).toContain("[api_leak:anonymous:DELETE:/api/users/:id]");
    expect(spec).toContain("[api_leak:client:DELETE:/api/users/:id]");
    expect(spec).toContain("reset();");
  });
  it("template regexes", () => {
    expect(new RegExp(templateRegex("/orders/:id")).test("/orders/4")).toBe(true);
    expect(new RegExp(templateRegex("/orders/:id")).test("/orders/4/x")).toBe(false);
    expect(new RegExp(templateRegex("/")).test("/?next=1")).toBe(true);
  });
});

describe("run", () => {
  it("parses the JSON report; flaky tests stay findings", () => {
    const report = {
      suites: [{ title: "a", file: "client.spec.ts", specs: [
        { title: "[x:1] ok", file: "client.spec.ts", tests: [{ status: "expected", results: [{ status: "passed" }] }] },
        { title: "[test_failure:explore:client:/:b] bad", file: "client.spec.ts", tests: [{ status: "unexpected", results: [{ status: "failed", error: { message: "\u001b[31mboom\u001b[39m" } }] }] },
        { title: "[api_leak:client:GET:/x] flaky", file: "matrix.spec.ts", tests: [{ status: "flaky", results: [{ status: "failed", error: { message: "e" } }, { status: "passed" }] }] },
      ] }],
    };
    const r = parseReport(report);
    expect(r.map((x) => x.status)).toEqual(["passed", "failed", "flaky"]);
    expect(r[1]!.error).toBe("boom");
    const f = findingsOf(r);
    expect(f.map((x) => [x.id, x.type, x.role, x.flaky])).toEqual([
      ["test_failure:explore:client:/:b", "test_failure", "client", undefined],
      ["api_leak:client:GET:/x", "api_leak", "client", true],
    ]);
    expect(idOfTitle("[a:b] t")).toBe("a:b");
  });
  it("tenant users get their own owner tests; shared resources skip the colleague", () => {
    const cfg = {
      baseUrl: "http://x",
      roles: [{ name: "client", login: { storageState: "s" }, peer: { storageState: "p" }, tenant: { storageState: "t" } }],
      fixtures: { owned: { client: [{ path: "/api/docs/:id", params: { id: "7" }, shared: true }] } },
    };
    const spec = matrixSpec(cfg, { routes: [], endpoints: [{ method: "GET", path: "/api/docs/:id", file: "f", guard: ["client"] }], serverActions: [] }, [])!;
    expect(spec).toContain('[api_leak:client@tenant:GET:/api/docs/:id]');
    expect(spec).toContain('authFile("client", "tenant")');
    expect(spec).not.toContain("authFile(\"client\", true)");
  });
});
