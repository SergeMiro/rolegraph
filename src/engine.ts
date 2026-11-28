import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { applyFindings, openFindings } from "./core/findings.ts";
import { computeGate, type ApprovalStatus, type GateResult } from "./core/gate.ts";
import { sha256 } from "./core/hash.ts";
import { log } from "./core/log.ts";
import { Store, stableJson } from "./core/store.ts";
import type { Finding, Inventory, State, TestGraphConfig } from "./core/types.ts";
import { scanProject } from "./scan/index.ts";
import { checkApproval } from "./spec/approval.ts";
import { loadExpectations } from "./spec/expectations.ts";
import { verifyEvidence } from "./spec/evidence.ts";
import { matchSpec } from "./spec/match.ts";
import { draftFromInventory } from "./spec/draft.ts";
import { approve as writeApproval, computeLock } from "./spec/approval.ts";
import { ask, humanAtTerminal } from "./spec/human.ts";
import { writeText } from "./core/store.ts";
import { userInfo } from "node:os";
import { stringify } from "yaml";
import { Llm } from "./llm/llm.ts";
import { providerFromConfig, type LlmProvider } from "./llm/provider.ts";
import { reportSummary, specToExpectations, triage } from "./llm/points.ts";
import { PlanCache, llmResolver, planState } from "./explore/plans.ts";
import { buildReport } from "./report.ts";
import { launchBrowser } from "./auth/browser.ts";
import { loginRoles } from "./auth/login.ts";
import { runMatrix } from "./matrix/run.ts";
import { crawlRole } from "./explore/crawl.ts";
import { generateTests } from "./tests/generate.ts";
import { findingsOf, runTests, type TestOutcome } from "./tests/run.ts";
import { resetDb } from "./core/reset.ts";
import { ANONYMOUS } from "./core/types.ts";
import type { Expectation, MatrixCell } from "./core/types.ts";

const SEVERITY = { high: 0, medium: 1, low: 2 } as const;

export class Engine {
  readonly store: Store;
  private cfg?: TestGraphConfig;
  private llmInstance?: Llm | null;
  private providerOverride?: LlmProvider | null;
  constructor(root: string) {
    this.store = new Store(root);
  }

  /** Inject a provider (tests) or null to force no-LLM mode. */
  setLlmProvider(p: LlmProvider | null) {
    this.providerOverride = p;
    this.llmInstance = undefined;
  }

  /** The LLM wrapper, or undefined when no provider/key is configured. Optional by design. */
  async llm(): Promise<Llm | undefined> {
    if (this.llmInstance === undefined) {
      const cfg = await this.config();
      const p = this.providerOverride !== undefined ? this.providerOverride : providerFromConfig(cfg);
      this.llmInstance = p ? new Llm(p, cfg.llm?.maxCalls ?? 200) : null;
    }
    return this.llmInstance ?? undefined;
  }

  /** Add this run's LLM usage to state.json (shown by status). */
  private flushUsage(before: Record<string, { calls: number; inputTokens: number; outputTokens: number }>) {
    const llm = this.llmInstance;
    if (!llm) return 0;
    let calls = 0;
    this.update((s) => {
      for (const [point, u] of Object.entries(llm.usage)) {
        const b = before[point] ?? { calls: 0, inputTokens: 0, outputTokens: 0 };
        const d = { calls: u.calls - b.calls, inputTokens: u.inputTokens - b.inputTokens, outputTokens: u.outputTokens - b.outputTokens };
        calls += d.calls;
        const t = (s.llm[point] ??= { calls: 0, inputTokens: 0, outputTokens: 0 });
        t.calls += d.calls;
        t.inputTokens += d.inputTokens;
        t.outputTokens += d.outputTokens;
      }
    });
    return calls;
  }

  private usageSnapshot() {
    return structuredClone(this.llmInstance?.usage ?? {});
  }

  async config(): Promise<TestGraphConfig> {
    this.cfg ??= await this.store.loadConfig();
    return this.cfg;
  }

  get specFile() {
    return join(this.store.root, this.cfg?.spec ?? "SPEC.md");
  }
  get expectationsFile() {
    return this.store.path("expectations.yaml");
  }
  get lockFile() {
    return this.store.path("approval.lock.json");
  }

  approvalStatus(): ApprovalStatus {
    return checkApproval(this.specFile, this.expectationsFile, this.lockFile);
  }

  /** Mutate state.json under one read-modify-write. */
  update<T>(fn: (state: State) => T): T {
    const state = this.store.readState();
    const out = fn(state);
    this.store.writeState(state);
    return out;
  }

