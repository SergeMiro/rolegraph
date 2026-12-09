import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser } from "playwright";
import { describe, expect, it } from "vitest";
import { loginOnce } from "../src/auth/login.ts";

/** Just enough of a Browser: the script drives `page`, then the context's storage state is saved. */
function fakeBrowser(seen: string[]): Browser {
  const context = {
    newPage: async () => ({ goto: async (u: string) => void seen.push(`goto ${u}`) }),
    storageState: async ({ path }: { path: string }) => writeFileSync(path, JSON.stringify({ cookies: [{ name: "sso" }], origins: [] })),
    close: async () => void seen.push("closed"),
  };
  return { newContext: async () => context } as unknown as Browser;
}

describe("login script", () => {
  const cfg = { baseUrl: "http://localhost:1", roles: [] };
  it("runs the script with page, context and baseUrl, then saves the session", async () => {
    const root = mkdtempSync(join(tmpdir(), "rg-login-"));
    writeFileSync(join(root, "sso.mjs"), `export default async ({ page, baseUrl }) => { await page.goto(baseUrl + "/sso"); };\n`);
    const seen: string[] = [];
    const out = join(root, ".auth", "admin.json");
    await loginOnce(fakeBrowser(seen), cfg, { script: "sso.mjs" }, out, root);
    expect(seen).toEqual(["goto http://localhost:1/sso", "closed"]);
    expect(JSON.parse(readFileSync(out, "utf8")).cookies[0].name).toBe("sso");
  });
  it("explains a script without a default export", async () => {
    const root = mkdtempSync(join(tmpdir(), "rg-login-"));
    writeFileSync(join(root, "bad.mjs"), `export const x = 1;\n`);
    await expect(loginOnce(fakeBrowser([]), cfg, { script: "bad.mjs" }, join(root, "o.json"), root)).rejects.toThrow(/must default-export/);
    expect(existsSync(join(root, "o.json"))).toBe(false);
  });
});
