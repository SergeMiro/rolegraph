import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";
import { describe, expect, it } from "vitest";
import type { Finding, StateNode } from "../src/core/types.ts";
import { Engine } from "../src/engine.ts";
import { PlanCache, planState } from "../src/explore/plans.ts";
import { Llm } from "../src/llm/llm.ts";
import { reportSummary, specToExpectations, triage } from "../src/llm/points.ts";
import { providerFromConfig } from "../src/llm/provider.ts";
import { FakeProvider } from "./fake-llm.ts";

const DOWN = Symbol("network down");
type Reply = string | typeof DOWN;
const provider = (r: Reply) => new FakeProvider(() => {
  if (r === DOWN) throw new Error("ECONNREFUSED");
  return r;
});

const state: StateNode = {
  id: "s", role: "client", route: "/x", url: "/x", title: "", path: [],
  actions: ["a", "b"].map((id) => ({ id, kind: "button" as const, name: id, locator: { by: "css" as const, value: id }, destructive: false, apiCalls: [], outcome: "not_run" as const })),
};
const finding = { id: "f1", type: "api_leak", source: "matrix", title: "t", detail: "", severity: "high", status: "open", firstSeen: "x", lastSeen: "x" } as Finding;

/** Every LLM point against the same four replies; the engine must keep working in each case. */
const POINTS: { name: string; run: (llm: Llm) => Promise<unknown>; valid: string; invented: string; ok: unknown; inventedResult: unknown; fallback: unknown }[] = [
  {
    name: "1 spec → expectations",
    run: (llm) => specToExpectations(llm, "Admins see reports.", ["admin"], { routes: [], endpoints: [], serverActions: [] }),
    valid: '{"expectations":[{"feature":"R","allowedRoles":["admin"],"evidence":"Admins see reports.","match":{"route":"/r"}}]}',
    invented: '{"expectations":[{"feature":"R","allowedRoles":["admin"],"evidence":"made up","match":{"nothing":1}}]}',
    ok: [{ feature: "R", allowedRoles: ["admin"], evidence: "Admins see reports.", match: { route: "/r" } }],
    inventedResult: [], // malformed entries are dropped (and verifyEvidence drops invented quotes later)
    fallback: undefined,
  },
  {
    name: "2 explore plan",
    run: (llm) => planState(llm, new PlanCache(join(mkdtempSync(join(tmpdir(), "tg-p-")), "plans.json")), state),
    valid: '{"order":["b","a"]}',
    invented: '{"order":["drop table","b"]}',
    ok: ["b", "a"],
    inventedResult: ["b"],
    fallback: undefined,
  },
  {
    name: "3 triage",
    run: (llm) => triage(llm, [finding]),
    valid: '{"labels":{"f1":"real_bug"}}',
    invented: '{"labels":{"f999":"real_bug"}}',
    ok: { f1: "real_bug" },
    inventedResult: {},
    fallback: {},
  },
  {
    name: "4 report",
    run: (llm) => reportSummary(llm, {}),
    valid: '{"summary":"- fix the leak"}',
    invented: '{"summary":{"html":"<script>"}}',
    ok: "- fix the leak",
    inventedResult: undefined,
    fallback: undefined,
  },
];

describe.each(POINTS)("LLM point $name", (p) => {
  it("valid answer is used", async () => expect(await p.run(new Llm(provider(p.valid)))).toEqual(p.ok));
  it("invented content is dropped by code", async () => expect(await p.run(new Llm(provider(p.invented)))).toEqual(p.inventedResult));
  it("invalid JSON → non-LLM path", async () => expect(await p.run(new Llm(provider("I think the answer is 42")))).toEqual(p.fallback));
  it("network down → non-LLM path", async () => expect(await p.run(new Llm(provider(DOWN)))).toEqual(p.fallback));
});

describe("provider selection", () => {
  const cfg = { baseUrl: "x", roles: [] };
  it("env enables and overrides the provider", () => {
    expect(providerFromConfig(cfg, { ROLEGRAPH_LLM_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "k" })?.name).toBe("anthropic");
    expect(providerFromConfig({ ...cfg, llm: { provider: "anthropic" } }, { ROLEGRAPH_LLM_PROVIDER: "openai", ROLEGRAPH_LLM_MODEL: "m", OPENAI_API_KEY: "k" })?.name).toBe("openai");
    expect(providerFromConfig({ ...cfg, llm: { provider: "anthropic" } }, { ANTHROPIC_API_KEY: "k", ROLEGRAPH_NO_LLM: "1" })).toBeUndefined();
    expect(() => providerFromConfig(cfg, { ROLEGRAPH_LLM_PROVIDER: "gpt" })).toThrow(/anthropic or openai/);
  });
});

describe("flows draft with an LLM", () => {
  it("keeps valid flows, reports invalid ones", async () => {
    const root = mkdtempSync(join(tmpdir(), "tg-fd-"));
    mkdirSync(join(root, "rolegraph"), { recursive: true });
    writeFileSync(join(root, "SPEC.md"), "Clients open requests, technicians take them.\n");
    writeFileSync(join(root, "rolegraph", "config.ts"), `export default { baseUrl: "http://x", roles: [{ name: "client", login: { storageState: "s" } }, { name: "tech", login: { storageState: "s" } }] };\n`);
    const flow = { entity: "request", states: ["new", "taken"], observe: { route: "/r/:id", status: { by: "testid", value: "s" } }, transitions: [
      { name: "open", role: "client", route: "/r/new", action: "form:Open", from: null, to: "new" },
      { name: "take", role: "tech", route: "/r/:id", action: "button:Take", from: "new", to: "taken" },
    ] };
    const bad = { ...flow, entity: "ghosts", transitions: [{ ...flow.transitions[0], role: "ghost" }] };
    const e = new Engine(root);
    e.setLlmProvider(new FakeProvider(() => JSON.stringify({ flows: [flow, bad] })));
    const r = await e.flowsDraft();
    expect(r).toMatchObject({ source: "llm", flows: 1, rejected: [{ entity: "ghosts", reason: "ghosts.open uses unknown role ghost" }] });
    expect((parse(readFileSync(r.file, "utf8")) as { entity: string }[]).map((f) => f.entity)).toEqual(["request"]);
  });
});
