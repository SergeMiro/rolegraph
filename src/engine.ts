import { existsSync } from "node:fs";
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
import { launchBrowser } from "./auth/browser.ts";
import { loginRoles } from "./auth/login.ts";
import { runMatrix } from "./matrix/run.ts";
import type { Expectation, MatrixCell } from "./core/types.ts";

const SEVERITY = { high: 0, medium: 1, low: 2 } as const;

export class Engine {
  readonly store: Store;
  private cfg?: TestGraphConfig;
  constructor(root: string) {
    this.store = new Store(root);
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

  /** Re-run only the check that produced a finding. A finding is closed this way or by a full re-run. */
  async verify(id: string) {
    const f = this.store.readState().findings.find((x) => x.id === id);
    if (!f) throw new Error(`no finding ${id}`);
    const v = f.verify;
    if (!v) throw new Error(`finding ${id} has no targeted re-check; re-run \`testgraph ${f.source}\``);
    if (v.kind === "matrix") await this.matrix({ role: v.role, method: v.method, path: v.path });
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

const pick = (f: Finding) => ({ id: f.id, type: f.type, severity: f.severity, title: f.title, detail: f.detail, role: f.role, flaky: f.flaky, triage: f.triage });
