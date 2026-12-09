import type { Page, Response } from "playwright";
import { matchTemplate } from "../core/paths.ts";
import type { ApiCall, Field, Locator, RecordedRequest } from "../core/types.ts";
import { chooseOption, chooseRadio, readOptions, setChecked } from "./aria.ts";
import type { FormDriver, SubmitResult } from "./forms.ts";
import { resolve } from "./snapshot.ts";

const inflight = new WeakMap<Page, { count: number; last: number }>();
const LONG_LIVED = new Set(["eventsource", "websocket", "media"]);

/** Count requests in flight so settle() can wait for a quiet network instead of a fixed delay. */
export function trackNetwork(page: Page): void {
  const t = { count: 0, last: Date.now() };
  inflight.set(page, t);
  const done = (r: { resourceType(): string }) => {
    if (LONG_LIVED.has(r.resourceType())) return;
    t.count = Math.max(0, t.count - 1);
    t.last = Date.now();
  };
  page.on("request", (r) => {
    if (LONG_LIVED.has(r.resourceType())) return;
    t.count++;
    t.last = Date.now();
  });
  page.on("requestfinished", done);
  page.on("requestfailed", done);
}

/**
 * Wait until the page loaded and no request was in flight for `quietMs` (like networkidle, but it also
 * catches fetches that start right after a click). Gives up after `timeout`.
 */
export async function settle(page: Page, timeout = 8000, quietMs = 300): Promise<void> {
  await page.waitForLoadState("load", { timeout }).catch(() => undefined);
  const t = inflight.get(page);
  if (!t) {
    await page.waitForLoadState("networkidle", { timeout }).catch(() => undefined);
    return;
  }
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (t.count === 0 && Date.now() - t.last >= quietMs) return;
    await page.waitForTimeout(50);
  }
}

/** Click a link and wait for the client-side navigation (URL change) before settling. */
export async function clickAndSettle(page: Page, target: import("playwright").Locator, href?: string): Promise<void> {
  const before = page.url();
  const expectNav = href !== undefined && new URL(href, before).href !== before;
  await target.click();
  if (expectNav) await page.waitForURL((u) => u.href !== before, { timeout: 5000 }).catch(() => undefined);
  await settle(page);
}

const MAX_BODY = 64_000;

/** Multipart boundaries are random per request; a fixed one keeps the recording stable. */
export function normalizeBody(body: string, contentType = ""): { body: string; contentType: string } {
  const b = /boundary=("?)([^";]+)\1/.exec(contentType)?.[2];
  if (!b) return { body, contentType };
  return { body: body.split(b).join("RoleGraphBoundary"), contentType: contentType.replace(b, "RoleGraphBoundary") };
}

/**
 * Records API calls (fetch/xhr and non-GET documents) while an action runs. Next.js RSC fetches are ignored.
 * Accepted non-GET requests are also kept with their bodies (`requests`) so the matrix can replay them.
 */
export class NetCapture {
  private calls: ApiCall[] = [];
  private on = false;
  private templates: string[];
  readonly requests = new Map<string, Omit<RecordedRequest, "role">>();
  constructor(page: Page, templates: string[]) {
    this.templates = templates;
    page.on("response", (r) => this.handle(r));
  }
  private handle(r: Response) {
    if (!this.on) return;
    const req = r.request();
    const type = req.resourceType();
    const url = new URL(req.url());
    if (url.pathname.startsWith("/_next/")) return;
    const h = req.headers();
    if (h["rsc"] === "1" || url.searchParams.has("_rsc")) return;
    const isAction = !!h["next-action"];
    if (!isAction && type !== "fetch" && type !== "xhr" && !(type === "document" && req.method() !== "GET")) return;
    const path = isAction ? `${url.pathname} (server action)` : (matchTemplate(url.pathname, this.templates) ?? url.pathname);
    this.calls.push({ method: req.method(), path, status: r.status() });
    const key = isAction ? `action ${h["next-action"]}` : `${req.method()} ${path}`;
    const raw = req.postData() ?? undefined;
    if (req.method() !== "GET" && r.status() < 400 && !this.requests.has(key) && (raw?.length ?? 0) <= MAX_BODY) {
      const nb = raw === undefined ? undefined : normalizeBody(raw, h["content-type"]);
      this.requests.set(key, {
        method: req.method(),
        path: isAction ? url.pathname : path,
        url: url.pathname + url.search,
        action: isAction ? h["next-action"] : undefined,
        body: nb?.body,
        contentType: nb?.contentType ?? h["content-type"],
      });
    }
  }
  start() {
    this.calls = [];
    this.on = true;
  }
  stop(): ApiCall[] {
    this.on = false;
    return this.calls;
  }
}

export function dedupeCalls(calls: ApiCall[]): ApiCall[] {
  const m = new Map(calls.map((c) => [`${c.method} ${c.path} ${c.status}`, c]));
  return [...m.values()].sort((a, b) => (`${a.path} ${a.method}` < `${b.path} ${b.method}` ? -1 : 1));
}

