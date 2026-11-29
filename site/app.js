// Renders site/data/run.json (written by `node scripts/site-data.ts`) — every number here comes from a real run.
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const $ = (id) => document.getElementById(id);
const json = (v) => JSON.stringify(v, null, 2);

const data = await (await fetch("data/run.json")).json();
const b = data.before;
const cov = b.status.coverage;
const tests = data.transcript.find((t) => t.cmd === "rolegraph test")?.out;

// copy buttons
for (const btn of document.querySelectorAll("[data-copy]")) {
  btn.addEventListener("click", async () => {
    await navigator.clipboard.writeText($(btn.dataset.copy).textContent);
    btn.textContent = "Copied";
    setTimeout(() => (btn.textContent = "Copy"), 1500);
  });
}

// hero stats
const stat = (value, label, cls = "") => `<div class="stat ${cls}"><b>${esc(value)}</b><span>${esc(label)}</span></div>`;
$("stats").innerHTML = [
  stat(`${cov.routes.visited}/${cov.routes.total}`, "routes visited"),
  stat(`${cov.actions.covered}/${cov.actions.total}`, "UI actions executed"),
  stat(`${cov.endpoints.checked}/${cov.endpoints.total}`, "role × endpoint cells"),
  tests ? stat(tests.total, `generated tests, ${tests.failed} failing`) : "",
  stat(b.gate.open, "findings in the first run", "bad"),
  stat(data.after.gate.passed ? "passed" : "failed", "gate after the agent's fixes", data.after.gate.passed ? "good" : "bad"),
].join("");

$("spec").textContent = data.spec;

// terminal
$("terminal").innerHTML = data.transcript
  .map(
    (t, i) => `<button class="cmd" type="button" aria-expanded="false" aria-controls="out${i}"><span><span class="p">$</span> ${esc(t.cmd)}</span><span class="ms">${(t.ms / 1000).toFixed(1)}s</span></button><pre class="out" id="out${i}" hidden>${esc(json(t.out))}</pre>`,
  )
  .join("");
$("terminal").addEventListener("click", (e) => {
  const btn = e.target.closest(".cmd");
  if (!btn) return;
  const out = $(btn.getAttribute("aria-controls"));
  out.hidden = !out.hidden;
  btn.setAttribute("aria-expanded", String(!out.hidden));
});

// role graphs
const mermaid = (await import("https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.esm.min.mjs")).default;
mermaid.initialize({ startOnLoad: false, theme: "default", securityLevel: "strict", flowchart: { htmlLabels: true }, maxEdges: 2000 });
let renderSeq = 0;
let showNav = false;
let currentRole;
/** Links that most states share (the site menu) are folded into one line, so the real flows stay readable. */
function foldNav(src) {
  const lines = src.trimEnd().split("\n");
  const edge = /^ {2}(s\d+) (-->|-\.->)\|"([^"]*)"\| (s\d+)$/;
  const states = lines.filter((l) => /^ {2}s\d+\[/.test(l)).length;
  const from = new Map();
  for (const l of lines) {
    const m = edge.exec(l);
    if (!m || m[2] !== "-->") continue;
    const key = `${m[3]}→${m[4]}`;
    from.set(key, (from.get(key) ?? 0) + 1);
  }
  const nav = new Set([...from].filter(([, n]) => states >= 4 && n >= Math.max(3, states / 2)).map(([k]) => k));
  const kept = lines.filter((l) => {
    const m = edge.exec(l);
    return !m || m[2] !== "-->" || !nav.has(`${m[3]}→${m[4]}`);
  });
  return { src: kept.join("\n") + "\n", nav: [...new Set([...nav].map((k) => k.split("→")[0]))].sort() };
}
async function showRole(role) {
  currentRole = role;
  for (const t of $("role-tabs").children) t.setAttribute("aria-selected", String(t.dataset.role === role));
  const g = data.graphs.find((x) => x.role === role);
  const folded = foldNav(g.mermaid);
  $("graph").textContent = "Rendering…";
  $("nav-note").innerHTML = folded.nav.length
    ? `Menu links on most pages (${esc(folded.nav.join(", "))}) are ${showNav ? "shown" : "hidden"}. <button type="button" id="nav-toggle">${showNav ? "Hide" : "Show"} them</button>`
    : "";
  try {
    const { svg } = await mermaid.render(`g${++renderSeq}`, showNav ? g.mermaid : folded.src);
    $("graph").innerHTML = svg;
  } catch (err) {
    $("graph").innerHTML = `<pre>${esc(g.mermaid)}</pre>`;
    console.error(err);
  }
  $("states").innerHTML = g.states
    .map(
      (s) =>
        `<div class="state"><h4>${esc(s.route)} <span class="kind">${esc(s.url)} · ${s.id}${s.transient ? " · transient" : ""}</span></h4><ul>${s.actions
          .map((a) => {
            const cls = a.outcome === "error" ? "err" : a.outcome === "blocked" ? "blk" : "";
            return `<li class="${cls}">${esc(a.kind)} <b>${esc(a.name)}</b> — ${esc(a.skipped ? "skipped" : a.outcome)}${a.calls.length ? ` · ${esc(a.calls.join(", "))}` : ""}</li>`;
          })
          .join("")}</ul></div>`,
    )
    .join("");
}
$("role-tabs").innerHTML = data.graphs
  .map((g) => `<button type="button" role="tab" data-role="${esc(g.role)}">${esc(g.role)} <span class="kind">${g.states.length} states</span></button>`)
  .join("");
