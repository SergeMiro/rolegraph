import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { Project, type SourceFile } from "ts-morph";
import type { Inventory } from "./core/types.ts";

/** Files changed since a git ref, relative to `root`. */
export function changedFiles(root: string, base: string): string[] {
  const git = (args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).split("\n").filter(Boolean);
  // tracked changes since base plus new files not yet added; TestGraph's own artifacts are not sources
  const files = [...git(["diff", "--name-only", "--relative", base, "--", "."]), ...git(["ls-files", "--others", "--exclude-standard", "--", "."])];
  return [...new Set(files)].filter((f) => !f.startsWith("testgraph/")).sort();
}

/**
 * Map changed source files to the routes and endpoints whose module graph includes them
 * (page/route file plus everything it imports, path aliases from tsconfig included).
 */
export function affected(root: string, projectDir: string, inv: Inventory, changed: string[]): { routes: string[]; endpoints: { method: string; path: string }[]; unmapped: string[] } {
  const tsconfig = join(projectDir, "tsconfig.json");
  const project = existsSync(tsconfig)
    ? new Project({ tsConfigFilePath: tsconfig, skipAddingFilesFromTsConfig: true })
    : new Project({ skipAddingFilesFromTsConfig: true, compilerOptions: { allowJs: true, jsx: 4 } });
  const closure = new Map<string, Set<string>>();
  const depsOf = (file: string): Set<string> => {
    const hit = closure.get(file);
    if (hit) return hit;
    const seen = new Set<string>();
    const walk = (sf: SourceFile) => {
      const p = relative(root, sf.getFilePath()).split(sep).join("/");
      if (seen.has(p) || p.includes("node_modules")) return;
      seen.add(p);
      for (const d of [...sf.getImportDeclarations(), ...sf.getExportDeclarations()]) {
        const t = d.getModuleSpecifierSourceFile();
        if (t) walk(t);
      }
    };
    walk(project.addSourceFileAtPath(resolve(root, file)));
    closure.set(file, seen);
    return seen;
  };
  const ch = new Set(changed);
  const routes = inv.routes.filter((r) => [...depsOf(r.file)].some((f) => ch.has(f))).map((r) => r.path);
  const endpoints = inv.endpoints.filter((e) => [...depsOf(e.file)].some((f) => ch.has(f))).map((e) => ({ method: e.method, path: e.path }));
  const all = new Set([...inv.routes.map((r) => r.file), ...inv.endpoints.map((e) => e.file)].flatMap((f) => [...depsOf(f)]));
  const unmapped = changed.filter((f) => /\.(tsx?|jsx?)$/.test(f) && !all.has(f) && !f.startsWith("testgraph/"));
  return { routes, endpoints, unmapped };
}
