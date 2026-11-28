#!/usr/bin/env node
import { resolve } from "node:path";
import { Engine } from "../engine.ts";
import { COMMANDS, findCommand, type CommandResult } from "./commands.ts";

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
  if (name === "help" || args.help) {
    return { code: 0, data: { commands: COMMANDS.map((c) => ({ name: c.name, description: c.description })) } };
  }
  const cmd = findCommand(name);
  if (!cmd) return { code: 2, data: { error: `unknown command: ${name}` } };
  const parsed = cmd.args.safeParse(args);
  if (!parsed.success) return { code: 2, data: { error: `invalid arguments: ${parsed.error.message}` } };
  try {
    return await cmd.run(new Engine(cwd), parsed.data);
  } catch (e) {
    return { code: 2, data: { error: (e as Error).message } };
  }
}

const isMain = process.argv[1] && /cli\.(js|ts)$/.test(process.argv[1]);
if (isMain) {
  const r = await runCli(process.argv.slice(2));
  process.stdout.write(JSON.stringify(r.data, null, 2) + "\n");
  process.exitCode = r.code;
}
