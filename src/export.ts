import type { GateResult } from "./core/gate.ts";
import type { Finding, Inventory } from "./core/types.ts";

/** The source file a finding is about: the route/endpoint/action file it names, else the inventory. */
export function fileOf(f: Finding, inv?: Inventory): string {
  if (!inv) return "rolegraph/inventory.json";
  const action = /action:([^#\s]+)#/.exec(f.id)?.[1];
  if (action) return action;
  // ids end with a path template, e.g. api_leak:client:DELETE:/api/users/:id or missing:route:/admin/reports
  const candidates = [...inv.endpoints, ...inv.routes].filter((x) => f.id.includes(`:${x.path}`) || f.title.includes(` ${x.path}`));
  candidates.sort((a, b) => b.path.length - a.path.length); // the most specific path wins
  return candidates[0]?.file ?? "rolegraph/inventory.json";
}

const LEVEL = { high: "error", medium: "warning", low: "note" } as const;

/** SARIF 2.1.0 for GitHub code scanning: one result per open finding, one rule per finding type. */
export function toSarif(findings: Finding[], inv: Inventory | undefined, version: string): object {
  const open = findings.filter((f) => f.status === "open");
  const types = [...new Set(open.map((f) => f.type))].sort();
  return {
    $schema: "https://json.schemastore.org/sarif-2.1.0.json",
    version: "2.1.0",
    runs: [
      {
        tool: {
          driver: {
            name: "RoleGraph",
            version,
            informationUri: "https://github.com/SergeMiro/rolegraph",
            rules: types.map((t) => ({ id: t, shortDescription: { text: `RoleGraph ${t.replace(/_/g, " ")}` } })),
          },
        },
        results: open.map((f) => ({
          ruleId: f.type,
          level: LEVEL[f.severity],
          message: { text: `${f.title}${f.detail ? `\n${f.detail}` : ""}\nRe-check: rolegraph verify --id ${f.id}` },
          locations: [{ physicalLocation: { artifactLocation: { uri: fileOf(f, inv) }, region: { startLine: 1 } } }],
          // stable across runs, so code scanning tracks one alert per defect
          partialFingerprints: { rolegraphId: f.id },
        })),
      },
    ],
  };
}

const xml = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]!);

/** JUnit XML: every finding is a test case (open = failed), plus the gate itself. */
export function toJunit(findings: Finding[], gate: GateResult): string {
  const cases = findings.map(
    (f) =>
      `    <testcase classname="rolegraph.${xml(f.type)}" name="${xml(f.id)}">${
        f.status === "open" ? `<failure message="${xml(f.title)}" type="${xml(f.severity)}">${xml(f.detail)}</failure>` : ""
      }</testcase>`,
  );
  cases.push(`    <testcase classname="rolegraph" name="gate">${gate.passed ? "" : `<failure message="${xml(gate.reasons.join("; "))}"/>`}</testcase>`);
  const failures = findings.filter((f) => f.status === "open").length + (gate.passed ? 0 : 1);
  return `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="rolegraph" tests="${cases.length}" failures="${failures}">
  <testsuite name="rolegraph" tests="${cases.length}" failures="${failures}">
${cases.join("\n")}
  </testsuite>
</testsuites>
`;
}
