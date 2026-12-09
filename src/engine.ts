import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { applyFindings, openFindings } from "./core/findings.ts";
import { computeGate, type ApprovalStatus, type GateResult } from "./core/gate.ts";
import { sha256 } from "./core/hash.ts";
import { log } from "./core/log.ts";
import { Store, stableJson } from "./core/store.ts";
import type { Finding, Inventory, State, RoleGraphConfig } from "./core/types.ts";
import { scanProject } from "./scan/index.ts";
import { DEFAULT_GUARDS } from "./scan/guards.ts";
import { accessFromGuard } from "./matrix/expected.ts";
import { checkApproval } from "./spec/approval.ts";
import { loadExpectations } from "./spec/expectations.ts";
import { verifyEvidence } from "./spec/evidence.ts";
import { matchSpec } from "./spec/match.ts";
import { draftFromInventory } from "./spec/draft.ts";
import { approve as writeApproval, computeLock } from "./spec/approval.ts";
import { ask, humanAtTerminal } from "./spec/human.ts";
import { activeWaivers, loadWaivers, type Waiver } from "./spec/waivers.ts";
import { writeText } from "./core/store.ts";
import { userInfo } from "node:os";
import { stringify } from "yaml";
import { Llm } from "./llm/llm.ts";
import { providerFromConfig, type LlmProvider } from "./llm/provider.ts";
import { reportSummary, specToExpectations, specToFlows, triage } from "./llm/points.ts";
import { PlanCache, llmResolver, planState } from "./explore/plans.ts";
import { buildReport } from "./report.ts";
import { buildHtmlReport } from "./report-html.ts";
import { toJunit, toSarif } from "./export.ts";
import { VERSION } from "./core/version.ts";
import { generateMutants } from "./mutate/mutants.ts";
import { runMutation } from "./mutate/run.ts";
import { diffArtifacts, diffMarkdown, readGraphAt, readInventoryAt } from "./diff.ts";
import { affected, changedFiles } from "./incremental.ts";
import { FlowSchema, flowError, loadFlows, type Flow } from "./flows/schema.ts";
import { flowsSpec } from "./flows/generate.ts";
import { deriveFlows } from "./flows/derive.ts";
import { launchBrowser } from "./auth/browser.ts";
import { loginRoles } from "./auth/login.ts";
import { runMatrix } from "./matrix/run.ts";
import { readActionManifest } from "./matrix/actions.ts";
import { crawlRole } from "./explore/crawl.ts";
import { generateTests } from "./tests/generate.ts";
import { findingsOf, runTests, type TestOutcome } from "./tests/run.ts";
import { resetDb } from "./core/reset.ts";
import { ANONYMOUS } from "./core/types.ts";
import type { Expectation, MatrixCell } from "./core/types.ts";

const SEVERITY = { high: 0, medium: 1, low: 2 } as const;

export class Engine {
  readonly store: Store;
  private cfg?: RoleGraphConfig;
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

