import { Node, SyntaxKind, type SourceFile } from "ts-morph";
import type { Guard } from "../core/types.ts";

export type GuardSpec = Record<string, "args" | "authenticated" | string[]>;

export const DEFAULT_GUARDS: GuardSpec = { requireRole: "args", requireUser: "authenticated" };
/** NextAuth, Clerk, Supabase and common custom helpers: auth is checked somewhere, we cannot tell how. */
export const DEFAULT_AUTH_HINTS = ["getServerSession", "auth", "currentUser", "getSession", "getUser", "getToken", "getAuth"];

/** What one function body tells about protection. */
export interface GuardFacts {
  /** role lists from role guards; each list narrows access (intersection) */
  roleSets: string[][];
  authenticated: boolean;
  /** a guard call whose arguments are not string literals */
  opaque: boolean;
  /** an auth-looking call that is not a configured guard */
  hint: boolean;
}

const calleeName = (n: Node): string | undefined => {
  if (Node.isIdentifier(n)) return n.getText();
  if (Node.isPropertyAccessExpression(n)) return n.getName();
  return undefined;
};

export function factsOf(body: Node | undefined, guards: GuardSpec, hints: string[]): GuardFacts {
  const facts: GuardFacts = { roleSets: [], authenticated: false, opaque: false, hint: false };
  if (!body) return facts;
  for (const call of body.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    const name = calleeName(call.getExpression());
    if (!name) continue;
    const spec = guards[name];
    if (spec === undefined) {
      if (hints.includes(name)) facts.hint = true;
      continue;
    }
    if (spec === "authenticated") facts.authenticated = true;
    else if (Array.isArray(spec)) facts.roleSets.push([...spec]);
    else {
      const roles: string[] = [];
      for (const a of call.getArguments()) {
        if (Node.isStringLiteral(a) || Node.isNoSubstitutionTemplateLiteral(a)) roles.push(a.getLiteralText());
        else if (Node.isArrayLiteralExpression(a)) {
          for (const el of a.getElements()) {
            if (Node.isStringLiteral(el)) roles.push(el.getLiteralText());
            else facts.opaque = true;
          }
        } else facts.opaque = true;
      }
      if (roles.length) facts.roleSets.push(roles);
      else facts.opaque = true;
    }
  }
  // an auth read only counts as a check when the same body can deny (redirect, 401/403, notFound...)
  if (facts.hint && !/\b(redirect|notFound|unauthorized|forbidden)\s*\(|status:\s*40[13]/.test(body.getText())) facts.hint = false;
  return facts;
}

/**
 * Combine facts into a guard. Never guesses: a guard with non-literal roles,
 * or an auth hint without a known guard, gives "unknown".
 */
export function combine(facts: GuardFacts[], middleware: Coverage): Guard {
  if (facts.some((f) => f.opaque)) return "unknown";
  const sets = facts.flatMap((f) => f.roleSets);
  if (sets.length) {
    let roles = [...new Set(sets[0])];
    for (const s of sets.slice(1)) roles = roles.filter((r) => s.includes(r));
    return roles.sort();
  }
  if (facts.some((f) => f.authenticated) || middleware === "yes") return ["authenticated"];
  if (facts.some((f) => f.hint) || middleware === "maybe") return "unknown";
  return "public";
}

/** Body of the default export (page / layout component). */
export function defaultExportBody(sf: SourceFile): Node | undefined {
  const decls = sf.getExportedDeclarations().get("default") ?? [];
  return functionLike(decls[0]);
}

/** Bodies of exported HTTP method handlers in a route.ts file. */
export function exportedHandlers(sf: SourceFile, methods: readonly string[]): Map<string, Node | undefined> {
  const out = new Map<string, Node | undefined>();
  for (const [name, decls] of sf.getExportedDeclarations()) {
    if (methods.includes(name)) out.set(name, functionLike(decls[0]));
  }
  return out;
}

function functionLike(n: Node | undefined): Node | undefined {
  if (!n) return undefined;
  if (Node.isVariableDeclaration(n)) return n.getInitializer() ?? n;
  return n;
}

/** Parse `export const config = { matcher }` of middleware.ts / proxy.ts and decide if it enforces auth. */
export interface MiddlewareInfo {
  matchers: RegExp[] | "all";
  enforcesAuth: boolean;
}

export function parseMiddleware(sf: SourceFile): MiddlewareInfo {
  const text = sf.getFullText();
  // A middleware counts as an auth check when it reads a session-ish value and redirects or returns 401/403.
  const enforcesAuth = /cookies|session|token|auth/i.test(text) && /redirect|40[13]/.test(text);
  const cfg = sf.getVariableDeclaration("config")?.getInitializer();
  if (!cfg || !Node.isObjectLiteralExpression(cfg)) return { matchers: "all", enforcesAuth };
  const prop = cfg.getProperty("matcher");
  if (!prop || !Node.isPropertyAssignment(prop)) return { matchers: "all", enforcesAuth };
  const init = prop.getInitializer();
  const sources: string[] = [];
  const take = (n: Node) => {
    if (Node.isStringLiteral(n) || Node.isNoSubstitutionTemplateLiteral(n)) sources.push(n.getLiteralText());
    else if (Node.isObjectLiteralExpression(n)) {
      const src = n.getProperty("source");
      if (src && Node.isPropertyAssignment(src)) {
        const v = src.getInitializer();
        if (v && Node.isStringLiteral(v)) sources.push(v.getLiteralText());
      }
    }
  };
  if (init && Node.isArrayLiteralExpression(init)) init.getElements().forEach(take);
  else if (init) take(init);
  return { matchers: sources.map(matcherToRegExp), enforcesAuth };
}

/** Next.js matcher (path-to-regexp subset) to RegExp. */
export function matcherToRegExp(src: string): RegExp {
  let re = "";
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (c === ":") {
      const m = /^:(\w+)(\([^)]*\))?([*+?])?/.exec(src.slice(i));
      if (!m) {
        re += ":";
        continue;
      }
      const seg = m[2] ? m[2].slice(1, -1) : "[^/]+";
      const mod = m[3];
      // the slash before the param belongs to the param for * and ?
      if ((mod === "*" || mod === "?") && re.endsWith("/")) {
        re = re.slice(0, -1);
        re += mod === "*" ? `(?:/${seg})*` : `(?:/${seg})?`;
      } else re += mod === "+" ? `${seg}(?:/${seg})*` : seg;
      i += m[0].length - 1;
    } else if (c === "(") {
      // raw regex group, copied as is
      let depth = 0;
      let j = i;
      for (; j < src.length; j++) {
        if (src[j] === "\\") j++;
        else if (src[j] === "(") depth++;
        else if (src[j] === ")" && --depth === 0) break;
      }
      re += src.slice(i, j + 1);
      i = j;
    } else if (".+?^${}|[]\\".includes(c)) re += "\\" + c;
    else if (c === "*") re += ".*";
    else re += c;
  }
  return new RegExp(`^${re}/?$`);
}

export type Coverage = "yes" | "no" | "maybe";

/**
 * Does an auth-enforcing middleware run for this route template? Dynamic segments are tested with a sample.
 * Without a matcher the middleware runs everywhere and decides inside, so we cannot tell: "maybe".
 */
export function middlewareCovers(info: MiddlewareInfo | undefined, template: string): Coverage {
  if (!info || !info.enforcesAuth) return "no";
  if (info.matchers === "all") return "maybe";
  const sample = template.replace(/\*(\w+)\??/g, "x/y").replace(/:(\w+)/g, "1");
  return info.matchers.some((m) => m.test(sample)) ? "yes" : "no";
}
