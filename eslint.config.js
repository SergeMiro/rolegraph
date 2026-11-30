import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["dist", "node_modules", "fixtures", ".tmp", "**/rolegraph/tests"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  { files: ["**/*.mjs"], languageOptions: { globals: { process: "readonly", console: "readonly" } } },
  { files: ["site/**/*.js"], languageOptions: { globals: { document: "readonly", fetch: "readonly", navigator: "readonly", setTimeout: "readonly", console: "readonly", matchMedia: "readonly", requestAnimationFrame: "readonly", cancelAnimationFrame: "readonly", IntersectionObserver: "readonly", location: "readonly", localStorage: "readonly", URL: "readonly", URLSearchParams: "readonly" } } },
  {
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_" }],
    },
  },
);