  async scan(): Promise<{ inventory: Inventory; routes: number; endpoints: number; serverActions: number; unknownGuards: number }> {
    const cfg = await this.config();
    const inventory = scanProject(this.store.root, cfg);
    this.store.writeInventory(inventory);
    const unknownGuards = [...inventory.routes, ...inventory.endpoints].filter((x) => x.guard === "unknown").length;
    this.update((s) => {
      s.phases.scan = sha256(stableJson(inventory)).slice(0, 16);
    });
    log(`scan: ${inventory.routes.length} routes, ${inventory.endpoints.length} endpoints, ${unknownGuards} unknown guards`);
    return { inventory, routes: inventory.routes.length, endpoints: inventory.endpoints.length, serverActions: inventory.serverActions.length, unknownGuards };
  }

  /** Expectations count only once a human approved them. */
  async approvedExpectations(): Promise<Expectation[]> {
    if (this.approvalStatus() !== "ok") return [];
    return loadExpectations(this.expectationsFile, await this.config());
  }

  async login(): Promise<string[]> {
    const cfg = await this.config();
    const browser = await launchBrowser(cfg);
    try {
      return await loginRoles(browser, cfg, this.store);
    } finally {
      await browser.close();
    }
  }

  /** Role × endpoint matrix plus horizontal (owner) checks. `only` re-checks one role/method/path. */
  async matrix(only?: { role: string; method: string; path: string }) {
    const cfg = await this.config();
    const inventory = await this.inventory();
    await this.login();
    const { request } = await import("playwright");
    const res = await runMatrix({ cfg, store: this.store, inventory, request, approved: await this.approvedExpectations(), only });
    this.update((s) => {
      const same = (c: Pick<MatrixCell, "role" | "method" | "path">) => !only || (c.role === only.role && c.method === only.method && c.path === only.path);
      s.matrix = [...s.matrix.filter((c) => !same(c)), ...res.cells].sort((a, b) => (`${a.kind}:${a.role}:${a.method}:${a.path}` < `${b.kind}:${b.role}:${b.method}:${b.path}` ? -1 : 1));
      applyFindings(s, "matrix", res.findings, (f) => !only || (f.verify?.kind === "matrix" && same(f.verify)));
      const roles = cfg.roles.length + 1;
      s.coverage.endpoints = { checked: s.matrix.filter((c) => c.kind === "vertical" && c.actual > 0).length, total: inventory.endpoints.length * roles };
      if (!only) s.phases.matrix = sha256(stableJson(res.cells.map((c) => [c.kind, c.role, c.method, c.path, c.expected]))).slice(0, 16);
    });
    const leaks = res.findings.filter((f) => f.type === "api_leak").map((f) => f.id);
    return { cells: res.cells.length, findings: res.findings.length, leaks };
  }

  roleNames(cfg: TestGraphConfig): string[] {
    return [ANONYMOUS, ...cfg.roles.map((r) => r.name)];
  }

  /** Crawl the UI per role (BFS), write graph/<role>.json, compare with the inventory. */
  async explore(only?: string[]) {
    const cfg = await this.config();
    const inventory = await this.inventory();
    const all = this.roleNames(cfg);
    const roles = only?.length ? all.filter((r) => only.includes(r)) : all;
    if (only?.some((r) => !all.includes(r))) throw new Error(`unknown role in ${only.join(",")}`);
    const approved = await this.approvedExpectations();
    await this.llm(); // create the wrapper before taking the usage snapshot
    const before = this.usageSnapshot();
    const plans = new PlanCache(this.store.path("plans.json"));
    this.planCache = plans;
    const browser = await launchBrowser(cfg);
    const results: Record<string, { states: number; actions: number; findings: number }> = {};
    try {
      await loginRoles(browser, cfg, this.store, cfg.roles.filter((r) => roles.includes(r.name)));
      for (const role of roles) {
        resetDb(cfg, this.store.root);
        try {
          const res = await crawlRole({
            cfg,
            root: this.store.root,
            role,
            storageState: role === ANONYMOUS ? undefined : this.store.authFile(role),
            browser,
            inventory,
            approved,
            ...(await this.exploreHooks(role)),
          });
          this.store.writeGraph(res.graph);
          this.record("explore", res.findings, (f) => f.role === role);
          results[role] = { states: res.graph.states.length, actions: res.graph.states.reduce((n, s) => n + s.actions.length, 0), findings: res.findings.length };
        } catch (e) {
          // never stop silently: a crashed crawl is a finding, the other roles still run
          const msg = (e as Error).message.split("\n")[0]!;
          this.record("explore", [{ id: `limit:crash:${role}`, type: "limit", source: "explore", role, title: `Exploring as ${role} crashed`, detail: msg, severity: "high", verify: { kind: "explore", role } }], (f) => f.role === role);
          results[role] = { states: 0, actions: 0, findings: 1 };
        }
      }
    } finally {
      await browser.close();
      resetDb(cfg, this.store.root);
      plans.save();
    }
    const llmCalls = this.flushUsage(before);
    const cov = this.coverageFromGraphs(inventory, all);
    if (roles.length === all.length) {
      const unreachable = inventory.routes.filter((r) => !cov.reached.has(r.path));
      this.record(
        "explore",
        unreachable.map((r) => ({
          id: `unreachable:${r.path}`,
          type: "unreachable" as const,
          source: "explore" as const,
          title: `Route ${r.path} (${r.file}) was not reached under any role`,
          detail: `Guard: ${JSON.stringify(r.guard)}. Either the route is dead code, its guard is wrong, or a fixture param is missing.`,
          severity: "medium" as const,
          verify: { kind: "explore" as const, role: ANONYMOUS },
        })),
        (f) => f.type === "unreachable",
      );
    }
    this.update((s) => {
      s.coverage.routes = { visited: inventory.routes.filter((r) => cov.reached.has(r.path)).length, total: inventory.routes.length };
      s.coverage.actions = { covered: cov.covered, total: cov.total };
      s.phases.explore = sha256(stableJson(all.map((r) => this.store.readGraph(r)?.states.map((x) => x.id)))).slice(0, 16);
    });
    return { roles: results, coverage: this.store.readState().coverage, llmCalls };
  }

