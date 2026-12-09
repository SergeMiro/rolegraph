import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { validateConfig } from "../src/core/config.ts";

const ok = { baseUrl: "http://localhost:3000", roles: [{ name: "admin", login: { url: "/login", fields: { Email: "a" } }, peer: { storageState: "s.json" } }] };
const err = (cfg: unknown) => {
  try {
    validateConfig(cfg, "rolegraph/config.ts");
    return "";
  } catch (e) {
    return (e as Error).message;
  }
};

describe("config validation", () => {
  it("accepts the demo and template configs", async () => {
    for (const f of ["fixtures/demo-app/rolegraph/config.ts", "templates/config.ts"]) {
      const cfg = ((await import(join(import.meta.dirname, "..", f))) as { default: unknown }).default;
      expect(err(cfg), f).toBe("");
    }
  });
  it("reports typos instead of ignoring them", () => {
    expect(err({ ...ok, fixture: {} })).toMatch(/fixture/);
    expect(err({ ...ok, explore: { maxState: 5 } })).toMatch(/explore[\s\S]*maxState/);
  });
  it("reports dangling references and bad values with their path", () => {
    const m = err({ ...ok, roles: [...ok.roles, { name: "client", login: { storageState: "x.json" } }], fixtures: { owned: { clinet: [{ path: "/a", params: {} }], client: [{ path: "/b", params: {} }] } } });
    expect(m).toMatch(/fixtures\.owned\.clinet: no role "clinet"/);
    expect(m).toMatch(/fixtures\.owned\.client: role "client" has no peer or tenant/);
    expect(err({ ...ok, baseUrl: "localhost" })).toMatch(/baseUrl/);
    expect(err({ ...ok, explore: { ignore: ["("] } })).toMatch(/explore\.ignore\.0: invalid regex/);
    expect(err({ ...ok, gate: { require: ["scan", "tset"] } })).toMatch(/gate\.require\.1/);
    expect(err({ ...ok, fields: { hidden: { "GET /api/users": { clent: ["email"] } } } })).toMatch(/fields\.hidden\.GET \/api\/users\.clent: no role/);
    expect(err({ ...ok, roles: [{ name: "anonymous", login: { storageState: "s" } }] })).toMatch(/built in/);
  });
});

describe("config loading", () => {
  it("fails on load with the file and the bad key", async () => {
    const { mkdtempSync, mkdirSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { Store } = await import("../src/core/store.ts");
    const root = mkdtempSync(join(tmpdir(), "rg-cfg-"));
    mkdirSync(join(root, "rolegraph"));
    writeFileSync(join(root, "rolegraph", "config.ts"), `export default { baseUrl: "http://localhost:1", roles: [{ name: "a", login: { storageState: "s" } }], fixtures: { parms: {} } };\n`);
    await expect(new Store(root).loadConfig()).rejects.toThrow(/invalid .*config\.ts:[\s\S]*parms/);
  });
});
