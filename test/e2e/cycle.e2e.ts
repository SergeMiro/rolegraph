import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterAll, describe, expect, it } from "vitest";
import { approve } from "../../src/spec/approval.ts";
import { DemoCopy } from "./copy.ts";
import { startFakeLlm } from "./fake-llm-server.ts";
import { fixFor } from "./fixes.ts";
import { AGENT_ENV } from "../../src/spec/human.ts";

const ROOT = join(import.meta.dirname, "..", "..");
const CLI = join(ROOT, "src", "agent", "cli.ts");
const MCP = join(ROOT, "src", "agent", "mcp.ts");

type Call = (cmd: string, args?: Record<string, string>) => Promise<{ code: number; data: Record<string, unknown> }>;

/** The human part: approve the expectations and configure an LLM (here a local fake). */
async function humanSetup(copy: DemoCopy, llmUrl: string) {
  const cfg = join(copy.dir, "rolegraph", "config.ts");
  writeFileSync(cfg, readFileSync(cfg, "utf8").replace("  browser:", `  llm: { provider: "openai", model: "fake", baseUrl: ${JSON.stringify(llmUrl)} },\n  gate: { require: ["scan", "matrix", "explore", "spec"] }, // the agent loop skips the slow test phase\n  browser:`));
  const tg = (f: string) => join(copy.dir, "rolegraph", f);
  approve(join(copy.dir, "SPEC.md"), tg("expectations.yaml"), tg("approval.lock.json"), "e2e-human", tg("flows.yaml"));
  await copy.start();
}

/** The agent part: only commands and the `next` field drive it. */
async function agentLoop(copy: DemoCopy, call: Call, log: string[]) {
  const ci = async () => {
    const r = await call("ci", { skip: "test" });
    return r.data as { gate: { passed: boolean } };
  };
  let result = await ci();
  const applied = new Set<string>();
  for (let round = 0; round < 6 && !result.gate.passed; round++) {
    const next = (await call("next", { limit: "50" })).data as { humanRequired?: string; findings: { id: string }[] };
    expect(next.humanRequired).toBeUndefined();
    let changed = false;
    for (const f of next.findings) {
      const fix = fixFor(f.id);
      if (!fix) throw new Error(`agent has no fix for ${f.id}`);
      if (applied.has(fix.name)) continue;
      fix.apply(copy);
      applied.add(fix.name);
      log.push(`fix: ${fix.name}`);
      changed = true;
    }
    if (changed) await copy.start();
    for (const f of next.findings) {
      const v = await call("verify", { id: f.id });
      log.push(`verify ${f.id} → ${(v.data as { status?: string }).status}`);
    }
    result = await ci();
  }
  return result;
}

const cleanEnv = (extra: Record<string, string>) => {
  const env: Record<string, string> = { ...(process.env as Record<string, string>), ...extra };
  for (const k of AGENT_ENV) delete env[k];
  return env;
};

describe("stage 7: full agent cycle on demo-app", () => {
  const disposers: (() => Promise<void>)[] = [];
  afterAll(async () => {
    for (const d of disposers) await d();
  });

  it("through the CLI: next → fix → verify until the gate passes", async () => {
    const copy = new DemoCopy(3104);
    const llm = await startFakeLlm();
    disposers.push(() => copy.dispose(), llm.close);
    await humanSetup(copy, llm.url);
    const env = cleanEnv({ ...copy.env(), OPENAI_API_KEY: "fake", ROLEGRAPH_CHANNEL: process.env.ROLEGRAPH_CHANNEL ?? "chrome" });
    const call: Call = async (cmd, args = {}) => {
      // async on purpose: the fake LLM server lives in this process and must keep answering
      const child = spawn("node", [CLI, ...cmd.split(" "), ...Object.entries(args).flatMap(([k, v]) => [`--${k}`, v]), "--cwd", copy.dir], { env, stdio: ["ignore", "pipe", "ignore"] });
      let out = "";
      child.stdout.on("data", (c) => (out += c));
      const code = await new Promise<number>((r) => child.on("exit", (c) => r(c ?? 2)));
      return { code, data: JSON.parse(out) as Record<string, unknown> };
    };
    const log: string[] = [];
    const result = await agentLoop(copy, call, log);
    expect(result.gate, log.join("\n")).toMatchObject({ passed: true, exitCode: 0 });

    // tampering with state.json does not change the CI verdict
    const state = join(copy.dir, "rolegraph", "state.json");
    const s = JSON.parse(readFileSync(state, "utf8"));
    s.findings.push({ id: "fake", type: "api_leak", source: "matrix", title: "x", detail: "", severity: "high", status: "open", firstSeen: "x", lastSeen: "x" });
    writeFileSync(state, JSON.stringify(s));
    expect((await call("gate")).code).toBe(1);
    expect(((await call("ci", { skip: "test" })).data as { gate: { passed: boolean } }).gate.passed).toBe(true);
  });

  it("through MCP: same cycle; approve is not offered; long commands are jobs", async () => {
    const copy = new DemoCopy(3105);
    const llm = await startFakeLlm();
    disposers.push(() => copy.dispose(), llm.close);
    await humanSetup(copy, llm.url);
    const env = cleanEnv({ ...copy.env(), OPENAI_API_KEY: "fake", ROLEGRAPH_ROOT: copy.dir, ROLEGRAPH_CHANNEL: process.env.ROLEGRAPH_CHANNEL ?? "chrome", ROLEGRAPH_QUIET: "1" });
    const client = new Client({ name: "e2e-agent", version: "1.0.0" });
    await client.connect(new StdioClientTransport({ command: "node", args: [MCP], env, cwd: copy.dir }));
    disposers.push(() => client.close());
    const tools = (await client.listTools()).tools.map((t) => t.name);
    expect(tools).not.toContain("approve");
    expect(tools).toEqual(expect.arrayContaining(["status", "next", "verify", "gate", "explore", "matrix", "job"]));

    const call: Call = async (cmd, args = {}) => {
      const res = (await client.callTool({ name: cmd.replace(/ /g, "_"), arguments: args }, undefined, { timeout: 600_000 })) as { content: { text: string }[] };
      let data = JSON.parse(res.content[0]!.text) as Record<string, unknown>;
      if (typeof data.jobId === "string") {
        // poll the background job
        for (;;) {
          await new Promise((r) => setTimeout(r, 1000));
          const j = (await client.callTool({ name: "job", arguments: { id: data.jobId } })) as { content: { text: string }[] };
          const job = JSON.parse(j.content[0]!.text) as { status: string; result: Record<string, unknown>; code: number };
          if (job.status !== "running") {
            data = { exitCode: job.code, ...job.result };
            break;
          }
        }
      }
      return { code: Number(data.exitCode ?? 0), data };
    };
    const log: string[] = [];
    const result = await agentLoop(copy, call, log);
    expect(result.gate, log.join("\n")).toMatchObject({ passed: true, exitCode: 0 });
    expect(llm.calls()).toBeGreaterThan(0);
  });
});


