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
