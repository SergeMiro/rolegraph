import type { NewFinding } from "../core/findings.ts";

/** Field names that no API response should carry to any role (compared without case, "_" and "-"). */
export const DEFAULT_SENSITIVE = [
  "password", "passwordHash", "hashedPassword", "passHash", "salt",
  "secret", "clientSecret", "apiSecret", "apiKey", "privateKey",
  "token", "accessToken", "refreshToken", "sessionToken", "resetToken",
  "otp", "totpSecret", "mfaSecret", "ssn", "cardNumber", "cvv",
];

const norm = (k: string) => k.toLowerCase().replace(/[_-]/g, "");

/** Every key name anywhere in a JSON value. */
export function keysOf(value: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(value)) for (const v of value) keysOf(v, out);
  else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      out.add(k);
      keysOf(v, out);
    }
  }
  return out;
}

export interface FieldRules {
  /** replaces DEFAULT_SENSITIVE */
  sensitive?: string[];
  /** "METHOD /path/template" → role → field names that role must not receive */
  hidden?: Record<string, Record<string, string[]>>;
}

/**
 * Field-level leaks in one JSON response: sensitive fields for any role, plus the fields the config hides
 * from this role. A role may call an endpoint and still must not see every column.
 */
export function fieldLeaks(role: string, method: string, path: string, body: unknown, rules: FieldRules = {}): NewFinding[] {
  const keys = keysOf(body);
  const sensitive = new Set((rules.sensitive ?? DEFAULT_SENSITIVE).map(norm));
  const hidden = new Set((rules.hidden?.[`${method} ${path}`]?.[role] ?? []).map(norm));
  const out: NewFinding[] = [];
  for (const k of [...keys].sort()) {
    const why = sensitive.has(norm(k)) ? "a sensitive field" : hidden.has(norm(k)) ? `hidden from ${role} by fields.hidden in the config` : undefined;
    if (!why) continue;
    out.push({
      id: `field_leak:${role}:${method}:${path}:${k}`,
      type: "field_leak",
      source: "matrix",
      role,
      title: `${method} ${path} returns "${k}" to ${role}`,
      detail: `"${k}" is ${why}. Select only the fields this role may see.`,
      severity: "high",
      verify: { kind: "matrix", role, method, path, horizontal: false },
    });
  }
  return out;
}
