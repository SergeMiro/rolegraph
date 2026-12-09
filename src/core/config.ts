import { z } from "zod";
import { ANONYMOUS, PHASES, type RoleGraphConfig } from "./types.ts";

const Login = z.union([
  z.strictObject({ url: z.string().min(1), fields: z.record(z.string(), z.string()), submit: z.string().optional() }),
  z.strictObject({ storageState: z.string().min(1) }),
  z.strictObject({ script: z.string().min(1) }),
]);

const Role = z.strictObject({
  name: z.string().regex(/^[\w-]+$/, "role names are letters, digits, _ and -"),
  login: Login,
  peer: Login.optional(),
  tenant: Login.optional(),
});

/** Runtime check of rolegraph/config.ts: unknown keys and dangling references are errors, not silent no-ops. */
export const ConfigSchema = z
  .strictObject({
    baseUrl: z.url(),
    appDir: z.string().optional(),
    spec: z.string().optional(),
    roles: z.array(Role).min(1),
    reset: z.strictObject({ command: z.string().min(1), cwd: z.string().optional() }).optional(),
    fixtures: z
      .strictObject({
        params: z.record(z.string(), z.string()).optional(),
        owned: z.record(z.string(), z.array(z.strictObject({ path: z.string().startsWith("/"), params: z.record(z.string(), z.string()), shared: z.boolean().optional() }))).optional(),
      })
      .optional(),
    scan: z
      .strictObject({
        guards: z.record(z.string(), z.union([z.literal("args"), z.literal("authenticated"), z.array(z.string())])).optional(),
        authHints: z.array(z.string()).optional(),
      })
      .optional(),
    explore: z
      .strictObject({
        start: z.array(z.string()).optional(),
        maxStates: z.number().int().positive().optional(),
        maxDepth: z.number().int().positive().optional(),
        actionTimeoutMs: z.number().int().positive().optional(),
        ignore: z.array(z.string()).optional(),
      })
      .optional(),
    browser: z.strictObject({ channel: z.string().optional(), headless: z.boolean().optional() }).optional(),
    mutation: z.strictObject({ command: z.string().min(1), port: z.number().int().positive().optional() }).optional(),
    fields: z
      .strictObject({
        sensitive: z.array(z.string()).optional(),
        hidden: z.record(z.string().regex(/^[A-Z]+ \//, 'keys are "METHOD /path"'), z.record(z.string(), z.array(z.string()))).optional(),
      })
      .optional(),
    gate: z.strictObject({ require: z.array(z.enum(PHASES)).optional() }).optional(),
    llm: z
      .strictObject({
        provider: z.enum(["openai", "anthropic"]),
        model: z.string().optional(),
        baseUrl: z.string().optional(),
        apiKeyEnv: z.string().optional(),
        maxCalls: z.number().int().positive().optional(),
      })
      .optional(),
  })
  .superRefine((c, ctx) => {
    const names = c.roles.map((r) => r.name);
    const issue = (path: (string | number)[], message: string) => ctx.addIssue({ code: "custom", path, message });
    names.forEach((n, i) => {
      if (n === ANONYMOUS) issue(["roles", i, "name"], `"${ANONYMOUS}" is built in; do not configure it`);
      if (names.indexOf(n) !== i) issue(["roles", i, "name"], `duplicate role "${n}"`);
    });
    for (const [role, list] of Object.entries(c.fixtures?.owned ?? {})) {
      const r = c.roles.find((x) => x.name === role);
      if (!r) issue(["fixtures", "owned", role], `no role "${role}" in roles`);
      else if (!r.peer && !r.tenant) issue(["fixtures", "owned", role], `role "${role}" has no peer or tenant user, so nobody checks these resources`);
      list.forEach((o, i) => {
        if (o.shared && !r?.tenant) issue(["fixtures", "owned", role, i, "shared"], `a shared resource is only checked against a tenant user; role "${role}" has none`);
      });
    }
    for (const [key, byRole] of Object.entries(c.fields?.hidden ?? {})) {
      for (const role of Object.keys(byRole)) if (role !== ANONYMOUS && !names.includes(role)) issue(["fields", "hidden", key, role], `no role "${role}" in roles`);
    }
    (c.explore?.ignore ?? []).forEach((re, i) => {
      try {
        new RegExp(re);
      } catch (e) {
        issue(["explore", "ignore", i], `invalid regex: ${(e as Error).message}`);
      }
    });
  });

/** Validate a loaded config; the error lists every problem with its path. */
export function validateConfig(raw: unknown, file: string): void {
  const r = ConfigSchema.safeParse(raw);
  if (!r.success) throw new Error(`invalid ${file}:\n${r.error.issues.map((i) => `  ${i.path.join(".") || "(root)"}: ${i.message}`).join("\n")}`);
}

// the hand-written RoleGraphConfig (documented for users) and this schema must describe the same shape
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
export const CONFIG_SCHEMA_MATCHES_TYPE: Same<z.input<typeof ConfigSchema>, RoleGraphConfig> = true;
