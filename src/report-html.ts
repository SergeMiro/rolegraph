import type { ApprovalStatus, GateResult } from "./core/gate.ts";
import type { Finding, Graph, Inventory, MatrixCell, State } from "./core/types.ts";

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export interface HtmlReportInput {
  state: State;
  gate: GateResult;
  approval: ApprovalStatus;
  inventory?: Inventory;
  graphs: Graph[];
  roles: string[];
  generatedAt: string;
}

function cell(c: MatrixCell | undefined): string {
  if (!c) return `<td class="none">—</td>`;
  const leak = c.expected === "deny" && c.actual >= 200 && c.actual < 300;
  const cls = c.actual < 0 ? "none" : c.actual >= 500 ? "err" : leak ? "leak" : c.expected === "unknown" ? "unk" : c.expected;
  const label = c.actual < 0 ? "no fixture" : leak ? `LEAK ${c.actual}` : `${c.expected === "allow" ? "✓" : c.expected === "deny" ? "✗" : "?"} ${c.actual}`;
  return `<td class="${cls}" title="expected ${esc(c.expected)} (${esc(c.source)})${c.url ? ` · ${esc(c.url)}` : ""}">${esc(label)}</td>`;
}

function matrix(cells: MatrixCell[], roles: string[]): string {
  if (!cells.length) return `<p class="muted">The matrix has not run.</p>`;
  const rows = [...new Set(cells.map((c) => `${c.method} ${c.path}`))].sort();
  const owner = (c: MatrixCell) => c.kind === "horizontal" || c.kind === "tenant";
  const find = (role: string, row: string) => cells.find((c) => `${c.method} ${c.path}` === row && !owner(c) && c.role === role);
  const check = (row: string, kind: MatrixCell["kind"]) => cells.find((c) => `${c.method} ${c.path}` === row && c.kind === kind);
  const tenants = cells.some((c) => c.kind === "tenant");
  return `<div class="scroll"><table class="matrix"><thead><tr><th>endpoint / page / action</th>${roles.map((r) => `<th>${esc(r)}</th>`).join("")}<th>owner check</th>${tenants ? "<th>other tenant</th>" : ""}</tr></thead><tbody>${rows
    .map((row) => `<tr><th class="ep">${esc(row)}</th>${roles.map((r) => cell(find(r, row))).join("")}${cell(check(row, "horizontal"))}${tenants ? cell(check(row, "tenant")) : ""}</tr>`)
    .join("")}</tbody></table></div>`;
}

function findings(list: Finding[]): string {
  if (!list.length) return `<p class="muted">None.</p>`;
  return `<div class="scroll"><table class="findings"><thead><tr><th>severity</th><th>type</th><th>role</th><th>finding</th></tr></thead><tbody>${list
    .map(
      (f) =>
        `<tr class="sev-${f.severity}"><td>${esc(f.severity)}</td><td>${esc(f.type)}${f.flaky ? " · flaky" : ""}</td><td>${esc(f.role ?? "")}</td><td><details><summary>${esc(f.title)}</summary><p><code>${esc(f.id)}</code></p><p>${esc(f.detail)}</p>${
          f.triage ? `<p class="muted">LLM triage (ordering only): ${esc(f.triage)}</p>` : ""
        }<p class="muted">re-check: <code>rolegraph verify --id ${esc(f.id)}</code></p></details></td></tr>`,
    )
    .join("")}</tbody></table></div>`;
}

function graphs(list: Graph[]): string {
  if (!list.length) return `<p class="muted">No role graphs yet: run <code>rolegraph explore</code>.</p>`;
  return list
    .map(
      (g) =>
        `<details class="graph"><summary><b>${esc(g.role)}</b> — ${g.states.length} states, ${g.states.reduce((n, s) => n + s.actions.length, 0)} actions</summary><ul>${g.states
          .map(
            (s) =>
              `<li><code>${esc(s.url)}</code> <span class="muted">${esc(s.route)}${s.transient ? " · transient" : ""}</span><ul>${s.actions
                .map((a) => `<li class="o-${esc(a.outcome)}">${esc(a.kind)} “${esc(a.name)}” — ${esc(a.skipped ? `skipped: ${a.skipped}` : a.outcome)}${a.apiCalls.length ? ` <span class="muted">${esc(a.apiCalls.map((c) => `${c.method} ${c.path} → ${c.status}`).join(", "))}</span>` : ""}</li>`)
                .join("")}</ul></li>`,
          )
          .join("")}</ul></details>`,
    )
    .join("");
}

