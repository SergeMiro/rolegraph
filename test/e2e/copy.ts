import { execSync, spawn, type ChildProcess } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const DEMO = join(import.meta.dirname, "..", "..", "fixtures", "demo-app");

/** An isolated copy of demo-app (own build, DB and port) that a test may patch and rebuild. */
export class DemoCopy {
  readonly dir: string;
  readonly db: string;
  readonly url: string;
  readonly port: number;
  private server?: ChildProcess;
  constructor(port: number) {
    this.port = port;
    // inside the repo: Turbopack only compiles files under the workspace root (nearest lockfile)
    mkdirSync(join(DEMO, "..", "..", ".tmp"), { recursive: true });
    this.dir = mkdtempSync(join(DEMO, "..", "..", ".tmp", "demo-"));
    cpSync(DEMO, this.dir, {
      recursive: true,
      filter: (src) => !/\/(node_modules|\.next|data)(\/|$)/.test(src.slice(DEMO.length)) && !src.includes("/rolegraph/.auth") && !src.endsWith("state.json"),
    });
    symlinkSync(join(DEMO, "node_modules"), join(this.dir, "node_modules"));
    this.db = join(this.dir, "app.db");
    this.url = `http://localhost:${port}`;
  }
  patch(file: string, from: string, to: string) {
    const p = join(this.dir, file);
    const src = readFileSync(p, "utf8");
    if (!src.includes(from)) throw new Error(`patch target not found in ${file}`);
    writeFileSync(p, src.replace(from, to));
  }
  env() {
    return { ...process.env, DEMO_DB: this.db, DEMO_URL: this.url };
  }
  async start() {
    await this.stop();
    execSync("node scripts/seed.mjs", { cwd: this.dir, env: this.env(), stdio: "ignore" });
    execSync("node node_modules/next/dist/bin/next build", { cwd: this.dir, env: this.env(), stdio: "ignore" });
    this.server = spawn("node", ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", String(this.port)], { cwd: this.dir, env: this.env(), stdio: "ignore" });
    for (let i = 0; i < 100; i++) {
      try {
        if ((await fetch(this.url)).ok) return;
      } catch {
        /* starting */
      }
      await new Promise((r) => setTimeout(r, 300));
    }
    throw new Error("copy did not start");
  }
  async stop() {
    if (!this.server) return;
    const s = this.server;
    this.server = undefined;
    await new Promise<void>((r) => {
      s.once("exit", () => r());
      s.kill();
    });
  }
  async dispose() {
    await this.stop();
    rmSync(this.dir, { recursive: true, force: true });
  }
}
