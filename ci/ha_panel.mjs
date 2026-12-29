import { expect } from "@playwright/test";
import { browser, page, errors, open, url } from "./ha_browser.mjs";

const root = page.locator("web-data-assistant-panel");
const button = (name) => root.getByRole("button", { name, exact: true });
const field = (name) => root.getByLabel(name, { exact: true });
async function screenshot(name) {
  if (process.env.WDA_SCREENSHOTS)
    await page.screenshot({ path: process.env.WDA_SCREENSHOTS + "/" + name + ".png" });
}

try {
  await open("/web-data-assistant");
  await expect(root.locator(".source-card")).toHaveCount(1, { timeout: 15000 });
  await expect(root.locator(".reading").first()).toContainText("69.8");
  await screenshot("initial");
  await button("Add source").click();
  await field("Source name").fill("Kitchen");
  await field("URL").pressSequentially(url);
  await button("Load JSON").click();
  await root.locator('.json-check[data-path="/temp"]').check();
  await root.locator(".json-unit").pressSequentially("°C");
  await expect(root.locator("wda-value-preview")).toContainText("21");
  await screenshot("editing");
  await button("Test readings").click();
  await expect(root.locator(".save")).toContainText("Readings verified");
  await button("Create in Home Assistant").click();
  await expect(root.locator(".source-card")).toHaveCount(2);
  const card = root.locator(".source-card").filter({ hasText: "Kitchen" });
  await expect(card.locator(".reading")).toContainText("69.8");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(root.locator("ha-menu-button")).toBeVisible();
  await screenshot("phone");
  await card.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(field("Source name")).toHaveValue("Kitchen");
  await expect(field("Source name")).toBeInViewport();
  await expect(root.locator("ha-menu-button")).toBeInViewport({ ratio: 1 });
  await screenshot("phone-edit");
  await field("Source name").fill("Updated kitchen");
  await button("Save changes").click();
  const updated = root.locator(".source-card").filter({ hasText: "Updated kitchen" });
  await expect(updated.locator(".reading")).toContainText("69.8");
  // A verification failure must stay visible beside the button. Explicitly
  // save this known 401 so we can exercise the offline editor with real HA.
  await updated.getByRole("button", { name: "Edit", exact: true }).click();
  await field("URL").fill(url + "/expired");
  await button("Save changes").click();
  await expect(root.locator(".save [role=alert]")).toContainText("API key");
  await field("Save without live verification").check();
  await button("Save changes").click();
  await expect(updated).toContainText("401");
  await expect(updated).not.toContainText("expired");
  await updated.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(field("URL")).toHaveValue(url + "/expired");
  await field("URL").fill(url);
  await button("Save changes").click();
  await expect(updated.locator(".reading")).toContainText("69.8");
  await updated.getByRole("button", { name: "Delete", exact: true }).click();
  await button("Delete source").click();
  await expect(root.locator(".source-card")).toHaveCount(1);
  await expect(root.locator(".source-card")).toContainText("Station");
  await page.setViewportSize({ width: 1370, height: 900 });
  await button("Add source").click();
  await button("Web page").click();
  await field("Source name").fill("Market");
  await field("URL").pressSequentially(new URL("/page", url).href);
  await field("Current text or value").fill("£12.99");
  await button("Find matches").click();
  await field("New sensor name").fill("Price");
  await field("New sensor unit (optional)").pressSequentially("GBP");
  await expect(root.locator("wda-value-preview")).toContainText("12.99 GBP");
  await button("Add sensor").click();
  await button("Find embedded data").click();
  await field("New sensor name").fill("Town");
  await button("Add sensor").click();
  await button("Create in Home Assistant").click();
  const market = root.locator(".source-card").filter({ hasText: "Market" });
  await expect(market).toContainText("12.99");
  await expect(market).toContainText("Dublin");
  await market.getByRole("button", { name: "Delete", exact: true }).click();
  await button("Delete source").click();
  await expect(root.locator(".source-card")).toHaveCount(1);
  expect(errors).toEqual([]);
  console.log("Live Chromium JSON, offline editing and web page checks passed");
} catch (error) {
  await screenshot("failure");
  console.error(
    "Page",
    new URL(page.url()).pathname,
    errors,
    (await root.isVisible())
      ? await root.locator("[role=alert]").allTextContents()
      : "HA frontend did not load",
  );
  throw error;
} finally {
  await browser.close();
}
