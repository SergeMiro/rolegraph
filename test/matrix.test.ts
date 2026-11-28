import { describe, expect, it } from "vitest";
import { accessFromGuard, expectedAccess, parseEndpointMatch } from "../src/matrix/expected.ts";
import { classify } from "../src/matrix/run.ts";

describe("classify", () => {
  it.each([
    [200, undefined, "allow"],
    [201, undefined, "allow"],
    [400, undefined, "allow"],
    [409, undefined, "allow"],
    [401, undefined, "deny"],
    [403, undefined, "deny"],
    [404, undefined, "deny"],
    [307, "/login?next=/x", "deny"],
    [307, "/forbidden", "deny"],
    [307, "/dashboard", "allow"],
    [500, undefined, "error"],
  ] as const)("%i %s → %s", (status, loc, want) => {
    expect(classify(status, loc)).toBe(want);
  });
});

describe("expected access", () => {
  const ep = { method: "DELETE", path: "/api/users/:id", file: "x", guard: "public" as const };
  it("comes from the guard", () => {
    expect(accessFromGuard(["authenticated"], "anonymous")).toBe("deny");
    expect(accessFromGuard(["authenticated"], "client")).toBe("allow");
    expect(accessFromGuard(["admin"], "client")).toBe("deny");
    expect(accessFromGuard("unknown", "client")).toBe("unknown");
    expect(expectedAccess(ep, "client", [])).toEqual({ expected: "allow", source: "guard" });
  });
  it("approved spec expectations win over the guard", () => {
    const exp = { feature: "delete users", allowedRoles: ["admin"], evidence: "x", match: { endpoint: "DELETE /api/users/:id" } };
    expect(expectedAccess(ep, "client", [exp])).toEqual({ expected: "deny", source: "spec" });
    expect(expectedAccess(ep, "admin", [exp])).toEqual({ expected: "allow", source: "spec" });
    expect(expectedAccess({ ...ep, method: "GET" }, "client", [exp]).source).toBe("guard");
  });
  it("parses endpoint matches", () => {
    expect(parseEndpointMatch("GET /a/:id")).toEqual({ method: "GET", path: "/a/:id" });
    expect(parseEndpointMatch("/a")).toEqual({ path: "/a" });
  });
});
