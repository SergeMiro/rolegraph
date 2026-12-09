import { execSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestProject } from "vitest/node";

export const DEMO = join(import.meta.dirname, "..", "..", "fixtures", "demo-app");
const PORT = Number(process.env.ROLEGRAPH_E2E_PORT ?? 3101);

let server: ChildProcess | undefined;

export async function startServer(db: string): Promise<ChildProcess> {
  const child = spawn("node", [join(DEMO, "node_modules", "next", "dist", "bin", "next"), "start", "-H", "127.0.0.1", "-p", String(PORT)], {
    cwd: DEMO,
    env: { ...process.env, DEMO_DB: db },
    stdio: ["ignore", "ignore", "inherit"],
  });
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`http://localhost:${PORT}/`)).ok) return child;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  child.kill();
  throw new Error("demo-app did not start");
}

export default async function setup(project: TestProject) {
  const db = join(tmpdir(), `tg-e2e-${process.pid}.db`);
  execSync("node scripts/seed.mjs", { cwd: DEMO, env: { ...process.env, DEMO_DB: db }, stdio: "ignore" });
  if (!(process.env.ROLEGRAPH_E2E_SKIP_BUILD && existsSync(join(DEMO, ".next", "BUILD_ID")))) {
    execSync("node node_modules/next/dist/bin/next build", { cwd: DEMO, stdio: "ignore" });
  }
  server = await startServer(db);
  project.provide("demoUrl", `http://localhost:${PORT}`);
  project.provide("demoDb", db);
  return async () => {
    server?.kill();
    for (const s of ["", "-wal", "-shm"]) rmSync(db + s, { force: true });
  };
}

declare module "vitest" {
  export interface ProvidedContext {
    demoUrl: string;
    demoDb: string;
  }
}
