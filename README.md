<div align="center">

# RoleGraph

**Role-based testing for Next.js apps: finds permission leaks and missing features.**

[![npm](https://img.shields.io/npm/v/rolegraph?color=8b9dff)](https://www.npmjs.com/package/rolegraph)
[![ci](https://github.com/SergeMiro/rolegraph/actions/workflows/ci.yml/badge.svg)](https://github.com/SergeMiro/rolegraph/actions/workflows/ci.yml)
[![license](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

**[▶ Watch a recorded run on the demo app](https://sergemiro.github.io/rolegraph/)**

</div>

RoleGraph signs in as every role of a **Next.js** app (App Router and Pages Router), crawls it into a graph
**role → states → actions**, calls every endpoint as every role, generates Playwright tests and returns a
**deterministic verdict**. The LLM is optional, and the agent under test cannot approve its own work.

It promises: *nothing the spec claims is missing, and permissions don't leak.* It does not prove production
readiness, races, load, real payments or e-mail.

## How it works

```mermaid
flowchart LR
  subgraph truth["three sources of truth"]
    S["📄 SPEC.md<br/><i>what was meant</i>"]
    C["🧩 code<br/><i>what was built</i>"]
    R["🌐 running app<br/><i>what works</i>"]
  end
  C -->|scan| I["inventory<br/>routes · endpoints · server actions · guards"]
  R -->|explore| G["role graphs"]
  R -->|matrix| M["role × endpoint<br/>owner · tenant · fields"]
  S -->|"approve (human only)"| E["expectations"]
  I & G & M & E --> F{"findings"}
  F --> GATE(["gate: exit 0 / 1"])
  F -.->|"next → fix → verify"| A["🤖 coding agent"]
  A -.-> C
```

Every disagreement between spec, code and runtime is a **finding** with a stable id. A finding closes only
when its re-check passes (`rolegraph verify --id …`), and the gate passes only with zero open findings.

## What a role graph looks like

The *technician* role of the demo app as `explore` recorded it, simplified
(`rolegraph graph --role technician --format mermaid` prints the full one). The red edge is a planted defect:
the spec does not give *Export* to technicians, yet the button is there.

```mermaid
flowchart LR
  home["/"] -->|Dashboard| dash["/dashboard"]
  home -->|Requests| list["/requests"]
  list -->|"Request #1"| r1["/requests/1<br/><i>new</i>"]
  r1 -->|"Take in work"| r2["/requests/2<br/><i>in progress</i>"]
  list -->|Export| list
  dash -->|Requests| list
  linkStyle 4 stroke:#ff4d5e,stroke-width:3px
  classDef st fill:#1f2433,stroke:#8b9dff,color:#e6e8ee
  class home,dash,list,r1,r2 st
```

## What it finds

| finding | example |
|---|---|
| 🔓 `api_leak` — a role reaches what it must not | `DELETE /api/users/:id` works for a client *(demo)* |
| 👥 owner / tenant leak — user B reads user A's data | a client opens another client's order *(demo)* |
| 🕳️ `missing` — the spec claims it, the app lacks it | `/admin/reports` does not exist *(demo)* |
| 👁️ `unexpected` — the UI offers an action to the wrong role | *Export* for technicians *(demo)* |
| 💥 `test_failure` — a 500, a broken form | quantity `0` crashes the order form *(demo)* |
| 🔑 `field_leak` — an answer carries a field it must not | `passwordHash` in `GET /api/users` |
| 🧪 `survived_mutation` — no check notices a removed guard | `rolegraph mutate` |
| ⚠️ `limit` — something could not be checked | a server action the UI never calls |

The demo app has six planted defects ([DEFECTS.md](fixtures/demo-app/DEFECTS.md)); RoleGraph finds every one.

## Quick start on the demo (5 minutes)

Needs Node ≥ 22.18, pnpm and Chrome (or `npx playwright install chromium` and drop `ROLEGRAPH_CHANNEL`).

```bash
git clone https://github.com/SergeMiro/rolegraph && cd rolegraph
pnpm install && pnpm build
pnpm demo:reset && pnpm demo:start     # demo app on http://localhost:3100: 4 roles, 6 planted defects

cd fixtures/demo-app && export ROLEGRAPH_CHANNEL=chrome
npx rolegraph doctor                   # app up, every role signs in, DB reset works
npx rolegraph ci                       # scan → explore → matrix → generate → test → spec → flows → gate
npx rolegraph next                     # what to fix first, with the command that re-checks it
npx rolegraph report --format html     # rolegraph/report.html: verdict, findings, matrix, role graphs
```

## In your project

```bash
npm i -D rolegraph @playwright/test
npx rolegraph init      # rolegraph/config.ts, AGENTS.md, CODEOWNERS, Stop hook, .gitignore lines
npx rolegraph doctor
npx rolegraph ci
```

**GitHub Actions** — start the app, then one step (uploads findings to code scanning, fails on the gate):

```yaml
permissions: { contents: read, security-events: write }
# … checkout, npm ci, start the app …
- uses: SergeMiro/rolegraph@main   # better: pin a release tag or commit SHA
```

A fuller workflow with a PR diff comment: [templates/rolegraph.yml](templates/rolegraph.yml).

**Coding agents** (Claude Code, Codex) get every command over MCP (`rolegraph-mcp`) and a Stop hook that won't
let them finish while the gate fails — see [examples/](examples/README.md). Their loop is
[templates/AGENTS.md](templates/AGENTS.md): `status → next → fix → verify → gate`.

## Configuration at a glance

```ts
// rolegraph/config.ts — owned by humans (CODEOWNERS); validated on load, typos are errors
const config: RoleGraphConfig = {
  baseUrl: "http://localhost:3000",
  roles: [
    {
      name: "client",
      login: { url: "/login", fields: { Email: "…", Password: "…" }, submit: "Sign in" },
      peer: { storageState: "rolegraph/auth/client2.json" },  // 2nd user of the role
      tenant: { script: "rolegraph/auth/other-org.ts" },       // same role, other organization (SSO, 2FA…)
    },
  ],
  reset: { command: "npm run db:reset" },
  fixtures: { params: { id: "1" }, owned: { client: [{ path: "/api/orders/:id", params: { id: "1" } }] } },
  fields: { hidden: { "GET /api/users": { client: ["email"] } } },
  // llm: { provider: "anthropic" },  // optional; key from ANTHROPIC_API_KEY
};
```

A login `script` default-exports `async ({ page, context, baseUrl }) => { … }`; the session it leaves is saved.

<details>
<summary><b>All commands</b></summary>

Every command prints **only JSON on stdout** (logs on stderr). Exit codes: `0` ok · `1` findings open / gate
failed · `2` usage or runtime error · `3` a human is needed. Unknown flags are errors.

| command | does |
|---|---|
| `init` · `doctor` | create config and friends (never overwrites) · check app, browser, sign-in, DB reset |
| `scan` | routes, endpoints, server actions and their guards → `inventory.json` |
| `explore [--role a,b]` | crawl the UI per role → `graph/<role>.json`; records the requests the UI sent |
| `matrix` | every role × endpoint, page and server action; owner, tenant and field checks |
| `generate` · `test` | Playwright tests → `rolegraph/tests/` · run them (flaky tests stay findings) |
| `expectations draft` · `flows draft` | drafts from code or (with an LLM) from the spec |
| `approve` | **humans only**: lock the expectations, flows and waivers |
| `spec` · `flows` | spec vs code vs runtime · multi-role lifecycle tests |
| `mutate` | remove a guard or validation: does any check notice? |
| `diff --base <ref>` · `incremental --base <ref>` | what changed vs a git ref · re-check only that |
| `verify --id <id>` | re-run the one check behind a finding |
| `status` · `next` · `gate` | where we are · what to fix · the verdict |
| `report [--format md\|html\|sarif\|junit]` | report.md, report.html, results/rolegraph.sarif, results/junit.xml |
| `ci [--skip …]` | everything from scratch, then the gate |
| `graph --role r --format mermaid` · `job --id` · `--version` | a role graph · a background job · the version |

State-changing commands hold a per-project lock; a second one fails at once instead of racing on the DB.
`mutate` journals every file it edits and restores it even after a crash or a cancelled CI job.
</details>

<details>
<summary><b>The verdict, approval and waivers</b></summary>

- **Gate** — exit 0 only when no finding is open, the expectations are approved and every required phase ran
  on the current state (`scan`, `matrix`, `explore`, `tests`, `spec`; a human may narrow it with `gate.require`).
- **The LLM proposes, code decides.** Verdict, coverage and finding status are computed by code; an LLM only
  drafts, plans exploration, fills hard forms and orders `next`. Every reply is validated and cached in files.
- **Approval** — `rolegraph approve` shows each expectation with its verbatim spec quote and needs a person to
  type `approve`. It is a speed bump against agents; the real lock is CI recomputing hashes plus CODEOWNERS.
- **Waivers** — `rolegraph/waivers.yaml`: `[{ id, reason, until: YYYY-MM-DD }]`. Approved under the same lock;
  a waived finding does not block the gate until its date.
</details>

<details>
<summary><b>How the matrix decides</b></summary>

- Expected access comes from approved expectations, else from the guard in code; unknown → `unspecified`.
- Dangerous requests run on a fresh DB with the **body the UI really sent** (recorded by `explore` in
  `results/requests.json`, not in git), so a validation error cannot hide a missing role check.
- **Server actions** are replayed by their `Next-Action` id (linked to the function through the build manifest)
  under every role, against the action's own guard.
- **A 404 is a denial only with a control**: if every role gets 404, the fixture is wrong (`limit:not_found`); an
  owner that cannot open its own resource makes the peer's denial meaningless (`limit:owner_fixture`).
- **Fields**: every JSON answer is scanned for sensitive fields (password, token, apiKey…) and `fields.hidden`.
</details>

<details>
<summary><b>Artifacts in <code>rolegraph/</code></b></summary>

| file | written by | in git |
|---|---|---|
| `config.ts`, `expectations.yaml`, `flows.yaml`, `waivers.yaml`, `approval.lock.json` | humans | yes (CODEOWNERS) |
| `inventory.json`, `graph/<role>.json`, `plans.json` | scan, explore, LLM cache | yes |
| `playwright.config.ts`, `tests/*.spec.ts` | generate | yes |
| `state.json`, `.auth/`, `.jobs/`, `results/` | engine | **no** — CI rebuilds them |

Finding ids come from content, so one defect always has one id, e.g. `api_leak:client:DELETE:/api/users/:id`,
`missing:route:/admin/reports`, `api_leak:client@tenant:GET:/api/orders/:id`.
</details>

<details>
<summary><b>Limitations</b></summary>

- Guards are read by convention (your guard functions, layouts, `middleware.ts`/`proxy.ts`, `getServerSideProps`);
  unusual permission code gives `unknown` guards, and the matrix then relies on the approved expectations.
- A server action is checked only after the UI called it during `explore` and the app was built with `next build`;
  inline actions are not linked to their function name.
- Pages that stream before redirecting (a `loading.tsx` above a role check) answer 200.
- Calendar-grid date pickers without a typable input are not driven yet.
- Auth by an API token in a header is not supported (cookie sessions, recorded `storageState` and login scripts are).
- Linux and macOS; Windows is not tested.
- Agent detection (`CLAUDECODE`, `CLAUDE_CODE_ENTRYPOINT`, `AI_AGENT`) is best effort for Codex/OpenCode.
</details>

## Development

```bash
pnpm typecheck && pnpm lint && pnpm test   # unit tests
pnpm test:e2e                              # builds the demo app and runs every stage (~25 min)
node scripts/site-data.ts                  # re-record the run shown on the site
```

[Changelog](CHANGELOG.md) · MIT License
