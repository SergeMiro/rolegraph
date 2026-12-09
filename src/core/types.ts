import { z } from "zod";

/** Guard of a route or endpoint: allowed role names, "authenticated" = any signed-in role. */
export const GuardSchema = z.union([z.array(z.string()), z.literal("unknown"), z.literal("public")]);
export type Guard = z.infer<typeof GuardSchema>;

export const RouteSchema = z.object({ path: z.string(), file: z.string(), guard: GuardSchema });
export type Route = z.infer<typeof RouteSchema>;

export const EndpointSchema = z.object({
  method: z.string(),
  path: z.string(),
  file: z.string(),
  guard: GuardSchema,
});
export type Endpoint = z.infer<typeof EndpointSchema>;

export const InventorySchema = z.object({
  routes: z.array(RouteSchema),
  endpoints: z.array(EndpointSchema),
  /** guard from the action's own body; "unknown" when it cannot be told */
  serverActions: z.array(z.object({ name: z.string(), file: z.string(), guard: GuardSchema.default("unknown") })),
});
export type Inventory = z.infer<typeof InventorySchema>;

export const AccessSchema = z.enum(["allow", "deny", "unknown"]);
export type Access = z.infer<typeof AccessSchema>;

export const MatrixCellSchema = z.object({
  role: z.string(),
  method: z.string(),
  path: z.string(),
  expected: AccessSchema,
  actual: z.number(),
  /** vertical = role vs endpoint, page = role vs page (GET), horizontal = peer user B on user A's resource,
   * tenant = same role in another organization on user A's resource, action = role vs server action */
  kind: z.enum(["vertical", "page", "horizontal", "tenant", "action"]).default("vertical"),
  source: z.enum(["spec", "guard", "owner", "none"]).default("none"),
  url: z.string().optional(),
});
export type MatrixCell = z.infer<typeof MatrixCellSchema>;

/** Stable element locator: data-testid first, then ARIA role + name, CSS last. */
export const LocatorSchema = z.object({
  by: z.enum(["testid", "role", "css"]),
  value: z.string(),
  name: z.string().optional(),
  /** nth match when the locator is ambiguous */
  nth: z.number().optional(),
});
export type Locator = z.infer<typeof LocatorSchema>;

export const StepSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("goto"), url: z.string() }),
  z.object({ kind: z.literal("click"), locator: LocatorSchema }),
  z.object({
    kind: z.literal("form"),
    locator: LocatorSchema,
    values: z.record(z.string(), z.string()),
    /** how to fill each key (type + locator), so the step replays without re-discovery */
    fields: z.array(z.object({ key: z.string(), type: z.string(), locator: LocatorSchema })).optional(),
  }),
]);
export type Step = z.infer<typeof StepSchema>;

export const ApiCallSchema = z.object({ method: z.string(), path: z.string(), status: z.number() });
export type ApiCall = z.infer<typeof ApiCallSchema>;

/**
 * A non-GET request the UI made and the server accepted, kept so the matrix can replay it under every role.
 * Lives in rolegraph/results/requests.json (not in git): bodies hold form data and are not byte-stable.
 */
export const RecordedRequestSchema = z.object({
  role: z.string(),
  method: z.string(),
  /** endpoint template, or the page path a server action was posted to */
  path: z.string(),
  url: z.string(),
  /** Next-Action id when this is a server action call */
  action: z.string().optional(),
  body: z.string().optional(),
  contentType: z.string().optional(),
});
export type RecordedRequest = z.infer<typeof RecordedRequestSchema>;

export const FieldSchema = z.object({
  key: z.string(),
  label: z.string(),
  locator: LocatorSchema,
  /** text | email | number | password | tel | url | date | checkbox | select | combobox | radiogroup | switch | textarea */
  type: z.string(),
  required: z.boolean().default(false),
  min: z.number().optional(),
  max: z.number().optional(),
  minLength: z.number().optional(),
  maxLength: z.number().optional(),
  pattern: z.string().optional(),
  options: z.array(z.string()).optional(),
});
export type Field = z.infer<typeof FieldSchema>;