  private planCache?: PlanCache;

  get projectDir() {
    return join(this.store.root, this.cfg?.appDir ?? ".");
  }

  /** Generate Playwright specs from the graphs and the expected matrix. Deterministic. */
  async generate() {
    const cfg = await this.config();
    const inventory = await this.inventory();
    const graphs = this.roleNames(cfg).map((r) => this.store.readGraph(r)).filter((g) => g !== undefined);
    if (!graphs.length) throw new Error("no graphs; run `testgraph explore` first");
    const files = generateTests(this.store, cfg, inventory, graphs, await this.approvedExpectations());
    return { files };
  }

  /** Run the generated suite; failed/flaky tests become findings, passing tests close their findings. */
  async test(ids?: string[]) {
    await this.config();
    const results = await runTests(this.projectDir, { ids });
    this.applyTestResults(results, !ids);
    const by = (st: TestOutcome["status"]) => results.filter((r) => r.status === st).length;
    return { total: results.length, passed: by("passed"), failed: by("failed"), flaky: by("flaky"), coverage: this.store.readState().coverage };
  }

  private applyTestResults(results: TestOutcome[], full: boolean) {
    const ran = new Set(results.map((r) => r.id));
    const passed = new Set(results.filter((r) => r.status === "passed").map((r) => r.id));
    const failedIds = new Set(results.filter((r) => r.status !== "passed" && r.status !== "skipped").map((r) => r.id));
    this.update((s) => {
      applyFindings(s, "tests", findingsOf(results), (f) => full || ran.has(f.id));
      // a passing re-check closes the finding with the same id, whatever check found it first
      const now = new Date().toISOString();
      for (const f of s.findings) {
        if (f.status === "open" && passed.has(f.id) && !failedIds.has(f.id)) {
          f.status = "fixed";
          f.lastSeen = now;
        }
      }
      if (full) {
        const edges = results.filter((r) => r.id.startsWith("test_failure:explore:"));
        const total = s.coverage.actions?.total ?? edges.length;
        s.coverage.actions = { covered: new Set(edges.map((r) => r.id)).size, total };
        s.phases.tests = String(results.length);
      }
    });
  }

