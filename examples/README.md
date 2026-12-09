# Connecting coding agents

Both setups give the agent the RoleGraph tools over MCP and a **Stop hook** that refuses to let the agent
finish while `rolegraph gate` fails. `rolegraph init` copies the hook to `rolegraph/hooks/rolegraph-stop.mjs`.

## Claude Code

- `claude-code/.mcp.json` → project root (or `claude mcp add --transport stdio --scope project rolegraph -- npx --no-install rolegraph-mcp`).
  Claude Code asks once before using a project-scoped server.
- `claude-code/.claude/settings.json` → merge the `hooks.Stop` entry into your `.claude/settings.json`.

Docs: https://code.claude.com/docs/en/mcp · https://code.claude.com/docs/en/hooks

## Codex

- `codex/.codex/config.toml` → `.codex/config.toml` (or `codex mcp add rolegraph -- npx --no-install rolegraph-mcp`).
- `codex/.codex/hooks.json` → `.codex/hooks.json`. Codex asks you to review and trust non-managed hooks (`/hooks`).

Docs: https://learn.chatgpt.com/docs/extend/mcp?surface=cli · https://learn.chatgpt.com/docs/hooks

## How the hook decides

| `rolegraph gate` | hook |
|---|---|
| exit 0 | lets the agent stop |
| exit 1 | blocks with the open findings and their `verify` commands as the reason |
| a human is needed (approval) | lets the agent stop with a message for you |
| gate cannot run | lets the agent stop (never traps the agent on a broken setup) |

After 5 consecutive blocks (`ROLEGRAPH_STOP_MAX`) the hook gives up and leaves it to a human.
