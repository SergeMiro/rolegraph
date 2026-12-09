import { describe, expect, it } from "vitest";
import { boundaryCases, fillForm, fromPattern, invalidCases, satisfies, validValue, type FormDriver, type SubmitResult } from "../src/explore/forms.ts";
import type { Field } from "../src/core/types.ts";

const field = (p: Partial<Field> & { key: string }): Field => ({
  label: p.key,
  locator: { by: "css", value: `[name=${p.key}]` },
  type: "text",
  required: false,
  ...p,
});

describe("fromPattern", () => {
  it.each([
    ["\\d{10}", /^\d{10}$/],
    ["[A-Z]{2}-\\d{3}", /^[A-Z]{2}-\d{3}$/],
    ["(abc|de)+x?", /^(abc|de)+x?$/],
    ["[a-z0-9._%+-]+@[a-z]+\\.[a-z]{2,}", /^[a-z0-9._%+-]+@[a-z]+\.[a-z]{2,}$/],
  ])("generates a match for %s", (p, re) => {
    const v = fromPattern(p);
    expect(v).toBeDefined();
    expect(re.test(v!)).toBe(true);
  });
  it("gives up on lookarounds", () => {
    expect(fromPattern("(?=.*\\d).{8,}")).toBeUndefined();
  });
});

describe("values", () => {
  it("valid values satisfy constraints", () => {
    const fs = [
      field({ key: "q", type: "number", min: 0, max: 20 }),
      field({ key: "e", type: "email", required: true }),
      field({ key: "t", minLength: 12, maxLength: 14 }),
      field({ key: "p", pattern: "\\d{4}" }),
      field({ key: "s", type: "select", options: ["", "a", "b"] }),
    ];
    for (const f of fs) expect(satisfies(f, validValue(f, "tok")!)).toBe(true);
    expect(validValue(fs[0]!, "t")).toBe("1");
    expect(validValue(fs[4]!, "t")).toBe("a");
  });
  it("boundary cases include min/max and other options", () => {
    expect(boundaryCases(field({ key: "q", type: "number", min: 0, max: 20 })).map((c) => c.value)).toEqual(["0", "20"]);
    expect(boundaryCases(field({ key: "s", type: "select", options: ["a", "b", "c"] })).map((c) => c.value)).toEqual(["b", "c"]);
  });
  it("invalid cases violate constraints", () => {
    const f = field({ key: "q", type: "number", min: 1, max: 5, required: true });
    const cases = invalidCases(f);
    expect(cases.map((c) => c.name)).toEqual(["q:empty", "q:below-min", "q:above-max"]);
    for (const c of cases) expect(satisfies(f, c.value)).toBe(false);
    const p = field({ key: "inn", pattern: "\\d{10}" });
    expect(invalidCases(p).every((c) => !satisfies(p, c.value))).toBe(true);
  });
});

/** Fake billing form: picking "company" reveals inn; the server only accepts 7707083893. */
function billingDriver(): FormDriver & { filled: Record<string, string> } {
  const filled: Record<string, string> = {};
  const type = field({ key: "type", type: "combobox", options: ["individual", "company"], required: true });
  const inn = field({ key: "inn", pattern: "\\d{10}", required: true });
  return {
    filled,
    async fields() {
      return filled.type === "company" ? [type, inn] : [type];
    },
    async fill(f, v) {
      filled[f.key] = v;
    },
    async submit(): Promise<SubmitResult> {
      if (filled.type === "company" && filled.inn !== "7707083893") {
        return { status: "validation", errors: [{ field: "inn", message: "INN checksum invalid" }], apiCalls: [{ method: "PUT", path: "/api/billing", status: 400 }] };
      }
      return { status: "success", errors: [], apiCalls: [{ method: "PUT", path: "/api/billing", status: 200 }] };
    },
  };
}

describe("fillForm", () => {
  it("fills a simple form", async () => {
    const r = await fillForm(billingDriver(), { token: "t" });
    expect(r.outcome).toBe("ok");
    expect(r.values).toEqual({ type: "individual" });
  });
  it("discovers dependent fields and is blocked without a resolver", async () => {
    const d = billingDriver();
    const r = await fillForm(d, { token: "t", overrides: { type: "company" } });
    expect(r.outcome).toBe("blocked");
    expect(d.filled.inn).toMatch(/^\d{10}$/);
  });
  it("passes with a resolver; resolver output is validated by code", async () => {
    const calls: string[] = [];
    const r = await fillForm(billingDriver(), {
      token: "t",
      overrides: { type: "company" },
      resolver: async ({ field, error }) => {
        calls.push(`${field.key}:${error}`);
        return calls.length === 1 ? "not-digits" : "7707083893";
      },
      maxAttempts: 4,
    });
    expect(r.outcome).toBe("ok");
    expect(r.values.inn).toBe("7707083893");
  });
  it("reports server errors", async () => {
    const d: FormDriver = {
      fields: async () => [field({ key: "q", type: "number", min: 0 })],
      fill: async () => {},
      submit: async () => ({ status: "server_error", errors: [], apiCalls: [{ method: "POST", path: "/api/orders", status: 500 }] }),
    };
    expect((await fillForm(d, { token: "t", overrides: { q: "0" } })).outcome).toBe("server_error");
  });
});
