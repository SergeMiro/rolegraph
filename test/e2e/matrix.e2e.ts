import { describe, expect, it } from "vitest";
import { demoEngine } from "./env.ts";

describe("stage 2: permission matrix on demo-app", () => {
  it("finds both leaks from DEFECTS.md and nothing else, without LLM or manual steps", async () => {
    const e = demoEngine();
    await e.scan();
    const r = await e.matrix();
    expect(r.leaks.sort()).toEqual([
      "api_leak:client:DELETE:/api/users/:id", // defect 1: client B deletes client A
      "api_leak:client:GET:/api/orders/:id", // defect 2: client B reads client A's order (API)
      "api_leak:client:GET:/orders/:id", // defect 2: same, through the page
    ]);
    const open = e.store.readState().findings.filter((f) => f.status === "open" && f.source === "matrix");
    expect(open.map((f) => f.id).sort()).toEqual(r.leaks.sort());
    const st = e.store.readState();
    expect(st.coverage.endpoints).toEqual({ checked: 16 * 5, total: 16 * 5 });
  });

  it("verify re-checks one cell and keeps an unfixed leak open", async () => {
    const e = demoEngine();
    expect(await e.verify("api_leak:client:GET:/api/orders/:id")).toEqual({ id: "api_leak:client:GET:/api/orders/:id", status: "open" });
  });
});
