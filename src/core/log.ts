/** stdout is reserved for JSON results; everything human-readable goes to stderr. */
export function log(...args: unknown[]): void {
  if (process.env.TESTGRAPH_QUIET) return;
  process.stderr.write(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ") + "\n");
}
