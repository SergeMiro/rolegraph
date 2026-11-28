import { afterAll, describe, expect, inject, it } from "vitest";
import { Engine } from "../../src/engine.ts";
import { FakeProvider } from "../fake-llm.ts";
import { DemoCopy } from "./copy.ts";

/** Stands in for a real model: plans keep the given order, the INN field gets a valid INN. */
const fake = () =>
  new FakeProvider(({ data }) => {
    const d = data as { actions?: { id: string }[]; field?: { label: string } };
    if (d.actions) return JSON.stringify({ order: d.actions.map((a) => a.id) });
    if (d.field?.label === "INN") return JSON.stringify({ value: "7707083893" });
    return "{}";
  });

describe("stage 6: LLM layer on demo-app", () => {
  const copy = new DemoCopy(0);
  afterAll(() => copy.dispose());
  const engine = () => {
    Object.assign(process.env, { DEMO_URL: inject("demoUrl"), DEMO_DB: inject("demoDb"), TESTGRAPH_CHANNEL: process.env.TESTGRAPH_CHANNEL ?? "chrome", TESTGRAPH_QUIET: "1" });
    return new Engine(copy.dir);
  };
  const blocked = (e: Engine) => e.store.readState().findings.filter((f) => f.status === "open" && f.type === "blocked_form").map((f) => f.id);

  it("with an LLM the INN form passes; the second run makes 0 LLM calls", async () => {
    const e = engine();
    e.setLlmProvider(fake());
    await e.scan();
    const first = await e.explore(["client"]);
    expect(first.llmCalls).toBeGreaterThan(0);
    expect(blocked(e)).toEqual([]);
    const billing = e.store.readGraph("client")!.states.find((s) => s.route === "/billing")!;
    expect(billing.actions.find((a) => a.id.endsWith("#customer-type=Company"))?.values?.inn).toBe("7707083893");

    const again = engine();
    again.setLlmProvider(fake());
    expect((await again.explore(["client"])).llmCalls).toBe(0);
    expect(blocked(again)).toEqual([]);
  });

  it("gate verdict depends on findings only, not on LLM labels", async () => {
    const e = engine();
    const before = e.gate();
    e.setLlmProvider(new FakeProvider(({ data }) => (Array.isArray(data) ? JSON.stringify({ labels: Object.fromEntries((data as { id: string }[]).map((f) => [f.id, "spec_gap"])) }) : '{"summary":"- all good"}')));
    await e.report();
    expect(e.gate()).toEqual(before);
  });
});