interface RawField {
  key: string;
  label: string;
  type: string;
  required: boolean;
  min?: number;
  max?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  options?: string[];
  testid?: string;
  name?: string;
  role?: string;
  css: string;
}

/** In-page: visible, enabled fields of a form. Native radios are grouped into one radiogroup field. */
function fieldsIn(formCss: string): RawField[] {
  const form = document.querySelector(formCss);
  if (!form) return [];
  const clean = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
  const visible = (el: Element) => {
    if (el.closest("[aria-hidden='true'], [hidden], [inert]")) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden";
  };
  const labelOf = (el: Element): string => {
    const lb = el.getAttribute("aria-labelledby");
    if (lb) return clean(lb.split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? "").join(" "));
    const al = el.getAttribute("aria-label");
    if (al) return clean(al);
    const id = el.getAttribute("id");
    const forLabel = id ? document.querySelector(`label[for="${CSS.escape(id)}"]`) : null;
    const label = forLabel ?? el.closest("label");
    if (label) {
      const copy = label.cloneNode(true) as HTMLElement;
      copy.querySelectorAll("input, select, textarea, button").forEach((n) => n.remove());
      const t = clean(copy.textContent);
      if (t) return t;
    }
    return clean(el.getAttribute("placeholder")) || clean(el.getAttribute("name"));
  };
  const cssPath = (el: Element): string => {
    const parts: string[] = [];
    let cur: Element | null = el;
    while (cur && cur !== form) {
      const parent: Element | null = cur.parentElement;
      const same = parent ? Array.from(parent.children).filter((c) => c.tagName === cur!.tagName) : [];
      parts.unshift(same.length > 1 ? `${cur.tagName.toLowerCase()}:nth-of-type(${same.indexOf(cur) + 1})` : cur.tagName.toLowerCase());
      cur = parent;
    }
    return `${formCss} > ${parts.join(" > ")}`;
  };
  const num = (v: string | null) => (v === null || v === "" || Number.isNaN(Number(v)) ? undefined : Number(v));
  const out: RawField[] = [];
  const radioGroups = new Set<string>();
  const sel = "input, select, textarea, [role=combobox], [role=switch], [role=checkbox], [role=radiogroup], [role=listbox]";
  for (const el of Array.from(form.querySelectorAll(sel))) {
    if (!visible(el)) continue;
    if ((el as HTMLInputElement).disabled || (el as HTMLInputElement).readOnly) continue;
    const label = labelOf(el);
    const name = el.getAttribute("name") ?? undefined;
    const base = {
      label,
      name,
      testid: el.getAttribute("data-testid") ?? undefined,
      required: el.hasAttribute("required") || el.getAttribute("aria-required") === "true",
      css: cssPath(el),
    };
    const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    const key = name || el.getAttribute("id") || slug(label) || `field${out.length + 1}`;
    if (el instanceof HTMLInputElement) {
      const t = el.type;
      if (["hidden", "submit", "button", "reset", "image", "file"].includes(t)) continue;
      if (t === "radio") {
        if (!name || radioGroups.has(name)) continue;
        radioGroups.add(name);
        const radios = Array.from(form.querySelectorAll(`input[type=radio][name="${CSS.escape(name)}"]`)) as HTMLInputElement[];
        // the group is named by its <legend> (or aria-label on the fieldset), not by its first radio
        const fs = radios[0]!.closest("fieldset");
        const groupLabel = (fs && (clean(fs.getAttribute("aria-label")) || clean(fs.querySelector("legend")?.textContent))) || name;
        // a <fieldset> has the implicit role "group"; without one the group is located by CSS
        out.push({ ...base, label: groupLabel, key: name, type: "radiogroup", role: fs && groupLabel !== name ? "group" : undefined, options: radios.map((r) => labelOf(r)), css: cssPath(fs ?? radios[0]!.parentElement!) });
        continue;
      }
      out.push({
        ...base,
        key,
        type: t === "checkbox" ? "checkbox" : t,
        min: num(el.getAttribute("min")),
        max: num(el.getAttribute("max")),
        minLength: el.minLength > 0 ? el.minLength : undefined,
        maxLength: el.maxLength > 0 ? el.maxLength : undefined,
        pattern: el.getAttribute("pattern") ?? undefined,
      });
    } else if (el instanceof HTMLSelectElement) {
      const options = Array.from(el.options).filter((o) => !o.disabled && o.value !== "").map((o) => clean(o.label));
      out.push({ ...base, key, type: "select", options });
    } else if (el instanceof HTMLTextAreaElement) {
      out.push({ ...base, key, type: "textarea", minLength: el.minLength > 0 ? el.minLength : undefined, maxLength: el.maxLength > 0 ? el.maxLength : undefined });
    } else {
      const role = el.getAttribute("role")!;
      if (role === "radiogroup") {
        const radios = Array.from(el.querySelectorAll("[role=radio], input[type=radio]"));
        radios.forEach((r) => r instanceof HTMLInputElement && r.name && radioGroups.add(r.name));
        out.push({ ...base, key, type: "radiogroup", role, options: radios.map((r) => labelOf(r) || clean((r as HTMLElement).innerText)) });
      } else out.push({ ...base, key, type: role, role });
    }
  }
  return out;
}