$("nav-note").addEventListener("click", (e) => {
  if (e.target.id !== "nav-toggle") return;
  showNav = !showNav;
  showRole(currentRole);
});
$("role-tabs").addEventListener("click", (e) => {
  const t = e.target.closest("[data-role]");
  if (t) showRole(t.dataset.role);
});

// matrix
const leakIds = new Set(b.findings.filter((f) => f.type === "api_leak").map((f) => f.id));
const roles = ["anonymous", ...data.roles.filter((r) => r !== "anonymous")];
function cellClass(c) {
  // a leak finding exists for this role/method/path and this cell let a denied request through
  if (leakIds.has(`api_leak:${c.role}:${c.method}:${c.path}`) && c.expected === "deny" && c.actual < 300) return "leak";
  if (c.actual >= 500) return "error";
  return c.expected === "allow" ? "allow" : "deny";
}
const cellText = (c, cls) => (cls === "leak" ? `LEAK ${c.actual}` : `${c.expected === "allow" ? "✓" : "✗"} ${c.actual}`);
const cellTitle = (c) => `${c.role} ${c.method} ${c.url ?? c.path}: expected ${c.expected} (${c.source}), got ${c.actual}`;
let filter = "all";
function renderMatrix() {
  const rows = new Map();
  for (const c of b.matrix) {
    if (c.kind === "horizontal") continue;
    const key = `${c.kind}|${c.method}|${c.path}`;
    if (!rows.has(key)) rows.set(key, { kind: c.kind, method: c.method, path: c.path, cells: {} });
    rows.get(key).cells[c.role] = c;
  }
  const list = [...rows.values()]
    .filter((r) => filter === "all" || (filter === "api" && r.kind === "vertical") || (filter === "page" && r.kind === "page") || (filter === "leaks" && Object.values(r.cells).some((c) => cellClass(c) === "leak")))
    .sort((x, y) => (x.kind === y.kind ? x.path.localeCompare(y.path) || x.method.localeCompare(y.method) : x.kind === "vertical" ? -1 : 1));
  $("matrix-table").innerHTML =
    `<thead><tr><th scope="col">${list.length} rows</th>${roles.map((r) => `<th scope="col">${esc(r)}</th>`).join("")}</tr></thead><tbody>` +
    list
      .map(
        (r) =>
          `<tr><th scope="row">${r.kind === "page" ? '<span class="kind">page</span> ' : `<span class="kind">${esc(r.method)}</span> `}${esc(r.path)}</th>${roles
            .map((role) => {
              const c = r.cells[role];
              if (!c) return `<td class="c na">—</td>`;
              const cls = cellClass(c);
              return `<td class="c ${cls}" title="${esc(cellTitle(c))}">${esc(cellText(c, cls))}</td>`;
            })
            .join("")}</tr>`,
      )
      .join("") +
    "</tbody>";
}
const filters = [["all", "All"], ["api", "API endpoints"], ["page", "Pages"], ["leaks", "Leaks only"]];
$("matrix-filters").innerHTML = filters.map(([k, l]) => `<button type="button" data-f="${k}" aria-pressed="${k === filter}">${l}</button>`).join("");
$("matrix-filters").addEventListener("click", (e) => {
  const t = e.target.closest("[data-f]");
  if (!t) return;
  filter = t.dataset.f;
  for (const x of $("matrix-filters").children) x.setAttribute("aria-pressed", String(x.dataset.f === filter));
  renderMatrix();
});
renderMatrix();
const owner = b.matrix.filter((c) => c.kind === "horizontal");
$("owner-table").innerHTML =
  `<thead><tr><th scope="col">role</th><th scope="col">request</th><th scope="col">expected</th><th scope="col">actual</th></tr></thead><tbody>` +
  owner
    .map((c) => {
      const cls = cellClass(c);
      return `<tr><td>second ${esc(c.role)}</td><td><code>${esc(c.method)} ${esc(c.url)}</code></td><td>${esc(c.expected)}</td><td class="c ${cls}">${esc(cls === "leak" ? `LEAK ${c.actual}` : c.actual)}</td></tr>`;
    })
    .join("") +
  "</tbody>";

