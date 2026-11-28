# Working with TestGraph

This project is checked by [TestGraph](https://github.com/SergeMiro/testgraph): it proves that the features in
`SPEC.md` exist and that role permissions don't leak. Its verdict is computed by code, not by you.

## The loop

1. `npx testgraph status` — what ran, what is open.
2. `npx testgraph next` — open findings in the order to fix them. Each one says how to re-check it.
3. Fix the **application code** for the first finding.
4. `npx testgraph verify --id <finding id>` — re-runs only the check behind that finding.
   A finding is closed only by a passing re-check. There is no other way to close it.
5. Repeat until `npx testgraph gate` exits 0.

Long commands (`explore`, `matrix`, `test`) can run in the background: add `--background`, then poll
`npx testgraph job --id <jobId>`. Over MCP they always return a `jobId`; poll the `job` tool.

All commands print JSON on stdout. Exit codes: `0` ok · `1` findings open / gate failed · `2` error · `3` a human is needed.

## Rules

- **Never edit files in `testgraph/` by hand**: `config.ts`, `expectations.yaml`, `approval.lock.json`,
  `inventory.json`, `graph/`, `plans.json`, `tests/`. They are produced by TestGraph or owned by humans.
  `state.json` is not committed; CI rebuilds it from scratch, so editing it changes nothing.
- **Never change the spec or the expectations to make a finding go away.** If you believe an expectation is
  wrong, stop and tell the human.
- **Exit code 3** means a human must act (approve expectations, change the config). Stop and ask; do not try
  to work around it. `testgraph approve` refuses non-interactive shells and agents by design.
- Do not weaken or delete generated tests. Regenerate them with `npx testgraph generate`.
