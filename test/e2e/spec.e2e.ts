import { spawnSync } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, inject, it } from "vitest";
import { Engine } from "../../src/engine.ts";
import { approve } from "../../src/spec/approval.ts";
import { AGENT_ENV } from "../../src/spec/human.ts";
import { DemoCopy } from "./copy.ts";

const CLI = join(import.meta.dirname, "..", "..", "src", "agent", "cli.ts");

describe("stage 5: spec expectations and approval", () => {
  // artifacts-only copy: it talks to the shared e2e server (same code), so no rebuild is needed
  const copy = new DemoCopy(0);
  afterAll(() => copy.dispose());
  const engine = () => {
    Object.assign(process.env, { DEMO_URL: inject("demoUrl"), DEMO_DB: inject("demoDb"), TESTGRAPH_CHANNEL: process.env.TESTGRAPH_CHANNEL ?? "chrome", TESTGRAPH_QUIET: "1" });
    return new Engine(copy.dir);
  };

  it("after approval finds the unimplemented /admin/reports and the technician Export", async () => {
    const e = engine();
    expect(e.approvalStatus()).toBe("missing");
    // the test plays the human here; agents can only reach approve through the CLI, which refuses them
    approve(e.specFile, e.expectationsFile, e.lockFile, "e2e-human", e.flowsFile);
    expect(e.approvalStatus()).toBe("ok");
    await e.scan();
    const r = await e.spec();
    expect(r.matched).toBe(true);
    const open = e.store.readState().findings.filter((f) => f.status === "open" && f.source === "spec").map((f) => f.id).sort();
    expect(open).toEqual(["missing:route:/admin/reports", "unexpected:ui:technician:button:Export"]);
  });

  it("approved expectations drive the matrix: every non-admin role may not delete users", async () => {
    const e = engine();
    const m = await e.matrix();
    for (const role of ["anonymous", "client", "developer", "technician"]) expect(m.leaks).toContain(`api_leak:${role}:DELETE:/api/users/:id`);
    expect(m.leaks).not.toContain("api_leak:admin:DELETE:/api/users/:id");
  });

  it("editing one line of SPEC.md drops the approval and fails the gate", () => {
    const e = engine();
    const spec = join(copy.dir, "SPEC.md");
    const before = readFileSync(spec, "utf8");
    appendFileSync(spec, "\n- Clients can also delete their account.\n");
    expect(e.approvalStatus()).toBe("spec_changed");
    expect(e.gate()).toMatchObject({ passed: false, exitCode: 1 });
    expect(e.gate().reasons).toContain("approval: spec_changed");
    writeFileSync(spec, before);
    expect(e.approvalStatus()).toBe("ok");
  });

  it("approve from a non-interactive shell exits 3", () => {
    const env = { ...process.env };
    for (const k of AGENT_ENV) delete env[k];
    const r = spawnSync("node", [CLI, "approve", "--cwd", copy.dir], { encoding: "utf8", env, input: "approve\n" });
    expect(r.status).toBe(3);
    expect(JSON.parse(r.stdout).error).toMatch(/not an interactive terminal/);
  });
});
