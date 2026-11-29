import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { Project, type SourceFile } from "ts-morph";
import type { Endpoint, Inventory, Route, RoleGraphConfig } from "../core/types.ts";
import { serverActions } from "./actions.ts";
import {
  DEFAULT_AUTH_HINTS,
  DEFAULT_GUARDS,
  combine,
  defaultExportBody,
  exportedHandlers,
  factsOf,
  middlewareCovers,
  parseMiddleware,
  type MiddlewareInfo,
} from "./guards.ts";
import { HTTP_METHODS, collectRouteFiles, findAppDir, rel } from "./routes.ts";

const METHOD_ORDER = new Map(HTTP_METHODS.map((m, i) => [m, i]));
const SOURCE = /\.(tsx?|jsx?)$/;

/** Static scan of a Next.js App Router project. Output is sorted so the JSON diff is readable. */
export function scanProject(root: string, cfg: Pick<RoleGraphConfig, "appDir" | "scan">): Inventory {
  const projectDir = join(root, cfg.appDir ?? ".");
  const appDir = findAppDir(projectDir);
  if (!appDir) throw new Error(`no app/ or src/app/ directory in ${projectDir} (only the App Router is supported)`);
  const guards = { ...DEFAULT_GUARDS, ...cfg.scan?.guards };
  const hints = cfg.scan?.authHints ?? DEFAULT_AUTH_HINTS;
  const project = new Project({ skipAddingFilesFromTsConfig: true, skipFileDependencyResolution: true, compilerOptions: { allowJs: true, jsx: 4 } });
  const load = (f: string): SourceFile => project.getSourceFile(f) ?? project.addSourceFileAtPath(f);

  let mw: MiddlewareInfo | undefined;
  const srcRoot = appDir.endsWith(join("src", "app")) ? join(projectDir, "src") : projectDir;
  for (const name of ["proxy", "middleware"]) {
    const f = ["ts", "js"].map((x) => join(srcRoot, `${name}.${x}`)).find(existsSync);
    if (f) {
      mw = parseMiddleware(load(f));
      break;
    }
  }

  const routes: Route[] = [];
  const endpoints: Endpoint[] = [];
  for (const rf of collectRouteFiles(appDir)) {
    const sf = load(rf.file);
    const coverage = middlewareCovers(mw, rf.path);
    if (rf.kind === "page") {
      const facts = [...rf.layouts.map((l) => factsOf(defaultExportBody(load(l)), guards, hints)), factsOf(defaultExportBody(sf), guards, hints)];
      routes.push({ path: rf.path, file: rel(root, rf.file), guard: combine(facts, coverage) });
    } else {
      for (const [method, body] of exportedHandlers(sf, HTTP_METHODS)) {
        endpoints.push({ method, path: rf.path, file: rel(root, rf.file), guard: combine([factsOf(body, guards, hints)], coverage) });
      }
    }
  }

  const actions: Inventory["serverActions"] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name === "node_modules" || e.name.startsWith(".") || e.name === "rolegraph") continue;
      const full = join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (SOURCE.test(e.name) && !e.name.endsWith(".d.ts")) {
        for (const name of serverActions(load(full))) actions.push({ name, file: rel(root, full) });
      }
    }
  };
  walk(srcRoot);

  routes.sort((a, b) => cmp(a.path, b.path) || cmp(a.file, b.file));
  endpoints.sort((a, b) => cmp(a.path, b.path) || (METHOD_ORDER.get(a.method as never) ?? 9) - (METHOD_ORDER.get(b.method as never) ?? 9));
  actions.sort((a, b) => cmp(a.file, b.file) || cmp(a.name, b.name));
  return { routes, endpoints, serverActions: actions };
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
