// Renders site/data/run.json (written by `node scripts/site-data.ts`): every number on the page comes from that recorded run.
import { PAGE, UI, pickLang } from "./i18n.js";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const root = document.documentElement;

// ---------- language and theme ----------
const lang = pickLang();
const t = UI[lang];
root.lang = lang;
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
$("theme").setAttribute("aria-label", t.theme);
$("theme").addEventListener("click", () => {
  root.dataset.theme = root.dataset.theme === "dark" ? "light" : "dark";
  try {
    localStorage.setItem("theme", root.dataset.theme);
  } catch {
    // not persisted; the toggle still works for this page
  }
});
$("copy").textContent = t.copy;
$("copy").addEventListener("click", async () => {
  await navigator.clipboard.writeText($("install").textContent);
  $("copy").textContent = t.copied;
  setTimeout(() => ($("copy").textContent = t.copy), 1600);
});
$("stage").setAttribute("aria-label", t.stage);
$("speed").setAttribute("aria-label", t.speed);
$("replay").setAttribute("aria-label", t.replay);

const data = await (await fetch("data/run.json")).json();
const b = data.before;

// ---------- per-role graphs from the recorded mermaid (same BFS as design/scripts/derive-graph.py) ----------
function deriveRole(g) {
  const mm = g.mermaid;
  const nodes = new Map([...mm.matchAll(/^\s*(s\d+)\["(.*?)<br\/>(.*?)"\]/gm)].map((m) => [m[1], [m[2], m[3]]]));
  const edges = [...mm.matchAll(/^\s*(s\d+)\s*(-->|-\.->)\|"(.*?)"\|\s*(s\d+)/gm)].map((m) => [m[1], m[4], m[3]]);
  const adj = new Map();
  for (const [a, c, l] of edges) adj.set(a, [...(adj.get(a) ?? []), [c, l]]);
  const parent = new Map([["s0", null]]);
  const via = new Map([["s0", "start"]]);
  const order = ["s0"];
  for (let q = ["s0"]; q.length; ) {
    const u = q.shift();
    for (const [v, l] of adj.get(u) ?? []) {
      if (parent.has(v)) continue;
      parent.set(v, u);
      via.set(v, l);
      q.push(v);
      order.push(v);
    }
  }
  for (const k of nodes.keys()) {
    if (parent.has(k)) continue;
    parent.set(k, null);
    via.set(k, "direct URL");
    order.push(k);
  }
  const idx = new Map(order.map((k, i) => [k, i]));
  const tree = new Set(order.filter((k) => parent.get(k)).map((k) => `${parent.get(k)}>${k}`));
  const extra = new Set();
  for (const [a, c] of edges) if (a !== c && !tree.has(`${a}>${c}`) && !tree.has(`${c}>${a}`)) extra.add([idx.get(a), idx.get(c)].sort((x, y) => x - y).join(">"));
  const label = (k) => {
    const [route, url] = nodes.get(k);
    return route.includes("transient") ? `${url} ↺` : route.includes(":id") ? url : route;
  };
  return {
    role: g.role,
    nodes: order.map((k) => ({ label: label(k), parent: parent.get(k) ? idx.get(parent.get(k)) : -1, via: via.get(k).replace(/^form /, ""), state: +k.slice(1) })),
    extra: [...extra].map((e) => e.split(">").map(Number)),
  };
}

