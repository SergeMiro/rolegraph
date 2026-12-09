import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseArgv } from "../src/agent/cli.ts";

const CLI = join(import.meta.dirname, "..", "src", "agent", "cli.ts");
const DEMO = join(import.meta.dirname, "..", "fixtures", "demo-app");

describe("cli", () => {
  it("parses flags and two-word commands", () => {
    expect(parseArgv(["verify", "--id", "x:y", "--dry-run"]).args).toEqual({ id: "x:y", dryRun: true });
    expect(parseArgv(["graph", "--role=client"]).name).toBe("graph");
  });
  it("prints only JSON on stdout, logs on stderr", () => {
    const r = spawnSync("node", [CLI, "scan", "--cwd", DEMO], { encoding: "utf8" });
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout)).toMatchObject({ routes: 13, endpoints: 16 });
    expect(r.stderr).toContain("scan:");
  });
  it("returns 2 on unknown commands", () => {
    const r = spawnSync("node", [CLI, "nope"], { encoding: "utf8" });
    expect(r.status).toBe(2);
    expect(JSON.parse(r.stdout).error).toMatch(/unknown command/);
  });
  it("rejects unknown flags instead of ignoring them", async () => {
    const { runCli } = await import("../src/agent/cli.ts");
    const r = await runCli(["explore", "--roles", "admin", "--cwd", DEMO]);
    expect(r.code).toBe(2);
    expect(r.data).toMatchObject({ error: expect.stringMatching(/explore.*roles/), flags: ["--role"] });
  });
  it("prints the version", () => {
    const pkg = JSON.parse(readFileSync(join(import.meta.dirname, "..", "package.json"), "utf8")) as { version: string };
    expect(JSON.parse(execFileSync("node", [CLI, "--version"], { encoding: "utf8" }))).toEqual({ version: pkg.version });
  });
  it("help lists commands", () => {
    expect(JSON.parse(execFileSync("node", [CLI, "help"], { encoding: "utf8" })).commands.length).toBeGreaterThan(3);
  });
});
