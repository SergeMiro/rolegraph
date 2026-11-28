import { existsSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { toTemplate } from "../core/paths.ts";

export const HTTP_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;

export interface RouteFile {
  /** template path, e.g. /orders/:id */
  path: string;
  /** absolute file path */
  file: string;
  kind: "page" | "route";
  /** absolute paths of layout files that wrap the page, outermost first */
  layouts: string[];
}

const PAGE = /^page\.(tsx|ts|jsx|js)$/;
const ROUTE = /^route\.(ts|js)$/;
const LAYOUT = /^layout\.(tsx|ts|jsx|js)$/;

/** Locate the app/ directory of a Next.js project (app/ or src/app/). */
export function findAppDir(projectDir: string): string | undefined {
  for (const d of ["app", join("src", "app")]) {
    const p = join(projectDir, d);
    if (existsSync(p) && statSync(p).isDirectory()) return p;
  }
  return undefined;
}

/**
 * Walk app/ and collect pages and route handlers.
 * Route groups `(x)` are transparent, private folders `_x`, parallel slots `@x`
 * and intercepting routes `(.)x` are skipped.
 */
export function collectRouteFiles(appDir: string): RouteFile[] {
  const out: RouteFile[] = [];
  const walk = (dir: string, segments: string[], layouts: string[]) => {
    const entries = readdirSync(dir).sort();
    const layout = entries.find((e) => LAYOUT.test(e));
    const here = layout ? [...layouts, join(dir, layout)] : layouts;
    for (const e of entries) {
      const full = join(dir, e);
      if (statSync(full).isDirectory()) {
        if (e.startsWith("_") || e.startsWith("@") || /^\(\.+\)/.test(e) || e === "node_modules") continue;
        const isGroup = e.startsWith("(") && e.endsWith(")");
        walk(full, isGroup ? segments : [...segments, e], here);
      } else if (PAGE.test(e)) {
        out.push({ path: toTemplate(segments), file: full, kind: "page", layouts: here });
      } else if (ROUTE.test(e)) {
        out.push({ path: toTemplate(segments), file: full, kind: "route", layouts: [] });
      }
    }
  };
  walk(appDir, [], []);
  return out;
}

export const rel = (root: string, file: string) => relative(root, file).split(sep).join("/");