// ---------- the timeline (ms at 1×) and the graph model ----------
const HUBS = [["anonymous", -90], ["admin", -18], ["client", 54], ["developer", 126], ["technician", 198]];
function buildModel() {
  const roles = HUBS.filter(([r]) => data.graphs.some((g) => g.role === r));
  const cx = 550;
  const cy = 318;
  const N = [];
  const E = [];
  const LOG = [];
  const CAP = [];
  const ST = [];
  const RINGS = [];
  const FL = [];
  const node = (o) => {
    o.i = N.length;
    Object.assign(o, { x: 0, y: 0, vx: 0, vy: 0, placed: false });
    N.push(o);
    return o;
  };
  const edge = (a, c, at, kind) => E.push({ a: a.i, b: c.i, at, kind, role: c.role });
  const log = (at, text, k = "") => LOG.push({ t: at, text, k });
  const cap = (at, stage, text) => CAP.push({ t: at, stage, text });
  const verifyOrder = data.agent.filter((s) => s.step === "verify").map((s) => s.detail.replace(/ → \w+$/, ""));
  const flag = (f, n, at, text, short) => {
    FL.push({ id: f.id, role: f.role ?? n.role, n: n.i, t: at, text, short, rank: verifyOrder.indexOf(f.id), fx: Infinity });
    RINGS.push({ n: n.i, t: at, kind: "bad" });
    log(at, `✗ ${text}`, "bad");
  };
  const appName = /^#\s*(.+)$/m.exec(data.spec)?.[1]?.split(/\s+[—-]\s+/)[0] ?? "demo app";
  const app = node({ type: "app", role: null, at: 150, sim: 150, d: 30, label: appName, ax: cx, ay: cy, kx: cx, ky: cy, parent: null });

  ST.push({ id: "scan", t: 0 });
  log(60, "$ rolegraph scan", "cmd");
  cap(0, "scan", t.capScan);
  const hubs = {};
  roles.forEach(([r, deg], i) => {
    const a = (deg * Math.PI) / 180;
    const h = node({ type: "hub", role: r, at: 700 + i * 260, d: 20, label: r, parent: app.i, ax: cx + Math.cos(a) * 250, ay: cy + Math.sin(a) * 160, kx: cx + Math.cos(a) * 430, ky: cy + Math.sin(a) * 225 });
    h.sim = h.at - 300;
    hubs[r] = h;
    edge(app, h, h.at, "hub");
  });
  const unknown = [...data.inventory.routes, ...data.inventory.endpoints].filter((x) => x.guard === "unknown").length;
  log(2000, t.scanDone(b.status.coverage.routes.total, data.inventory.endpoints.length, unknown), "ok");

  ST.push({ id: "matrix", t: 2600 });
  log(2600, "$ rolegraph matrix", "cmd");
  cap(2600, "matrix", t.capMatrix);
  roles.forEach(([r], i) => RINGS.push({ n: hubs[r].i, t: 2750 + i * 430, kind: "scan" }));
  const leaks = b.findings.filter((f) => f.type === "api_leak");
  leaks.forEach((f, k) => {
    const [, role, method, ...rest] = f.id.split(":");
    const path = rest.join(":");
    const owner = b.matrix.find((c) => c.kind === "horizontal" && c.role === role && c.method === method && c.path === path && c.actual < 300);
    const cell = owner ?? b.matrix.find((c) => c.kind !== "horizontal" && c.role === role && c.method === method && c.path === path);
    const text = (owner ? t.leakOwner : t.leak)(role, method, path, cell?.actual ?? 200);
    flag(f, hubs[role] ?? app, 3050 + k * 350, text, `${role} ${method} ${path}`);
  });
  const matrixEnd = 3050 + Math.max(0, leaks.length - 1) * 350;
  log(matrixEnd + 450, t.matrixDone(b.matrix.length, leaks.length), "warn");

  let c = Math.max(5600, matrixEnd + 800);
  ST.push({ id: "explore", t: c });
  const totals = {};
  const lists = {};
  for (const [r] of roles) {
    const g = data.graphs.find((x) => x.role === r);
    const rd = deriveRole(g);
    const hub = hubs[r];
    const list = [];
    totals[r] = rd.nodes.length;
    log(c, `$ rolegraph explore --role ${r}`, "cmd");
    cap(c, "explore", t.capExplore(r));
    c += 380;
    rd.nodes.forEach((s, j) => {
      const par = s.parent >= 0 ? list[s.parent] : hub;
      const acts = g.states[s.state].actions.length;
      const n = node({ type: "state", role: r, at: c, sim: c - 300, d: 8 + acts * 0.55, label: s.label, parent: par.i, kx: hub.kx, ky: hub.ky, state: s.state });
      list.push(n);
      edge(par, n, c, s.parent >= 0 || j === 0 ? "tree" : "direct");
      const how = s.via === "start" ? t.howStart : s.via === "direct URL" ? t.howDirect : t.howVia(s.via);
      cap(c, "explore", `${r}  ${s.label}   ${how}`);
      c += 430;
    });
    for (const [x, y] of rd.extra) E.push({ a: list[x].i, b: list[y].i, at: Math.max(list[x].at, list[y].at) + 140, kind: "extra", role: r });
    lists[r] = list;
    log(c - 120, t.exploreDone(r, rd.nodes.length, g.states.reduce((sum, s) => sum + s.actions.length, 0)), "ok");
    c += 420;
  }
  for (const f of b.findings) {
    let m = /^test_failure:explore:([^:]+):(.+?):form:(.+?)#(.+)$/.exec(f.id);
    if (m) {
      const n = lists[m[1]]?.find((x) => x.label === m[2]);
      if (n) flag(f, n, n.at + 650, t.failForm(m[1], m[3], m[4]), `${m[3]} [${m[4]}]`);
      continue;
    }
    m = /^unexpected:ui:([^:]+):[^:]+:(.+)$/.exec(f.id);
    if (m) {
      const g = data.graphs.find((x) => x.role === m[1]);
      const n = lists[m[1]]?.find((x) => g.states[x.state].actions.some((a) => a.name === m[2]));
      if (n) flag(f, n, n.at + 650, t.unexpected(m[1], m[2], g.states[n.state].route), `${m[2]} · ${m[1]}`);
    }
  }

  const Et = c;
  const tests = data.transcript.find((x) => x.cmd === "rolegraph test")?.out ?? { total: 0, passed: 0, failed: 0 };
  ST.push({ id: "test", t: Et });
  log(Et, "$ rolegraph generate && rolegraph test", "cmd");
  cap(Et, "test", t.capTest);
  const states = N.filter((n) => n.type === "state");
  states.forEach((n, k) => RINGS.push({ n: n.i, t: Et + 250 + k * (2600 / states.length), kind: "test" }));
  log(Et + 3000, t.testDone(tests.total, tests.passed, tests.failed), "warn");

  const S = Et + 3300;
  ST.push({ id: "spec", t: S });
  log(S, "$ rolegraph spec", "cmd");
  const missing = b.findings.filter((f) => f.type === "missing");
  cap(S, "spec", t.capSpec(missing.map((f) => f.id.split(":").slice(2).join(":")).join(", ")));
  missing.forEach((f, k) => {
    const path = f.id.split(":").slice(2).join(":");
    const guard = data.inventory.routes.find((x) => x.path === path)?.guard;
    const role = Array.isArray(guard) && hubs[guard[0]] ? guard[0] : "admin";
    const hub = hubs[role] ?? app;
    const at = S + 600 + k * 400;
    const ghost = node({ type: "ghost", role, at, sim: at - 300, d: 12, label: path, parent: hub.i, kx: hub.kx, ky: hub.ky });
    edge(hub, ghost, at, "ghost");
    flag(f, ghost, at + 350, t.missing(path), `missing ${path}`);
  });

  const G = S + 2400;
  ST.push({ id: "gate", t: G });
  log(G, "$ rolegraph gate", "cmd");
  log(G + 450, t.gateFailLog(FL.length), "bad");
  cap(G, "gate", t.capGate(FL.length));

  const Fx = G + 2600;
  ST.push({ id: "fix", label: "fix → verify", t: Fx });
  log(Fx, "$ rolegraph next", "cmd");
  cap(Fx, "fix", t.capFix);
  // shortcut: every finding is shown as fixed in the order the agent verified them; the recorded run closed all of them
  FL.slice()
    .sort((x, y) => x.rank - y.rank)
    .forEach((f, k) => {
      f.fx = Fx + 550 + k * 720;
      RINGS.push({ n: f.n, t: f.fx, kind: "good" });
      log(f.fx, t.verified(f.short), "ok");
      cap(f.fx - 300, "fix", `rolegraph verify --id ${f.id}`);
    });
  const P = Fx + 550 + FL.length * 720 + 300;
  log(P, "$ rolegraph gate", "cmd");
  log(P + 400, t.gatePassLog, "ok");
  cap(P, "pass", t.capPass);
  LOG.sort((x, y) => x.t - y.t);
  CAP.sort((x, y) => x.t - y.t);
  return { N, E, LOG, CAP, ST, RINGS, FL, roles: roles.map(([r]) => r), totals, G, P, Et, tests, END: P + 5600, nStates: states.length };
}
const M = buildModel();