/** In-page: validation errors visible in the form (aria-invalid + aria-describedby) and new alerts. */
function errorsIn({ formCss, before }: { formCss: string; before: string[] }): { field?: string; message: string }[] {
  const form = document.querySelector(formCss);
  const clean = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
  const errs: { field?: string; message: string }[] = [];
  const linked = new Set<string>();
  for (const el of Array.from((form ?? document).querySelectorAll("[aria-invalid='true']"))) {
    const ids = el.getAttribute("aria-describedby") ?? "";
    const msg = clean(ids.split(/\s+/).map((id) => { linked.add(id); return document.getElementById(id)?.textContent ?? ""; }).join(" "));
    errs.push({ field: el.getAttribute("name") ?? el.getAttribute("id") ?? undefined, message: msg || "invalid" });
  }
  for (const a of Array.from(document.querySelectorAll("[role=alert]"))) {
    const t = clean(a.textContent);
    if (!t || before.includes(t) || (a.id && linked.has(a.id))) continue;
    errs.push({ message: t });
  }
  return errs;
}

function alertTexts(): string[] {
  return Array.from(document.querySelectorAll("[role=alert]")).map((a) => (a.textContent ?? "").replace(/\s+/g, " ").trim()).filter(Boolean);
}

const fieldRoleType = (t: string) => ["combobox", "listbox"].includes(t);

export class PlaywrightFormDriver implements FormDriver {
  private page: Page;
  readonly formCss: string;
  private net: NetCapture;
  private timeout: number;
  constructor(page: Page, formCss: string, net: NetCapture, timeout = 10_000) {
    this.page = page;
    this.formCss = formCss;
    this.net = net;
    this.timeout = timeout;
  }

  locatorOf(f: RawField): Locator {
    if (f.testid) return { by: "testid", value: f.testid };
    if (f.role && f.label) return { by: "role", value: f.role, name: f.label };
    if (f.type === "radiogroup") return { by: "css", value: f.css }; // [name=x] would hit a single radio
    if (f.name) return { by: "css", value: `${this.formCss} [name="${f.name}"]` };
    return { by: "css", value: f.css };
  }

  async fields(): Promise<Field[]> {
    const raw = await this.page.evaluate(fieldsIn, this.formCss);
    const out: Field[] = [];
    for (const r of raw) {
      const field: Field = {
        key: r.key,
        label: r.label,
        locator: this.locatorOf(r),
        type: r.type,
        required: r.required,
        min: r.min,
        max: r.max,
        minLength: r.minLength,
        maxLength: r.maxLength,
        pattern: r.pattern,
        options: r.options,
      };
      if (fieldRoleType(r.type) && !r.options) field.options = await readOptions(this.page, resolve(this.page, field.locator));
      out.push(field);
    }
    return out;
  }

  async fill(field: Field, value: string): Promise<void> {
    const loc = resolve(this.page, field.locator);
    const opts = { timeout: this.timeout };
    switch (field.type) {
      case "select":
        await loc.selectOption({ label: value }, opts);
        return;
      case "combobox":
      case "listbox":
        await chooseOption(this.page, loc, value);
        return;
      case "radiogroup":
        await chooseRadio(loc, value);
        return;
      case "checkbox":
      case "switch":
        await setChecked(loc, value === "true");
        return;
      default:
        await loc.fill(value, opts);
    }
  }

  async submit(): Promise<SubmitResult> {
    const form = this.page.locator(this.formCss);
    const native = await form.evaluate((f) => {
      const fe = f as HTMLFormElement;
      if (fe.checkValidity()) return null;
      return Array.from(fe.elements)
        .filter((e) => (e as HTMLInputElement).willValidate && !(e as HTMLInputElement).checkValidity())
        .map((e) => ({ field: (e as HTMLInputElement).name || e.id || undefined, message: (e as HTMLInputElement).validationMessage }));
    });
    if (native) return { status: "validation", errors: native, apiCalls: [] };
    const before = await this.page.evaluate(alertTexts);
    this.net.start();
    const submit = form.locator("button[type=submit], button:not([type]), input[type=submit]").first();
    if ((await submit.count()) > 0) await submit.click({ timeout: this.timeout });
    else await form.evaluate((f) => (f as HTMLFormElement).requestSubmit());
    await settle(this.page);
    const apiCalls = dedupeCalls(this.net.stop());
    if (apiCalls.some((c) => c.status >= 500)) return { status: "server_error", errors: [], apiCalls };
    const stillHere = (await form.count()) > 0;
    const errors = stillHere ? await this.page.evaluate(errorsIn, { formCss: this.formCss, before }) : [];
    const rejected = apiCalls.filter((c) => c.status >= 400 && c.status < 500);
    if (errors.length) return { status: "validation", errors, apiCalls };
    if (rejected.length) return { status: "validation", errors: rejected.map((c) => ({ message: `${c.method} ${c.path} → ${c.status}` })), apiCalls };
    return { status: "success", errors: [], apiCalls };
  }
}
