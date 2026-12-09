/** Turn a Next.js segment path like /orders/[id] into the template form /orders/:id. */
export function toTemplate(segments: string[]): string {
  const out: string[] = [];
  for (const s of segments) {
    if (s.startsWith("[[...") && s.endsWith("]]")) out.push(`*${s.slice(5, -2)}?`);
    else if (s.startsWith("[...") && s.endsWith("]")) out.push(`*${s.slice(4, -1)}`);
    else if (s.startsWith("[") && s.endsWith("]")) out.push(`:${s.slice(1, -1)}`);
    else out.push(s);
  }
  return "/" + out.join("/");
}

function patternFor(template: string): RegExp {
  const parts = template.split("/").filter(Boolean);
  let re = "^";
  for (const p of parts) {
    if (p.startsWith("*") && p.endsWith("?")) re += "(?:/.*)?";
    else if (p.startsWith("*")) re += "/.+";
    else if (p.startsWith(":")) re += "/[^/]+";
    else re += "/" + p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(re + "/?$");
}

/** Static segments win over dynamic ones, so /orders/new beats /orders/:id. */
function specificity(template: string): number[] {
  return template
    .split("/")
    .filter(Boolean)
    .map((p) => (p.startsWith("*") ? 0 : p.startsWith(":") ? 1 : 2));
}

/** Find the inventory template that a concrete pathname belongs to. */
export function matchTemplate(pathname: string, templates: string[]): string | undefined {
  const hits = templates.filter((t) => patternFor(t).test(pathname));
  hits.sort((a, b) => {
    const sa = specificity(a);
    const sb = specificity(b);
    for (let i = 0; i < Math.max(sa.length, sb.length); i++) {
      const d = (sb[i] ?? -1) - (sa[i] ?? -1);
      if (d) return d;
    }
    return a < b ? -1 : 1;
  });
  return hits[0];
}

/** Fill a template with parameter values; returns undefined when a value is missing. */
export function fillTemplate(template: string, params: Record<string, string>): string | undefined {
  let missing = false;
  const path = template
    .split("/")
    .map((p) => {
      if (p.startsWith("*")) {
        const name = p.replace(/^\*/, "").replace(/\?$/, "");
        const v = params[name];
        if (v === undefined && !p.endsWith("?")) missing = true;
        return v ?? "";
      }
      if (p.startsWith(":")) {
        const v = params[p.slice(1)];
        if (v === undefined) missing = true;
        return v === undefined ? "" : encodeURIComponent(v);
      }
      return p;
    })
    .join("/")
    .replace(/\/+$/, "");
  return missing ? undefined : path || "/";
}
