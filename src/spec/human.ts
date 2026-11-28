import { createInterface } from "node:readline/promises";

/**
 * Env vars that betray a coding agent. CLAUDECODE / CLAUDE_CODE_ENTRYPOINT / AI_AGENT were observed in a
 * Claude Code shell (2026-11-28); the Codex/OpenCode names are best effort and not verified against their docs.
 * This is a speed bump only: the real protection is CI recomputing the lock plus CODEOWNERS.
 */
export const AGENT_ENV = ["CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "AI_AGENT", "CODEX_SANDBOX", "CODEX_THREAD_ID", "OPENCODE", "CI"];

export function humanAtTerminal(env: NodeJS.ProcessEnv = process.env): { ok: boolean; why?: string } {
  const agent = AGENT_ENV.find((k) => env[k]);
  if (agent) return { ok: false, why: `agent environment detected (${agent})` };
  if (!process.stdin.isTTY || !process.stderr.isTTY) return { ok: false, why: "not an interactive terminal" };
  return { ok: true };
}

export async function ask(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    return (await rl.question(question)).trim();
  } finally {
    rl.close();
  }
}
