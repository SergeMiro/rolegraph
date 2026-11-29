// Renders site/data/run.json (written by `node scripts/site-data.ts`) — every number here comes from a real run.
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const $ = (id) => document.getElementById(id);
// long ids and paths wrap after / : # instead of mid-word
const brk = (s) => esc(s).replace(/(\/(?!:)|(?<!\/):|#)/g, "$1<wbr>");
const json = (v) => JSON.stringify(v, null, 2);
const dur = (ms) => (ms >= 60000 ? `${(ms / 60000).toFixed(1)}m` : `${(ms / 1000).toFixed(1)}s`);

const data = await (await fetch("data/run.json")).json();
const b = data.before;
const cov = b.status.coverage;
const tests = data.transcript.find((t) => t.cmd === "rolegraph test")?.out;

for (const btn of document.querySelectorAll("[data-copy]")) {
  btn.addEventListener("click", async () => {
    await navigator.clipboard.writeText($(btn.dataset.copy).textContent);
    btn.textContent = "Copied";
    setTimeout(() => (btn.textContent = "Copy"), 1500);
  });
}

// hero terminal: the verdict before and after
const byType = Object.entries(b.status.byType).map(([t, n]) => `${t} ×${n}`).join(" · ");
const fixes = data.agent.filter((s) => s.step === "fix").length;
const verified = data.agent.filter((s) => s.step === "verify");
$("hero-term").innerHTML = [
  `<div><span class="p">$</span> npx rolegraph ci</div>`,
  `<div class="k">  ${cov.routes.visited}/${cov.routes.total} routes · ${cov.endpoints.checked} matrix cells · ${tests?.total ?? "?"} tests</div>`,
  `<div class="bad">  ✗ gate failed · ${b.gate.open} open · exit ${b.gate.exitCode}</div>`,
  `<div class="k">  ${esc(byType)}</div>`,
  `<div class="gap"></div>`,
  `<div><span class="p">$</span> npx rolegraph next <span class="k"># the agent fixes ${fixes} things</span></div>`,
  `<div><span class="p">$</span> npx rolegraph verify --id … <span class="k">×${verified.length}</span></div>`,
  `<div class="good">  ✓ ${verified.filter((s) => /→ fixed$/.test(s.detail)).length}/${verified.length} fixed</div>`,
  `<div class="gap"></div>`,
  `<div><span class="p">$</span> npx rolegraph ci</div>`,
  `<div class="${data.after.gate.passed ? "good" : "bad"}">  ${data.after.gate.passed ? "✓ gate passed" : "✗ gate failed"} · ${data.after.gate.open} open · exit ${data.after.gate.exitCode}</div>`,
].join("");

const stat = (value, label, cls = "") => `<div class="stat ${cls}"><b>${esc(value)}</b><span>${esc(label)}</span></div>`;
$("stats").innerHTML = [
  stat(`${cov.routes.visited}/${cov.routes.total}`, "routes visited"),
  stat(`${cov.actions.covered}/${cov.actions.total}`, "UI actions tested"),
  stat(`${cov.endpoints.checked}`, "role × endpoint checks"),
  tests ? stat(tests.total, `generated tests, ${tests.failed} failing`) : "",
  stat(b.gate.open, "findings in the first run", "bad"),
  stat(data.after.gate.passed ? "passed" : "failed", "gate after the fixes", data.after.gate.passed ? "good" : "bad"),
].join("");

$("spec").textContent = data.spec;
$("run-meta").textContent = `${dur(data.durationMs)} total · ${data.browser}`;

// terminal
$("terminal").innerHTML = data.transcript
  .map(
    (t, i) =>
      `<button class="cmd" type="button" aria-expanded="false" aria-controls="out${i}"><span><span class="p">$</span> ${brk(t.cmd)}</span><span class="ms${t.ms > 60000 ? " slow" : ""}">${dur(t.ms)}</span></button><pre class="out" id="out${i}" hidden>${esc(json(t.out))}</pre>`,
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
let mermaid;
let renderSeq = 0;
let showNav = false;
let currentRole;
/** Links that most states share (the site menu) are folded into one line, so the real flows stay readable. */
function foldNav(src) {
  const lines = src.trimEnd().split("\n");
  const edge = /^ {2}(s\d+) (-->|-\.->)\|"([^"]*)"\| (s\d+)$/;
  const states = lines.filter((l) => /^ {2}s\d+\[/.test(l)).length;
  const count = new Map();
  for (const l of lines) {
    const m = edge.exec(l);
    if (m && m[2] === "-->") count.set(`${m[3]}→${m[4]}`, (count.get(`${m[3]}→${m[4]}`) ?? 0) + 1);
  }
  const nav = new Set([...count].filter(([, n]) => states >= 4 && n >= Math.max(3, states / 2)).map(([k]) => k));
  const kept = lines.filter((l) => {
    const m = edge.exec(l);
    return !m || m[2] !== "-->" || !nav.has(`${m[3]}→${m[4]}`);
  });
  return { src: kept.join("\n") + "\n", nav: [...new Set([...nav].map((k) => k.split("→")[0]))].sort() };
}
/** Parallel edges (same source, target and style) become one edge: "form X" once, then each [field=value] variant. */
function mergeEdges(src) {
  const edge = /^ {2}(s\d+) (-->|-\.->)\|"([^"]*)"\| (s\d+)$/;
  const groups = new Map();
  const out = [];
  for (const l of src.split("\n")) {
    const m = edge.exec(l);
    if (!m) {
      out.push(l);
      continue;
    }
    const k = `${m[1]} ${m[2]} ${m[4]}`;
    if (!groups.has(k)) out.push(k);
    groups.set(k, [...(groups.get(k) ?? []), m[3]]);
  }
  return out
    .map((l) => {
      const labels = groups.get(l);
      if (!labels) return l;
      const [from, arrow, to] = l.split(" ");
      const heads = [...new Set(labels.map((x) => x.replace(/ \[.*$/, "")))];
      const tails = labels.map((x) => /\[.*$/.exec(x)?.[0]).filter(Boolean);
      return `  ${from} ${arrow}|"${(heads.length === 1 ? [heads[0], ...tails] : labels).join("<br/>")}"| ${to}`;
    })
    .join("\n");
}
async function showRole(role) {
  currentRole = role;
  for (const t of $("role-tabs").children) t.setAttribute("aria-selected", String(t.dataset.role === role));
  const g = data.graphs.find((x) => x.role === role);
  const folded = foldNav(g.mermaid);
  $("nav-note").innerHTML = folded.nav.length
    ? `Menu links on most pages (${esc(folded.nav.join(", "))}) are ${showNav ? "shown" : "folded"}.<button type="button" id="nav-toggle">${showNav ? "Fold" : "Show"} them</button>`
    : "";
  $("graph").textContent = "Rendering…";
  try {
    mermaid ??= (await import("https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.esm.min.mjs")).default;
    mermaid.initialize({
      startOnLoad: false,
      theme: "base",
      themeVariables: { darkMode: true, background: "#0f1420", primaryColor: "#182131", primaryTextColor: "#e8edf5", primaryBorderColor: "#3d4d6d", lineColor: "#7d8aa3", edgeLabelBackground: "#0f1420", fontFamily: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif", fontSize: "14px" },
      securityLevel: "strict",
      flowchart: { htmlLabels: true, curve: "basis", nodeSpacing: 40, rankSpacing: 60 },
      maxEdges: 2000,
    });
    // a node shows its route and the concrete URL; say it once when they are equal
    // and break "form X [field=value]" edge labels explicitly: mermaid mis-measures labels it wraps itself, so they overlap
    const src = mergeEdges(showNav ? g.mermaid : folded.src).replace(/\["([^"<]*)<br\/>\1"\]/g, '["$1"]').replace(/\|"([^"]*?) \[/g, '|"$1<br/>[');
    const { svg } = await mermaid.render(`g${++renderSeq}`, src);
    $("graph").innerHTML = svg;
    // keep labels readable: natural size up to 1100px, scroll on small screens instead of shrinking
    const el = $("graph").querySelector("svg");
    const natural = el.viewBox.baseVal?.width || 800;
    el.style.maxWidth = "none";
    el.style.width = `${Math.min(natural, 1100)}px`;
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
  .map((g) => `<button type="button" role="tab" data-role="${esc(g.role)}">${esc(g.role)}<span class="n">${g.states.length}</span></button>`)
  .join("");
$("role-tabs").addEventListener("click", (e) => {
  const t = e.target.closest("[data-role]");
  if (t) showRole(t.dataset.role);
});
$("nav-note").addEventListener("click", (e) => {
  if (e.target.id !== "nav-toggle") return;
  showNav = !showNav;
  showRole(currentRole);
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
          `<tr><th scope="row" title="${esc(`${r.kind === "page" ? "page" : r.method} ${r.path}`)}"><span class="m">${r.kind === "page" ? "page" : esc(r.method)}</span>${brk(r.path)}</th>${roles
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
const filters = [["all", "All"], ["api", "API"], ["page", "Pages"], ["leaks", "Leaks only"]];
$("matrix-filters").innerHTML = filters.map(([k, l]) => `<button type="button" data-f="${k}" aria-pressed="${k === filter}">${l}</button>`).join("");
$("matrix-filters").addEventListener("click", (e) => {
  const t = e.target.closest("[data-f]");
  if (!t) return;
  filter = t.dataset.f;
  for (const x of $("matrix-filters").children) x.setAttribute("aria-pressed", String(x.dataset.f === filter));
  renderMatrix();
});
renderMatrix();
$("owner-list").innerHTML = b.matrix
  .filter((c) => c.kind === "horizontal")
  .map((c) => {
    const leak = cellClass(c) === "leak";
    return `<div class="own${leak ? " leak" : ""}"><code>${esc(c.method)} ${esc(c.url)}</code><div class="r"><span>second ${esc(c.role)} · expected ${esc(c.expected)}</span><b>${leak ? `LEAK ${c.actual}` : `✗ ${c.actual}`}</b></div></div>`;
  })
  .join("");

// findings
$("findings-list").innerHTML = b.next.findings
  .map((f) => {
    const full = b.findings.find((x) => x.id === f.id) ?? f;
    const lines = (full.detail ?? "").split("\n").filter((l) => l.trim());
    const why = (lines[0] ?? "").replace(/^Error:\s*/, "");
    const more = lines.length > 1 ? `<details><summary>Details</summary><pre>${esc(full.detail)}</pre></details>` : "";
    return `<article class="finding ${esc(full.severity)}"><div class="badges"><span class="badge">${esc(full.type)}</span><span class="badge ${esc(full.severity)}">${esc(full.severity)}</span>${full.role ? `<span class="badge">${esc(full.role)}</span>` : ""}</div><div class="t">${esc(full.title.replace(/ \([0-9a-f]{6}\)/, ""))}</div><div class="id">${brk(full.id)}</div>${why ? `<div class="why">${esc(why)}</div>` : ""}${more}<div class="then">$ rolegraph verify --id ${brk(full.id)}</div></article>`;
  })
  .join("");

// agent loop
const fixList = data.agent.filter((s) => s.step === "fix");
$("agent-loop").innerHTML = `
  <div class="stage"><h3>1 · Fix <small>${fixList.length} changes</small></h3><ul>${fixList.map((s) => `<li>${esc(s.detail)}</li>`).join("")}</ul></div>
  <div class="stage verify"><h3>2 · Verify <small>${verified.filter((s) => /→ fixed$/.test(s.detail)).length}/${verified.length} closed</small></h3><ul>${verified
    .map((s) => `<li class="${/→ fixed$/.test(s.detail) ? "" : "open"}">${brk(s.detail.replace(/ → \w+$/, ""))}</li>`)
    .join("")}</ul></div>
  <div class="stage gate"><h3>3 · Gate</h3><p>A clean CI run: state.json deleted, everything rebuilt, the approval lock recomputed.</p><div class="big ${data.after.gate.passed ? "pass" : "fail"}">${data.after.gate.passed ? "PASSED" : "FAILED"}</div><p>exit ${data.after.gate.exitCode} · ${data.after.gate.open} open</p></div>`;
const verdict = (id, g, label) => {
  $(id).className = `verdict ${g.passed ? "pass" : "fail"}`;
  $(id).innerHTML = `<b>${g.passed ? "✓ GATE PASSED" : "✗ GATE FAILED"}</b><span>${esc(label)} · exit ${g.exitCode} · ${g.open} open${esc(g.reasons.filter((r) => !/open finding/.test(r)).map((r) => ` · ${r}`).join(""))}</span>`;
};
verdict("verdict-before", b.gate, "first run");
verdict("verdict-after", data.after.gate, "after the fixes");

$("footer").innerHTML = `Recorded ${esc(new Date(data.recordedAt).toUTCString())} from commit <code>${esc(data.commit)}</code> (v${esc(data.version)}) in ${dur(data.durationMs)} ·
  browser: ${esc(data.browser)} · LLM: ${esc(data.llm)}.<br>Regenerate with <code>node scripts/site-data.ts</code> · MIT License · <a href="https://github.com/SergeMiro/rolegraph">github.com/SergeMiro/rolegraph</a>`;

await showRole(data.graphs.find((g) => g.role === "client")?.role ?? data.graphs[0].role);
