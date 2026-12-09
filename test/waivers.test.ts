import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { activeWaivers, loadWaivers } from "../src/spec/waivers.ts";

describe("waivers", () => {
  const dir = mkdtempSync(join(tmpdir(), "rg-w-"));
  it("load, validate and expire", () => {
    const f = join(dir, "waivers.yaml");
    writeFileSync(f, `- id: limit:server_action:app/a.ts#x\n  reason: called only by a cron job\n  until: 2026-12-31\n- id: unspecified:GET:/api/health\n  reason: public health check\n  until: 2026-01-01\n`);
    const w = activeWaivers(loadWaivers(f), "2026-12-01");
    expect([...w.active]).toEqual(["limit:server_action:app/a.ts#x"]);
    expect(w.expired.map((x) => x.id)).toEqual(["unspecified:GET:/api/health"]);
    expect(activeWaivers(loadWaivers(f), "2026-12-31").active.size).toBe(1); // until is inclusive
  });
  it("reject a waiver without a reason or date", () => {
    const f = join(dir, "bad.yaml");
    writeFileSync(f, `- id: x\n  until: soon\n`);
    expect(() => loadWaivers(f)).toThrow(/reason.*until must be YYYY-MM-DD|until must be YYYY-MM-DD.*reason/);
    expect(loadWaivers(join(dir, "none.yaml"))).toEqual([]);
  });
});

describe("waivers in the gate", () => {
  it("accept an open finding only while approved and unexpired", async () => {
    const { mkdirSync, mkdtempSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { Engine } = await import("../src/engine.ts");
    const { approve } = await import("../src/spec/approval.ts");
    const { StateSchema } = await import("../src/core/types.ts");
    const root = mkdtempSync(join(tmpdir(), "rg-wg-"));
    const rg = (f: string) => join(root, "rolegraph", f);
    mkdirSync(join(root, "rolegraph"));
    writeFileSync(rg("config.ts"), `export default { baseUrl: "http://localhost:1", roles: [{ name: "admin", login: { storageState: "s" } }] };\n`);
    writeFileSync(join(root, "SPEC.md"), "Admins see reports.\n");
    writeFileSync(rg("expectations.yaml"), "[]\n");
    const id = "limit:server_action:app/a.ts#x";
    writeFileSync(rg("waivers.yaml"), `- id: "${id}"\n  reason: only a cron job calls it\n  until: 2999-01-01\n`);
    approve(join(root, "SPEC.md"), rg("expectations.yaml"), rg("approval.lock.json"), "human", rg("flows.yaml"), rg("waivers.yaml"));
    const e = new Engine(root);
    await e.config();
    const phases = { scan: "x", matrix: "x", explore: "x", tests: "1", spec: "x" };
    e.store.writeState(StateSchema.parse({ version: 1, phases, findings: [{ id, type: "limit", source: "matrix", title: "t", severity: "medium", status: "open", firstSeen: "x", lastSeen: "x" }] }));
    expect(e.gate()).toMatchObject({ passed: true, open: 0, waived: 1 });
    expect(e.next().findings).toEqual([]);
    expect(e.status().waived).toEqual([id]);
    // editing the waivers drops the approval: an agent cannot waive its own finding
    writeFileSync(rg("waivers.yaml"), `- id: "${id}"\n  reason: only a cron job calls it\n  until: 3999-01-01\n`);
    expect(e.gate()).toMatchObject({ passed: false, open: 1, waived: 0 });
    expect(e.gate().reasons).toContain("approval: waivers_changed");
  });
});
