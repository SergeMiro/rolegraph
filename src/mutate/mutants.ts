import { Node, Project, SyntaxKind, type SourceFile } from "ts-morph";
import { join } from "node:path";
import type { Inventory } from "../core/types.ts";
import { DEFAULT_GUARDS, type GuardSpec } from "../scan/guards.ts";
import { HTTP_METHODS } from "../scan/routes.ts";

export interface Target {
  method: string;
  path: string;
}

export interface Mutant {
  id: string;
  kind: "guard" | "validation" | "zod";
  /** project-relative file */
  file: string;
  line: number;
  description: string;
  /** routes/endpoints whose behaviour the mutation should change */
  targets: Target[];
  /** text replacement [start, end) → text */
  edit: { start: number; end: number; text: string };
}

const ZOD_CHECKS = new Set(["min", "max", "length", "email", "url", "regex", "uuid", "nonempty", "positive", "int"]);

function handlerOf(n: Node): string | undefined {
  // the exported HTTP method (function or const) that contains this node
  for (let cur: Node | undefined = n; cur; cur = cur.getParent()) {
    if (Node.isFunctionDeclaration(cur) && cur.isExported()) return cur.getName();
    if (Node.isVariableDeclaration(cur) && cur.getVariableStatement()?.isExported()) return cur.getName();
  }
  return undefined;
}

/**
 * Mutations that a permission/validation test suite must catch:
 * guard → the role guard admits every role; validation → a 400/422 early return is deleted;
 * zod → a refinement (.min, .email, ...) is dropped from a schema.
 */
export function generateMutants(root: string, inv: Inventory, roles: string[], guards: GuardSpec = DEFAULT_GUARDS): Mutant[] {
  const project = new Project({ skipAddingFilesFromTsConfig: true, skipFileDependencyResolution: true, compilerOptions: { allowJs: true, jsx: 4 } });
  const files = new Map<string, Target[]>();
  for (const r of inv.routes) files.set(r.file, [...(files.get(r.file) ?? []), { method: "GET", path: r.path }]);
  for (const e of inv.endpoints) files.set(e.file, [...(files.get(e.file) ?? []), { method: e.method, path: e.path }]);
  const out: Mutant[] = [];
  for (const [file, fileTargets] of [...files.entries()].sort()) {
    const sf: SourceFile = project.addSourceFileAtPath(join(root, file));
    const targetsFor = (n: Node) => {
      const h = handlerOf(n);
      return h && (HTTP_METHODS as readonly string[]).includes(h) ? fileTargets.filter((t) => t.method === h) : fileTargets;
    };
    const push = (kind: Mutant["kind"], n: Node, description: string, edit: Mutant["edit"]) => {
      const { line, column } = sf.getLineAndColumnAtPos(n.getStart());
      out.push({ id: `${kind}:${file}:${line}:${column}`, kind, file, line, description, targets: targetsFor(n), edit });
    };
    for (const call of sf.getDescendantsOfKind(SyntaxKind.CallExpression)) {
      const callee = call.getExpression();
      const name = Node.isIdentifier(callee) ? callee.getText() : Node.isPropertyAccessExpression(callee) ? callee.getName() : undefined;
      if (name && guards[name] === "args" && call.getArguments().length) {
        const args = call.getArguments();
        const all = roles.map((r) => JSON.stringify(r)).join(", ");
        push("guard", call, `${call.getText()} admits every role`, { start: args[0]!.getStart(), end: args[args.length - 1]!.getEnd(), text: all });
      }
      if (name && ZOD_CHECKS.has(name) && Node.isPropertyAccessExpression(callee) && /\bz\./.test(call.getText())) {
        push("zod", call, `drop .${name}(...) from a zod schema`, { start: callee.getExpression().getEnd(), end: call.getEnd(), text: "" });
      }
    }
    for (const ifs of sf.getDescendantsOfKind(SyntaxKind.IfStatement)) {
      // only early returns: `if (bad) return 400` (or a block with just that return)
      const t = ifs.getThenStatement();
      const ret = Node.isReturnStatement(t) ? t : Node.isBlock(t) && t.getStatements().length === 1 && Node.isReturnStatement(t.getStatements()[0]) ? t.getStatements()[0] : undefined;
      if (ifs.getElseStatement() || !ret || !/status:\s*(400|422)\b/.test(ret.getText())) continue;
      push("validation", ifs, `remove validation: ${ifs.getExpression().getText().slice(0, 80)}`, { start: ifs.getStart(), end: ifs.getEnd(), text: "" });
    }
  }
  return out;
}

export function applyEdit(src: string, e: Mutant["edit"]): string {
  return src.slice(0, e.start) + e.text + src.slice(e.end);
}