// findings
const verdict = (g, label) =>
  `<b>${g.passed ? "GATE PASSED" : "GATE FAILED"}</b> · exit ${g.exitCode} · ${esc(label)}${g.reasons.length ? `<br>${esc(g.reasons.join(" · "))}` : ""}`;
$("verdict-before").className = `verdict ${b.gate.passed ? "pass" : "fail"}`;
$("verdict-before").innerHTML = verdict(b.gate, "first run");
$("findings-list").innerHTML = b.next.findings
  .map((f) => {
    const full = b.findings.find((x) => x.id === f.id) ?? f;
    return `<article class="finding ${esc(full.severity)}"><div><span class="badge">${esc(full.type)}</span><span class="badge">${esc(full.severity)}</span>${full.role ? `<span class="badge">${esc(full.role)}</span>` : ""}</div><div class="t">${esc(full.title)}</div><div class="id">${esc(full.id)}</div>${full.detail ? `<div class="d">${esc(full.detail)}</div>` : ""}<div class="then">→ ${esc(f.then)}</div></article>`;
  })
  .join("");

// agent loop
$("agent-log").innerHTML = data.agent
  .map((s) => {
    const cls = s.step === "fix" ? "fix" : /→ fixed|passed/.test(s.detail) ? "fixed" : s.step === "verify" || s.step === "gate" ? "open" : "";
    return `<li class="${cls}">${esc(s.step)}: ${esc(s.detail)}</li>`;
  })
  .join("");
$("verdict-after").className = `verdict ${data.after.gate.passed ? "pass" : "fail"}`;
$("verdict-after").innerHTML = verdict(data.after.gate, "clean CI run after the fixes (state.json deleted, everything rebuilt)");

$("footer").innerHTML = `Recorded ${esc(new Date(data.recordedAt).toUTCString())} from commit <code>${esc(data.commit)}</code> (v${esc(data.version)}) in ${(data.durationMs / 60000).toFixed(1)} min ·
  browser: ${esc(data.browser)} · LLM: ${esc(data.llm)}.<br>Regenerate with <code>node scripts/site-data.ts</code>. MIT License · <a href="https://github.com/SergeMiro/rolegraph">github.com/SergeMiro/rolegraph</a>`;

await showRole(data.graphs.find((g) => g.role === "client")?.role ?? data.graphs[0].role);
