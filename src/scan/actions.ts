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

/** Server actions with their bodies: exports of a "use server" file, and functions with an inline "use server" directive. */
export function serverActions(sf: SourceFile): { name: string; body: Node | undefined }[] {
  const names = new Map<string, Node | undefined>();
  if (hasUseServer(sf.getStatements())) {
    for (const [name, decls] of sf.getExportedDeclarations()) {
      const d = decls[0];
      if (d && Node.isFunctionDeclaration(d)) names.set(name, d);
      else if (d && Node.isVariableDeclaration(d)) names.set(name, d.getInitializer() ?? d);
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
    names.set(name ?? `anonymous@${fn.getStartLineNumber()}`, fn);
  }
  return [...names].map(([name, body]) => ({ name, body })).sort((a, b) => (a.name < b.name ? -1 : 1));
}
