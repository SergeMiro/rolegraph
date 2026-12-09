import type { Expectation } from "../core/types.ts";

const norm = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();

/**
 * Every expectation must quote the spec verbatim (whitespace and case insensitive).
 * Entries without a real quote are rejected, so neither a human nor an LLM can invent requirements.
 */
export function verifyEvidence(
  spec: string,
  expectations: Expectation[],
): { accepted: Expectation[]; rejected: { expectation: Expectation; reason: string }[] } {
  const hay = norm(spec);
  const accepted: Expectation[] = [];
  const rejected: { expectation: Expectation; reason: string }[] = [];
  for (const e of expectations) {
    const quote = norm(e.evidence);
    if (quote.length < 8) rejected.push({ expectation: e, reason: "evidence is empty or shorter than 8 characters" });
    else if (!hay.includes(quote)) rejected.push({ expectation: e, reason: "evidence is not a verbatim quote of the spec" });
    else accepted.push(e);
  }
  return { accepted, rejected };
}
