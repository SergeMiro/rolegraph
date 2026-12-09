#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { VERSION } from "../core/version.ts";
import { COMMANDS, execute, findCommand, type CommandResult } from "./commands.ts";
import { finishJob, readJob, startJob } from "./jobs.ts";

const CLI_PATH = fileURLToPath(import.meta.url);

/** Parse `cmd [sub] --flag value --bool` into a name and an args object. */
export function parseArgv(argv: string[]): { name: string; args: Record<string, unknown>; cwd: string } {
  const words: string[] = [];
  const args: Record<string, unknown> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith("--")) {
      const [k, inline] = a.slice(2).split("=", 2) as [string, string | undefined];
      const key = k.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
      if (inline !== undefined) args[key] = inline;
      else if (argv[i + 1] !== undefined && !argv[i + 1]!.startsWith("--")) args[key] = argv[++i];
      else args[key] = true;
    } else words.push(a);
  }
  // two-word commands, e.g. "expectations draft"
  const two = words.slice(0, 2).join(" ");
  const name = findCommand(two) ? two : (words[0] ?? "help");
  const cwd = typeof args.cwd === "string" ? args.cwd : process.cwd();
  delete args.cwd;
  return { name, args, cwd: resolve(cwd) };
}

export async function runCli(argv: string[]): Promise<CommandResult> {
  const { name, args, cwd } = parseArgv(argv);
  if (args.version === true && name === "help") return { code: 0, data: { version: VERSION } };
  if (name === "help" || args.help) {
    return { code: 0, data: { commands: [...COMMANDS.map((c) => ({ name: c.name, description: c.description })), { name: "job", description: "Status of a background job: job --id <id>" }], version: VERSION } };
  }
  if (name === "job") {
    if (typeof args.id !== "string") return { code: 2, data: { error: "job needs --id" } };
    try {
      const j = readJob(cwd, args.id);
      return { code: j.status === "failed" ? 2 : 0, data: j };
    } catch (e) {
      return { code: 2, data: { error: (e as Error).message } };
    }
  }
  const cmd = findCommand(name);
  if (!cmd) return { code: 2, data: { error: `unknown command: ${name}` } };
  if (args.background) {
    delete args.background;
    if (!cmd.long) return { code: 2, data: { error: `${name} is not a background command` } };
    const argv = [...name.split(" "), ...Object.entries(args).flatMap(([k, v]) => [`--${k}`, String(v)])];
    const job = startJob(cwd, CLI_PATH, argv);
    return { code: 0, data: { jobId: job.id, status: job.status } };
  }
  // strict: a mistyped flag (--roles for --role) must fail, not silently widen the run
  const parsed = cmd.args.strict().safeParse(args);
  if (!parsed.success) {
    const flags = Object.keys(cmd.args.shape).map((k) => `--${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`);
    return { code: 2, data: { error: `invalid arguments for ${name}: ${parsed.error.issues.map((i) => i.message).join("; ")}`, flags } };
  }
  try {
    return await execute(cmd, cwd, parsed.data);
  } catch (e) {
    return { code: 2, data: { error: (e as Error).message } };
  }
}

const isMain = process.argv[1] !== undefined && realpathSync(process.argv[1]) === CLI_PATH;
if (isMain) {
  const r = await runCli(process.argv.slice(2));
  process.stdout.write(JSON.stringify(r.data, null, 2) + "\n");
  if (process.env.ROLEGRAPH_JOB) finishJob(parseArgv(process.argv.slice(2)).cwd, process.env.ROLEGRAPH_JOB, r.code, r.data);
  process.exitCode = r.code;
}
