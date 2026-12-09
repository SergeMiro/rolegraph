# Changelog

## 0.2.1

- README, package description and site: plain wording that names what RoleGraph checks.

## 0.2.0

**Verdict**
- The gate needs every check phase (`scan`, `matrix`, `explore`, `tests`, `spec`), not just a scan; `ci --skip`
  of a required phase fails it. Humans can narrow the list with `gate.require`.
- Waivers: `rolegraph/waivers.yaml` accepts a finding with a reason and an expiry date, under the approval lock.

**Checks**
- Server actions are checked: explore records each call, the matrix replays it under every role against the
  action's own guard. An action the UI never called is a `limit` finding.
- The matrix replays the request bodies the UI sent instead of `{}`.
- A 404 counts as a denial only with a control: `limit:not_found` when every role gets 404,
  `limit:owner_fixture` when the owner cannot open its own resource.
- Field-level leaks (`field_leak`): sensitive fields for any role, `fields.hidden` per role.
- Multi-tenancy: a `tenant` user per role, `shared` owned resources.
- Pages Router: `pages/` and `pages/api/` are scanned.

**Running it**
- Sign in with a script (`login: { script }`) for SSO, magic links and 2FA. Generated tests now copy a
  configured `storageState` file.
- `report --format html|sarif|junit`; `action.yml` for GitHub (code scanning upload, gate).
- One state-changing command at a time per project (lock); `mutate` never leaves a mutated file behind and waits
  for the dev server's reload.
- `rolegraph/config.ts` is validated on load: typos and dangling references are errors.
- Unknown CLI flags are errors; `--version`.
- `ci` runs explore before matrix. Env vars `TG_*` are now `ROLEGRAPH_*`.

## 0.1.0

First release on npm.
