import { existsSync, readFileSync } from "node:fs";
import { z } from "zod";
import { sha256 } from "../core/hash.ts";
import { readJson, writeJson } from "../core/store.ts";
import type { ApprovalStatus } from "../core/gate.ts";

export const ApprovalLockSchema = z.object({
  specHash: z.string(),
  expectationsHash: z.string(),
  /** flows.yaml is approved under the same lock when it exists */
  flowsHash: z.string().optional(),
  /** waivers.yaml too: a waiver counts only once a human approved it */
  waiversHash: z.string().optional(),
  approvedAt: z.string(),
  approvedBy: z.string(),
});
export type ApprovalLock = z.infer<typeof ApprovalLockSchema>;

export const hashText = (s: string) => sha256(s.replace(/\r\n/g, "\n"));

const hashIf = (f?: string) => (f && existsSync(f) ? hashText(readFileSync(f, "utf8")) : undefined);

export function computeLock(specFile: string, expectationsFile: string, flowsFile?: string, waiversFile?: string): Omit<ApprovalLock, "approvedAt" | "approvedBy"> {
  return {
    specHash: hashText(readFileSync(specFile, "utf8")),
    expectationsHash: hashText(readFileSync(expectationsFile, "utf8")),
    flowsHash: hashIf(flowsFile),
    waiversHash: hashIf(waiversFile),
  };
}

/** Write the lock. Only the human-facing CLI path may call this (see agent/commands.ts approve). */
export function approve(specFile: string, expectationsFile: string, lockFile: string, approvedBy: string, flowsFile?: string, waiversFile?: string): ApprovalLock {
  const lock: ApprovalLock = { ...computeLock(specFile, expectationsFile, flowsFile, waiversFile), approvedAt: new Date().toISOString(), approvedBy };
  writeJson(lockFile, lock);
  return lock;
}

/** Any change to the spec or to the expectations drops the approval. */
export function checkApproval(specFile: string, expectationsFile: string, lockFile: string, flowsFile?: string, waiversFile?: string): ApprovalStatus {
  if (!existsSync(expectationsFile) || !existsSync(specFile) || !existsSync(lockFile)) return "missing";
  const lock = readJson(lockFile, ApprovalLockSchema);
  const now = computeLock(specFile, expectationsFile, flowsFile, waiversFile);
  if (now.specHash !== lock.specHash) return "spec_changed";
  if (now.expectationsHash !== lock.expectationsHash) return "expectations_changed";
  if (now.flowsHash !== lock.flowsHash) return "flows_changed";
  if (now.waiversHash !== lock.waiversHash) return "waivers_changed";
  return "ok";
}
