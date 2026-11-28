import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { demoEngine } from "./env.ts";

describe("stage 3: UI exploration on demo-app", () => {
  it("explores all roles without LLM and finds the UI defects", async () => {
    const e = demoEngine();
    await e.scan();
    const r = await e.explore();
    expect(Object.keys(r.roles)).toEqual(["anonymous", "admin", "client", "developer", "technician"]);
    const open = e.store.readState().findings.filter((f) => f.status === "open" && f.source === "explore");
    expect(open.map((f) => f.id).sort()).toEqual([
      // defect 6: dependent INN field with a server checksum; no LLM → blocked
      "blocked_form:client:/billing:form:Save billing profile#customer-type=Company",
      // defect 5: quantity 0 passes validation and crashes
      "test_failure:explore:client:/orders/new:form:Place order#quantity=min(0)",
      // defect 4: technician sees Export
      "unexpected:ui:technician:button:Export",
    ]);
    // every route of the inventory was reached, every graph action executed
    expect(r.coverage.routes).toEqual({ visited: 13, total: 13 });
    expect(r.coverage.actions!.covered).toBe(r.coverage.actions!.total);
  });

  it("filled the Radix select and switch through ARIA roles", () => {
    const e = demoEngine();
    const billing = e.store.readGraph("client")!.states.find((s) => s.route === "/billing")!;
    const form = billing.actions.find((a) => a.id === "form:Save billing profile")!;
    expect(form.fields!.map((f) => [f.key, f.type, f.options])).toEqual([
      ["customer-type", "combobox", ["Individual", "Company"]],
      ["email-invoices", "switch", undefined],
    ]);
    expect(form.outcome).toBe("ok");
    expect(form.values).toEqual({ "customer-type": "Individual", "email-invoices": "true" });
  });

  it("graphs are byte-identical across runs", async () => {
    const e = demoEngine();
    const before = readFileSync(e.store.graphFile("client"), "utf8");
    await e.explore(["client"]);
    expect(readFileSync(e.store.graphFile("client"), "utf8")).toBe(before);
  });
});