export const ActionSchema = z.object({
  id: z.string(),
  kind: z.enum(["link", "button", "form"]),
  name: z.string(),
  locator: LocatorSchema,
  href: z.string().optional(),
  destructive: z.boolean().default(false),
  /** why the action was not executed (e.g. logout) — excluded from coverage */
  skipped: z.string().optional(),
  /** the concrete form fill used, when kind = form */
  values: z.record(z.string(), z.string()).optional(),
  fields: z.array(FieldSchema).optional(),
  apiCalls: z.array(ApiCallSchema).default([]),
  target: z.string().optional(),
  /** text observed after the action that proves its effect (e.g. created record) */
  effect: z.string().optional(),
  outcome: z.enum(["ok", "error", "blocked", "not_run"]).default("not_run"),
});
export type Action = z.infer<typeof ActionSchema>;

export const StateNodeSchema = z.object({
  id: z.string(),
  role: z.string(),
  route: z.string(),
  url: z.string(),
  title: z.string(),
  path: z.array(StepSchema),
  actions: z.array(ActionSchema),
  /** seen only right after a destructive action; reflects data that a reset removes, so not explored */
  transient: z.boolean().optional(),
});
export type StateNode = z.infer<typeof StateNodeSchema>;

export const GraphSchema = z.object({
  role: z.string(),
  start: z.string(),
  states: z.array(StateNodeSchema),
});
export type Graph = z.infer<typeof GraphSchema>;

export const ExpectationSchema = z.object({
  feature: z.string().min(1),
  allowedRoles: z.array(z.string()),
  evidence: z.string(),
  match: z
    .object({
      route: z.string().optional(),
      endpoint: z.string().optional(),
      action: z.string().optional(),
    })
    .refine((m) => m.route || m.endpoint || m.action, "match needs route, endpoint or action"),
});
export type Expectation = z.infer<typeof ExpectationSchema>;

export const FINDING_TYPES = [
  "api_leak",
  "unexpected",
  "missing",
  "test_failure",
  "blocked_form",
  "unreachable",
  "unspecified",
  "undocumented",
  "limit",
  "approval",
  "flow",
  "survived_mutation",
  "field_leak",
] as const;
export type FindingType = (typeof FINDING_TYPES)[number];

/** How a finding is re-checked by `verify`. */
export const VerifyRefSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("matrix"), role: z.string(), method: z.string(), path: z.string(), horizontal: z.boolean() }),
  z.object({ kind: z.literal("test"), file: z.string(), title: z.string() }),
  z.object({ kind: z.literal("explore"), role: z.string() }),
  z.object({ kind: z.literal("spec") }),
  z.object({ kind: z.literal("mutation"), mutant: z.string() }),
]);
export type VerifyRef = z.infer<typeof VerifyRefSchema>;

export const FindingSchema = z.object({
  id: z.string(),
  type: z.enum(FINDING_TYPES),
  source: z.enum(["scan", "matrix", "explore", "tests", "spec", "flows", "mutation"]),
  title: z.string(),
  detail: z.string().default(""),
  role: z.string().optional(),
  severity: z.enum(["high", "medium", "low"]),
  status: z.enum(["open", "fixed"]),
  repro: z.array(StepSchema).optional(),
  verify: VerifyRefSchema.optional(),
  flaky: z.boolean().optional(),
  /** LLM triage label; affects ordering in `next` only, never the gate */
  triage: z.string().optional(),
  firstSeen: z.string(),
  lastSeen: z.string(),
});
export type Finding = z.infer<typeof FindingSchema>;

export const LlmUsageSchema = z.record(
  z.string(),
  z.object({ calls: z.number(), inputTokens: z.number(), outputTokens: z.number() }),
);
export type LlmUsage = z.infer<typeof LlmUsageSchema>;

