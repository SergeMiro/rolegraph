import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";
import { describe, expect, it } from "vitest";
import type { Action, Graph } from "../src/core/types.ts";
import { deriveFlows } from "../src/flows/derive.ts";
import { captureRegex, flowsSpec } from "../src/flows/generate.ts";
import { chainTo, lifecyclePaths, loadFlows, type Flow } from "../src/flows/schema.ts";

const flow: Flow = {
  entity: "request",
  states: ["new", "in_progress", "closed", "cancelled"],
  observe: { route: "/requests/:id", status: { by: "testid", value: "status" } },
  transitions: [
    { name: "open", role: "client", route: "/requests/new", action: "form:Submit", from: null, to: "new", endpoint: "POST /api/requests" },
    { name: "take", role: "tech", route: "/requests/:id", action: "button:Take", from: "new", to: "in_progress", endpoint: "POST /api/requests/:id/take" },
    { name: "close", role: "admin", route: "/requests/:id", action: "button:Close", from: "in_progress", to: "closed", endpoint: "POST /api/requests/:id/close" },
    { name: "cancel", role: "client", route: "/requests/:id", action: "button:Cancel", from: "new", to: "cancelled", endpoint: "POST /api/requests/:id/cancel" },
  ],
};

const act = (id: string, apiCalls: Action["apiCalls"] = []): Action => ({ id, kind: id.startsWith("form") ? "form" : "button", name: id, locator: { by: "role", value: "button", name: id }, destructive: false, apiCalls, outcome: "ok", values: {}, fields: [] });
const g = (role: string, route: string, actions: Action[]): Graph => ({ role, start: "s", states: [{ id: `${role}${route}`, role, route, url: route, title: "", path: [{ kind: "goto", url: route.replace(":id", "1") }], actions }] });

describe("lifecycle paths", () => {
  it("enumerates every path from creation to a terminal state", () => {
    expect(lifecyclePaths(flow).map((p) => p.map((t) => t.name).join(">"))).toEqual(["open>take>close", "open>cancel"]);
    expect(chainTo(flow, "in_progress")?.map((t) => t.name)).toEqual(["open", "take"]);
  });
  it("validates roles and states", () => {
    const d = mkdtempSync(join(tmpdir(), "tg-flows-"));
    const f = join(d, "flows.yaml");
    writeFileSync(f, JSON.stringify([{ ...flow, transitions: [{ ...flow.transitions[0], role: "ghost" }] }]));
    expect(() => loadFlows(f, { baseUrl: "x", roles: [{ name: "client", login: { storageState: "s" } }] })).toThrow(/unknown role ghost/);
    writeFileSync(f, JSON.stringify([{ ...flow, transitions: [{ ...flow.transitions[1] }] }]));
    expect(() => loadFlows(f, { baseUrl: "x", roles: [{ name: "tech", login: { storageState: "s" } }] })).toThrow(/no creating transition/);
  });
  it("captures the entity id from the detail route", () => {
    expect(new RegExp(captureRegex("/requests/:id")).exec("/requests/42")?.[1]).toBe("42");
  });
});

describe("flows spec", () => {
  const graphs = [g("client", "/requests/new", [act("form:Submit")]), g("tech", "/requests/:id", [act("button:Take")]), g("admin", "/requests/:id", [act("button:Close")])];
  const r = flowsSpec([flow], graphs, ["anonymous", "client", "tech", "admin"]);
  it("reports a promised action that the UI does not offer", () => {
    expect(r.findings.map((f) => f.id)).toEqual(["flow:missing_action:request:cancel"]);
  });
  it("one multi-role test per complete path, and negatives for every other role", () => {
    expect(r.spec).toContain("[flow:request:open>take>close]");
    expect(r.spec).not.toContain("[flow:request:open>cancel]");
    expect(r.spec).toContain("[flow:request:close:client] client cannot close");
    expect(r.spec).toContain("[flow:request:take:anonymous]");
    expect(r.spec).not.toContain("[flow:request:take:tech]");
    expect(r.spec).toContain('everyoneSees("in_progress")');
  });
});

describe("derive", () => {
  it("proposes transitions from actions that change an entity", () => {
    const graphs = [
      g("client", "/requests/new", [act("form:Submit", [{ method: "POST", path: "/api/requests", status: 201 }])]),
      g("tech", "/requests/:id", [act("button:Take", [{ method: "POST", path: "/api/requests/:id/take", status: 200 }])]),
    ];
    const d = parse(deriveFlows(graphs)) as Flow[];
    expect(d[0]!.entity).toBe("requests");
    expect(d[0]!.transitions.map((t) => [t.name, t.role, t.from])).toEqual([["create", "client", null], ["take", "tech", "TODO"]]);
  });
});
