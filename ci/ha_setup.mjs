import { expect } from "@playwright/test";
import { browser, page, errors, open, url } from "./ha_browser.mjs";

// Use Settings as an administrator on a new install with no config entries.
const click = (name) => page.getByRole("button", { name, exact: true }).click();
const text = (name) => page.getByText(name, { exact: true }).click();

async function waitForBrandLayout(locator) {
  // HA 2026.9 and 2026.10 finish virtual list layout over two animation
  // frames. Dismissing a still-rendering list rejects its layout promise.
  await locator.waitFor({ state: "visible" });
  await locator.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
}

try {
  await open("/config");
  await text("Devices & services");
  await click("Add integration");
  const search = page.getByPlaceholder(/Search .*brand/i);
  await waitForBrandLayout(search);
  await search.fill("Web Data Assistant");
  const brand = page.getByText("Web Data Assistant", { exact: true });
  await waitForBrandLayout(brand);
  await brand.click();
  // The guided route must work before the first source exists. Open the
  // offered address separately to keep the native flow available for testing.
  const link = page.getByRole("link", { name: "open the guided setup" });
  await expect(link).toHaveAttribute("href", /\/web-data-assistant$/);
  const guide = await page.context().newPage();
  guide.on("pageerror", (e) => errors.push(e.message));
  await guide.goto(new URL(await link.getAttribute("href"), page.url()).href);
  const panel = guide.locator("web-data-assistant-panel");
  await expect(panel.locator(".empty")).toBeVisible({ timeout: 15000 });
  await panel.getByRole("button", { name: "Try an example" }).click();
  await expect(panel.locator(".option")).toHaveCount(5);
  await guide.close();
  console.log("First-run link and practice examples passed with no saved entries");
  await page.getByRole("textbox", { name: /^Name/ }).fill("Native station");
  await text("In a data link from a service");
  await click("Submit");
  await expect(page.getByText("Request method", { exact: true })).toHaveCount(0);
  const address = page.getByRole("textbox", { name: /^Web address/ });
  await address.fill(url + "/expired");
  await page.getByText(/My service needs an access key/).click();
  await click("Submit");
  const headers = page.getByRole("textbox", { name: /^Headers/ });
  const example = '{"X-Example": "retry"}';
  await headers.fill(example);
  await click("Submit");
  await expect(page.getByText(/service rejected your access key/)).toBeVisible();
  await expect(headers).toHaveValue(example);
  await expect(address).toHaveValue(url + "/expired");
  await headers.fill("");
  await address.fill(url);
  await click("Submit");
  await text("Choose individual values");
  await text("open — yes");
  await expect(page.getByRole("checkbox", { name: /open .*yes/i })).toBeChecked();
  await click("Submit");
  await expect(page.getByText("Updates and connection problems", { exact: true })).toBeVisible();
  await click("Submit");
  await click("Skip and finish");
  await page.locator('a[href*="/config/integrations/integration/web_data_assistant"]').click();
  await click("Configure");
  const interval = page.getByRole("spinbutton", { name: /Update interval/ });
  await expect(interval).toHaveValue("5");
  await interval.fill("17");
  await click("Submit");
  await expect(interval).toBeHidden();
  expect(errors).toEqual([]);
  console.log("Settings → Add integration → Configure passed");
} finally {
  await browser.close();
}