  /** Ids of findings that have generated tests. */
  testIds(): Set<string> {
    const dir = this.store.path("tests");
    const ids = new Set<string>();
    if (!existsSync(dir)) return ids;
    for (const f of readdirSync(dir)) {
      if (!f.endsWith(".spec.ts")) continue;
      for (const m of readFileSync(join(dir, f), "utf8").matchAll(/^test\("\[([^\]]+)\]/gm)) ids.add(m[1]!.replace(/\\"/g, '"'));
    }
    return ids;
  }

  /** Validated expectations split into those with a verbatim spec quote and the rejected ones. */
  async expectations() {
    const cfg = await this.config();
    const list = loadExpectations(this.expectationsFile, cfg);
    const spec = existsSync(this.specFile) ? readFileSync(this.specFile, "utf8") : "";
    return { list, ...verifyEvidence(spec, list) };
  }

  /** Compare approved expectations with the code (inventory) and the runtime (graphs). */
  async spec() {
    const cfg = await this.config();
    const approval = this.approvalStatus();
    const { accepted, rejected } = await this.expectations();
    if (approval !== "ok") {
      return { approval, matched: false, rejected: rejected.map((r) => ({ feature: r.expectation.feature, reason: r.reason })), findings: 0 };
    }
    const inventory = await this.inventory();
    const graphs = this.roleNames(cfg).map((r) => this.store.readGraph(r)).filter((g) => g !== undefined);
    const found = matchSpec(accepted, inventory, graphs, this.projectDir);
    this.update((s) => {
      applyFindings(s, "spec", found);
      s.phases.spec = computeLock(this.specFile, this.expectationsFile).expectationsHash.slice(0, 16);
    });
    return { approval, matched: true, rejected: [], findings: found.length, byType: count(found.map((f) => f.type)) };
  }

  /** Template expectations from the inventory (no LLM); never overwrites expectations.yaml. */
  async expectationsDraft() {
    const cfg = await this.config();
    const inventory = await this.inventory();
    const file = this.store.path("expectations.draft.yaml");
    const roles = cfg.roles.map((r) => r.name);
    const llm = await this.llm();
    if (llm && existsSync(this.specFile)) {
      const before = this.usageSnapshot();
      const spec = readFileSync(this.specFile, "utf8");
      const drafted = await specToExpectations(llm, spec, roles, inventory);
      this.flushUsage(before);
      if (drafted) {
        // only roles from config, only verbatim quotes; the rest is reported, not written
        const known = new Set([ANONYMOUS, ...roles]);
        const roleOk = drafted.filter((e) => e.allowedRoles.every((r) => known.has(r)));
        const { accepted, rejected } = verifyEvidence(spec, roleOk);
        const badRoles = drafted.filter((e) => !roleOk.includes(e));
        writeText(file, "# Draft from the spec (LLM). Every entry quotes the spec verbatim. Review, rename to expectations.yaml, then a human runs `testgraph approve`.\n" + stringify(accepted));
        return {
          file,
          source: "llm",
          entries: accepted.length,
          rejected: [...rejected.map((r) => ({ feature: r.expectation.feature, reason: r.reason })), ...badRoles.map((e) => ({ feature: e.feature, reason: "unknown role" }))],
        };
      }
    }
    writeText(file, draftFromInventory(inventory, roles));
    return { file, source: "inventory", entries: inventory.routes.length + inventory.endpoints.length, rejected: [] };
  }

  /** Write testgraph/report.md. With an LLM: triage labels (ordering only) and an advisory summary. */
  async report() {
    await this.config();
    const llm = await this.llm();
    const before = this.usageSnapshot();
    let summary: string | undefined;
    if (llm) {
      const open = this.store.readState().findings.filter((f) => f.status === "open" && !f.triage);
      const labels = await triage(llm, open);
      this.update((s) => {
        for (const f of s.findings) if (labels[f.id]) f.triage = labels[f.id];
      });
      const st = this.store.readState();
      summary = await reportSummary(llm, { open: st.findings.filter((f) => f.status === "open").map((f) => ({ id: f.id, title: f.title, triage: f.triage })), coverage: st.coverage });
    }
    this.flushUsage(before);
    const md = buildReport(this.store.readState(), this.gate(), this.approvalStatus(), summary);
    const file = this.store.path("report.md");
    writeText(file, md);
    return { file, llm: !!llm, gate: this.gate() };
  }

  /**
   * Human-only approval. Exit 3 for anything that is not a person at an interactive terminal.
   * Prints the expectations with their quotes to stderr and needs the word "approve" typed back.
   */
  async approve(): Promise<{ code: 0 | 2 | 3; data: unknown }> {
    await this.config();
    const human = humanAtTerminal();
    if (!human.ok) return { code: 3, data: { error: `approve needs a human: ${human.why}`, approval: this.approvalStatus() } };
    if (!existsSync(this.expectationsFile)) return { code: 2, data: { error: "no testgraph/expectations.yaml" } };
    const { list, rejected } = await this.expectations();
    if (rejected.length) return { code: 2, data: { error: "some expectations do not quote the spec verbatim", rejected: rejected.map((r) => ({ feature: r.expectation.feature, reason: r.reason })) } };
    const w = (s: string) => process.stderr.write(s + "\n");
    w(`\nExpectations (${list.length}) from ${this.expectationsFile}:\n`);
    for (const e of list) {
      const m = e.match.route ?? e.match.endpoint ?? `action "${e.match.action}"`;
      w(`• ${e.feature}  [${e.allowedRoles.join(", ") || "nobody"}]  ${m}\n    "${e.evidence}"`);
    }
    const answer = await ask(`\nType "approve" to approve these ${list.length} expectations against ${this.specFile}: `);
    if (answer !== "approve") return { code: 2, data: { error: "not approved", approval: this.approvalStatus() } };
    const lock = writeApproval(this.specFile, this.expectationsFile, this.lockFile, userInfo().username);
    return { code: 0, data: { approval: "ok", lock } };
  }

  /** LLM hooks for the crawler; filled in by the LLM layer when configured. */
  protected async exploreHooks(_role: string): Promise<Pick<Parameters<typeof crawlRole>[0], "resolver" | "plan">> {
    // answers already in plans.json are reused even without an LLM, so re-runs need no LLM
    const llm = await this.llm();
    const cache = this.planCache ?? new PlanCache(this.store.path("plans.json"));
    return { resolver: llmResolver(llm, cache), plan: (state) => planState(llm, cache, state) };
  }

  coverageFromGraphs(inventory: Inventory, roles: string[]) {
    const reached = new Set<string>();
    let covered = 0;
    let total = 0;
    for (const r of roles) {
      const g = this.store.readGraph(r);
      if (!g) continue;
      for (const s of g.states) {
        reached.add(s.route);
        for (const a of s.actions) {
          if (a.skipped) continue;
          total++;
          if (a.outcome !== "not_run") covered++;
        }
      }
    }
    void inventory;
    return { reached, covered, total };
  }

  /** Re-run only the check that produced a finding. A finding is closed this way or by a full re-run. */
  async verify(id: string) {
    const f = this.store.readState().findings.find((x) => x.id === id);
    if (!f) throw new Error(`no finding ${id}`);
    const v = f.verify;
    if (this.testIds().has(id)) {
      // the generated tests that carry this id are the re-check
      const results = await runTests(this.projectDir, { ids: [id] });
      this.applyTestResults(results, false);
    } else if (!v) throw new Error(`finding ${id} has no targeted re-check; re-run \`testgraph ${f.source}\``);
    else if (v.kind === "matrix") await this.matrix({ role: v.role, method: v.method, path: v.path });
    else if (v.kind === "spec") await this.spec();
    else if (v.kind === "explore") await this.explore(f.type === "unreachable" ? undefined : [v.role]);
    else throw new Error(`verify for ${v.kind} findings is not available yet`);
    const after = this.store.readState().findings.find((x) => x.id === id)!;
    return { id, status: after.status };
  }

  async inventory(): Promise<Inventory> {
    if (!this.store.hasInventory()) await this.scan();
    return this.store.readInventory();
  }

  status() {
    const state = this.store.readState();
    const open = openFindings(state);
    const byType: Record<string, number> = {};
    for (const f of open) byType[f.type] = (byType[f.type] ?? 0) + 1;
    return {
      approval: this.approvalStatus(),
      phases: state.phases,
      open: open.length,
      fixed: state.findings.length - open.length,
      byType,
      coverage: state.coverage,
      llm: state.llm,
    };
  }

  /** Open findings in the order an agent should work on them. Triage labels only change the order. */
  next(limit = 10) {
    const open = openFindings(this.store.readState());
    open.sort(
      (a, b) =>
        SEVERITY[a.severity] - SEVERITY[b.severity] ||
        Number(b.triage === "real_bug") - Number(a.triage === "real_bug") ||
        (a.id < b.id ? -1 : 1),
    );
    const approval = this.approvalStatus();
    return {
      approval,
      humanRequired: approval !== "ok" ? "The spec expectations are not approved. Ask a human to run `testgraph approve`." : undefined,
      findings: open.slice(0, limit).map((f) => ({ ...pick(f), then: `fix the code, then run: testgraph verify --id ${f.id}` })),
      remaining: Math.max(0, open.length - limit),
    };
  }

  gate(): GateResult {
    const state = this.store.readState();
    return computeGate(state, this.approvalStatus());
  }

  record(source: Finding["source"], found: Parameters<typeof applyFindings>[2], scope?: (f: Finding) => boolean) {
    this.update((s) => applyFindings(s, source, found, scope));
  }

  exists(rel: string) {
    return existsSync(join(this.store.root, rel));
  }
}

const count = (xs: string[]) => xs.reduce<Record<string, number>>((m, x) => ((m[x] = (m[x] ?? 0) + 1), m), {});

const pick = (f: Finding) => ({ id: f.id, type: f.type, severity: f.severity, title: f.title, detail: f.detail, role: f.role, flaky: f.flaky, triage: f.triage });
