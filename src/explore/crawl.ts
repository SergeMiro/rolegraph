import type { Browser, BrowserContext, Page } from "playwright";
import type { NewFinding } from "../core/findings.ts";
import { sha256, stateHash } from "../core/hash.ts";
import { log } from "../core/log.ts";
import { fillTemplate, matchTemplate } from "../core/paths.ts";
import { resetDb } from "../core/reset.ts";
import type { Action, ApiCall, Expectation, Graph, Inventory, RecordedRequest, StateNode, Step, RoleGraphConfig } from "../core/types.ts";
import { accessFromGuard, expectedAccess } from "../matrix/expected.ts";
import { NetCapture, PlaywrightFormDriver, clickAndSettle, dedupeCalls, settle, trackNetwork } from "./driver.ts";
import { boundaryCases, fillForm, type Resolver } from "./forms.ts";
import { resolve, snapshot, verifiedLocator, type PageSnapshot } from "./snapshot.ts";

export const DEFAULT_IGNORE = ["^log ?out$", "^sign ?out$", "^logout$", "^выйти$"];
const DESTRUCTIVE = /\b(delete|remove|destroy|drop|purge|erase)\b|удал/i;

export interface CrawlOptions {
  cfg: RoleGraphConfig;
  root: string;
  role: string;
  /** storageState file; undefined = anonymous */
  storageState?: string;
  browser: Browser;
  inventory: Inventory;
  approved: Expectation[];
  resolver?: Resolver;
  /** optional LLM planner: may reorder actions of a new state (ids only, validated) */
  plan?: (state: StateNode) => Promise<string[] | undefined>;
}

export interface CrawlResult {
  graph: Graph;
  findings: NewFinding[];
  reached: string[];
  /** accepted non-GET requests with bodies, for the matrix to replay */
  requests: RecordedRequest[];
}

interface Observed {
  snap: PageSnapshot;
  route: string;
  actions: Action[];
  id: string;
}

const rel = (url: string) => {
  const u = new URL(url);
  return u.pathname + u.search;
};

