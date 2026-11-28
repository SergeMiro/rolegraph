import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NetCapture, PlaywrightFormDriver, trackNetwork } from "../../src/explore/driver.ts";
import { fillForm } from "../../src/explore/forms.ts";

// Hand-written ARIA widgets (no library): roles and aria-* state only, like headless UI kits render them.
const HTML = `<!doctype html><html><body><main>
<form id="f" onsubmit="event.preventDefault(); document.getElementById('out').textContent = 'saved ' + JSON.stringify(collect())">
  <span id="plan-l">Plan</span>
  <div role="radiogroup" aria-labelledby="plan-l">
    <div role="radio" aria-checked="false" tabindex="0">Basic</div>
    <div role="radio" aria-checked="false" tabindex="0">Pro</div>
  </div>
  <span id="color-l">Color</span>
  <button type="button" role="combobox" aria-labelledby="color-l" aria-controls="lb" aria-expanded="false">Pick…</button>
  <ul role="listbox" id="lb" hidden><li role="option">Red</li><li role="option">Green</li></ul>
  <div role="checkbox" aria-checked="false" tabindex="0" aria-label="Accept terms" aria-required="true" style="display:inline-block;width:16px;height:16px;border:1px solid"></div>
  <fieldset><legend>Size</legend>
    <label><input type="radio" name="size" value="s"> Small</label>
    <label><input type="radio" name="size" value="l"> Large</label>
  </fieldset>
  <label>Start <input type="date" name="start" required></label>
  <button type="submit">Save</button>
</form><p id="out"></p></main>
<script>
  for (const r of document.querySelectorAll('[role=radio]')) r.onclick = () => { for (const x of document.querySelectorAll('[role=radio]')) x.setAttribute('aria-checked', String(x === r)); };
  const cb = document.querySelector('[role=combobox]'), lb = document.getElementById('lb');
  cb.onclick = () => { lb.hidden = !lb.hidden; cb.setAttribute('aria-expanded', String(!lb.hidden)); };
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') lb.hidden = true; });
  for (const o of lb.children) o.onclick = () => { cb.textContent = o.textContent; lb.hidden = true; };
  const box = document.querySelector('[role=checkbox]');
  box.onclick = () => box.setAttribute('aria-checked', String(box.getAttribute('aria-checked') !== 'true'));
  function collect() { return { plan: document.querySelector('[role=radio][aria-checked=true]')?.textContent, color: cb.textContent,
    terms: box.getAttribute('aria-checked'), size: document.querySelector('[name=size]:checked')?.value, start: document.querySelector('[name=start]').value }; }
</script></body></html>`;

describe("ARIA adapter on custom widgets", () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({ channel: process.env.TESTGRAPH_CHANNEL ?? "chrome" });
  });
  afterAll(() => browser.close());

  it("discovers and fills radiogroup, listbox combobox, checkbox, native radios and date by role", async () => {
    const page = await browser.newPage();
    await page.setContent(HTML);
    trackNetwork(page);
    const driver = new PlaywrightFormDriver(page, "main > form", new NetCapture(page, []));
    const fields = await driver.fields();
    expect(fields.map((f) => [f.label, f.type, f.options])).toEqual([
      ["Plan", "radiogroup", ["Basic", "Pro"]],
      ["Color", "combobox", ["Red", "Green"]],
      ["Accept terms", "checkbox", undefined],
      ["Size", "radiogroup", ["Small", "Large"]],
      ["Start", "date", undefined],
    ]);
    const r = await fillForm(driver, { token: "t", overrides: { color: "Green", size: "Large" } });
    expect(r.outcome).toBe("ok");
    const out = JSON.parse((await page.locator("#out").textContent())!.replace(/^saved /, ""));
    expect(out).toEqual({ plan: "Basic", color: "Green", terms: "true", size: "l", start: "2026-01-15" });
  });
});