// ---------- force simulation (virtual stage 1100 × 660) ----------
function physics(time) {
  const N = M.N;
  const vis = [];
  for (const n of N) {
    if (n.sim > time) {
      n.placed = false;
      continue;
    }
    if (!n.placed) {
      const p = n.parent != null ? N[n.parent] : null;
      if (p?.placed) {
        n.x = p.x + (Math.random() - 0.5) * 12;
        n.y = p.y + (Math.random() - 0.5) * 12;
      } else {
        n.x = n.ax ?? n.kx;
        n.y = n.ay ?? n.ky;
      }
      n.vx = 0;
      n.vy = 0;
      n.placed = true;
    }
    vis.push(n);
  }
  for (let i = 0; i < vis.length; i++) {
    const a = vis[i];
    for (let j = i + 1; j < vis.length; j++) {
      const c = vis[j];
      let dx = c.x - a.x;
      let dy = c.y - a.y;
      let d2 = dx * dx + dy * dy;
      if (d2 > 90000) continue;
      if (d2 < 1) [dx, dy, d2] = [Math.random() - 0.5, Math.random() - 0.5, 1];
      const d = Math.sqrt(d2);
      const f = Math.min(2600 / d2, 5);
      a.vx -= (dx / d) * f;
      a.vy -= (dy / d) * f;
      c.vx += (dx / d) * f;
      c.vy += (dy / d) * f;
    }
  }
  for (const e of M.E) {
    if (e.kind === "hub") continue;
    const a = N[e.a];
    const c = N[e.b];
    if (!a.placed || !c.placed) continue;
    const L = e.kind === "extra" ? 90 : e.kind === "direct" ? 72 : 58;
    const k = e.kind === "extra" ? 0.005 : 0.045;
    const dx = c.x - a.x;
    const dy = c.y - a.y;
    const d = Math.sqrt(dx * dx + dy * dy) || 1;
    const f = (d - L) * k;
    a.vx += (dx / d) * f;
    a.vy += (dy / d) * f;
    c.vx -= (dx / d) * f;
    c.vy -= (dy / d) * f;
  }
  for (const n of vis) {
    if (n.type === "app") {
      Object.assign(n, { x: n.ax, y: n.ay, vx: 0, vy: 0 });
      continue;
    }
    if (n.type === "hub") {
      n.vx += (n.ax - n.x) * 0.06;
      n.vy += (n.ay - n.y) * 0.06;
    } else {
      n.vx += (n.kx - n.x) * 0.004;
      n.vy += (n.ky - n.y) * 0.004;
    }
    n.vx *= 0.8;
    n.vy *= 0.8;
    const sp = Math.hypot(n.vx, n.vy);
    if (sp > 9) {
      n.vx *= 9 / sp;
      n.vy *= 9 / sp;
    }
    n.x = Math.max(40, Math.min(1060, n.x + n.vx));
    n.y = Math.max(30, Math.min(612, n.y + n.vy));
  }
}

