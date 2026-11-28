import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { approve, checkApproval } from "../src/spec/approval.ts";
import { verifyEvidence } from "../src/spec/evidence.ts";

const spec = "# Spec\nOnly administrators can list users and\n  delete users.\n";

describe("verifyEvidence", () => {
  it("accepts verbatim quotes and rejects invented ones", () => {
    const ok = { feature: "a", allowedRoles: ["admin"], evidence: "only administrators can list users and delete users", match: { route: "/x" } };
    const bad = { ...ok, evidence: "Clients can delete users" };
    const empty = { ...ok, evidence: "" };
    const r = verifyEvidence(spec, [ok, bad, empty]);
    expect(r.accepted).toEqual([ok]);
    expect(r.rejected.map((x) => x.expectation)).toEqual([bad, empty]);
  });
});

describe("approval lock", () => {
  it("any change to spec or expectations drops the approval", () => {
    const d = mkdtempSync(join(tmpdir(), "tg-"));
    const s = join(d, "SPEC.md");
    const e = join(d, "expectations.yaml");
    const l = join(d, "approval.lock.json");
    writeFileSync(s, spec);
    writeFileSync(e, "[]\n");
    expect(checkApproval(s, e, l)).toBe("missing");
    approve(s, e, l, "human");
    expect(checkApproval(s, e, l)).toBe("ok");
    writeFileSync(s, spec + "more\n");
    expect(checkApproval(s, e, l)).toBe("spec_changed");
    writeFileSync(s, spec);
    writeFileSync(e, "- x\n");
    expect(checkApproval(s, e, l)).toBe("expectations_changed");
  });
});