  async config(): Promise<RoleGraphConfig> {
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

  get flowsFile() {
    return this.store.path("flows.yaml");
  }

  get waiversFile() {
    return this.store.path("waivers.yaml");
  }

  approvalStatus(): ApprovalStatus {
    return checkApproval(this.specFile, this.expectationsFile, this.lockFile, this.flowsFile, this.waiversFile);
  }

  /** Waivers apply only while the approval (which covers waivers.yaml) holds, and only until their date. */
  waivers(): { active: Set<string>; expired: Waiver[] } {
    if (this.approvalStatus() !== "ok") return { active: new Set(), expired: [] };
    return activeWaivers(loadWaivers(this.waiversFile));
  }

  /** Approved lifecycle flows (flows.yaml shares the approval lock with the expectations). */
  async approvedFlows(): Promise<Flow[]> {
    if (this.approvalStatus() !== "ok") return [];
    return loadFlows(this.flowsFile, await this.config());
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
    const res = await runMatrix({ cfg, store: this.store, inventory, request, approved: await this.approvedExpectations(), only, ...this.replay() });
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

  /** What the matrix replays: requests recorded by explore and the build's server action ids. */
  replay() {
    return { requests: this.store.readRequests(), actionManifest: readActionManifest(this.projectDir) };
  }

  roleNames(cfg: RoleGraphConfig): string[] {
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
          this.store.writeRequests([...this.store.readRequests().filter((r) => r.role !== role), ...res.requests]);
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
    if (!graphs.length) throw new Error("no graphs; run `rolegraph explore` first");
    const fl = flowsSpec(await this.approvedFlows(), graphs, this.roleNames(cfg));
    const files = generateTests(this.store, cfg, inventory, graphs, await this.approvedExpectations(), fl.spec);
    this.record("flows", fl.findings, (f) => f.id.startsWith("flow:missing_action:"));
    return { files };
  }

  /** Run the lifecycle tests; every transition of flows.yaml must be executed by a passing path test. */
  async flows() {
    await this.config();
    const flows = await this.approvedFlows();
    if (!flows.length) {
      this.update((s) => void (s.phases.flows = "0"));
      return { flows: 0, approval: this.approvalStatus(), transitions: { covered: 0, total: 0 } };
    }
    await this.generate();
    const results = await runTests(this.projectDir, { ids: this.flowTestIds() });
    this.applyTestResults(results, false);
    // positive path tests are "flow:<entity>:<a>b>c" (3 parts); negatives have a 4th part (the role)
    const covered = new Set<string>();
    for (const r of results) {
      const parts = r.id.split(":");
      if (r.status !== "passed" || parts.length !== 3) continue;
      for (const n of parts[2]!.split(">")) covered.add(`${parts[1]}:${n}`);
    }
    const all = flows.flatMap((f) => f.transitions.map((t) => `${f.entity}:${t.name}`));
    this.record(
      "flows",
      all.filter((k) => !covered.has(k)).map((k) => ({ id: `flow:uncovered:${k}`, type: "flow" as const, source: "flows" as const, title: `Lifecycle transition ${k} was not executed by a passing test`, detail: "See the failing flow test, or a missing action finding.", severity: "high" as const })),
      (f) => f.id.startsWith("flow:uncovered:"),
    );
    this.update((s) => {
      s.coverage.transitions = { covered: covered.size, total: all.length };
      s.phases.flows = String(all.length);
    });
    const by = (st: TestOutcome["status"]) => results.filter((r) => r.status === st).length;
    return { flows: flows.length, tests: results.length, passed: by("passed"), failed: by("failed"), transitions: { covered: covered.size, total: all.length } };
  }

  flowTestIds(): string[] {
    return [...this.testIds()].filter((id) => id.startsWith("flow:"));
  }

  /** Draft flows.yaml from the graphs (no LLM): candidate transitions for the human to complete. */
  async flowsDraft() {
    const cfg = await this.config();
    const graphs = this.roleNames(cfg).map((r) => this.store.readGraph(r)).filter((g) => g !== undefined);
    const file = this.store.path("flows.draft.yaml");
    const derived = deriveFlows(graphs);
    const llm = await this.llm();
    if (llm && existsSync(this.specFile)) {
      const before = this.usageSnapshot();
      const proposed = await specToFlows(llm, readFileSync(this.specFile, "utf8"), this.roleNames(cfg), derived);
      this.flushUsage(before);
      if (proposed) {
        const accepted: Flow[] = [];
        const rejected: { entity: string; reason: string }[] = [];
        for (const p of proposed) {
          const parsed = FlowSchema.safeParse(p);
          const err = parsed.success ? flowError(parsed.data, cfg) : parsed.error.issues[0]?.message;
          if (parsed.success && !err) accepted.push(parsed.data);
          else rejected.push({ entity: String((p as { entity?: unknown })?.entity ?? "?"), reason: err ?? "invalid" });
        }
        writeText(file, "# Draft flows from the spec (LLM) and the graphs. Review, rename to flows.yaml, then a human runs `rolegraph approve`.\n" + stringify(accepted));
        return { file, source: "llm", flows: accepted.length, rejected };
      }
    }
    writeText(file, derived);
    return { file, source: "graphs", flows: undefined, rejected: [] };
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
      s.phases.spec = computeLock(this.specFile, this.expectationsFile, this.flowsFile, this.waiversFile).expectationsHash.slice(0, 16);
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
        writeText(file, "# Draft from the spec (LLM). Every entry quotes the spec verbatim. Review, rename to expectations.yaml, then a human runs `rolegraph approve`.\n" + stringify(accepted));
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

  /** Write rolegraph/report.md. With an LLM: triage labels (ordering only) and an advisory summary. Other formats use no LLM. */
  async report(format: "md" | "html" | "sarif" | "junit" = "md") {
    const cfg = await this.config();
    if (format === "sarif" || format === "junit") {
      const findings = this.store.readState().findings;
      const file = this.store.path("results", format === "sarif" ? "rolegraph.sarif" : "junit.xml");
      const inv = this.store.hasInventory() ? this.store.readInventory() : undefined;
      writeText(file, format === "sarif" ? JSON.stringify(toSarif(findings, inv, VERSION), null, 2) + "\n" : toJunit(findings, this.gate()));
      return { file, llm: false, gate: this.gate() };
    }
    if (format === "html") {
      const graphs = this.roleNames(cfg).map((r) => this.store.readGraph(r)).filter((g) => g !== undefined);
      const html = buildHtmlReport({
        state: this.store.readState(),
        gate: this.gate(),
        approval: this.approvalStatus(),
        inventory: this.store.hasInventory() ? this.store.readInventory() : undefined,
        graphs,
        roles: this.roleNames(cfg),
        generatedAt: new Date().toISOString(),
      });
      const file = this.store.path("report.html");
      writeText(file, html);
      return { file, llm: false, gate: this.gate() };
    }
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
    if (!existsSync(this.expectationsFile)) return { code: 2, data: { error: "no rolegraph/expectations.yaml" } };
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
    if (existsSync(this.flowsFile)) {
      const flows = loadFlows(this.flowsFile, await this.config());
      w(`\nLifecycle flows (${flows.length}) from ${this.flowsFile}:`);
      for (const f of flows) w(`• ${f.entity}: ${f.transitions.map((t) => `${t.role} ${t.name} (${t.from ?? "∅"} → ${t.to})`).join(", ")}`);
    }
    const waivers = loadWaivers(this.waiversFile);
    if (waivers.length) {
      w(`\nWaivers (${waivers.length}) from ${this.waiversFile}: these findings will not block the gate until their date`);
      for (const x of waivers) w(`• ${x.id}  until ${x.until}\n    ${x.reason}`);
    }
    const lock = writeApproval(this.specFile, this.expectationsFile, this.lockFile, userInfo().username, this.flowsFile, this.waiversFile);
    return { code: 0, data: { approval: "ok", lock } };
  }

  /** Create rolegraph/config.ts, AGENTS.md, CODEOWNERS and .gitignore entries. Never overwrites. */
  init() {
    const tpl = templatesDir();
    const created: string[] = [];
    const skipped: string[] = [];
    const put = (src: string, dest: string) => {
      const d = join(this.store.root, dest);
      if (existsSync(d)) return skipped.push(dest);
      mkdirSync(dirname(d), { recursive: true });
      copyFileSync(join(tpl, src), d);
      created.push(dest);
    };
    put("config.ts", "rolegraph/config.ts");
    const agents = join(this.store.root, "AGENTS.md");
    if (!existsSync(agents)) put("AGENTS.md", "AGENTS.md");
    else if (!readFileSync(agents, "utf8").includes("RoleGraph")) put("AGENTS.md", "rolegraph/AGENTS.rolegraph.md"); // merge by hand
    else skipped.push("AGENTS.md");
    put("CODEOWNERS", ".github/CODEOWNERS");
    put("hooks/rolegraph-stop.mjs", "rolegraph/hooks/rolegraph-stop.mjs");
    const gi = join(this.store.root, ".gitignore");
    const lines = ["rolegraph/state.json", "rolegraph/.auth", "rolegraph/.jobs", "rolegraph/results", "test-results"];
    const have = existsSync(gi) ? readFileSync(gi, "utf8") : "";
    const add = lines.filter((l) => !have.split("\n").includes(l));
    if (add.length) appendFileSync(gi, (have && !have.endsWith("\n") ? "\n" : "") + "# rolegraph\n" + add.join("\n") + "\n");
    return { created, skipped, gitignore: add, next: "Edit rolegraph/config.ts, then run `rolegraph doctor`." };
  }

  /** Environment check: config, app reachable, browser, sign-in per role, DB reset, Playwright test runner. */
  async doctor() {
    const checks: { name: string; ok: boolean; detail?: string }[] = [];
    const check = async (name: string, fn: () => Promise<string | void>) => {
      try {
        checks.push({ name, ok: true, detail: (await fn()) ?? undefined });
      } catch (e) {
        checks.push({ name, ok: false, detail: (e as Error).message.split("\n")[0] });
      }
    };
    let cfg: RoleGraphConfig | undefined;
    await check("config", async () => {
      cfg = await this.config();
      return `${cfg.roles.length} roles, ${cfg.baseUrl}`;
    });
    if (!cfg) return { ok: false, checks };
    const c = cfg;
    await check("app reachable", async () => {
      const r = await fetch(c.baseUrl, { signal: AbortSignal.timeout(10_000) });
      return `HTTP ${r.status}`;
    });
    await check("db reset", async () => {
      if (!resetDb(c, this.store.root)) throw new Error("no reset hook in config: dangerous requests cannot be isolated");
      const r = await fetch(c.baseUrl, { signal: AbortSignal.timeout(10_000) });
      return `ok, app answers HTTP ${r.status} after reset`;
    });
    await check("browser + sign-in", async () => (await this.login()).join(", "));
    await check("@playwright/test in the app", async () => {
      if (!existsSync(join(this.projectDir, "node_modules", "@playwright", "test"))) throw new Error("install @playwright/test in the app to run generated tests");
    });
    checks.push({ name: "llm", ok: true, detail: (await this.llm()) ? "configured" : "off (optional)" });
    return { ok: checks.every((x) => x.ok), checks };
  }

  /**
   * Rebuild everything from scratch, as CI does: state.json is deleted first, so a hand-edited state
   * cannot change the verdict. The approval lock is recomputed from SPEC.md and expectations.yaml.
   */
  async ci(skip: string[] = []) {
    await this.config();
    rmSync(this.store.stateFile, { force: true });
    const run: string[] = [];
    const step = async (name: string, fn: () => Promise<unknown>) => {
      if (skip.includes(name)) return;
      await fn();
      run.push(name);
    };
    await step("scan", () => this.scan());
    // explore first: the matrix replays the requests (bodies, server action calls) it records
    await step("explore", () => this.explore());
    await step("matrix", () => this.matrix());
    await step("generate", () => this.generate());
    await step("test", () => this.test());
    await step("spec", () => this.spec());
    await step("flows", () => this.flows());
    return { steps: run, gate: this.gate(), approval: this.approvalStatus() };
  }

  /**
   * Mutation check: mutate guards / validation / zod refinements one at a time on a hot-reloading dev
   * server (config mutation.command) and see whether the permission checks notice. Survivors are findings.
   */
  async mutate(kinds: string[] = ["guard", "validation", "zod"], onlyId?: string) {
    const cfg = await this.config();
    if (!cfg.mutation?.command) throw new Error("set mutation.command in rolegraph/config.ts (a dev server with hot reload, {port} is replaced)");
    const inventory = await this.inventory();
    const port = cfg.mutation.port ?? 3999;
    const all = generateMutants(this.projectDir, inventory, cfg.roles.map((r) => r.name), { ...DEFAULT_GUARDS, ...cfg.scan?.guards });
    const mutants = all.filter((m) => (onlyId ? m.id === onlyId : kinds.includes(m.kind)));
    // sessions are per host, so signing in against the main URL is valid for the dev server port too
    await this.login();
    const { request } = await import("playwright");
    const r = await runMutation({ cfg, store: this.store, projectDir: this.projectDir, inventory, approved: await this.approvedExpectations(), request, mutants, command: cfg.mutation.command, port });
    const ran = new Set(mutants.map((m) => `survived_mutation:${m.id}`));
    this.record("mutation", r.survived, (f) => ran.has(f.id));
    if (!onlyId) this.update((s) => void (s.phases.mutation = `${r.killed.length}/${mutants.length}`));
    return { mutants: mutants.length, killed: r.killed.length, survived: r.survived.map((f) => f.id) };
  }

  /** Compare inventory and graphs with a git ref; list new actions that no generated test covers. */
  async diff(base: string) {
    const cfg = await this.config();
    const inv = await this.inventory();
    const roles = this.roleNames(cfg);
    const tested = new Set<string>();
    for (const id of this.testIds()) {
      const m = /^test_failure:explore:([^:]+):([^:]+):(.+)$/.exec(id);
      if (m) tested.add(`${m[1]} ${m[2]} ${m[3]}`);
    }
    const d = diffArtifacts(
      { inv: readInventoryAt(this.store.root, base), graphs: Object.fromEntries(roles.map((r) => [r, readGraphAt(this.store.root, base, r)])) },
      { inv, graphs: Object.fromEntries(roles.map((r) => [r, this.store.readGraph(r)])) },
      tested,
    );
    const markdown = diffMarkdown(d, base);
    writeText(this.store.path("results", "diff.md"), markdown);
    return { base, ...d, markdown };
  }

  /** Re-check only what changed files can affect; files outside any route's module graph trigger a full run. */
  async incremental(base: string) {
    const cfg = await this.config();
    const before = this.store.hasInventory() ? this.store.readInventory() : undefined;
    const inventory = (await this.scan()).inventory;
    const changed = changedFiles(this.store.root, base);
    const hit = affected(this.store.root, this.projectDir, inventory, changed);
    const newRoutes = inventory.routes.filter((r) => !before?.routes.some((b) => b.path === r.path)).map((r) => r.path);
    const full = hit.unmapped.length > 0;
    const routes = [...new Set([...hit.routes, ...newRoutes])];
    // roles that saw an affected route before, or that its guard lets in (new routes are in no graph yet)
    const guardOf = new Map(inventory.routes.map((r) => [r.path, r.guard]));
    const roles = full
      ? this.roleNames(cfg)
      : this.roleNames(cfg).filter((r) =>
          routes.some((p) => (this.store.readGraph(r)?.states.some((s) => s.route === p) ?? true) || accessFromGuard(guardOf.get(p) ?? "unknown", r) === "allow"),
        );
    if (full) await this.matrix();
    else if (hit.endpoints.length || routes.length) {
      const { request } = await import("playwright");
      await this.login();
      const targets = [...hit.endpoints, ...routes.map((p) => ({ method: "GET", path: p }))];
      const res = await runMatrix({ cfg, store: this.store, inventory, request, approved: await this.approvedExpectations(), targets, ...this.replay() });
      const key = (t: { method: string; path: string }) => `${t.method} ${t.path}`;
      const tk = new Set(targets.map(key));
      this.update((s) => applyFindings(s, "matrix", res.findings, (f) => f.verify?.kind === "matrix" && tk.has(key(f.verify))));
    }
    if (roles.length) await this.explore(roles.length === this.roleNames(cfg).length ? undefined : roles);
    const ids = [...this.testIds()].filter((id) => full || routes.some((p) => id.includes(`:${p}:`)) || hit.endpoints.some((e) => id.endsWith(`:${e.method}:${e.path}`)));
    let tests = 0;
    if (ids.length && existsSync(this.store.path("playwright.config.ts"))) {
      await this.generate();
      tests = (await this.test(ids)).total;
    }
    return { changed, full, routes, endpoints: hit.endpoints.map((e) => `${e.method} ${e.path}`), roles, tests, gate: this.gate() };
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
    } else if (!v) throw new Error(`finding ${id} has no targeted re-check; re-run \`rolegraph ${f.source}\``);
    else if (v.kind === "matrix") await this.matrix({ role: v.role, method: v.method, path: v.path });
    else if (v.kind === "mutation") await this.mutate([], v.mutant);
    else if (v.kind === "spec") {
      // the spec is matched against code and runtime, so refresh both first
      await this.scan();
      if (f.role) await this.explore([f.role]);
      await this.spec();
    }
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
    const w = this.waivers();
    return {
      approval: this.approvalStatus(),
      phases: state.phases,
      open: open.length,
      waived: open.filter((f) => w.active.has(f.id)).map((f) => f.id),
      expiredWaivers: w.expired.map((x) => ({ id: x.id, until: x.until })),
      fixed: state.findings.length - open.length,
      byType,
      coverage: state.coverage,
      llm: state.llm,
    };
  }

  /** Open findings in the order an agent should work on them. Triage labels only change the order. */
  next(limit = 10) {
    const waived = this.waivers().active;
    const open = openFindings(this.store.readState()).filter((f) => !waived.has(f.id));
    open.sort(
      (a, b) =>
        SEVERITY[a.severity] - SEVERITY[b.severity] ||
        Number(b.triage === "real_bug") - Number(a.triage === "real_bug") ||
        (a.id < b.id ? -1 : 1),
    );
    const approval = this.approvalStatus();
    return {
      approval,
      humanRequired: approval !== "ok" ? "The spec expectations are not approved. Ask a human to run `rolegraph approve`." : undefined,
      findings: open.slice(0, limit).map((f) => ({ ...pick(f), then: `fix the code, then run: rolegraph verify --id ${f.id}` })),
      remaining: Math.max(0, open.length - limit),
    };
  }

  /** Uses config `gate.require` once the config is loaded; before that, the strict default. */
  gate(): GateResult {
    return computeGate(this.store.readState(), this.approvalStatus(), this.cfg?.gate?.require, this.waivers().active);
  }

  record(source: Finding["source"], found: Parameters<typeof applyFindings>[2], scope?: (f: Finding) => boolean) {
    this.update((s) => applyFindings(s, source, found, scope));
  }

  exists(rel: string) {
    return existsSync(join(this.store.root, rel));
  }
}

function templatesDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  for (const d of [join(here, "..", "templates"), join(here, "templates")]) if (existsSync(join(d, "config.ts"))) return d;
  throw new Error("templates/ not found");
}

const count = (xs: string[]) => xs.reduce<Record<string, number>>((m, x) => ((m[x] = (m[x] ?? 0) + 1), m), {});

const pick = (f: Finding) => ({ id: f.id, type: f.type, severity: f.severity, title: f.title, detail: f.detail, role: f.role, flaky: f.flaky, triage: f.triage });
