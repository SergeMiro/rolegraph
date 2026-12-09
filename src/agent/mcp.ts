#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { VERSION } from "../core/version.ts";
import { COMMANDS, execute } from "./commands.ts";
import { readJob, startJob } from "./jobs.ts";

const toolName = (cmd: string) => cmd.replace(/\s+/g, "_");

/**
 * MCP server over the same command table as the CLI. `approve` is never exposed (mcp: false).
 * Long commands run as background jobs: the tool returns a jobId at once, `job` reports progress.
 */
export function createServer(root: string, cliPath: string): McpServer {
  const server = new McpServer({ name: "rolegraph", version: VERSION });
  const reply = (code: number, data: unknown) => ({
    content: [{ type: "text" as const, text: JSON.stringify({ exitCode: code, ...((data && typeof data === "object" ? data : { result: data }) as object) }, null, 2) }],
    isError: code === 2,
  });
  for (const cmd of COMMANDS.filter((c) => c.mcp)) {
    server.registerTool(toolName(cmd.name), { description: cmd.description + (cmd.long ? " (runs in the background: returns a jobId, poll with `job`)" : ""), inputSchema: cmd.args.shape }, async (args: Record<string, unknown>) => {
      if (cmd.long) {
        const argv = [...cmd.name.split(" "), ...Object.entries(args).flatMap(([k, v]) => (v === undefined ? [] : [`--${k}`, String(v)]))];
        const job = startJob(root, cliPath, argv);
        return reply(0, { jobId: job.id, status: job.status, then: `call job with id ${job.id}` });
      }
      try {
        const r = await execute(cmd, root, cmd.args.parse(args));
        return reply(r.code, r.data);
      } catch (e) {
        return reply(2, { error: (e as Error).message });
      }
    });
  }
  server.registerTool("job", { description: "Status, progress and result of a background job", inputSchema: { id: z.string() } }, async ({ id }: { id: string }) => {
    try {
      const j = readJob(root, id);
      return reply(j.status === "failed" ? 2 : 0, j);
    } catch (e) {
      return reply(2, { error: (e as Error).message });
    }
  });
  return server;
}

const here = fileURLToPath(import.meta.url);
if (process.argv[1] && realpathSync(process.argv[1]) === here) {
  const root = resolve(process.env.ROLEGRAPH_ROOT ?? process.cwd());
  const cli = here.replace(/mcp\.(ts|js)$/, "cli.$1");
  await createServer(root, cli).connect(new StdioServerTransport());
}
