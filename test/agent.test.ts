import { mkdirSync, mkdtempSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { readJob, startJob } from "../src/agent/jobs.ts";
import { createServer } from "../src/agent/mcp.ts";
import { Engine } from "../src/engine.ts";

const CLI = join(import.meta.dirname, "..", "src", "agent", "cli.ts");

function project(): string {
  const root = mkdtempSync(join(tmpdir(), "tg-agent-"));
  mkdirSync(join(root, "app"), { recursive: true });
  mkdirSync(join(root, "rolegraph"), { recursive: true });
  writeFileSync(join(root, "app", "page.tsx"), "export default function P() { return null }");
  writeFileSync(join(root, "rolegraph", "config.ts"), `export default { baseUrl: "http://localhost:1", roles: [{ name: "admin", login: { storageState: "s" } }] };\n`);
  return root;
}

describe("background jobs", () => {
  it("return at once and report the result later", async () => {
    const root = project();
    const job = startJob(root, CLI, ["scan"]);
    expect(job.status).toBe("running");
    let j = readJob(root, job.id);
    for (let i = 0; i < 100 && j.status === "running"; i++) {
      await new Promise((r) => setTimeout(r, 100));
      j = readJob(root, job.id);
    }
    expect(j).toMatchObject({ status: "done", code: 0, result: { routes: 1 } });
    expect(j.progress.join("\n")).toContain("scan:");
  });
  it("reject odd ids", () => {
    expect(() => readJob(project(), "../x")).toThrow(/invalid/);
  });
});

describe("mcp server", () => {
  it("exposes the command table without approve; long commands become jobs", async () => {
    const root = project();
    const [a, b] = InMemoryTransport.createLinkedPair();
    await createServer(root, CLI).connect(a);
    const client = new Client({ name: "t", version: "1" });
    await client.connect(b);
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).not.toContain("approve");
    expect(names).not.toContain("init");
    expect(names).toEqual(expect.arrayContaining(["scan", "status", "next", "gate", "verify", "explore", "matrix", "expectations_draft", "job"]));
    const scan = (await client.callTool({ name: "scan", arguments: {} })) as { content: { text: string }[] };
    expect(JSON.parse(scan.content[0]!.text)).toMatchObject({ exitCode: 0, routes: 1 });
    const ex = (await client.callTool({ name: "explore", arguments: {} })) as { content: { text: string }[] };
    expect(JSON.parse(ex.content[0]!.text).jobId).toMatch(/^[\w-]+$/);
    const gate = (await client.callTool({ name: "gate", arguments: {} })) as { content: { text: string }[] };
    expect(JSON.parse(gate.content[0]!.text).exitCode).toBe(1);
    await client.close();
  });
});

describe("init", () => {
  it("creates config, AGENTS.md, CODEOWNERS, hook and gitignore lines without overwriting", () => {
    const root = mkdtempSync(join(tmpdir(), "tg-init-"));
    const r = new Engine(root).init();
    expect(r.created.sort()).toEqual([".github/CODEOWNERS", "AGENTS.md", "rolegraph/config.ts", "rolegraph/hooks/rolegraph-stop.mjs"]);
    expect(readFileSync(join(root, ".gitignore"), "utf8")).toContain("rolegraph/state.json");
    const again = new Engine(root).init();
    expect(again.created).toEqual([]);
    expect(again.gitignore).toEqual([]);
    expect(existsSync(join(root, "AGENTS.md"))).toBe(true);
  });
});