// ---------- rendering: DOM elements created once, updated per frame ----------
const cq = (v) => `${(v / 11).toFixed(3)}cqw`;
const layer = $("layer");
const mk = (cls, parent = layer) => {
  const el = document.createElement("div");
  el.className = cls;
  parent.append(el);
  return el;
};
const setCls = (el, cls) => {
  if (el.className !== cls) el.className = cls;
};
const setTxt = (el, s) => {
  if (el.textContent !== s) el.textContent = s;
};
const edgeEls = M.E.map(() => mk("g-e"));
const ringPool = [];
const pulsePool = [];
const nodeEls = M.N.map(() => {
  const el = mk("g-n");
  return { el, dot: mk("g-dot", el), lbl: mk("g-lbl", el), badge: mk("g-badge", el) };
});
const pooled = (pool, k) => pool[k] ?? (pool[k] = mk(""));
const backOut = (p) => {
  const q = p - 1;
  return q * q * (2.9 * q + 1.9) + 1;
};

const chipEls = M.ST.map((s, k) => {
  const el = document.createElement("button");
  el.type = "button";
  el.innerHTML = `<span class="chip-n">0${k + 1}</span>${esc(s.label ?? s.id)}`;
  el.addEventListener("click", () => {
    time = s.t + 1;
    physics(time);
    render();
  });
  $("stages").append(el);
  return el;
});
const roleEls = M.roles.map((r) => {
  const el = document.createElement("button");
  el.type = "button";
  el.innerHTML = `<span class="role-dot"></span><span class="role-name"><b>${esc(r)}</b><span></span></span><span class="role-pills"></span><span class="bar"><i></i></span>`;
  el.addEventListener("click", () => {
    focus = focus === r ? null : r;
    render();
  });
  $("roles").append(el);
  return el;
});

