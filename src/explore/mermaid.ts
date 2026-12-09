import type { Graph } from "../core/types.ts";

const q = (s: string) => s.replace(/"/g, "'").replace(/[<>]/g, "");

/** Human-readable view of a role graph. */
export function toMermaid(g: Graph): string {
  const lines = ["flowchart LR"];
  const ids = new Map(g.states.map((s, i) => [s.id, `s${i}`]));
  for (const s of g.states) lines.push(`  ${ids.get(s.id)}["${q(s.route)}${s.transient ? " (transient)" : ""}<br/>${q(s.url)}"]`);
  for (const s of g.states) {
    for (const a of s.actions) {
      if (a.skipped || !a.target || !ids.has(a.target)) continue;
      if (a.kind === "link" && a.target === s.id) continue;
      const style = a.outcome === "error" ? "-.->" : "-->";
      const label = q(`${a.kind === "form" ? "form " : ""}${a.name}${a.id.includes("#") ? ` [${a.id.split("#")[1]}]` : ""}`);
      lines.push(`  ${ids.get(s.id)} ${style}|"${label}${a.outcome === "error" ? " ✗" : a.outcome === "blocked" ? " ⊘" : ""}"| ${ids.get(a.target)}`);
    }
  }
  return lines.join("\n") + "\n";
}
