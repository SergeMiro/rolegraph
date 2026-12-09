import type { ApiCall, Field } from "../core/types.ts";

/**
 * Forms are filled from their declared constraints (type, required, min/max, length, pattern, options).
 * No LLM is needed; an optional Resolver (LLM or other) only helps when the server rejects a value.
 */

export interface SubmitResult {
  status: "success" | "validation" | "server_error";
  /** validation messages; `field` is the field key when the message could be attributed */
  errors: { field?: string; message: string }[];
  apiCalls: ApiCall[];
}

export interface FormDriver {
  /** Currently visible, enabled fields. Called again after filling to discover dependent fields. */
  fields(): Promise<Field[]>;
  fill(field: Field, value: string): Promise<void>;
  submit(): Promise<SubmitResult>;
}

/** Proposes a value for a field the heuristics could not satisfy. Its output is validated by code. */
export type Resolver = (input: { field: Field; error?: string; attempt: number }) => Promise<string | undefined>;

export interface FillOptions {
  /** unique token mixed into text values, so the created record can be found afterwards */
  token: string;
  overrides?: Record<string, string>;
  resolver?: Resolver;
  maxAttempts?: number;
}

export interface FillResult {
  outcome: "ok" | "blocked" | "server_error";
  values: Record<string, string>;
  /** every field met, dependent ones included, in discovery order */
  fields: Field[];
  apiCalls: ApiCall[];
  errors: { field?: string; message: string }[];
}

const DIGITS = "1234567890";
const LOWER = "abcdefghijklmnopqrstuvwxyz";

/**
 * Deterministic generator for the common regex subset used in HTML `pattern` attributes.
 * Returns undefined for constructs it does not understand (lookarounds, backrefs).
 */
