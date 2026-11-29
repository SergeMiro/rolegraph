import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, inject, it } from "vitest";
import { Engine } from "../../src/engine.ts";
import { approve } from "../../src/spec/approval.ts";
import { DemoCopy } from "./copy.ts";

describe("stage 8: repair request lifecycle across roles", () => {
  const copy = new DemoCopy(0);
  afterAll(() => copy.dispose());

  it("client opens, technician takes, admin closes; every role sees each state; forbidden transitions are denied", async () => {
    Object.assign(process.env, { DEMO_URL: inject("demoUrl"), DEMO_DB: inject("demoDb"), ROLEGRAPH_CHANNEL: process.env.ROLEGRAPH_CHANNEL ?? "chrome", ROLEGRAPH_QUIET: "1" });
    const e = new Engine(copy.dir);
    approve(e.specFile, e.expectationsFile, e.lockFile, "e2e-human", e.flowsFile); // the human approves flows with the expectations
    expect(e.approvalStatus()).toBe("ok");
    const r = await e.flows();
    expect(r).toMatchObject({ flows: 1, failed: 0, transitions: { covered: 3, total: 3 } });
    expect(r.tests).toBe(13); // 1 lifecycle path + 3 transitions × 4 other roles
    const spec = readFileSync(join(copy.dir, "rolegraph", "tests", "flows.spec.ts"), "utf8");
    expect(spec).toContain("[flow:repair request:open>take>close]");
    expect(spec).toContain("[flow:repair request:close:client] client cannot close");
    expect(e.store.readState().findings.filter((f) => f.status === "open" && f.id.startsWith("flow:"))).toEqual([]);
  });
});
