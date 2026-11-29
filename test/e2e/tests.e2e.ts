import { afterAll, describe, expect, it } from "vitest";
import { Engine } from "../../src/engine.ts";
import { DemoCopy } from "./copy.ts";

const ID = "test_failure:explore:client:/orders/new:form:Place order#quantity=min(0)";

describe("stage 4: generated tests, verify, gate", () => {
  const copy = new DemoCopy(3102);
  afterAll(() => copy.dispose());

  it("a fixed defect becomes `fixed` through verify; gate fails while anything is open", async () => {
    await copy.start();
    Object.assign(process.env, copy.env(), { ROLEGRAPH_CHANNEL: process.env.ROLEGRAPH_CHANNEL ?? "chrome", ROLEGRAPH_QUIET: "1" });
    const e = new Engine(copy.dir);
    await e.scan();
    await e.generate();
    // run only the tests of the quantity=0 defect: it fails and becomes a finding
    const r = await e.test([ID]);
    expect(r.failed).toBeGreaterThan(0);
    expect(e.store.readState().findings.find((f) => f.id === ID)?.status).toBe("open");
    expect(e.gate().exitCode).toBe(1);

    // a human/agent fixes the bug in the app
    copy.patch("app/api/orders/route.ts", "quantity < 0)", "quantity < 1)");
    await copy.start();
    expect(await e.verify(ID)).toEqual({ id: ID, status: "fixed" });
    expect(e.gate().exitCode).toBe(1); // other findings / approval still block
  });
});
