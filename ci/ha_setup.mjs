import { expect } from "@playwright/test";
import { browser, page, errors, open, url } from "./ha_browser.mjs";

// Use Settings as an administrator on a new install with no config entries.
const click = (name) => page.getByRole("button", { name, exact: true }).click();
const text = (name) => page.getByText(name, { exact: true }).click();
try {
  await open("/config");
  await text("Devices & services");
  await click("Add integration");
  await page.getByPlaceholder(/Search .*brand/i).fill("Web Data Assistant");
  await text("Web Data Assistant");
  await page.getByRole("textbox", { name: /^Name/ }).fill("Native station");
  await click("Submit");
  await page.getByRole("textbox", { name: /^URL/ }).fill(url);
  await click("Submit");
  await text("Choose individual values");
  await text("open — yes");
  await expect(page.getByRole("checkbox", { name: /open .*yes/i })).toBeChecked();
  await click("Submit");
  await expect(page.getByText("Refresh and failure behaviour", { exact: true })).toBeVisible();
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
