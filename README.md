# RoleGraph

RoleGraph checks that a web app written by AI coding agents really has the features its spec claims, and
that role permissions don't leak. It builds a map **role → states → actions**, generates Playwright tests
from it and returns a **deterministic verdict**.

What it promises: *nothing that was claimed is missing, and permissions don't leak*. It does **not**
prove production readiness, business logic the spec doesn't describe, races, load, real payments or e-mail.

First version: **Next.js App Router + TypeScript** only.

**See a recorded run on the demo app:** https://sergemiro.github.io/rolegraph/ (role graphs, the role × endpoint
matrix with its leaks, findings, and the agent's fix → verify → gate loop).

## Principles

1. **Three sources of truth.** The spec (what was meant), the code (what was built), the runtime (what works).
   Any disagreement between them is a finding.
2. **The LLM proposes, code decides.** The verdict, coverage numbers and finding status are computed by code.
3. **The LLM is optional.** Without a key everything works, with less coverage of hard forms.
4. **Everything an LLM said is saved as a file** (`plans.json`, drafts). Re-runs need no LLM.
5. **An agent cannot approve itself.** Only a human approves the spec expectations; a finding closes only
   through a passing re-check.
6. **Nothing is skipped silently.** A form that could not be submitted or a route the crawl did not reach is a finding.
7. **"100%" is measurable:** every route and endpoint visited, every graph action executed, the role ×
   endpoint matrix filled in.

## Quick start on the demo app (5 minutes)

Requires Node ≥ 22.18, pnpm, and Chrome (or `npx playwright install chromium` and drop `ROLEGRAPH_CHANNEL`).

```bash
git clone https://github.com/SergeMiro/rolegraph && cd rolegraph
pnpm install && pnpm build
pnpm demo:reset && pnpm demo:start          # demo app on http://localhost:3100 (4 roles, planted defects)

cd fixtures/demo-app
export ROLEGRAPH_CHANNEL=chrome
npx rolegraph doctor                        # app reachable, sign-in under every role, DB reset works
npx rolegraph scan                          # routes, endpoints, guards → rolegraph/inventory.json
npx rolegraph matrix                        # every role × every endpoint, plus owner checks
npx rolegraph explore                       # crawl the UI under every role → rolegraph/graph/<role>.json
npx rolegraph generate && npx playwright test -c rolegraph/playwright.config.ts
npx rolegraph approve                       # YOU review the spec expectations (humans only)
npx rolegraph spec && npx rolegraph flows   # spec vs code vs runtime; multi-role lifecycle
npx rolegraph next                          # what to fix first
npx rolegraph gate                          # exit 0 only when nothing is open
```

The demo app has six planted defects ([DEFECTS.md](fixtures/demo-app/DEFECTS.md)); RoleGraph finds every one:
a `DELETE /api/users/[id]` without a role check, a client reading another client's order, the
unimplemented `/admin/reports`, an "Export" button shown to technicians, a 500 on quantity 0, and an INN
field that only an LLM (or a fixture) can fill.

## Using it in your project

Not published to npm yet. Install from GitHub; the package builds itself on install:

```bash
npm i -D github:SergeMiro/rolegraph @playwright/test
npx rolegraph init        # rolegraph/config.ts, AGENTS.md, .github/CODEOWNERS, Stop hook, .gitignore lines
npx rolegraph doctor
npx rolegraph ci          # everything from scratch, then the gate
```

Agents (Claude Code, Codex) get the tools over MCP (`rolegraph-mcp`) and a Stop hook that refuses to let them
finish while the gate fails — see [examples/](examples/README.md). [templates/AGENTS.md](templates/AGENTS.md)
is the loop they follow: `status → next → fix → verify → gate`. CI: [templates/rolegraph.yml](templates/rolegraph.yml).

## Commands

All commands print **only JSON on stdout**; logs go to stderr. Exit codes: `0` ok · `1` findings open / gate
failed · `2` usage or runtime error · `3` a human is needed.

| command | does |
|---|---|
| `init` | create config, AGENTS.md, CODEOWNERS, hook (never overwrites) |
| `doctor` | check app, browser, sign-in per role, DB reset, test runner |
| `scan` | static scan → `inventory.json` |
| `login` | sign every role and its peer in → `rolegraph/.auth/` |
| `matrix` | role × endpoint (+ pages) and peer-vs-owner checks |
| `explore [--role a,b]` | BFS crawl per role → `graph/<role>.json` |
| `graph --role r --format mermaid` | the role graph for humans |
| `generate` | Playwright tests → `rolegraph/tests/` (deterministic) |
| `test` | run them (3 retries; flaky tests stay findings) |
| `expectations draft` | `expectations.draft.yaml` from code, or from the spec with an LLM |
| `approve` | humans only: review and lock the expectations (+ flows) |
| `spec` | missing / unexpected / undocumented findings |
| `flows`, `flows draft` | multi-role lifecycle tests from `flows.yaml` |
| `mutate [--kinds guard,validation,zod]` | mutation check: are the tests strong enough? |
| `diff --base <ref>` | added/removed/changed routes, endpoints, permissions, actions vs a git ref |
| `incremental --base <ref>` | re-check only what the changed files can affect |
| `verify --id <id>` | re-run only the check behind one finding |
| `status`, `next`, `gate`, `report` | where we are, what to do, the verdict, `report.md` |
| `ci [--skip test]` | rebuild state from scratch and gate |
| `job --id <id>` | progress of a background command (`--background`) |

