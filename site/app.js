// Renders site/data/run.json (written by `node scripts/site-data.ts`) — every number here comes from a real run.
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const $ = (id) => document.getElementById(id);
// long ids and paths wrap after / : # instead of mid-word
const brk = (s) => esc(s).replace(/(\/(?!:)|(?<!\/):|#)/g, "$1<wbr>");
const json = (v) => JSON.stringify(v, null, 2);
const dur = (ms) => (ms >= 60000 ? `${(ms / 60000).toFixed(1)}m` : `${(ms / 1000).toFixed(1)}s`);

import { PAGE, UI, pickLang } from "./i18n.js";

const lang = pickLang();
const t = UI[lang];
document.documentElement.lang = lang;
if (PAGE[lang]) {
  document.title = PAGE[lang].title;
  for (const el of document.querySelectorAll("[data-i18n]")) el.innerHTML = PAGE[lang][el.dataset.i18n] ?? el.innerHTML;
}
$("lang").value = lang;
$("lang").addEventListener("change", (e) => {
  const url = new URL(location.href);
  url.searchParams.set("lang", e.target.value);
  location.href = url.href;
});

const data = await (await fetch("data/run.json")).json();
const b = data.before;
const cov = b.status.coverage;
const tests = data.transcript.find((t) => t.cmd === "rolegraph test")?.out;

for (const btn of document.querySelectorAll("[data-copy]")) {
  btn.addEventListener("click", async () => {
    await navigator.clipboard.writeText($(btn.dataset.copy).textContent);
    btn.textContent = t.copied;
    setTimeout(() => (btn.textContent = t.copy), 1500);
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
  `<div><span class="p">$</span> npx rolegraph next <span class="k">${esc(t.agentFixes(fixes))}</span></div>`,
  `<div><span class="p">$</span> npx rolegraph verify --id … <span class="k">×${verified.length}</span></div>`,
  `<div class="good">  ✓ ${verified.filter((s) => /→ fixed$/.test(s.detail)).length}/${verified.length} fixed</div>`,
  `<div class="gap"></div>`,
  `<div><span class="p">$</span> npx rolegraph ci</div>`,
  `<div class="${data.after.gate.passed ? "good" : "bad"}">  ${data.after.gate.passed ? "✓ gate passed" : "✗ gate failed"} · ${data.after.gate.open} open · exit ${data.after.gate.exitCode}</div>`,
].join("");

const stat = (value, label, cls = "") => `<div class="stat ${cls}"><b>${esc(value)}</b><span>${esc(label)}</span></div>`;
$("stats").innerHTML = [
  stat(`${cov.routes.visited}/${cov.routes.total}`, t.routesVisited),
  stat(`${cov.actions.covered}/${cov.actions.total}`, t.actionsTested),
  stat(`${cov.endpoints.checked}`, t.checks),
  tests ? stat(tests.total, t.tests(tests.failed)) : "",
  stat(b.gate.open, t.firstFindings, "bad"),
  stat(data.after.gate.passed ? t.passed : t.failed, t.gateAfter, data.after.gate.passed ? "good" : "bad"),
].join("");

$("spec").textContent = data.spec;
$("run-meta").textContent = `${dur(data.durationMs)} ${t.total} · ${data.browser}`;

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

// role maps: cards for pages, arrows for transitions, drawn without a graph library
const EDGE = /^ {2}s(\d+) (-->|-\.->)\|"([^"]*)"\| s(\d+)$/;
function parseEdges(g) {
  const edges = [];
  for (const l of g.mermaid.split("\n")) {
    const m = EDGE.exec(l);
    if (!m) continue;
    const p = /^(form )?(.*?)(?: (\[.*\]))?(?: ([✗⊘]))?$/.exec(m[3]);
    edges.push({ a: +m[1], b: +m[4], fail: m[2] === "-.->", form: !!p[1], name: p[2], variant: p[3] ?? "", mark: p[4] ?? "" });
  }
  return edges;
}
/** Links most pages share (the site menu) become one strip; parallel transitions merge into one arrow. */
function roleModel(g) {
  const n = g.states.length;
  const edges = parseEdges(g);
  const count = new Map();
  for (const e of edges) if (e.a !== e.b && !e.form) count.set(`${e.name}→${e.b}`, (count.get(`${e.name}→${e.b}`) ?? 0) + 1);
  const isMenu = (e) => n >= 4 && e.a !== e.b && !e.form && !e.fail && count.get(`${e.name}→${e.b}`) >= Math.max(3, n / 2);
  const menu = [...new Map(edges.filter(isMenu).map((e) => [`${e.name}→${e.b}`, e])).values()].sort((x, y) => x.name.localeCompare(y.name));
  const groups = new Map();
  for (const e of edges.filter((x) => !isMenu(x))) {
    const k = `${e.a}|${e.b}|${e.fail}`;
    const gr = groups.get(k) ?? { a: e.a, b: e.b, fail: e.fail, items: [] };
    let it = gr.items.find((x) => x.name === e.name && x.form === e.form && x.mark === e.mark);
    if (!it) gr.items.push((it = { name: e.name, form: e.form, mark: e.mark, variants: [] }));
    if (e.variant) it.variants.push(e.variant);
    groups.set(k, gr);
  }
  const all = [...groups.values()];
  const links = all.filter((e) => e.a !== e.b);
  // lanes: connected groups of pages, ranked by distance from their entry pages
  const touched = [...new Set(links.flatMap((e) => [e.a, e.b]))].sort((x, y) => x - y);
  const rank = new Map();
  const lanes = [];
  for (const start of touched) {
    if (rank.has(start)) continue;
    const comp = new Set([start]);
    for (let grew = true; grew; ) {
      grew = false;
      for (const e of links) {
        if (comp.has(e.a) === comp.has(e.b)) continue;
        comp.add(e.a).add(e.b);
        grew = true;
      }
    }
    const inner = links.filter((e) => comp.has(e.a));
    const order = [...comp].sort((x, y) => x - y);
    // longest path over forward edges, so a page sits right of every page that leads to it; back edges (cycles) are ignored
    const back = new Set();
    const state = new Map();
    const dfs = (v) => {
      state.set(v, 1);
      for (const e of inner) {
        if (e.a !== v) continue;
        if (state.get(e.b) === 1) back.add(e);
        else if (!state.has(e.b)) dfs(e.b);
      }
      state.set(v, 2);
    };
    for (const v of [...order.filter((v) => !inner.some((e) => e.b === v)), ...order]) if (!state.has(v)) dfs(v);
    for (const v of order) rank.set(v, 0);
    for (let k = 0; k < order.length; k++) for (const e of inner) if (!back.has(e)) rank.set(e.b, Math.max(rank.get(e.b), rank.get(e.a) + 1));
    const cols = [];
    for (const v of order) (cols[rank.get(v)] ??= []).push(v);
    lanes.push({ cols: cols.filter(Boolean), links: inner });
  }
  const others = g.states.map((_, i) => i).filter((i) => !rank.has(i));
  return { menu, self: all.filter((e) => e.a === e.b), links, lanes, others, rank };
}
const itemHtml = (it) =>
  `<div class="it">${it.form ? `<em>form</em>` : ""}${esc(it.name)}${it.mark ? ` <b>${it.mark}</b>` : ""}</div>${it.variants.length ? `<div class="vars">${it.variants.map((v) => `<code>${esc(v)}</code>`).join("")}</div>` : ""}`;
function cardHtml(g, m, i) {
  const s = g.states[i];
  const self = m.self.filter((e) => e.a === i);
  const out = m.links.filter((e) => e.a === i);
  const bad = self.some((e) => e.fail) || out.some((e) => e.fail);
  const acts = self
    .flatMap((e) => e.items.map((it) => ({ ...it, fail: e.fail })))
    .map((it) => `<li class="${it.fail ? "bad" : it.mark === "⊘" ? "blk" : ""}"><i>${it.fail ? "✗" : it.mark === "⊘" ? "⊘" : "↻"}</i><div>${itemHtml({ ...it, mark: "" })}</div></li>`);
  const goes = out.map(
    (e) =>
      `<li class="go${e.fail ? " bad" : ""}"><i>→</i><div>${e.items.map((it) => `<div class="it">${it.form ? "<em>form</em>" : ""}${esc(it.name)}${it.variants.length > 1 ? ` <small>×${it.variants.length}</small>` : ""}</div>`).join("")}<span class="to">${esc(g.states[e.b].route)}</span></div></li>`,
  );
  return `<div class="node${bad ? " bad" : ""}" data-n="${i}"><div class="route">${brk(s.route)}${s.transient ? ` <span class="tag">${t.transient}</span>` : ""}</div>${s.url !== s.route ? `<div class="url">${esc(s.url)}</div>` : ""}${acts.length || goes.length ? `<ul class="${acts.length ? "" : "only-go"}">${acts.join("")}${goes.join("")}</ul>` : ""}</div>`;
}
let roleView;
function showRole(role) {
  for (const t of $("role-tabs").children) t.setAttribute("aria-selected", String(t.dataset.role === role));
  const g = data.graphs.find((x) => x.role === role);
  const m = roleModel(g);
  roleView = { g, m };
  const menu = m.menu.length
    ? `<div class="menu"><span>${t.menu}</span>${m.menu.map((e) => `<span class="chip" title="${esc(g.states[e.b].route)}">${esc(e.name)}</span>`).join("")}</div>`
    : "";
  const lanes = m.lanes
    .map(
      (l, li) =>
        `<div class="lane" data-lane="${li}"><svg class="wires" aria-hidden="true"></svg>${l.cols.map((c) => `<div class="col">${c.map((i) => cardHtml(g, m, i)).join("")}</div>`).join("")}<div class="elabels">${l.links
          .map((e, ei) => `<div class="elabel${e.fail ? " bad" : ""}" data-e="${ei}">${e.items.map(itemHtml).join("")}</div>`)
          .join("")}</div></div>`,
    )
    .join("");
  const others = m.others.length ? `<p class="others-h">${m.lanes.length ? t.otherPages : t.pages}</p><div class="others">${m.others.map((i) => cardHtml(g, m, i)).join("")}</div>` : "";
  $("graph").innerHTML = `${menu}<div class="lanes">${lanes}</div>${others}`;
  drawWires();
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
/** Positions arrows and their labels from the laid-out cards; on narrow screens the cards list their transitions instead. */
function drawWires() {
  if (!roleView) return;
  const { m } = roleView;
  const root = $("graph");
  // stack the cards when the map would not fit: arrows across a scrolled-off card help nobody
  if (root.clientWidth < 720 || !layoutWires(root, m)) {
    root.classList.add("stack");
    for (const lane of root.querySelectorAll(".lane")) lane.querySelector(".wires").innerHTML = "";
  }
}
function layoutWires(root, m) {
  root.classList.remove("stack");
  for (const lane of root.querySelectorAll(".lane")) {
    const l = m.lanes[+lane.dataset.lane];
    const svg = lane.querySelector(".wires");
    svg.innerHTML = "";
    const labels = [...lane.querySelectorAll(".elabel")];
    const span = (e) => m.rank.get(e.b) - m.rank.get(e.a);
    // each gap between columns is as wide as its widest label
    [...lane.querySelectorAll(".col")].forEach((col, k) => {
      const near = labels.filter((_, i) => span(l.links[i]) === 1 && m.rank.get(l.links[i].a) === k - 1).map((x) => x.offsetWidth);
      col.style.marginLeft = k ? `${Math.max(90, ...near) + 44}px` : "";
    });
    if (lane.scrollWidth > lane.parentElement.clientWidth + 1) return false;
    const up = l.links.filter((e) => span(e) > 1);
    const down = l.links.filter((e) => span(e) < 1);
    const lift = (list, k) => 0.75 * (44 + 30 * k) + Math.max(0, ...labels.filter((_, i) => list.includes(l.links[i])).map((x) => x.offsetHeight)) / 2 + 12;
    lane.style.paddingTop = up.length ? `${lift(up, up.length - 1)}px` : "";
    lane.style.paddingBottom = down.length ? `${lift(down, down.length - 1)}px` : "";
    const L = lane.getBoundingClientRect();
    const box = (i) => {
      const r = lane.querySelector(`.node[data-n="${i}"]`).getBoundingClientRect();
      return { l: r.left - L.left, r: r.right - L.left, t: r.top - L.top, b: r.bottom - L.top, cx: (r.left + r.right) / 2 - L.left, cy: (r.top + r.bottom) / 2 - L.top };
    };
    svg.setAttribute("width", lane.scrollWidth);
    svg.setAttribute("height", lane.scrollHeight);
    let paths = `<defs><marker id="ar${lane.dataset.lane}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="context-stroke"/></marker></defs>`;
    l.links.forEach((e, i) => {
      const a = box(e.a);
      const b = box(e.b);
      const s = span(e);
      let d;
      let x;
      let y;
      if (s === 1) {
        const dx = (b.l - a.r) / 2;
        d = `M${a.r} ${a.cy} C${a.r + dx} ${a.cy} ${b.l - dx} ${b.cy} ${b.l - 2} ${b.cy}`;
        [x, y] = [(a.r + b.l) / 2, (a.cy + b.cy) / 2];
      } else {
        const top = s > 1;
        const k = (top ? up : down).indexOf(e);
        const y1 = top ? a.t : a.b;
        const y2 = top ? b.t - 2 : b.b + 2;
        const yp = top ? Math.min(y1, y2) - 44 - 30 * k : Math.max(y1, y2) + 44 + 30 * k;
        const x1 = a.cx;
        const x2 = b.cx + (a.cx === b.cx ? 24 : 0);
        d = `M${x1} ${y1} C${x1} ${yp} ${x2} ${yp} ${x2} ${y2}`;
        [x, y] = [(x1 + x2) / 2 + (a.cx === b.cx ? 60 : 0), 0.125 * (y1 + y2) + 0.75 * yp];
      }
      paths += `<path class="wire${e.fail ? " bad" : ""}" data-e="${i}" d="${d}" marker-end="url(#ar${lane.dataset.lane})"/>`;
      labels[i].style.left = `${x - labels[i].offsetWidth / 2}px`;
      labels[i].style.top = `${y - labels[i].offsetHeight / 2}px`;
    });
    svg.innerHTML = paths;
  }
  return true;
}
new ResizeObserver(() => drawWires()).observe($("graph"));
// hovering a card highlights its arrows and neighbours
$("graph").addEventListener("mouseover", (e) => {
  const node = e.target.closest(".lane .node");
  const lane = node?.closest(".lane");
  for (const x of $("graph").querySelectorAll(".on")) x.classList.remove("on");
  for (const x of $("graph").querySelectorAll(".lane.focus")) x.classList.remove("focus");
  if (!node || !roleView) return;
  const n = +node.dataset.n;
  const links = roleView.m.lanes[+lane.dataset.lane].links;
  lane.classList.add("focus");
  node.classList.add("on");
  links.forEach((l, i) => {
    if (l.a !== n && l.b !== n) return;
    for (const x of lane.querySelectorAll(`[data-e="${i}"]`)) x.classList.add("on");
    lane.querySelector(`.node[data-n="${l.a === n ? l.b : l.a}"]`).classList.add("on");
  });
});
$("role-tabs").innerHTML = data.graphs
  .map((g) => `<button type="button" role="tab" data-role="${esc(g.role)}">${esc(g.role)}<span class="n">${g.states.length}</span></button>`)
  .join("");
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
    `<thead><tr><th scope="col">${t.rows(list.length)}</th>${roles.map((r) => `<th scope="col">${esc(r)}</th>`).join("")}</tr></thead><tbody>` +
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
const filters = ["all", "api", "page", "leaks"].map((k, i) => [k, t.filters[i]]);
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
    return `<div class="own${leak ? " leak" : ""}"><code>${esc(c.method)} ${esc(c.url)}</code><div class="r"><span>${esc(t.owner(c.role, t[c.expected] ?? c.expected))}</span><b>${leak ? `LEAK ${c.actual}` : `✗ ${c.actual}`}</b></div></div>`;
  })
  .join("");

// findings
$("findings-list").innerHTML = b.next.findings
  .map((f) => {
    const full = b.findings.find((x) => x.id === f.id) ?? f;
    const lines = (full.detail ?? "").split("\n").filter((l) => l.trim());
    const why = (lines[0] ?? "").replace(/^Error:\s*/, "");
    const more = lines.length > 1 ? `<details><summary>${t.details}</summary><pre>${esc(full.detail)}</pre></details>` : "";
    return `<article class="finding ${esc(full.severity)}"><div class="badges"><span class="badge">${esc(full.type)}</span><span class="badge ${esc(full.severity)}">${esc(full.severity)}</span>${full.role ? `<span class="badge">${esc(full.role)}</span>` : ""}</div><div class="t">${esc(full.title.replace(/ \([0-9a-f]{6}\)/, ""))}</div><div class="id">${brk(full.id)}</div>${why ? `<div class="why">${esc(why)}</div>` : ""}${more}<div class="then">$ rolegraph verify --id ${brk(full.id)}</div></article>`;
  })
  .join("");

// agent loop
const fixList = data.agent.filter((s) => s.step === "fix");
$("agent-loop").innerHTML = `
  <div class="stage"><h3>1 · ${t.fix} <small>${t.changes(fixList.length)}</small></h3><ul>${fixList.map((s) => `<li>${esc(t.fixText?.[s.detail] ?? s.detail)}</li>`).join("")}</ul></div>
  <div class="stage verify"><h3>2 · ${t.verify} <small>${t.closed(verified.filter((s) => /→ fixed$/.test(s.detail)).length, verified.length)}</small></h3><ul>${verified
    .map((s) => `<li class="${/→ fixed$/.test(s.detail) ? "" : "open"}">${brk(s.detail.replace(/ → \w+$/, ""))}</li>`)
    .join("")}</ul></div>
  <div class="stage gate"><h3>3 · ${t.gate}</h3><p>${t.gateText}</p><div class="big ${data.after.gate.passed ? "pass" : "fail"}">${data.after.gate.passed ? t.PASSED : t.FAILED}</div><p>exit ${data.after.gate.exitCode} · ${t.open(data.after.gate.open)}</p></div>`;
const verdict = (id, g, label) => {
  $(id).className = `verdict ${g.passed ? "pass" : "fail"}`;
  $(id).innerHTML = `<b>${g.passed ? t.gatePassed : t.gateFailed}</b><span>${esc(label)} · exit ${g.exitCode} · ${t.open(g.open)}${esc(g.reasons.filter((r) => !/open finding/.test(r)).map((r) => ` · ${r}`).join(""))}</span>`;
};
verdict("verdict-before", b.gate, t.firstRun);
verdict("verdict-after", data.after.gate, t.afterFixes);

const [llm, approval] = data.llm.split("; ");
const rec = [
  [t.rec[0], `${new Date(data.recordedAt).toISOString().slice(0, 16).replace("T", " ")} UTC`],
  [t.rec[1], `<a href="https://github.com/SergeMiro/rolegraph/commit/${esc(data.commit)}"><code>${esc(data.commit)}</code></a> · v${esc(data.version)}`],
  [t.rec[2], dur(data.durationMs)],
  [t.rec[3], esc(data.browser)],
  [t.rec[4], esc(llm)],
  ...(approval ? [[t.rec[5], esc(approval.replace(/^approval /, ""))]] : []),
];
$("rec").innerHTML = rec.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join("");

showRole(data.graphs.find((g) => g.role === "client")?.role ?? data.graphs[0].role);