export const StateSchema = z.object({
  version: z.literal(1),
  findings: z.array(FindingSchema),
  matrix: z.array(MatrixCellSchema).default([]),
  coverage: z
    .object({
      routes: z.object({ visited: z.number(), total: z.number() }).optional(),
      endpoints: z.object({ checked: z.number(), total: z.number() }).optional(),
      actions: z.object({ covered: z.number(), total: z.number() }).optional(),
      transitions: z.object({ covered: z.number(), total: z.number() }).optional(),
    })
    .default({}),
  llm: LlmUsageSchema.default({}),
  phases: z.record(z.string(), z.string()).default({}),
});
export type State = z.infer<typeof StateSchema>;

export type LoginConfig =
  | { url: string; fields: Record<string, string>; submit?: string }
  /** a Playwright storageState file a human recorded (relative to the project dir) */
  | { storageState: string }
  /** a module whose default export signs in: `export default async ({ page, context, baseUrl }) => { ... }` (SSO, magic link, 2FA) */
  | { script: string };

export interface RoleConfig {
  name: string;
  login: LoginConfig;
  /** second user of the same role, used for horizontal (owner) checks */
  peer?: LoginConfig;
  /** a user of the same role in another organization: never reaches the owned resources, shared or not */
  tenant?: LoginConfig;
}

export interface RoleGraphConfig {
  baseUrl: string;
  /** Next.js project root, relative to the project dir (default ".") */
  appDir?: string;
  /** spec file, relative to the project dir */
  spec?: string;
  roles: RoleConfig[];
  /** DB reset hook; run before dangerous requests and after destructive UI actions */
  reset?: { command: string; cwd?: string };
  fixtures?: {
    /** values for dynamic segments by param name, e.g. { id: "1" } */
    params?: Record<string, string>;
    /**
     * resources owned by the primary user of a role: the peer must not reach them (unless `shared`: the peer is
     * a colleague in the same organization), the tenant user never
     */
    owned?: Record<string, { path: string; params: Record<string, string>; shared?: boolean }[]>;
  };
  scan?: {
    /** guard functions: "args" = role names are the string arguments */
    guards?: Record<string, "args" | "authenticated" | string[]>;
    /** calls that suggest an inline auth check; with no known guard they make the guard "unknown" */
    authHints?: string[];
  };
  explore?: {
    /** extra start URLs, e.g. records in other states (/requests/2 is in progress) so their actions are seen */
    start?: string[];
    maxStates?: number;
    maxDepth?: number;
    actionTimeoutMs?: number;
    /** regexes on action names that are never executed (logout etc.) */
    ignore?: string[];
  };
  browser?: { channel?: string; headless?: boolean };
  /** mutation check: a dev server with hot reload, e.g. "next dev -p {port}" */
  mutation?: { command: string; port?: number };
  /** field-level checks on JSON responses: no sensitive field to any role, no hidden field to its role */
  fields?: {
    /** field names that no response may carry (replaces the default list: password, passwordHash, token, apiKey, …) */
    sensitive?: string[];
    /** "METHOD /path/template" → role → fields that role must not receive, e.g. { "GET /api/users": { client: ["email"] } } */
    hidden?: Record<string, Record<string, string[]>>;
  };
  /** phases that must have run for the gate to pass (default scan, matrix, explore, tests, spec) */
  gate?: { require?: Phase[] };
  llm?: {
    provider: "openai" | "anthropic";
    model?: string;
    baseUrl?: string;
    /** env var holding the key (default OPENAI_API_KEY / ANTHROPIC_API_KEY) */
    apiKeyEnv?: string;
    maxCalls?: number;
  };
}

export const ANONYMOUS = "anonymous";

export const PHASES = ["scan", "matrix", "explore", "tests", "spec", "flows", "mutation"] as const;
export type Phase = (typeof PHASES)[number];