let time = 0;
let playing = true;
let speed = 1;
let focus = null;
let logKey = "";
function render() {
  const N = M.N;
  const perNode = {};
  let open = 0;
  for (const f of M.FL) {
    if (f.t > time) continue;
    const o = (perNode[f.n] ??= { open: 0, fixed: 0 });
    if (f.fx <= time) o.fixed++;
    else {
      o.open++;
      open++;
    }
  }
  let cur = -1;
  for (const n of N) if ((n.type === "state" || n.type === "ghost") && n.at <= time && time - n.at < 900) cur = n.i;
  const dim = (role) => (!focus || role === focus || role == null ? 1 : 0.12);

  let pulses = 0;
  M.E.forEach((e, i) => {
    const el = edgeEls[i];
    const a = N[e.a];
    const c = N[e.b];
    const start = e.kind === "extra" ? e.at : e.at - 280;
    if (!a.placed || !c.placed || time < start) {
      el.style.display = "none";
      return;
    }
    const p = e.kind === "extra" ? Math.min(1, (time - e.at) / 500) : Math.min(1, (time - start) / 280);
    const dx = c.x - a.x;
    const dy = c.y - a.y;
    const len = Math.hypot(dx, dy);
    let cls = `g-e g-e-${e.kind} rc-${e.role ?? "app"}`;
    if (e.kind === "hub" && perNode[c.i]?.open) cls += " g-e-bad";
    if (e.kind === "ghost" && perNode[c.i] && !perNode[c.i].open && perNode[c.i].fixed) cls = `g-e g-e-tree rc-${e.role}`;
    setCls(el, cls);
    el.style.display = "";
    el.style.transform = `translate(${cq(a.x)}, ${cq(a.y)}) rotate(${((Math.atan2(dy, dx) * 180) / Math.PI).toFixed(2)}deg)`;
    el.style.width = cq(e.kind === "extra" ? len : len * p);
    el.style.opacity = ((e.kind === "extra" ? p : 1) * dim(e.role)).toFixed(3);
    if (e.kind !== "extra" && p < 1) {
      const pe = pooled(pulsePool, pulses++);
      setCls(pe, `g-pulse rc-${e.role ?? "app"}`);
      pe.style.display = "";
      pe.style.transform = `translate(${cq(a.x + dx * p)}, ${cq(a.y + dy * p)})`;
    }
  });
  for (let k = pulses; k < pulsePool.length; k++) pulsePool[k].style.display = "none";

  N.forEach((n, i) => {
    const v = nodeEls[i];
    if (!n.placed || n.at - 1 > time + 300) {
      v.el.style.display = "none";
      return;
    }
    const age = time - n.at;
    const s = age <= 0 ? 0 : age >= 480 ? 1 : Math.max(0, backOut(age / 480));
    const nf = perNode[n.i];
    const ghostDone = n.type === "ghost" && nf && !nf.open && nf.fixed;
    let cls = `g-n g-${n.type} rc-${n.role ?? "app"}`;
    if (n.type === "ghost" && !ghostDone) cls += " g-missing";
    if (nf?.open) cls += " g-bad";
    if (n.i === cur) cls += " g-cur";
    if (focus && n.role === focus) cls += " g-focus";
    setCls(v.el, cls);
    v.el.style.display = "";
    v.el.style.transform = `translate(${cq(n.x)}, ${cq(n.y)})`;
    v.el.style.opacity = dim(n.role).toFixed(2);
    v.dot.style.width = v.dot.style.height = cq(n.d);
    v.dot.style.transform = `translate(-50%, -50%) scale(${s.toFixed(3)})`;
    v.lbl.style.top = cq(n.d / 2 + 5);
    v.lbl.style.opacity = Math.min(1, Math.max(0, age / 300)).toFixed(2);
    setTxt(v.lbl, n.type === "ghost" && !ghostDone ? t.ghost(n.label) : n.label);
    if (nf) {
      setCls(v.badge, `g-badge ${nf.open ? "g-b-bad" : "g-b-good"}`);
      setTxt(v.badge, nf.open ? String(nf.open) : "✓");
      v.badge.style.display = "";
      v.badge.style.left = cq(n.d / 2 - 2);
      v.badge.style.top = `calc(${cq(-n.d / 2 - 2)} - 10px)`;
    } else v.badge.style.display = "none";
  });

  let rings = 0;
  for (const r of M.RINGS) {
    const age = time - r.t;
    const n = N[r.n];
    if (age < 0 || age > 900 || !n.placed) continue;
    const q = age / 900;
    const el = pooled(ringPool, rings++);
    setCls(el, `g-ring g-ring-${r.kind} rc-${n.role ?? "app"}`);
    const d = cq(n.d + 8 + q * (r.kind === "test" ? 16 : 36));
    Object.assign(el.style, { display: "", width: d, height: d, opacity: ((1 - q) * (r.kind === "test" ? 0.7 : 1) * dim(n.role)).toFixed(3), transform: `translate(${cq(n.x)}, ${cq(n.y)}) translate(-50%, -50%)` });
  }
  for (let k = rings; k < ringPool.length; k++) ringPool[k].style.display = "none";

  // toolbar, caption, sidebar
  let curStage = "scan";
  for (const s of M.ST) if (s.t <= time) curStage = s.id;
  if (time >= M.P) curStage = "gate";
  const passed = time >= M.P + 400;
  const failed = time >= M.G + 450 && !passed;
  M.ST.forEach((s, k) => {
    let cls = "chip";
    if (s.id === curStage) cls += " is-cur";
    else if (time >= s.t) cls += " is-done";
    if (s.id === "gate" && passed) cls += " is-pass";
    if (s.id === "gate" && failed) cls += " is-fail";
    setCls(chipEls[k], cls);
    if (s.id === curStage) chipEls[k].setAttribute("aria-current", "step");
    else chipEls[k].removeAttribute("aria-current");
  });
  let caption = M.CAP[0];
  for (const x of M.CAP) if (x.t <= time) caption = x;
  setTxt($("cap-tag"), caption.stage === "pass" ? "gate" : caption.stage);
  setCls($("cap-tag"), `cap-tag${caption.stage === "pass" ? " is-pass" : caption.stage === "gate" ? " is-fail" : ""}`);
  setTxt($("cap-text"), caption.text);

  M.roles.forEach((r, k) => {
    const el = roleEls[k];
    const tot = M.totals[r];
    const seen = N.filter((n) => n.type === "state" && n.role === r && n.at <= time).length;
    let ro = 0;
    let rf = 0;
    for (const f of M.FL) {
      if (f.role !== r || f.t > time) continue;
      if (f.fx <= time) rf++;
      else ro++;
    }
    setCls(el, `role rc-${r}${focus === r ? " is-on" : ""}${focus && focus !== r ? " is-dim" : ""}`);
    el.setAttribute("aria-pressed", String(focus === r));
    setTxt(el.querySelector(".role-name span"), t.pages(seen, tot));
    const pills = ro ? `<span class="pill pill-bad">${esc(t.openN(ro))}</span>` : rf ? `<span class="pill pill-good">${esc(t.fixedN(rf))}</span>` : "";
    const pe = el.querySelector(".role-pills");
    if (pe.innerHTML !== pills) pe.innerHTML = pills;
    el.querySelector(".bar i").style.width = `${Math.round((seen / tot) * 100)}%`;
  });
  setTxt($("focus-txt"), focus ? t.focusOne(focus) : t.focusAll);
  const seenAll = N.filter((n) => n.type === "state" && n.at <= time).length;
  setTxt($("st-states"), `${seenAll} / ${M.nStates}`);
  setTxt($("st-open"), String(open));
  setCls($("st-open"), `stat-v${open ? " is-bad" : ""}`);
  setTxt($("st-tests"), String(Math.round(M.tests.total * Math.max(0, Math.min(1, (time - M.Et - 250) / 2750)))));
  setCls($("verdict"), `verdict${failed ? " is-fail" : passed ? " is-pass" : ""}`);
  setTxt($("v-label"), passed ? t.gatePassed : failed ? t.gateFailed : t.running);
  setTxt($("v-sub"), passed ? t.gatePassedSub(M.FL.length) : failed ? t.gateFailedSub(open, M.FL.length) : t.crawling);
  const lines = M.LOG.filter((l) => l.t <= time).slice(-8);
  const key = lines.map((l) => l.t).join(",");
  if (key !== logKey) {
    logKey = key;
    $("log").innerHTML = lines.map((l) => `<div class="l-${l.k || "plain"}">${esc(l.text)}</div>`).join("");
  }
  $("play").classList.toggle("paused", !playing);
  $("play").setAttribute("aria-label", playing ? t.pause : t.play);
  setTxt($("speed"), `${speed}×`);
}