export async function crawlRole(o: CrawlOptions): Promise<CrawlResult> {
  const { cfg, role } = o;
  const maxStates = cfg.explore?.maxStates ?? 200;
  const maxDepth = cfg.explore?.maxDepth ?? 8;
  const timeout = cfg.explore?.actionTimeoutMs ?? 10_000;
  const ignore = (cfg.explore?.ignore ?? DEFAULT_IGNORE).map((r) => new RegExp(r, "i"));
  const templates = o.inventory.routes.map((r) => r.path);
  const apiTemplates = o.inventory.endpoints.map((e) => e.path);
  const loginPath = (() => {
    const l = cfg.roles.find((r) => "url" in r.login)?.login;
    return l && "url" in l ? new URL(l.url, cfg.baseUrl).pathname : undefined;
  })();

  const ctx: BrowserContext = await o.browser.newContext({ baseURL: cfg.baseUrl, storageState: o.storageState });
  ctx.setDefaultTimeout(timeout);
  const page: Page = await ctx.newPage();
  page.on("dialog", (d) => void d.accept().catch(() => undefined));
  const consoleErrors: string[] = [];
  page.on("console", (m) => {
    // network failures are tracked through responses, not through their console echo
    if (m.type() === "error" && !/Failed to load resource/i.test(m.text())) consoleErrors.push(m.text());
  });
  page.on("pageerror", (e) => consoleErrors.push(`uncaught: ${e.message}`));
  const net = new NetCapture(page, apiTemplates);
  trackNetwork(page);

  const states = new Map<string, StateNode>();
  const depth = new Map<string, number>();
  const queue: string[] = [];
  const findings: NewFinding[] = [];
  const linkTargets = new Map<string, string>();
  let stateLimitHit = false;
  let depthLimitHit = false;

  const observe = async (): Promise<Observed> => {
    const snap = await snapshot(page);
    const pathname = new URL(snap.url).pathname;
    const route = matchTemplate(pathname, templates) ?? `?${pathname}`;
    const byKey = new Map<string, Action>();
    for (const el of snap.elements) {
      let key: string;
      if (el.kind === "link") {
        const u = new URL(el.href!, cfg.baseUrl);
        key = `link:${matchTemplate(u.pathname, templates) ?? u.pathname}`;
      } else if (el.kind === "form") key = `form:${el.name}`;
      else key = `button:${el.testid ? `testid=${el.testid}` : el.name || el.css}`;
      if (byKey.has(key)) continue; // repeated rows collapse into one action
      const locator = await verifiedLocator(page, el);
      let skipped: string | undefined;
      if (el.kind !== "link" && ignore.some((r) => r.test(el.name))) skipped = "ignored (session)";
      if (el.kind === "form" && loginPath && pathname === loginPath) skipped = "login form (handled by auth)";
      byKey.set(key, {
        id: key,
        kind: el.kind,
        name: el.name,
        locator,
        href: el.href,
        destructive: el.kind !== "link" && DESTRUCTIVE.test(el.name),
        skipped,
        apiCalls: [],
        outcome: "not_run",
      });
    }
    const actions = [...byKey.values()].sort((a, b) => (a.id < b.id ? -1 : 1));
    return { snap, route, actions, id: stateHash(route, actions.map((a) => a.id)) };
  };

  const addState = (ob: Observed, path: Step[], d: number, transient = false): string => {
    if (states.has(ob.id)) return ob.id;
    if (transient) {
      states.set(ob.id, { id: ob.id, role, route: ob.route, url: rel(ob.snap.url), title: ob.snap.title, path, actions: [], transient: true });
      return ob.id;
    }
    if (states.size >= maxStates) {
      stateLimitHit = true;
      return ob.id;
    }
    const node: StateNode = { id: ob.id, role, route: ob.route, url: rel(ob.snap.url), title: ob.snap.title, path, actions: ob.actions };
    states.set(ob.id, node);
    depth.set(ob.id, d);
    if (d < maxDepth) queue.push(ob.id);
    else if (ob.actions.some((a) => !a.skipped)) depthLimitHit = true;
    if (!ob.snap.text.trim()) {
      findings.push(failure(role, ob.route, "blank", `Blank page at ${node.url}`, "The page rendered no text.", path));
    }
    return ob.id;
  };

  const goto = async (url: string) => {
    const res = await page.goto(url, { waitUntil: "load" });
    await settle(page);
    return res;
  };

  const runStep = async (s: Step) => {
    if (s.kind === "goto") await goto(s.url);
    else if (s.kind === "click") {
      await clickAndSettle(page, resolve(page, s.locator));
    } else {
      const driver = new PlaywrightFormDriver(page, s.locator.value, net, timeout);
      for (const f of await driver.fields()) if (f.key in s.values) await driver.fill(f, s.values[f.key]!);
      await driver.submit();
    }
  };

  /** Bring the browser back to a state; one retry after a DB reset (earlier actions may have changed data). */
  const restore = async (node: StateNode): Promise<boolean> => {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        for (const s of node.path) await runStep(s);
        if ((await observe()).id === node.id) return true;
      } catch {
        /* retry below */
      }
      resetDb(cfg, o.root);
    }
    return false;
  };

  // start: home + every route the role may open according to its guard
  const params = cfg.fixtures?.params ?? {};
  const starts = ["/"];
  for (const r of o.inventory.routes) {
    if (accessFromGuard(r.guard, role) !== "allow") continue;
    const url = fillTemplate(r.path, params);
    if (url && !starts.includes(url)) starts.push(url);
  }
  for (const url of cfg.explore?.start ?? []) if (!starts.includes(url)) starts.push(url);
  for (const url of starts) {
    try {
      const res = await goto(url);
      const status = res?.status() ?? 0;
      const ob = await observe();
      if (status >= 500) findings.push(failure(role, ob.route, "load", `${url} returned ${status} for ${role}`, "Server error on page load.", [{ kind: "goto", url }]));
      addState(ob, [{ kind: "goto", url: rel(ob.snap.url) }], 0);
    } catch (e) {
      findings.push(failure(role, url, "load", `Could not open ${url} as ${role}`, (e as Error).message.split("\n")[0]!, [{ kind: "goto", url }]));
    }
  }

  const expandForm = async (node: StateNode, action: Action): Promise<Action[]> => {
    if (!(await restore(node))) return [action];
    try {
      return await variantsOf(action);
    } catch (e) {
      findings.push(failure(role, node.route, action.id, `Cannot read form "${action.name}" on ${node.route} as ${role}`, (e as Error).message.split("\n")[0]!, node.path));
      return [{ ...action, outcome: "error" }];
    }
  };

  const variantsOf = async (action: Action): Promise<Action[]> => {
    const css = action.locator.by === "css" ? action.locator.value : await formCss(page, action);
    const driver = new PlaywrightFormDriver(page, css, net, timeout);
    const fields = await driver.fields();
    const variants: Action[] = [{ ...action, fields, locator: { by: "css", value: css } }];
    for (const f of fields) {
      for (const c of boundaryCases(f)) {
        variants.push({ ...variants[0]!, id: `${action.id}#${c.name}`, values: { [f.key]: c.value } });
      }
    }
    return variants;
  };

  const execute = async (node: StateNode, action: Action) => {
    if (action.kind === "link" && action.href && linkTargets.has(action.href)) {
      action.target = linkTargets.get(action.href);
      action.outcome = "ok";
      return;
    }
    if (!(await restore(node))) {
      action.outcome = "error";
      findings.push({
        id: `limit:replay:${role}:${node.route}`,
        type: "limit",
        source: "explore",
        role,
        title: `Cannot return to state ${node.route} (${node.url}) as ${role}`,
        detail: "Replaying the saved path did not reproduce the state, even after a DB reset.",
        severity: "medium",
        repro: node.path,
        verify: { kind: "explore", role },
      });
      return;
    }
    consoleErrors.length = 0;
    const repro: Step[] = [...node.path];
    let calls: ApiCall[];
    let step: Step;
    try {
      if (action.kind === "form") {
        const driver = new PlaywrightFormDriver(page, action.locator.value, net, timeout);
        const token = sha256(`${role}:${action.id}`).slice(0, 6);
        const r = await fillForm(driver, { token, overrides: action.values, resolver: o.resolver });
        step = { kind: "form", locator: action.locator, values: r.values, fields: r.fields.map((f) => ({ key: f.key, type: f.type, locator: f.locator })) };
        repro.push(step);
        action.values = r.values;
        action.fields = r.fields;
        calls = r.apiCalls;
        if (r.outcome === "blocked") {
          action.outcome = "blocked";
          findings.push({
            id: `blocked_form:${role}:${node.route}:${action.id}`,
            type: "blocked_form",
            source: "explore",
            role,
            title: `Form "${action.name}" on ${node.route} could not be submitted as ${role}`,
            detail: `Rejected values ${JSON.stringify(r.values)}: ${r.errors.map((e) => (e.field ? `${e.field}: ` : "") + e.message).join("; ") || "no message"}. Add a resolver (LLM) or a fixture value.`,
            severity: "medium",
            repro,
            verify: { kind: "explore", role },
          });
        } else action.outcome = r.outcome === "ok" ? "ok" : "error";
      } else {
        step = { kind: "click", locator: action.locator };
        repro.push(step);
        net.start();
        await clickAndSettle(page, resolve(page, action.locator), action.href);
        calls = net.stop();
        action.outcome = "ok";
      }
    } catch (e) {
      net.stop();
      action.outcome = "error";
      const msg = (e as Error).message.split("\n")[0]!;
      const isTimeout = /timeout/i.test(msg);
      findings.push({
        id: `${isTimeout ? "limit" : "test_failure"}:explore:${role}:${node.route}:${action.id}`,
        type: isTimeout ? "limit" : "test_failure",
        source: "explore",
        role,
        title: `${isTimeout ? "Timed out" : "Failed"}: "${action.name}" on ${node.route} as ${role}`,
        detail: msg,
        severity: isTimeout ? "medium" : "high",
        repro,
        verify: { kind: "explore", role },
      });
      return;
    }
    action.apiCalls = dedupeCalls(calls);
    if (action.apiCalls.some((c) => c.method === "DELETE")) action.destructive = true;

    const errors = action.apiCalls.filter((c) => c.status >= 500);
    if (errors.length || consoleErrors.length) {
      action.outcome = "error";
      findings.push({
        id: `test_failure:explore:${role}:${node.route}:${action.id}`,
        type: "test_failure",
        source: "explore",
        role,
        title: `"${action.name}" on ${node.route} fails for ${role}${errors.length ? `: ${errors.map((c) => `${c.method} ${c.path} → ${c.status}`).join(", ")}` : ""}`,
        detail: [action.values ? `values ${JSON.stringify(action.values)}` : "", ...consoleErrors.slice(0, 3)].filter(Boolean).join(" · "),
        severity: "high",
        repro,
        verify: { kind: "explore", role },
      });
    }
    // a UI action that calls an API the role must not use
    for (const c of action.apiCalls) {
      const ep = o.inventory.endpoints.find((e) => e.method === c.method && e.path === c.path);
      const exp = ep ? expectedAccess(ep, role, o.approved).expected : "unknown";
      if (exp === "deny" || c.status === 401 || c.status === 403) {
        findings.push({
          id: `unexpected:ui:${role}:${action.id}`,
          type: "unexpected",
          source: "explore",
          role,
          title: `${role} sees "${action.name}" on ${node.route}, but its API ${c.method} ${c.path} is denied to ${role} (→ ${c.status})`,
          detail: "The UI offers an action the role is not allowed to perform. Hide it or grant the permission.",
          severity: "medium",
          repro,
          verify: { kind: "explore", role },
        });
        break;
      }
    }

    const after = await observe();
    const urlChanged = rel(after.snap.url) !== node.url;
    const path: Step[] = urlChanged ? [{ kind: "goto", url: rel(after.snap.url) }] : [...node.path, step];
    action.target = addState(after, path, (depth.get(node.id) ?? 0) + 1, action.destructive);
    if (action.outcome === "ok" && action.kind === "form" && action.values) {
      const shown = Object.values(action.values).find((v) => v.length >= 6 && after.snap.text.includes(v));
      if (shown) action.effect = shown;
    }
    if (action.kind === "link" && action.href) linkTargets.set(action.href, action.target);
    if (action.destructive) resetDb(cfg, o.root);
  };

  while (queue.length) {
    const id = queue.shift()!;
    const node = states.get(id)!;
    // forms become one action per variant (typical + boundary values)
    const expanded: Action[] = [];
    for (const a of node.actions) expanded.push(...(a.kind === "form" && !a.skipped ? await expandForm(node, a) : [a]));
    node.actions = expanded;
    let order = [...node.actions];
    const planned = o.plan ? await o.plan(node).catch(() => undefined) : undefined;
    if (planned) {
      const rank = new Map(planned.map((pid, i) => [pid, i]));
      order.sort((a, b) => (rank.get(a.id) ?? 1e9) - (rank.get(b.id) ?? 1e9));
    }
    // destructive actions go last in their state
    order = [...order.filter((a) => !a.destructive), ...order.filter((a) => a.destructive)];
    for (const a of order) if (!a.skipped) await execute(node, a);
    node.actions.sort((a, b) => (a.id < b.id ? -1 : 1));
  }

  if (stateLimitHit) findings.push(limit(role, "maxStates", `Stopped at ${maxStates} states (explore.maxStates)`));
  if (depthLimitHit) findings.push(limit(role, "maxDepth", `States deeper than ${maxDepth} were not explored (explore.maxDepth)`));
  await ctx.close();

  const list = [...states.values()].sort((a, b) => (a.route + a.id < b.route + b.id ? -1 : 1));
  const reached = [...new Set(list.map((s) => s.route))].sort();
  log(`explore ${role}: ${list.length} states, ${list.reduce((n, s) => n + s.actions.length, 0)} actions, ${findings.length} findings`);
  const requests = [...net.requests.values()].map((r) => ({ ...r, role }));
  return { graph: { role, start: list.find((s) => s.url === "/")?.id ?? list[0]?.id ?? "", states: list }, findings, reached, requests };
}

async function formCss(page: Page, action: Action): Promise<string> {
  // a form locator by role/testid → its CSS path, so fields can be scoped
  return resolve(page, action.locator).evaluate((el) => {
    const parts: string[] = [];
    let cur: Element | null = el;
    while (cur && cur !== document.body) {
      const parent: Element | null = cur.parentElement;
      const same = parent ? Array.from(parent.children).filter((c) => c.tagName === cur!.tagName) : [];
      parts.unshift(same.length > 1 ? `${cur.tagName.toLowerCase()}:nth-of-type(${same.indexOf(cur) + 1})` : cur.tagName.toLowerCase());
      cur = parent;
    }
    return parts.join(" > ");
  });
}

function failure(role: string, route: string, what: string, title: string, detail: string, repro: Step[]): NewFinding {
  return { id: `test_failure:explore:${role}:${route}:${what}`, type: "test_failure", source: "explore", role, title, detail, severity: "high", repro, verify: { kind: "explore", role } };
}

function limit(role: string, which: string, title: string): NewFinding {
  return { id: `limit:${role}:${which}`, type: "limit", source: "explore", role, title, detail: "Raise the limit in rolegraph/config.ts or accept the gap explicitly.", severity: "medium", verify: { kind: "explore", role } };
}
