import { z } from "zod";
import { withLock } from "../core/lock.ts";
import { log } from "../core/log.ts";
import { Engine } from "../engine.ts";
import { toMermaid } from "../explore/mermaid.ts";
import { restorePending } from "../mutate/journal.ts";

/** Exit codes: 0 ok, 1 gate failed / findings open, 2 usage or runtime error, 3 human required. */
export interface CommandResult {
  code: 0 | 1 | 2 | 3;
  data: unknown;
}

export interface Command {
  name: string;
  description: string;
  args: z.ZodObject<z.ZodRawShape>;
  /** false = never exposed to agents over MCP (approve) */
  mcp: boolean;
  /** long-running: MCP runs it as a background job */
  long?: boolean;
  /** reads state only: runs without the project lock (the Stop hook calls gate/next while a job runs) */
  readOnly?: boolean;
  run(engine: Engine, args: Record<string, unknown>): Promise<CommandResult>;
}

const ok = (data: unknown): CommandResult => ({ code: 0, data });

export const COMMANDS: Command[] = [
  {
    name: "init",
    readOnly: true,
    description: "Create rolegraph/config.ts, AGENTS.md, CODEOWNERS and .gitignore entries (never overwrites)",
    args: z.object({}),
    mcp: false,
    async run(e) {
      return ok(e.init());
    },
  },
  {
    name: "doctor",
    description: "Check the environment: app reachable, sign-in under every role, DB reset, browser, test runner",
    args: z.object({}),
    mcp: true,
    async run(e) {
      const r = await e.doctor();
      return { code: r.ok ? 0 : 1, data: r };
    },
  },
  {
    name: "ci",
    description: "Rebuild state from scratch (scan, explore, matrix, generate, test, spec, flows) and return the gate verdict",
    args: z.object({ skip: z.string().optional() }),
    mcp: true,
    long: true,
    async run(e, a) {
      const r = await e.ci(typeof a.skip === "string" ? a.skip.split(",") : []);
      return { code: r.gate.exitCode, data: r };
    },
  },
  {
    name: "scan",
    description: "Statically scan the Next.js app: routes, endpoints, server actions and their guards → rolegraph/inventory.json",
    args: z.object({}),
    mcp: true,
    async run(e) {
      const r = await e.scan();
      return ok({ routes: r.routes, endpoints: r.endpoints, serverActions: r.serverActions, unknownGuards: r.unknownGuards });
    },
  },
  {
    name: "login",
    description: "Sign in every role and its peer through the browser; saves rolegraph/.auth/<role>.json",
    args: z.object({}),
    mcp: true,
    async run(e) {
      return ok({ signedIn: await e.login() });
    },
  },
  {
    name: "matrix",
    description: "Call every endpoint as every role (and peers on owned resources); records api_leak / unexpected findings",
    args: z.object({}),
    mcp: true,
    long: true,
    async run(e) {
      const r = await e.matrix();
      return { code: r.leaks.length ? 1 : 0, data: r };
    },
  },
  {
    name: "explore",
    description: "Crawl the UI under every role (or --role a,b), write rolegraph/graph/<role>.json, record UI findings",
    args: z.object({ role: z.string().optional() }),
    mcp: true,
    long: true,
    async run(e, a) {
      const r = await e.explore(typeof a.role === "string" ? a.role.split(",") : undefined);
      return ok(r);
    },
  },
  {
    name: "generate",
    description: "Generate Playwright tests from the graphs and the permission matrix into rolegraph/tests (deterministic)",
    args: z.object({}),
    mcp: true,
    async run(e) {
      return ok(await e.generate());
    },
  },
  {
    name: "test",
    description: "Run the generated tests (JSON reporter, 3 retries); failures and flaky tests become findings",
    args: z.object({}),
    mcp: true,
    long: true,
    async run(e) {
      const r = await e.test();
      return { code: r.failed || r.flaky ? 1 : 0, data: r };
    },
  },
  {
    name: "graph",
    readOnly: true,
    description: "Print the explored graph of a role (--format json|mermaid)",
    args: z.object({ role: z.string(), format: z.enum(["json", "mermaid"]).default("json") }),
    mcp: true,
    async run(e, a) {
      const g = e.store.readGraph(a.role as string);
      if (!g) return { code: 2, data: { error: `no graph for role ${a.role}; run explore first` } };
      return ok(a.format === "mermaid" ? { role: g.role, mermaid: toMermaid(g) } : g);
    },
  },
  {
    name: "verify",
    description: "Re-run only the check behind one finding; the finding becomes fixed only if the check passes",
    args: z.object({ id: z.string() }),
    mcp: true,
    async run(e, a) {
      const r = await e.verify(a.id as string);
      return { code: r.status === "fixed" ? 0 : 1, data: r };
    },
  },
  {
    name: "spec",
    description: "Match approved spec expectations against code and graphs: missing, unexpected, undocumented findings",
    args: z.object({}),
    mcp: true,
    async run(e) {
      const r = await e.spec();
      return { code: r.approval === "ok" ? (r.findings ? 1 : 0) : 3, data: r };
    },
  },
  {
    name: "flows",
    description: "Run the multi-role lifecycle tests from flows.yaml; every transition must be executed (gate)",
    args: z.object({}),
    mcp: true,
    long: true,
    async run(e) {
      const r = await e.flows();
      return { code: "failed" in r && r.failed ? 1 : 0, data: r };
    },
  },
  {
    name: "flows draft",
    description: "Write rolegraph/flows.draft.yaml with candidate lifecycle transitions derived from the graphs",
    args: z.object({}),
    mcp: true,
    async run(e) {
      return ok(await e.flowsDraft());
    },
  },
  {
    name: "expectations draft",
    description: "Write rolegraph/expectations.draft.yaml from the code (one entry per route/endpoint, roles from guards)",
    args: z.object({}),
    mcp: true,
    async run(e) {
      return ok(await e.expectationsDraft());
    },
  },
  {
    name: "approve",
    description: "Human only: review expectations with their spec quotes and approve them (writes approval.lock.json). Exit 3 for agents",
    args: z.object({}),
    mcp: false,
    async run(e) {
      return e.approve();
    },
  },
  {
    name: "report",
    description: "Write the report: md (rolegraph/report.md, LLM summary only as an advisory section) html (rolegraph/report.html: verdict, findings, the full matrix, role graphs; offline), sarif (results/rolegraph.sarif for code scanning) or junit (results/junit.xml)",
    args: z.object({ format: z.enum(["md", "html", "sarif", "junit"]).default("md") }),
    mcp: true,
    async run(e, a) {
      return ok(await e.report(a.format as "md" | "html" | "sarif" | "junit"));
    },
  },
  {
    name: "mutate",
    description: "Mutation check (guard/validation/zod): does any check notice when a guard or validation is removed?",
    args: z.object({ kinds: z.string().optional() }),
    mcp: true,
    long: true,
    async run(e, a) {
      const r = await e.mutate(typeof a.kinds === "string" ? a.kinds.split(",") : undefined);
      return { code: r.survived.length ? 1 : 0, data: r };
    },
  },
  {
    name: "diff",
    description: "Routes, endpoints, permissions and UI actions added/removed/changed since a git ref (--base), plus untested new actions",
    args: z.object({ base: z.string() }),
    mcp: true,
    async run(e, a) {
      return ok(await e.diff(a.base as string));
    },
  },
  {
    name: "incremental",
    description: "Re-check only the routes, endpoints, roles and tests that files changed since --base can affect",
    args: z.object({ base: z.string() }),
    mcp: true,
    long: true,
    async run(e, a) {
      const r = await e.incremental(a.base as string);
      return { code: r.gate.exitCode, data: r };
    },
  },
  {
    name: "status",
    readOnly: true,
    description: "Phases run, open findings by type, coverage, approval status, LLM usage",
    args: z.object({}),
    mcp: true,
    async run(e) {
      return ok(e.status());
    },
  },
  {
    name: "next",
    readOnly: true,
    description: "Open findings in the order to fix them, each with the command that re-checks it",
    args: z.object({ limit: z.coerce.number().int().positive().optional() }),
    mcp: true,
    async run(e, a) {
      return ok(e.next(a.limit as number | undefined));
    },
  },
  {
    name: "gate",
    readOnly: true,
    description: "Deterministic verdict. Exit 0 only when no finding is open and the expectations are approved",
    args: z.object({}),
    mcp: true,
    async run(e) {
      await e.config();
      const g = e.gate();
      return { code: g.exitCode, data: g };
    },
  },
];

/**
 * Run a command the way the CLI and MCP both do: state-changing commands hold the project lock (two at once
 * would reset the same DB and overwrite state.json) and first undo any mutation a killed run left behind.
 */
export async function execute(cmd: Command, root: string, args: Record<string, unknown>): Promise<CommandResult> {
  if (cmd.readOnly) return cmd.run(new Engine(root), args);
  return withLock(root, cmd.name, async () => {
    const restored = restorePending(root);
    if (restored.length) log(`restored ${restored.length} file(s) a killed mutation run left changed: ${restored.join(", ")}`);
    return cmd.run(new Engine(root), args);
  });
}

export function findCommand(name: string): Command | undefined {
  return COMMANDS.find((c) => c.name === name);
}
