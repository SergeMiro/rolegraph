import type { NewFinding } from "../core/findings.ts";
import { sha256 } from "../core/hash.ts";
import { stableJson } from "../core/store.ts";
import { ANONYMOUS, type Action, type Graph, type StateNode, type Step } from "../core/types.ts";
import { DANGEROUS } from "../matrix/run.ts";
import { parseEndpointMatch } from "../matrix/expected.ts";
import { chainTo, lifecyclePaths, type Flow, type Transition } from "./schema.ts";

const j = (v: unknown) => JSON.stringify(v);
const str = (s: string) => JSON.stringify(s);

interface Resolved {
  t: Transition;
  state: StateNode;
  action: Action;
}

const stepOf = (a: Action): Step =>
  a.kind === "form"
    ? { kind: "form", locator: a.locator, values: a.values ?? {}, fields: (a.fields ?? []).map((f) => ({ key: f.key, type: f.type, locator: f.locator })) }
    : { kind: "click", locator: a.locator };

/** Detail route with a capture group for the entity id, e.g. /requests/:id → ^/requests/([^/]+)/?$ */
export function captureRegex(route: string): string {
  return "^" + route.split("/").filter(Boolean).map((p) => (p.startsWith(":") ? "/([^/]+)" : "/" + p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))).join("") + "/?$";
}


export const flowId = (f: Flow, path: Transition[]) => `flow:${f.entity}:${path.map((t) => t.name).join(">")}`;

