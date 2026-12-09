import type { Locator as PwLocator, Page } from "playwright";

/**
 * ARIA adapter for custom form controls (Radix, shadcn/ui, Headless UI...).
 * Works only through roles and accessible names, never through library-specific classes.
 */

/** Options of a combobox / listbox trigger: open it, read [role=option] names, close it. */
export async function readOptions(page: Page, trigger: PwLocator): Promise<string[]> {
  // read aria-controls first: an open popup usually aria-hides the rest of the page, trigger included
  const controls = await trigger.getAttribute("aria-controls");
  await trigger.click();
  const listbox = await popup(page, controls);
  await listbox.getByRole("option").first().waitFor({ timeout: 3000 }).catch(() => undefined);
  const names = (await listbox.getByRole("option").allInnerTexts()).map((s) => s.replace(/\s+/g, " ").trim()).filter(Boolean);
  await page.keyboard.press("Escape");
  await listbox.waitFor({ state: "hidden", timeout: 2000 }).catch(() => undefined);
  return names;
}

/** Choose an option of a combobox / listbox by its accessible name. */
export async function chooseOption(page: Page, trigger: PwLocator, option: string): Promise<void> {
  const controls = await trigger.getAttribute("aria-controls");
  await trigger.click();
  const listbox = await popup(page, controls);
  await listbox.getByRole("option", { name: option, exact: true }).first().click();
}

/** The popup controlled by a trigger: aria-controls when present, else the visible listbox. */
async function popup(page: Page, id: string | null): Promise<PwLocator> {
  if (id) {
    const byId = page.locator(`[id="${id}"]`);
    if ((await byId.count()) > 0) return byId;
  }
  return page.getByRole("listbox").last();
}

/** Switch / checkbox (native or ARIA): click only when the state differs. */
export async function setChecked(control: PwLocator, want: boolean): Promise<void> {
  const state = await control.evaluate((el) =>
    el instanceof HTMLInputElement ? el.checked : el.getAttribute("aria-checked") === "true" || el.getAttribute("data-state") === "checked",
  );
  if (state !== want) await control.click();
}

/** Radio group (native or ARIA): click the radio with that name. */
export async function chooseRadio(group: PwLocator, option: string): Promise<void> {
  await group.getByRole("radio", { name: option, exact: true }).first().click();
}

export async function radioNames(group: PwLocator): Promise<string[]> {
  const radios = group.getByRole("radio");
  const out: string[] = [];
  for (let i = 0; i < (await radios.count()); i++) {
    const r = radios.nth(i);
    const label = (await r.getAttribute("aria-label")) ?? (await r.evaluate((el) => (el.closest("label") as HTMLElement | null)?.innerText ?? (el as HTMLElement).innerText ?? ""));
    if (label.trim()) out.push(label.replace(/\s+/g, " ").trim());
  }
  return out;
}