export function fromPattern(pattern: string): string | undefined {
  if (/\(\?[=!<]|\\[1-9]/.test(pattern)) return undefined;
  let i = 0;
  const out: string[] = [];
  const readAtom = (): string[] | undefined => {
    const c = pattern[i];
    if (c === undefined) return undefined;
    if (c === "\\") {
      const n = pattern[i + 1];
      i += 2;
      if (n === "d") return [...DIGITS];
      if (n === "w") return [...LOWER];
      if (n === "s") return [" "];
      if (n === undefined) return undefined;
      return [n];
    }
    if (c === "[") {
      const end = pattern.indexOf("]", i + 2);
      if (end < 0) return undefined;
      const body = pattern.slice(i + 1, end);
      i = end + 1;
      if (body.startsWith("^")) return [[..."xq_"].find((ch) => !body.includes(ch)) ?? "~"];
      const chars: string[] = [];
      for (let k = 0; k < body.length; k++) {
        const a = body[k]!;
        if (a === "\\" && body[k + 1]) {
          const n = body[k + 1]!;
          chars.push(...(n === "d" ? [...DIGITS] : n === "w" ? [...LOWER] : [n]));
          k++;
        } else if (body[k + 1] === "-" && body[k + 2]) {
          const from = a.charCodeAt(0);
          const to = body[k + 2]!.charCodeAt(0);
          for (let x = from; x <= to; x++) chars.push(String.fromCharCode(x));
          k += 2;
        } else chars.push(a);
      }
      return chars.length ? chars : undefined;
    }
    if (c === "(") {
      // group: take the first alternative
      let depth = 0;
      let j = i;
      for (; j < pattern.length; j++) {
        if (pattern[j] === "\\") j++;
        else if (pattern[j] === "(") depth++;
        else if (pattern[j] === ")" && --depth === 0) break;
      }
      const inner = pattern.slice(i + 1, j).replace(/^\?:/, "");
      i = j + 1;
      const first = splitTopLevel(inner)[0] ?? "";
      const v = fromPattern(first);
      return v === undefined ? undefined : [v];
    }
    if (c === "." ) {
      i++;
      return ["a"];
    }
    if ("^$".includes(c)) {
      i++;
      return [""];
    }
    i++;
    return [c];
  };
  const top = splitTopLevel(pattern);
  if (top.length > 1) return fromPattern(top[0]!);
  while (i < pattern.length) {
    const atom = readAtom();
    if (!atom) return undefined;
    let min = 1;
    const q = pattern[i];
    if (q === "{") {
      const end = pattern.indexOf("}", i);
      const [a, b] = pattern.slice(i + 1, end).split(",");
      min = Number(a);
      if (b !== undefined && b !== "" && Number(b) < min) return undefined;
      i = end + 1;
    } else if (q === "+") {
      i++;
    } else if (q === "*" || q === "?") {
      min = 0;
      i++;
    }
    if (pattern[i] === "?") i++; // lazy modifier
    for (let k = 0; k < min; k++) out.push(atom[k % atom.length]!);
  }
  return out.join("");
}

function splitTopLevel(p: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let cls = false;
  let cur = "";
  for (let k = 0; k < p.length; k++) {
    const ch = p[k]!;
    if (ch === "\\") {
      cur += ch + (p[k + 1] ?? "");
      k++;
      continue;
    }
    if (ch === "[") cls = true;
    else if (ch === "]") cls = false;
    else if (!cls && ch === "(") depth++;
    else if (!cls && ch === ")") depth--;
    if (ch === "|" && depth === 0 && !cls) {
      parts.push(cur);
      cur = "";
    } else cur += ch;
  }
  parts.push(cur);
  return parts;
}

/** Code-side check that a value satisfies the field's declared constraints. */
export function satisfies(field: Field, value: string): boolean {
  if (field.required && value === "" && field.type !== "checkbox" && field.type !== "switch") return false;
  if (value === "") return true;
  if (field.type === "number") {
    const n = Number(value);
    if (!Number.isFinite(n)) return false;
    if (field.min !== undefined && n < field.min) return false;
    if (field.max !== undefined && n > field.max) return false;
  }
  if (field.minLength !== undefined && value.length < field.minLength) return false;
  if (field.maxLength !== undefined && value.length > field.maxLength) return false;
  if (field.pattern) {
    // the pattern comes from the app's HTML; refuse absurd ones rather than risk a pathological regex
    if (field.pattern.length > 300) return false;
    try {
      if (!new RegExp(`^(?:${field.pattern})$`, "v").test(value)) return false;
    } catch {
      return false;
    }
  }
  if (field.type === "email" && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value)) return false;
  if (field.options?.length && !field.options.includes(value)) return false;
  return true;
}

function fitLength(field: Field, s: string): string {
  let v = s;
  if (field.maxLength !== undefined) v = v.slice(0, field.maxLength);
  if (field.minLength !== undefined) while (v.length < field.minLength) v += "x";
  return v;
}

/** A typical valid value for the field, or undefined when constraints cannot be met by heuristics. */
export function validValue(field: Field, token: string): string | undefined {
  if (field.options?.length) return field.options.find((o) => o !== "") ?? field.options[0];
  switch (field.type) {
    case "checkbox":
    case "switch":
      return "true";
    case "number": {
      const lo = field.min ?? 1;
      const hi = field.max ?? lo + 10;
      const v = lo <= 1 && hi >= 1 ? 1 : lo;
      return v <= hi ? String(v) : undefined;
    }
    case "date":
      return "2026-01-15";
    case "email":
      return fitLength(field, `tg+${token}@example.com`);
    case "tel":
      return "+15555550123";
    case "url":
      return "https://example.com";
    case "password":
      return fitLength(field, `Passw0rd!${token}`);
  }
  if (field.pattern) {
    const v = fromPattern(field.pattern);
    return v !== undefined && satisfies(field, v) ? v : undefined;
  }
  return fitLength(field, `tg-${token}`);
}