/** flows.spec.ts: one multi-role test per lifecycle path, negative tests for every forbidden transition. */
export function flowsSpec(flows: Flow[], graphs: Graph[], roles: string[]): { spec?: string; findings: NewFinding[] } {
  const findings: NewFinding[] = [];
  const tests: string[] = [];
  for (const f of flows) {
    const resolved = new Map<string, Resolved>();
    for (const t of f.transitions) {
      const g = graphs.find((x) => x.role === t.role);
      const state = g?.states.find((s) => s.route === t.route && !s.transient && s.actions.some((a) => a.id === t.action));
      const action = state?.actions.find((a) => a.id === t.action);
      if (!state || !action) {
        findings.push({
          id: `flow:missing_action:${f.entity}:${t.name}`,
          type: "flow",
          source: "flows",
          role: t.role,
          title: `Transition "${t.name}" of ${f.entity}: ${t.role} has no action "${t.action}" on ${t.route}`,
          detail: "The lifecycle step promised in flows.yaml is not available in the UI of that role.",
          severity: "high",
        });
        continue;
      }
      resolved.set(t.name, { t, state, action });
    }
    const flowRoles = [...new Set(f.transitions.map((t) => t.role))];
    const re = captureRegex(f.observe.route);
    // runs a chain of transitions on a fresh entity; `see` checks every role after each step
    const chainCode = (chain: Transition[], see: boolean) => {
      const lines: string[] = [];
      for (const t of chain) {
        const r = resolved.get(t.name)!;
        lines.push(`  { const { page, w } = await as(${str(t.role)});`);
        if (t.from === null) {
          lines.push(`    for (const s of ${j(r.state.path)} as Step[]) await run(page, s, w);`);
          lines.push(`    w.calls.length = 0;`);
          lines.push(`    await run(page, ${j(stepOf(r.action))} as Step, w);`);
          lines.push(`    id = new RegExp(${str(re)}).exec(new URL(page.url()).pathname)?.[1] ?? "";`);
          lines.push(`    expect(id, "the new ${f.entity} opens on ${f.observe.route}").not.toBe("");`);
        } else {
          lines.push(`    await page.goto(${str(f.observe.route)}.replace(/:[A-Za-z_]\\w*/, id)); await w.settle();`);
          lines.push(`    w.calls.length = 0;`);
          lines.push(`    await run(page, ${j(stepOf(r.action))} as Step, w);`);
        }
        lines.push(`    await healthy(page, w); }`);
        if (see) lines.push(`  await everyoneSees(${str(t.to)}); // after ${t.name}`);
      }
      return lines;
    };
    const header = (title: string) => [
      `test(${str(title)}, async ({ browser, playwright }) => {`,
      `  const open = new Map<string, { page: Page; w: ReturnType<typeof watch> }>();`,
      `  const as = async (role: string) => {`,
      `    if (!open.has(role)) { const ctx = await browser.newContext({ storageState: role === "anonymous" ? { cookies: [], origins: [] } : authFile(role) }); const page = await ctx.newPage(); open.set(role, { page, w: watch(page) }); }`,
      `    return open.get(role)!;`,
      `  };`,
      `  let id = "";`,
      `  const everyoneSees = async (state: string) => {`,
      `    for (const role of ${j(flowRoles)}) { const { page, w } = await as(role); await page.goto(${str(f.observe.route)}.replace(/:[A-Za-z_]\\w*/, id)); await w.settle(); await expect(loc(page, ${j(f.observe.status)}), \`\${role} sees ${f.entity} \${id} as \${state}\`).toHaveText(state); }`,
      `  };`,
      `  void playwright;`,
    ];
    for (const path of lifecyclePaths(f)) {
      if (!path.every((t) => resolved.has(t.name))) continue;
      tests.push([...header(`[${flowId(f, path)}] ${f.entity}: ${path.map((t) => `${t.role} ${t.name}`).join(" → ")}`), ...chainCode(path, true), `  for (const { page } of open.values()) await page.context().close();`, `});`].join("\n"));
    }
    // negative: every role tries every transition it is not given, through the API and the UI
    for (const t of f.transitions) {
      if (!t.endpoint || !resolved.has(t.name)) continue;
      const setup = t.from === null ? [] : chainTo(f, t.from);
      if (setup === undefined || !setup.every((x) => resolved.has(x.name))) continue;
      const ep = parseEndpointMatch(t.endpoint);
      for (const role of roles) {
        if (f.transitions.some((x) => x.endpoint === t.endpoint && x.role === role)) continue;
        const r = resolved.get(t.name)!;
        tests.push(
          [
            ...header(`[flow:${f.entity}:${t.name}:${role}] ${role} cannot ${t.name} a ${f.entity}${t.from ? ` in state ${t.from}` : ""}`),
            ...chainCode(setup, false),
            `  const api = await playwright.request.newContext({ baseURL: config.baseUrl${role === ANONYMOUS ? "" : `, storageState: authFile(${str(role)})`} });`,
            `  const res = await api.fetch(${str(ep.path)}.replace(/:[A-Za-z_]\\w*/, id), { method: ${str(ep.method ?? "POST")}${DANGEROUS.has(ep.method ?? "POST") ? ", data: {}" : ""}, maxRedirects: 0, failOnStatusCode: false });`,
            `  expect(denied(res.status(), res.headers()["location"]), \`API answered \${res.status()}\`).toBe(true);`,
            `  await api.dispose();`,
            role === ANONYMOUS || t.from === null
              ? ""
              : `  { const { page, w } = await as(${str(role)}); await page.goto(${str(f.observe.route)}.replace(/:[A-Za-z_]\\w*/, id)); await w.settle(); await expect(loc(page, ${j(r.action.locator)}), "the UI must not offer it").toHaveCount(0); }`,
            `  for (const { page } of open.values()) await page.context().close();`,
            `});`,
          ]
            .filter(Boolean)
            .join("\n"),
        );
      }
    }
  }
  if (!tests.length) return { findings };
  const spec = [
    `// Generated by rolegraph from flows.yaml + graphs sha256:${sha256(stableJson({ flows, graphs: graphs.map((g) => g.states.map((s) => s.id)) })).slice(0, 16)}. Do not edit: run \`rolegraph generate\`.`,
    `import { expect, test, type Page } from "@playwright/test";`,
    `import config from "../config.ts";`,
    `import { authFile, healthy, loc, reset, run, watch, type Step } from "./_helpers.ts";`,
    ``,
    `const denied = (status: number, location?: string) =>`,
    `  status === 401 || status === 403 || status === 404 || (status >= 300 && status < 400 && /login|signin|sign-in|forbidden|denied|unauthori/i.test(location ?? ""));`,
    ``,
    `test.beforeEach(() => reset());`,
    ``,
    tests.join("\n\n"),
    ``,
  ].join("\n");
  return { spec, findings };
}

