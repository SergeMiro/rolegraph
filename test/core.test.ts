import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { applyFindings, type NewFinding } from "../src/core/findings.ts";
import { computeGate } from "../src/core/gate.ts";
import { stateHash } from "../src/core/hash.ts";
import { fillTemplate, matchTemplate, toTemplate } from "../src/core/paths.ts";
import { Store, stableJson } from "../src/core/store.ts";
import { StateSchema } from "../src/core/types.ts";

describe("hash", () => {
  it("state hash ignores concrete ids and action order", () => {
    expect(stateHash("/orders/:id", ["b", "a"])).toBe(stateHash("/orders/:id", ["a", "b", "a"]));
    expect(stateHash("/orders/:id", ["a"])).not.toBe(stateHash("/orders/:id", ["a", "c"]));
  });
});

describe("paths", () => {
  it("converts Next segments to templates", () => {
    expect(toTemplate(["users", "[id]"])).toBe("/users/:id");
    expect(toTemplate(["docs", "[...slug]"])).toBe("/docs/*slug");
    expect(toTemplate(["shop", "[[...slug]]"])).toBe("/shop/*slug?");
    expect(toTemplate([])).toBe("/");
  });
  it("matches concrete paths, static segments first", () => {
    const t = ["/orders", "/orders/:id", "/orders/new", "/docs/*slug", "/"];
    expect(matchTemplate("/orders/15", t)).toBe("/orders/:id");
    expect(matchTemplate("/orders/new", t)).toBe("/orders/new");
    expect(matchTemplate("/docs/a/b", t)).toBe("/docs/*slug");
    expect(matchTemplate("/", t)).toBe("/");
    expect(matchTemplate("/nope", t)).toBeUndefined();
  });
  it("fills templates", () => {
    expect(fillTemplate("/orders/:id", { id: "7" })).toBe("/orders/7");
    expect(fillTemplate("/orders/:id", {})).toBeUndefined();
  });
});

describe("store", () => {
  it("writes byte-stable JSON regardless of key order", () => {
    expect(stableJson({ b: 1, a: { d: 1, c: 2 } })).toBe(stableJson({ a: { c: 2, d: 1 }, b: 1 }));
  });
  it("round-trips inventory with validation", () => {
    const s = new Store(mkdtempSync(join(tmpdir(), "tg-")));
    s.writeInventory({ routes: [{ path: "/", file: "app/page.tsx", guard: "public" }], endpoints: [], serverActions: [] });
    expect(s.readInventory().routes[0]?.guard).toBe("public");
  });
  it("rejects invalid artifacts", () => {
    const s = new Store(mkdtempSync(join(tmpdir(), "tg-")));
    s.writeInventory({ routes: [{ path: 1 }] } as never);
    expect(() => s.readInventory()).toThrow(/invalid/);
  });
  it("sorts findings when writing state", () => {
    const s = new Store(mkdtempSync(join(tmpdir(), "tg-")));
    const st = StateSchema.parse({ version: 1, findings: [] });
    applyFindings(st, "matrix", [nf("b"), nf("a")]);
    s.writeState(st);
    const ids = JSON.parse(readFileSync(s.stateFile, "utf8")).findings.map((f: { id: string }) => f.id);
    expect(ids).toEqual(["a", "b"]);
  });
});

const nf = (id: string, role = "client"): NewFinding => ({
  id,
  type: "api_leak",
  source: "matrix",
  title: id,
  detail: "",
  role,
  severity: "high",
});

describe("findings", () => {
  it("closes only by re-running the producing check", () => {
    const st = StateSchema.parse({ version: 1, findings: [] });
    applyFindings(st, "matrix", [nf("x"), nf("y")]);
    expect(st.findings.every((f) => f.status === "open")).toBe(true);
    applyFindings(st, "explore", []); // another source does not touch matrix findings
    expect(st.findings.filter((f) => f.status === "open")).toHaveLength(2);
    applyFindings(st, "matrix", [nf("y")]);
    expect(st.findings.find((f) => f.id === "x")?.status).toBe("fixed");
    applyFindings(st, "matrix", [nf("x")]);
    expect(st.findings.find((f) => f.id === "x")?.status).toBe("open");
  });
  it("respects scope", () => {
    const st = StateSchema.parse({ version: 1, findings: [] });
    applyFindings(st, "matrix", [nf("a", "client"), nf("b", "admin")]);
    applyFindings(st, "matrix", [], (f) => f.role === "client");
    expect(st.findings.find((f) => f.id === "a")?.status).toBe("fixed");
    expect(st.findings.find((f) => f.id === "b")?.status).toBe("open");
  });
});

describe("gate", () => {
  it("fails on open findings, missing approval or missing phases", () => {
    const all = { scan: "x", matrix: "x", explore: "x", tests: "1", spec: "x" };
    const st = StateSchema.parse({ version: 1, findings: [], phases: all });
    expect(computeGate(st, "ok").passed).toBe(true);
    // a scan alone proves nothing: every required check must have run
    const scanOnly = StateSchema.parse({ version: 1, findings: [], phases: { scan: "x" } });
    expect(computeGate(scanOnly, "ok").reasons).toEqual(["phase not run: matrix", "phase not run: explore", "phase not run: tests", "phase not run: spec"]);
    expect(computeGate(scanOnly, "ok", ["scan"]).passed).toBe(true);
    expect(computeGate(st, "spec_changed").exitCode).toBe(1);
    expect(computeGate(StateSchema.parse({ version: 1, findings: [] }), "ok").passed).toBe(false);
    applyFindings(st, "matrix", [nf("a")]);
    expect(computeGate(st, "ok")).toMatchObject({ passed: false, exitCode: 1, open: 1 });
  });
});
