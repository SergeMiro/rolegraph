import { describe, expect, it } from "vitest";
import { fieldLeaks, keysOf } from "../src/matrix/fields.ts";

describe("field-level leaks", () => {
  it("collects keys at any depth", () => {
    expect([...keysOf([{ a: 1, b: { c: [{ d: 2 }] } }])].sort()).toEqual(["a", "b", "c", "d"]);
  });
  it("flags sensitive fields for every role, ignoring case and separators", () => {
    const users = [{ id: 1, email: "a@x", password_hash: "…", profile: { apiKey: "k" } }];
    expect(fieldLeaks("admin", "GET", "/api/users", users).map((f) => f.id)).toEqual(["field_leak:admin:GET:/api/users:apiKey", "field_leak:admin:GET:/api/users:password_hash"]);
    expect(fieldLeaks("admin", "GET", "/api/users", [{ commitHash: "x", tokens: 3 }])).toEqual([]);
  });
  it("flags configured hidden fields only for their role", () => {
    const rules = { sensitive: [], hidden: { "GET /api/users": { client: ["email"] } } };
    expect(fieldLeaks("client", "GET", "/api/users", [{ email: "a@x" }], rules).map((f) => f.id)).toEqual(["field_leak:client:GET:/api/users:email"]);
    expect(fieldLeaks("admin", "GET", "/api/users", [{ email: "a@x" }], rules)).toEqual([]);
  });
});