## Artifacts (`rolegraph/` in your project)

| file | written by | in git |
|---|---|---|
| `config.ts` | human | yes (CODEOWNERS) |
| `inventory.json` | `scan` | yes |
| `graph/<role>.json` | `explore` | yes |
| `plans.json` | LLM planner / resolver cache | yes |
| `expectations.yaml` | human or LLM draft | yes (CODEOWNERS) |
| `flows.yaml` | human (draft from `flows draft`) | yes (CODEOWNERS) |
| `approval.lock.json` | `approve`, humans only | yes (CODEOWNERS) |
| `playwright.config.ts`, `tests/*.spec.ts` | `generate` | yes |
| `state.json` | engine | **no** — CI rebuilds it |
| `.auth/`, `.jobs/`, `results/` | engine | no |

**inventory.json** — `{ routes: [{path, file, guard}], endpoints: [{method, path, file, guard}], serverActions: [{name, file}] }`.
Paths are templates (`/orders/:id`, `/docs/*slug`). `guard` is a list of roles (`"authenticated"` = any
signed-in role), `"public"`, or `"unknown"` (never guessed).

**graph/&lt;role&gt;.json** — `{ role, start, states: [{ id, route, url, path: Step[], actions: Action[] }] }`.
A state is identified by its route template plus its set of actions, so `/orders/15` and `/orders/999` are one
state. An action has a stable locator (`data-testid` → role + name → CSS), the API calls it made, the target
state and its outcome; forms appear once per variant (typical values, min/max, each option).

**expectations.yaml** — `[{ feature, allowedRoles, evidence, match: {route | endpoint | action} }]`. `evidence`
must be a verbatim quote of the spec; anything else is rejected.

**flows.yaml** — `[{ entity, states, observe: {route, status: Locator}, transitions: [{name, role, route, action, from, to, endpoint}] }]`.

**Finding ids** are derived from content, so one defect always has the same id, e.g.
`api_leak:client:DELETE:/api/users/:id`, `missing:route:/admin/reports`,
`test_failure:explore:client:/orders/new:form:Place order#quantity=min(0)`. Generated test titles start
with the id they check, which is how `verify --id` finds them.

## LLM (optional)

`llm: { provider: "anthropic" }` in the config and `ANTHROPIC_API_KEY` in the environment (Claude, default
`claude-opus-5-5`), or `provider: "openai"` with `model`/`baseUrl` for any OpenAI-compatible endpoint. Four points:
spec → expectation drafts, exploration planning + form resolver, failure triage (ordering of `next` only),
report summary (marked advisory), plus a `flows draft` from the spec. `ROLEGRAPH_LLM_PROVIDER`,
`ROLEGRAPH_LLM_MODEL` and `ROLEGRAPH_LLM_BASE_URL` override the config (and enable the LLM without editing it);
`ROLEGRAPH_NO_LLM=1` turns it off. Page and spec text is passed as data, every reply is validated by code,
and any failure falls back to the non-LLM path. `llm.maxCalls` caps calls per run; `status` shows usage.

## Limitations

- **Guards follow conventions.** The scanner recognises the guard functions you list in the config, layouts
  and `middleware.ts`/`proxy.ts` matchers. Unusual permission code gives many `unknown` guards; the matrix then
  relies on the approved spec expectations.
- **Flaky UIs.** Animations, websockets and lazy loading are handled with network/DOM waits, not timeouts,
  but exotic widgets may still need `data-testid`s or `explore.start` URLs.
- **Speed.** Dangerous requests and destructive actions reset the DB each time. On the demo a full crawl takes
  about a minute and the generated suite five; on a big app expect tens of minutes (`incremental` helps).
- **`approve` is a speed bump, not a lock.** An agent with a shell can get around a CLI check. The real
  protection is CI recomputing the approval lock and CODEOWNERS on `rolegraph/`.
- **Agent detection.** `CLAUDECODE`, `CLAUDE_CODE_ENTRYPOINT` and `AI_AGENT` were observed in Claude Code;
  the Codex/OpenCode variable names are best effort.
- **Pages that stream before redirecting** (e.g. a `loading.tsx` above a role check) answer 200 and can look
  accessible to the matrix.
- **Custom widgets:** combobox/listbox, radiogroup (ARIA and native), checkbox, switch and native date
  inputs are driven by role. Calendar-grid date pickers without a typable input are not supported yet.
- Pages Router, multi-tenancy (organizations) and auth libraries beyond configured guard functions and
  NextAuth-style session reads are not supported yet.

## Development

```bash
pnpm typecheck && pnpm lint && pnpm test   # unit tests
pnpm test:e2e                              # builds the demo app, runs every stage against it
node scripts/site-data.ts                  # re-record the demo run shown on the site (site/data/run.json)
```

MIT License.
