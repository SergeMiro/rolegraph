"use client";
import { useState } from "react";

/** Shared submit state: field errors from a 400, a general error for anything else. */
export function useSubmit() {
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [general, setGeneral] = useState("");
  const [busy, setBusy] = useState(false);
  async function send(url: string, method: string, body: unknown): Promise<Record<string, unknown> | null> {
    setBusy(true);
    setErrors({});
    setGeneral("");
    try {
      const res = await fetch(url, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (res.ok) return data;
      if (res.status === 400 && typeof data.field === "string") setErrors({ [data.field]: String(data.error) });
      else setGeneral(res.status >= 500 ? "Something went wrong. Please try again." : String(data.error ?? "Request failed"));
      return null;
    } finally {
      setBusy(false);
    }
  }
  return { errors, general, busy, send };
}

export function fieldProps(name: string, errors: Record<string, string>) {
  return errors[name] ? { "aria-invalid": true as const, "aria-describedby": `${name}-error` } : {};
}
