import type { Locator as PwLocator, Page } from "playwright";
import type { Locator } from "../core/types.ts";

/** Raw interactive element as seen in the page. */
export interface RawElement {
  kind: "link" | "button" | "form";
  role: string;
  name: string;
  testid?: string;
  href?: string;
  css: string;
  /** index among elements with the same role+name, in DOM order */
  nth: number;
}

export interface PageSnapshot {
  url: string;
  title: string;
  text: string;
  elements: RawElement[];
}

/**
 * Runs inside the page. Collects visible links, buttons (incl. ARIA button/link/menuitem/tab) and forms.
 * Submit buttons belong to their form and are not separate actions.
 * Plain JS on purpose: it is serialized into the browser.
 */
function collect(): Omit<PageSnapshot, "url"> {
  const visible = (el: Element) => {
    if (el.closest("[aria-hidden='true'], [hidden], [inert]")) return false;
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none";
  };
  const clean = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
  const byIds = (ids: string) =>
    clean(ids.split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? "").join(" "));
  const nameOf = (el: Element): string => {
    const lb = el.getAttribute("aria-labelledby");
    if (lb) return byIds(lb);
    const al = el.getAttribute("aria-label");
    if (al) return clean(al);
    if (el instanceof HTMLInputElement && (el.type === "submit" || el.type === "button")) return clean(el.value);
    const t = clean((el as HTMLElement).innerText);
    if (t) return t;
    const img = el.querySelector("img[alt]");
    if (img) return clean(img.getAttribute("alt"));
    return clean(el.getAttribute("title"));
  };
  const cssPath = (el: Element): string => {
    const parts: string[] = [];
    let cur: Element | null = el;
    while (cur && cur !== document.body && parts.length < 8) {
      const tag = cur.tagName.toLowerCase();
      const id = cur.getAttribute("id");
      if (id && /^[A-Za-z][\w-]*$/.test(id)) {
        parts.unshift(`#${id}`);
        break;
      }
      const parent: Element | null = cur.parentElement;
      const same = parent ? Array.from(parent.children).filter((c) => c.tagName === cur!.tagName) : [];
      parts.unshift(same.length > 1 ? `${tag}:nth-of-type(${same.indexOf(cur) + 1})` : tag);
      cur = parent;
    }
    return parts.join(" > ");
  };
  const roleOf = (el: Element): string => {
    const r = el.getAttribute("role");
    if (r) return r;
    if (el.tagName === "A") return "link";
    return "button";
  };
  const out: RawElement[] = [];
  const seen = new Map<string, number>();
  const push = (e: Omit<RawElement, "nth">) => {
    const k = `${e.role}|${e.name}`;
    const n = seen.get(k) ?? 0;
    seen.set(k, n + 1);
    out.push({ ...e, nth: n });
  };
  const forms = Array.from(document.querySelectorAll("form")).filter(visible);
  const selector =
    "a[href], button, input[type=submit], input[type=button], [role=button], [role=link], [role=menuitem], [role=tab], form";
  for (const el of Array.from(document.querySelectorAll(selector))) {
    if (!visible(el)) continue;
    if ((el as HTMLButtonElement).disabled) continue;
    const testid = el.getAttribute("data-testid") ?? undefined;
    if (el.tagName === "FORM") {
      const f = el as HTMLFormElement;
      const submit = f.querySelector("button[type=submit], button:not([type]), input[type=submit]");
      const name = clean(f.getAttribute("aria-label")) || (submit ? nameOf(submit) : "") || `form ${forms.indexOf(f) + 1}`;
      push({ kind: "form", role: "form", name, testid, css: cssPath(f) });
      continue;
    }
    const form = el.closest("form");
    if (form && el.matches("button[type=submit], button:not([type]), input[type=submit]")) continue;
    if (form && el.matches("[role=combobox], [role=switch], [role=checkbox], [role=radio], [role=option]")) continue;
    if (el.getAttribute("role") === "combobox" || el.getAttribute("role") === "switch") continue;
    const role = roleOf(el);
    const name = nameOf(el);
    if (el.tagName === "A") {
      const a = el as HTMLAnchorElement;
      const href = a.getAttribute("href") ?? "";
      if (!href || href.startsWith("#") || href.startsWith("javascript:") || a.hasAttribute("download")) continue;
      const u = new URL(a.href, location.href);
      if (u.origin !== location.origin) continue;
      push({ kind: "link", role, name, testid, href: u.pathname + u.search, css: cssPath(el) });
    } else {
      push({ kind: "button", role, name, testid, css: cssPath(el) });
    }
  }
  return { title: document.title, text: clean(document.body?.innerText).slice(0, 20000), elements: out };
}

export async function snapshot(page: Page): Promise<PageSnapshot> {
  const s = await page.evaluate(collect);
  return { ...s, url: page.url() };
}

/** Stable locator: data-testid first, then role + accessible name, CSS only as a last resort. */
export function locatorFor(el: Pick<RawElement, "testid" | "role" | "name" | "css" | "nth">): Locator {
  if (el.testid) return { by: "testid", value: el.testid };
  if (el.name) return el.nth ? { by: "role", value: el.role, name: el.name, nth: el.nth } : { by: "role", value: el.role, name: el.name };
  return { by: "css", value: el.css };
}

export function resolve(page: Page, l: Locator): PwLocator {
  let loc: PwLocator;
  if (l.by === "testid") loc = page.getByTestId(l.value);
  else if (l.by === "role") loc = page.getByRole(l.value as Parameters<Page["getByRole"]>[0], { name: l.name, exact: true });
  else loc = page.locator(l.value);
  return loc.nth(l.nth ?? 0);
}

/** Make sure the role+name locator resolves to an element; otherwise fall back to CSS. */
export async function verifiedLocator(page: Page, el: RawElement): Promise<Locator> {
  const l = locatorFor(el);
  if (l.by === "css") return l;
  const count = await (l.by === "testid" ? page.getByTestId(l.value) : page.getByRole(l.value as never, { name: l.name, exact: true })).count();
  return count > (l.nth ?? 0) ? l : { by: "css", value: el.css };
}

export function locatorKey(l: Locator): string {
  if (l.by === "testid") return `testid=${l.value}`;
  if (l.by === "role") return `${l.value}=${l.name}`;
  return `css=${l.value}`;
}
