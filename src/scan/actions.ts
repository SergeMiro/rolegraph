import { Node, SyntaxKind, type SourceFile } from "ts-morph";

const hasUseServer = (stmts: Node[]) => {
  for (const s of stmts) {
    if (!Node.isExpressionStatement(s)) return false;
    const e = s.getExpression();
    if (!Node.isStringLiteral(e)) return false;
    if (e.getLiteralText() === "use server") return true;
  }
  return false;
};

/** Server actions: exports of a "use server" file, and functions with an inline "use server" directive. */
export function serverActions(sf: SourceFile): string[] {
  const names = new Set<string>();
  if (hasUseServer(sf.getStatements())) {
    for (const [name, decls] of sf.getExportedDeclarations()) {
      const d = decls[0];
      if (d && (Node.isFunctionDeclaration(d) || Node.isVariableDeclaration(d))) names.add(name);
    }
  }
  for (const fn of [
    ...sf.getDescendantsOfKind(SyntaxKind.FunctionDeclaration),
    ...sf.getDescendantsOfKind(SyntaxKind.ArrowFunction),
    ...sf.getDescendantsOfKind(SyntaxKind.FunctionExpression),
  ]) {
    const body = fn.getBody();
    if (!body || !Node.isBlock(body) || !hasUseServer(body.getStatements())) continue;
    const name = Node.isFunctionDeclaration(fn)
      ? fn.getName()
      : fn.getFirstAncestorByKind(SyntaxKind.VariableDeclaration)?.getName();
    names.add(name ?? `anonymous@${fn.getStartLineNumber()}`);
  }
  return [...names].sort();
}
