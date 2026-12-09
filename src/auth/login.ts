import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { Browser, BrowserContext, Page } from "playwright";
import { log } from "../core/log.ts";
import type { Store } from "../core/store.ts";
import type { LoginConfig, RoleConfig, RoleGraphConfig } from "../core/types.ts";

/** A field key is a label, a name/id, or a placeholder. */
async function fillField(page: Page, key: string, value: string) {
  const candidates = [page.getByLabel(key, { exact: true }), page.locator(`[name="${key}"], #${CSS.escape(key)}`), page.getByPlaceholder(key)];
  for (const c of candidates) {
    if ((await c.count()) > 0) return c.first().fill(value);
  }
  throw new Error(`login field "${key}" not found on ${page.url()}`);
}

const CSS = { escape: (s: string) => s.replace(/[^a-zA-Z0-9_-]/g, (c) => `\\${c}`) };

export async function loginOnce(browser: Browser, cfg: RoleGraphConfig, login: LoginConfig, out: string, root: string): Promise<void> {
  mkdirSync(dirname(out), { recursive: true });
  if ("storageState" in login) {
    copyFileSync(resolve(root, login.storageState), out);
    return;
  }
  const ctx = await browser.newContext({ baseURL: cfg.baseUrl });
  try {
    const page = await ctx.newPage();
    if ("script" in login) {
      await runLoginScript(resolve(root, login.script), { page, context: ctx, baseUrl: cfg.baseUrl });
      await ctx.storageState({ path: out });
      return;
    }
    await page.goto(login.url);
    for (const [k, v] of Object.entries(login.fields)) await fillField(page, k, v);
    const loginPath = new URL(login.url, cfg.baseUrl).pathname;
    const submit = login.submit ? page.getByRole("button", { name: login.submit, exact: true }) : page.locator('form [type="submit"]');
    await Promise.all([
      page.waitForURL((u) => u.pathname !== loginPath, { timeout: 15_000 }).catch(() => undefined),
      submit.first().click(),
    ]);
    if (new URL(page.url()).pathname === loginPath) {
      const alert = await page.getByRole("alert").first().textContent().catch(() => null);
      throw new Error(`login did not leave ${loginPath}${alert ? `: ${alert.trim()}` : ""}`);
    }
    await ctx.storageState({ path: out });
  } finally {
    await ctx.close();
  }
}

export type LoginScript = (o: { page: Page; context: BrowserContext; baseUrl: string }) => Promise<void>;

/** Import a login script and run its default export; the session it leaves behind is what gets saved. */
export async function runLoginScript(file: string, o: Parameters<LoginScript>[0]): Promise<void> {
  if (!existsSync(file)) throw new Error(`login script ${file} not found`);
  const mod = (await import(pathToFileURL(file).href)) as { default?: unknown };
  if (typeof mod.default !== "function") throw new Error(`login script ${file} must default-export an async function ({ page, context, baseUrl })`);
  await (mod.default as LoginScript)(o);
}

/** Sign in every role (and its peer) and save storageState files under rolegraph/.auth/. */
export async function loginRoles(browser: Browser, cfg: RoleGraphConfig, store: Store, roles: RoleConfig[] = cfg.roles) {
  const done: string[] = [];
  for (const r of roles) {
    await loginOnce(browser, cfg, r.login, store.authFile(r.name), store.root);
    done.push(r.name);
    if (r.peer) {
      await loginOnce(browser, cfg, r.peer, store.authFile(r.name, true), store.root);
      done.push(`${r.name}.peer`);
    }
    if (r.tenant) {
      await loginOnce(browser, cfg, r.tenant, store.authFile(r.name, "tenant"), store.root);
      done.push(`${r.name}.tenant`);
    }
  }
  log(`auth: signed in ${done.join(", ")}`);
  return done;
}

export function hasAuth(store: Store, cfg: RoleGraphConfig): boolean {
  return cfg.roles.every((r) => existsSync(store.authFile(r.name)) && (!r.peer || existsSync(store.authFile(r.name, true))) && (!r.tenant || existsSync(store.authFile(r.name, "tenant"))));
}
