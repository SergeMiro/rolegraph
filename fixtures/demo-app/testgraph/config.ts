import type { TestGraphConfig } from "testgraph";

const login = (email: string) => ({
  url: "/login",
  fields: { Email: email, Password: "demo1234" },
  submit: "Sign in",
});

const config: TestGraphConfig = {
  baseUrl: process.env.DEMO_URL ?? "http://localhost:3100",
  spec: "SPEC.md",
  roles: [
    { name: "admin", login: login("admin@demo.test"), peer: login("admin2@demo.test") },
    { name: "client", login: login("client@demo.test"), peer: login("client2@demo.test") },
    { name: "developer", login: login("dev@demo.test"), peer: login("dev2@demo.test") },
    { name: "technician", login: login("tech@demo.test"), peer: login("tech2@demo.test") },
  ],
  reset: { command: "node scripts/seed.mjs" },
  fixtures: {
    params: { id: "1" },
    // resources of client@demo.test (user 3); client2 must not reach them
    owned: {
      client: [
        { path: "/api/orders/:id", params: { id: "1" } },
        { path: "/api/requests/:id", params: { id: "1" } },
        { path: "/api/users/:id", params: { id: "3" } },
        { path: "/orders/:id", params: { id: "1" } },
        { path: "/requests/:id", params: { id: "1" } },
      ],
    },
  },
  // request 2 is in progress, request 3 closed: start there too so state-dependent buttons are explored
  explore: { start: ["/requests/2", "/requests/3"] },
  scan: {
    guards: { requireRole: "args", requireUser: "authenticated", guardRole: "args", guardUser: "authenticated" },
  },
  // mutation check runs against a hot-reloading dev server (Next 16 keeps dev output in .next/dev)
  mutation: { command: "node node_modules/next/dist/bin/next dev -H 127.0.0.1 -p {port}", port: Number(process.env.DEMO_MUTATION_PORT ?? 3199) },
  browser: { channel: process.env.TESTGRAPH_CHANNEL },
};

export default config;