$("play").addEventListener("click", () => {
  playing = !playing;
  render();
});
$("speed").addEventListener("click", () => {
  speed = speed === 1 ? 2 : 1;
  render();
});
$("replay").addEventListener("click", () => {
  time = 0;
  playing = true;
  physics(time);
  render();
});
if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
  time = M.P + 900;
  playing = false;
  for (let k = 0; k < 300; k++) physics(time); // settle the layout once instead of animating
}

// the loop runs only while the panel is on screen
let raf = 0;
let last = 0;
function frame(now) {
  const dt = last ? Math.min(now - last, 64) : 16;
  last = now;
  if (playing) {
    time += dt * speed;
    if (time > M.END) time = 0;
  }
  physics(time);
  render();
  raf = requestAnimationFrame(frame);
}
new IntersectionObserver(([entry]) => {
  if (entry.isIntersecting && !raf) {
    last = 0;
    raf = requestAnimationFrame(frame);
  } else if (!entry.isIntersecting && raf) {
    cancelAnimationFrame(raf);
    raf = 0;
  }
}).observe($("stage"));
physics(time);
render();

// ---------- matrix: 8 endpoints of the recorded matrix ----------
const COLS = ["anonymous", "client", "technician", "developer", "admin"];
const ROWS = ["DELETE /api/users/:id", "GET /api/orders/:id", "GET /api/requests/:id", "GET /api/requests/export", "GET /api/health", "POST /api/orders", "POST /api/requests/:id/take", "GET /api/users"];
const cellHtml = (c) => {
  if (!c) return `<span class="none">—</span>`;
  const leak = c.expected === "deny" && c.actual < 300;
  return leak ? `<span class="cell leak">LEAK ${c.actual}</span>` : `<span class="cell ${c.expected === "allow" ? "allow" : "deny"}">${c.expected === "allow" ? "✓" : "✗"} ${c.actual}</span>`;
};
const rows = ROWS.map((k) => k.split(" ")).filter(([m, p]) => b.matrix.some((c) => c.method === m && c.path === p));
const cellOf = (role, m, p, owner) => b.matrix.find((c) => c.method === m && c.path === p && (owner ? c.kind === "horizontal" : c.kind !== "horizontal" && c.role === role));
$("matrix-table").innerHTML =
  `<thead><tr><th scope="col">${esc(t.endpoint)}</th>${COLS.map((r) => `<th scope="col"><span class="th-role rc-${r}"><i></i>${r}</span></th>`).join("")}<th scope="col">${esc(t.owner)}</th></tr></thead><tbody>` +
  rows.map(([m, p]) => `<tr><td><span class="m">${m}</span>${esc(p)}</td>${COLS.map((r) => `<td>${cellHtml(cellOf(r, m, p))}</td>`).join("")}<td>${cellHtml(cellOf(null, m, p, true))}</td></tr>`).join("") +
  "</tbody>";
$("matrix-h2").textContent = t.matrixH2(b.matrix.length);
$("matrix-shown").textContent = t.shown(rows.length, data.inventory.endpoints.length);

// ---------- before / after ----------
const cov = (s) => t.coverage(`${s.coverage.routes.visited}/${s.coverage.routes.total}`, `${s.coverage.endpoints.checked}/${s.coverage.endpoints.total}`, s.phases.tests);
$("b-open").textContent = b.gate.open;
$("b-open-t").textContent = t.openFailed;
$("b-exit").textContent = `exit ${b.gate.exitCode}`;
$("b-types").innerHTML = Object.entries(b.status.byType).map(([k, n]) => `<span>${esc(k)} <strong>${n}</strong></span>`).join("");
$("b-cov").textContent = cov(b.status);
$("a-open").textContent = data.after.gate.open;
$("a-open-t").textContent = data.after.gate.passed ? t.openPassed : t.openFailed;
$("a-exit").textContent = `exit ${data.after.gate.exitCode}`;
$("a-cov").textContent = cov(data.after.status);
$("foot-meta").textContent = t.recorded(data.recordedAt.slice(0, 10), data.commit);
