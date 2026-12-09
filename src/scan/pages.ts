import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { Node, SyntaxKind, type SourceFile } from "ts-morph";
import { toTemplate } from "../core/paths.ts";
import { HTTP_METHODS, type RouteFile } from "./routes.ts";

const SOURCE = /\.(tsx|ts|jsx|js)$/;
const SPECIAL = new Set(["_app", "_document", "_error", "404", "500"]);

/** Locate the pages/ directory of a Next.js project (pages/ or src/pages/). */
export function findPagesDir(projectDir: string): string | undefined {
  for (const d of ["pages", join("src", "pages")]) {
    const p = join(projectDir, d);
    if (existsSync(p) && statSync(p).isDirectory()) return p;
  }
  return undefined;
}

/** Pages Router files: every module under pages/ is a page, under pages/api/ an API route. `index` is the folder itself. */
export function collectPagesFiles(pagesDir: string): RouteFile[] {
  const out: RouteFile[] = [];
  const walk = (dir: string, segments: string[]) => {
    for (const e of readdirSync(dir).sort()) {
      const full = join(dir, e);
      if (statSync(full).isDirectory()) {
        if (e !== "node_modules" && !e.startsWith(".")) walk(full, [...segments, e]);
        continue;
      }
      if (!SOURCE.test(e) || e.endsWith(".d.ts")) continue;
      const name = e.replace(SOURCE, "");
      if (segments.length === 0 && SPECIAL.has(name)) continue;
      const segs = name === "index" ? segments : [...segments, name];
      out.push({ path: toTemplate(segs), file: full, kind: segments[0] === "api" ? "route" : "page", layouts: [] });
    }
  };
  walk(pagesDir, []);
  return out;
}

/** Body of `export function getServerSideProps` / `export const getServerSideProps = …`: where Pages Router guards live. */
export function serverSidePropsBody(sf: SourceFile): Node | undefined {
  const d = sf.getExportedDeclarations().get("getServerSideProps")?.[0];
  if (d && Node.isVariableDeclaration(d)) return d.getInitializer();
  return d;
}

/**
 * HTTP methods an API route handles: the methods it compares `req.method` with (`===`, `!==`, `switch`).
 * A handler that never looks at the method answers every method; then only GET is assumed, to keep the
 * matrix from firing writes at a handler nobody meant to write through.
 */
export function apiMethods(body: Node | undefined): string[] {
  if (!body) return ["GET"];
  const found = new Set<string>();
  const isMethod = (n: Node) => /\.method$/.test(n.getText());
  for (const b of body.getDescendantsOfKind(SyntaxKind.BinaryExpression)) {
    const [l, r] = [b.getLeft(), b.getRight()];
    for (const [a, lit] of [[l, r], [r, l]] as const) {
      if (isMethod(a) && Node.isStringLiteral(lit) && (HTTP_METHODS as readonly string[]).includes(lit.getLiteralText())) found.add(lit.getLiteralText());
    }
  }
  for (const s of body.getDescendantsOfKind(SyntaxKind.SwitchStatement)) {
    if (!isMethod(s.getExpression())) continue;
    for (const c of s.getCaseBlock().getClauses()) {
      if (Node.isCaseClause(c)) {
        const e = c.getExpression();
        if (Node.isStringLiteral(e) && (HTTP_METHODS as readonly string[]).includes(e.getLiteralText())) found.add(e.getLiteralText());
      }
    }
  }
  return found.size ? HTTP_METHODS.filter((m) => found.has(m)) : ["GET"];
}
