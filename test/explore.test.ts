import { describe, expect, it } from "vitest";
import { toMermaid } from "../src/explore/mermaid.ts";
import { locatorFor } from "../src/explore/snapshot.ts";

describe("locators", () => {
  it("prefers data-testid, then role + name, then CSS", () => {
    expect(locatorFor({ testid: "x", role: "button", name: "Go", css: "b", nth: 0 })).toEqual({ by: "testid", value: "x" });
    expect(locatorFor({ role: "button", name: "Go", css: "b", nth: 0 })).toEqual({ by: "role", value: "button", name: "Go" });
    expect(locatorFor({ role: "button", name: "Go", css: "b", nth: 2 })).toEqual({ by: "role", value: "button", name: "Go", nth: 2 });
    expect(locatorFor({ role: "button", name: "", css: "main > button", nth: 0 })).toEqual({ by: "css", value: "main > button" });
  });
});

describe("mermaid", () => {
  it("renders states and edges", () => {
    const out = toMermaid({
      role: "client",
      start: "a",
      states: [
        { id: "a", role: "client", route: "/", url: "/", title: "", path: [], actions: [
          { id: "link:/orders", kind: "link", name: "Orders", locator: { by: "role", value: "link", name: "Orders" }, destructive: false, apiCalls: [], target: "b", outcome: "ok" },
        ] },
        { id: "b", role: "client", route: "/orders", url: "/orders", title: "", path: [], actions: [] },
      ],
    });
    expect(out).toContain('s0 -->|"Orders"| s1');
  });
});
