import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { z } from "zod";
import { validateConfig } from "./config.ts";
import {
  GraphSchema,
  InventorySchema,
  RecordedRequestSchema,
  StateSchema,
  type Graph,
  type Inventory,
  type RecordedRequest,
  type State,
  type RoleGraphConfig,
} from "./types.ts";

/** Sort object keys recursively so written JSON is byte-stable. Arrays keep their order. */
export function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(value).sort()) {
      const v = (value as Record<string, unknown>)[k];
      if (v !== undefined) out[k] = sortKeys(v);
    }
    return out;
  }
  return value;
}

export function stableJson(value: unknown): string {
  return JSON.stringify(sortKeys(value), null, 2) + "\n";
}

export function writeText(file: string, text: string): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

export function writeJson(file: string, value: unknown): void {
  writeText(file, stableJson(value));
}

export function readJson<S extends z.ZodType>(file: string, schema: S): z.infer<S> {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    throw new Error(`cannot read ${file}: ${(e as Error).message}`, { cause: e });
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw new Error(`invalid ${file}: ${parsed.error.message}`);
  return parsed.data;
}

/** All artifact paths of a checked project. `root` is the project dir containing rolegraph/. */
export class Store {
  readonly root: string;
  readonly dir: string;
  constructor(root: string) {
    this.root = resolve(root);
    this.dir = join(this.root, "rolegraph");
  }
  path(...p: string[]): string {
    return join(this.dir, ...p);
  }
  get configFile() {
    return this.path("config.ts");
  }
  get inventoryFile() {
    return this.path("inventory.json");
  }
  get stateFile() {
    return this.path("state.json");
  }
  graphFile(role: string) {
    return this.path("graph", `${role}.json`);
  }
  /** peer = true for the second user of the role, "tenant" for the user in another organization */
  authFile(role: string, peer: boolean | "tenant" = false) {
    return this.path(".auth", `${role}${peer === "tenant" ? ".tenant" : peer ? ".peer" : ""}.json`);
  }

  async loadConfig(): Promise<RoleGraphConfig> {
    if (!existsSync(this.configFile)) throw new Error(`no config at ${this.configFile}; run \`rolegraph init\``);
    const mod = (await import(pathToFileURL(this.configFile).href)) as { default?: RoleGraphConfig };
    const cfg = mod.default;
    if (!cfg) throw new Error(`${this.configFile} must default-export the config`);
    validateConfig(cfg, this.configFile);
    return cfg;
  }

  readInventory(): Inventory {
    return readJson(this.inventoryFile, InventorySchema);
  }
  writeInventory(inv: Inventory): void {
    writeJson(this.inventoryFile, inv);
  }
  hasInventory(): boolean {
    return existsSync(this.inventoryFile);
  }

  readState(): State {
    if (!existsSync(this.stateFile)) return StateSchema.parse({ version: 1, findings: [] });
    return readJson(this.stateFile, StateSchema);
  }
  writeState(state: State): void {
    state.findings.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    writeJson(this.stateFile, state);
  }

  /** Requests recorded by explore (engine-owned, not in git). */
  get requestsFile() {
    return this.path("results", "requests.json");
  }
  readRequests(): RecordedRequest[] {
    return existsSync(this.requestsFile) ? readJson(this.requestsFile, RecordedRequestSchema.array()) : [];
  }
  writeRequests(list: RecordedRequest[]): void {
    writeJson(this.requestsFile, list);
  }

  readGraph(role: string): Graph | undefined {
    const f = this.graphFile(role);
    return existsSync(f) ? readJson(f, GraphSchema) : undefined;
  }
  writeGraph(graph: Graph): void {
    writeJson(this.graphFile(graph.role), graph);
  }
}
