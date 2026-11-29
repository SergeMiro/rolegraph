import { spawn } from "node:child_process";
import { existsSync, mkdirSync, openSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { readJson, writeJson } from "../core/store.ts";

export const JobSchema = z.object({
  id: z.string(),
  argv: z.array(z.string()),
  status: z.enum(["running", "done", "failed"]),
  pid: z.number().optional(),
  startedAt: z.string(),
  finishedAt: z.string().optional(),
  code: z.number().optional(),
  result: z.unknown().optional(),
});
export type Job = z.infer<typeof JobSchema>;

const dir = (root: string) => join(root, "rolegraph", ".jobs");

/** Run a CLI command detached; returns at once with the job id. The child writes its result into the job file. */
export function startJob(root: string, cliPath: string, argv: string[]): Job {
  mkdirSync(dir(root), { recursive: true });
  const id = `${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`;
  const log = openSync(join(dir(root), `${id}.log`), "a");
  const child = spawn(process.execPath, [cliPath, ...argv, "--cwd", root], {
    detached: true,
    stdio: ["ignore", "ignore", log],
    env: { ...process.env, ROLEGRAPH_JOB: id },
  });
  child.unref();
  const job: Job = { id, argv, status: "running", pid: child.pid, startedAt: new Date().toISOString() };
  writeJson(join(dir(root), `${id}.json`), job);
  return job;
}

/** Called by the child process when its command finished. */
export function finishJob(root: string, id: string, code: number, result: unknown) {
  const f = join(dir(root), `${id}.json`);
  if (!existsSync(f)) return;
  const job = readJson(f, JobSchema);
  writeJson(f, { ...job, status: code === 2 ? "failed" : "done", code, result, finishedAt: new Date().toISOString() });
}

const alive = (pid?: number) => {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Job status plus the last log lines as progress. A dead process that never reported is "failed". */
export function readJob(root: string, id: string): Job & { progress: string[] } {
  if (!/^[\w-]+$/.test(id)) throw new Error("invalid job id");
  const f = join(dir(root), `${id}.json`);
  if (!existsSync(f)) throw new Error(`no job ${id}`);
  let job = readJson(f, JobSchema);
  if (job.status === "running" && !alive(job.pid)) {
    job = { ...job, status: "failed", result: { error: "process exited without reporting" } };
    writeJson(f, job);
  }
  const logFile = join(dir(root), `${id}.log`);
  const progress = existsSync(logFile) ? readFileSync(logFile, "utf8").trim().split("\n").filter(Boolean).slice(-15) : [];
  return { ...job, progress };
}