/** Valid-by-constraint edge values. A server must accept or politely reject them, never crash. */
export function boundaryCases(field: Field): { name: string; value: string }[] {
  const out: { name: string; value: string }[] = [];
  if (field.type === "number") {
    if (field.min !== undefined) out.push({ name: `${field.key}=min(${field.min})`, value: String(field.min) });
    if (field.max !== undefined) out.push({ name: `${field.key}=max(${field.max})`, value: String(field.max) });
  }
  if (field.options && field.options.length > 1) {
    for (const o of field.options.filter((o) => o !== "").slice(1)) out.push({ name: `${field.key}=${o}`, value: o });
  }
  return out;
}

/** Values that must be rejected with a validation error (not success, not a 5xx). */
export function invalidCases(field: Field): { name: string; value: string }[] {
  const out: { name: string; value: string }[] = [];
  if (field.type === "checkbox" || field.type === "switch") return out;
  if (field.required && !field.options?.length) out.push({ name: `${field.key}:empty`, value: "" });
  if (field.type === "number") {
    if (field.min !== undefined) out.push({ name: `${field.key}:below-min`, value: String(field.min - 1) });
    if (field.max !== undefined) out.push({ name: `${field.key}:above-max`, value: String(field.max + 1) });
  }
  if (field.minLength !== undefined && field.minLength > 1) {
    out.push({ name: `${field.key}:too-short`, value: "a".repeat(field.minLength - 1) });
  }
  if (field.type === "email") out.push({ name: `${field.key}:bad-email`, value: "not-an-email" });
  if (field.pattern) {
    const bad = ["!!", "a", "0"].find((v) => !satisfies({ ...field, required: false, minLength: undefined }, v));
    if (bad) out.push({ name: `${field.key}:pattern`, value: bad });
  }
  return out;
}

/**
 * Fill visible fields, re-scan for fields that appeared (dependent fields), submit,
 * and on validation errors ask the resolver. Without a resolver a rejected form is "blocked".
 */
export async function fillForm(driver: FormDriver, opts: FillOptions): Promise<FillResult> {
  const values: Record<string, string> = {};
  const byKey = new Map<string, Field>();
  const fillVisible = async () => {
    for (let round = 0; round < 5; round++) {
      const fresh = (await driver.fields()).filter((f) => !(f.key in values));
      if (!fresh.length) return;
      for (const f of fresh) {
        byKey.set(f.key, f);
        let v = opts.overrides?.[f.key] ?? validValue(f, opts.token);
        if (v === undefined && opts.resolver) {
          const r = await opts.resolver({ field: f, attempt: 0 });
          if (r !== undefined && satisfies(f, r)) v = r;
        }
        v ??= `tg-${opts.token}`;
        values[f.key] = v;
        await driver.fill(f, v);
      }
    }
  };
  await fillVisible();
  const maxAttempts = opts.maxAttempts ?? 3;
  let last: SubmitResult = { status: "validation", errors: [], apiCalls: [] };
  const allCalls: ApiCall[] = [];
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    last = await driver.submit();
    allCalls.push(...last.apiCalls);
    if (last.status === "success") return { outcome: "ok", values, fields: [...byKey.values()], apiCalls: allCalls, errors: [] };
    if (last.status === "server_error") return { outcome: "server_error", values, fields: [...byKey.values()], apiCalls: allCalls, errors: last.errors };
    if (!opts.resolver) break;
    let changed = false;
    for (const err of last.errors) {
      const targets = err.field ? [byKey.get(err.field)].filter((f): f is Field => !!f) : [...byKey.values()];
      for (const f of targets) {
        if (opts.overrides && f.key in opts.overrides) continue; // the variant under test stays fixed
        // a proposal that breaks the declared constraints is discarded and asked again
        for (let ask = 0; ask < 2; ask++) {
          const r = await opts.resolver({ field: f, error: err.message, attempt });
          if (r !== undefined && r !== values[f.key] && satisfies(f, r)) {
            values[f.key] = r;
            await driver.fill(f, r);
            changed = true;
            break;
          }
        }
      }
    }
    await fillVisible();
    if (!changed) break;
  }
  return { outcome: "blocked", values, fields: [...byKey.values()], apiCalls: allCalls, errors: last.errors };
}
