import { defineConfig } from "tsup";

export default defineConfig({
  entry: { cli: "src/agent/cli.ts", mcp: "src/agent/mcp.ts", index: "src/index.ts" },
  format: ["esm"],
  target: "node22",
  dts: { entry: { index: "src/index.ts" } },
  clean: true,
  banner: ({ format }) => (format === "esm" ? { js: "" } : {}),
});