/** A self-contained HTML report (no scripts, no network): verdict, coverage, findings, the matrix, role graphs. */
export function buildHtmlReport(r: HtmlReportInput): string {
  const open = r.state.findings.filter((f) => f.status === "open");
  const fixed = r.state.findings.filter((f) => f.status === "fixed");
  const rank = { high: 0, medium: 1, low: 2 } as const;
  open.sort((a, b) => rank[a.severity] - rank[b.severity] || (a.id < b.id ? -1 : 1));
  const cov = r.state.coverage;
  const stat = (label: string, v?: { a: number; b: number }) => `<div class="stat"><span>${esc(label)}</span><b>${v ? `${v.a} / ${v.b}` : "—"}</b></div>`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>RoleGraph report — ${r.gate.passed ? "passed" : "failed"}</title>
<style>
:root{color-scheme:light dark;--bg:#fff;--fg:#1b1d24;--mut:#667;--line:#dde;--ok:#1d7a46;--bad:#c22d3a;--warn:#a86200;--soft:#f4f5f8}
@media (prefers-color-scheme:dark){:root{--bg:#111318;--fg:#e6e8ee;--mut:#8a90a0;--line:#2a2e38;--ok:#4cc38a;--bad:#ff6b78;--warn:#ffb050;--soft:#1a1d24}}
body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.5 system-ui,sans-serif}main{max-width:1200px;margin:0 auto;padding:24px}
h1{font-size:22px;margin:0 0 4px}h2{font-size:17px;margin:32px 0 8px;border-bottom:1px solid var(--line);padding-bottom:4px}
.verdict{padding:14px 18px;border-radius:10px;border:2px solid var(--bad);margin:16px 0}.verdict.pass{border-color:var(--ok)}.verdict b{font-size:18px}
.muted{color:var(--mut)}code{font:12px ui-monospace,monospace;background:var(--soft);padding:1px 4px;border-radius:4px}
.stats{display:flex;flex-wrap:wrap;gap:10px}.stat{background:var(--soft);border-radius:8px;padding:8px 12px;min-width:140px}.stat span{display:block;color:var(--mut);font-size:12px}.stat b{font-size:16px}
.scroll{overflow-x:auto}table{border-collapse:collapse;width:100%}th,td{border:1px solid var(--line);padding:4px 8px;text-align:left;vertical-align:top}
.matrix td{text-align:center;white-space:nowrap;font:12px ui-monospace,monospace}.matrix th.ep{font:12px ui-monospace,monospace;white-space:nowrap}
td.allow{color:var(--ok)}td.deny{color:var(--mut)}td.leak{background:var(--bad);color:#fff;font-weight:600}td.err{color:var(--bad);font-weight:600}td.unk{color:var(--warn)}td.none{color:var(--mut)}
tr.sev-high td:first-child{color:var(--bad);font-weight:600}tr.sev-medium td:first-child{color:var(--warn)}summary{cursor:pointer}
.graph{margin:6px 0}.graph ul{margin:4px 0;padding-left:20px}.o-error{color:var(--bad)}.o-blocked{color:var(--warn)}.o-not_run{color:var(--mut)}
</style></head><body><main>
<h1>RoleGraph report</h1>
<p class="muted">Generated ${esc(r.generatedAt)} · the verdict is computed by code; LLM text, if any, is advisory.</p>
<div class="verdict ${r.gate.passed ? "pass" : ""}"><b>Gate ${r.gate.passed ? "passed" : "failed"}</b> (exit ${r.gate.exitCode})${
    r.gate.reasons.length ? `<ul>${r.gate.reasons.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : ""
  }<div class="muted">approval: ${esc(r.approval)}${r.gate.waived ? ` · ${r.gate.waived} open finding(s) waived (waivers.yaml)` : ""}</div></div>
<h2>Coverage</h2><div class="stats">${stat("routes visited", cov.routes && { a: cov.routes.visited, b: cov.routes.total })}${stat("endpoint cells checked", cov.endpoints && { a: cov.endpoints.checked, b: cov.endpoints.total })}${stat(
    "graph actions executed",
    cov.actions && { a: cov.actions.covered, b: cov.actions.total },
  )}${stat("lifecycle transitions", cov.transitions && { a: cov.transitions.covered, b: cov.transitions.total })}${stat("open findings", { a: open.length, b: r.state.findings.length })}</div>
<h2>Open findings (${open.length})</h2>${findings(open)}
<h2>Role × endpoint matrix</h2><p class="muted">Each cell: expected access and the HTTP status the role got. Hover for the source of the expectation.</p>${matrix(r.state.matrix, r.roles)}
<h2>Role graphs</h2>${graphs(r.graphs)}
${r.inventory ? `<h2>Inventory</h2><p>${r.inventory.routes.length} routes, ${r.inventory.endpoints.length} endpoints, ${r.inventory.serverActions.length} server actions.</p>` : ""}
<h2>Fixed findings (${fixed.length})</h2>${findings(fixed)}
</main></body></html>
`;
}
