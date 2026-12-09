import type { RoleGraphConfig } from "rolegraph";

// RoleGraph configuration. Owned by humans (CODEOWNERS): agents must not edit this file.
// Secrets come from the environment, never from this file.
const config: RoleGraphConfig = {
  baseUrl: process.env.APP_URL ?? "http://localhost:3000",
  spec: "SPEC.md",
  roles: [
    // Two users per role: the peer must not reach the resources of the first one.
    {
      name: "admin",
      login: { url: "/login", fields: { Email: process.env.ADMIN_EMAIL ?? "", Password: process.env.ADMIN_PASSWORD ?? "" }, submit: "Sign in" },
      peer: { url: "/login", fields: { Email: process.env.ADMIN2_EMAIL ?? "", Password: process.env.ADMIN2_PASSWORD ?? "" }, submit: "Sign in" },
    },
  ],
  // Run before every dangerous request and after destructive UI actions.
  reset: { command: "npm run db:reset" },
  fixtures: {
    params: { id: "1" },
    owned: {
      // admin: [{ path: "/api/things/:id", params: { id: "1" } }],
    },
  },
  scan: {
    // Functions that check roles: "args" = the role names are the string arguments.
    guards: { requireRole: "args", requireUser: "authenticated" },
  },
  explore: { maxStates: 200, maxDepth: 8, actionTimeoutMs: 10_000 },
  // browser: { channel: "chrome" },
  // llm: { provider: "anthropic", maxCalls: 200 }, // key from ANTHROPIC_API_KEY; optional
};

export default config;
