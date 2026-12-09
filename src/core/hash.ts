import { createHash } from "node:crypto";

export function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/**
 * Identity of a UI state: route template + set of action keys.
 * /orders/15 and /orders/999 with the same actions are one state.
 */
export function stateHash(routeTemplate: string, actionKeys: string[]): string {
  const keys = [...new Set(actionKeys)].sort();
  return sha256(JSON.stringify([routeTemplate, keys])).slice(0, 16);
}
