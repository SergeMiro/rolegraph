import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Access, Guard, Inventory, RecordedRequest } from "../core/types.ts";
import { DENY_REDIRECT } from "./expected.ts";

/** Action id → source file (relative to the workspace root) and exported name, from the Next.js build. */
export type ActionManifest = Map<string, { filename: string; exportedName: string }>;

/** Read .next/server/server-reference-manifest.json (production build) or .next/dev/server/… (next dev). */
export function readActionManifest(projectDir: string): ActionManifest {
  const out: ActionManifest = new Map();
  for (const f of [join(projectDir, ".next", "server", "server-reference-manifest.json"), join(projectDir, ".next", "dev", "server", "server-reference-manifest.json")]) {
    if (!existsSync(f)) continue;
    // only node/edge entries are read; the manifest's encryptionKey is never touched
    const m = JSON.parse(readFileSync(f, "utf8")) as Record<string, Record<string, { filename?: string; exportedName?: string }>>;
    for (const side of ["node", "edge"]) {
      for (const [id, e] of Object.entries(m[side] ?? {})) {
        if (e.filename && e.exportedName && !out.has(id)) out.set(id, { filename: e.filename, exportedName: e.exportedName });
      }
    }
    break;
  }
  return out;
}

export interface ActionTarget {
  id: string;
  /** "action:<file>#<name>" when linked to a scanned action, else "action:<id>" */
  path: string;
  guard: Guard;
  request: RecordedRequest;
}

/**
 * Link server action calls recorded during exploration to the scanned actions (through the build manifest).
 * `untested` are scanned actions no recorded call reaches: their permissions are not checked.
 */
export function linkActions(inv: Inventory, requests: RecordedRequest[], manifest: ActionManifest): { targets: ActionTarget[]; untested: Inventory["serverActions"] } {
  const targets = new Map<string, ActionTarget>();
  for (const r of requests) {
    if (!r.action || targets.has(r.action)) continue;
    const m = manifest.get(r.action);
    const a = m && inv.serverActions.find((x) => x.name === m.exportedName && (m.filename === x.file || m.filename.endsWith(`/${x.file}`)));
    targets.set(r.action, { id: r.action, path: a ? `action:${a.file}#${a.name}` : `action:${r.action}`, guard: a?.guard ?? "unknown", request: r });
  }
  const linked = new Set([...targets.values()].map((t) => t.path));
  return {
    targets: [...targets.values()].sort((a, b) => (a.path < b.path ? -1 : 1)),
    untested: inv.serverActions.filter((a) => !linked.has(`action:${a.file}#${a.name}`)),
  };
}

/**
 * A server action answers 200 even when it redirects (x-action-redirect), and 500 when it throws, which is
 * also how many guards deny. "threw" is decided by the caller: fine when deny was expected, an error otherwise.
 * 400/409 mean the build no longer knows the id ("stale").
 */
export function classifyAction(status: number, headers: Record<string, string>): Access | "threw" | "stale" {
  if (status === 400 || status === 409) return "stale";
  if (status >= 500) return "threw";
  if (status === 401 || status === 403 || status === 404) return "deny";
  const target = headers["x-action-redirect"] ?? (status >= 300 && status < 400 ? headers["location"] : undefined);
  if (target && DENY_REDIRECT.test(target)) return "deny";
  return status < 400 ? "allow" : "deny";
}
