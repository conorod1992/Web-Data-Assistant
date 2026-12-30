import { expect } from "@playwright/test";
import { browser, page, errors, open, url } from "./ha_browser.mjs";

const root = page.locator("web-data-assistant-panel");
const button = (name) => root.getByRole("button", { name, exact: true });
const field = (name) => root.getByLabel(name, { exact: true });
async function screenshot(name) {
  if (process.env.WDA_SCREENSHOTS)
    await page.screenshot({ path: process.env.WDA_SCREENSHOTS + "/" + name + ".png" });
}

async function removeCreatedSource(card) {
  await button("Done").click();
  await card.getByRole("button", { name: "More actions" }).click();
  await card.getByRole("button", { name: "Delete", exact: true }).click();
  await button("Delete source").click();
  await expect(root.locator(".source-card")).toHaveCount(1);
}

async function checkDraftRecovery() {
  const original = page.url();
  await page.evaluate(() => {
    // Exercise HA's own hidden-tab suspension and disconnection handlers.
    // Run just the five-minute timers early, leaving network timeouts alone.
    const timer = window.setTimeout;
    const callbacks = [];
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    try {
      window.setTimeout = (fn, delay, ...args) => {
        if (delay === 300000) return -callbacks.push(() => fn(...args));
        return timer(fn, delay, ...args);
      };
      document.dispatchEvent(new Event("visibilitychange"));
    } finally {
      window.setTimeout = timer;
    }
    for (const run of callbacks) run();
  });
  await expect(root).toHaveCount(0);
  await page.evaluate(() => {
    delete document.hidden;
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await button("Continue setup").click();
  await expect
    .poll(() => root.evaluate((el) => el.hass.connection.connected), { timeout: 15000 })
    .toBe(true);
  await expect(field("Website address")).toHaveValue(new URL("/page", url).href);
  await expect(field("Value on the page")).toHaveValue("£12.99");
  await page.evaluate(() => {
    const target = location.href;
    const state = history.state;
    history.replaceState(null, "", "/lovelace/0");
    history.pushState(state, "", target);
  });
  const prompt = page.waitForEvent("dialog");
  await page.evaluate(() => history.back());
  const dialog = await prompt;
  await dialog.dismiss();
  expect(dialog.message()).toMatch(/Discard/);
  await expect(page).toHaveURL(original);
  await expect(field("Value on the page")).toHaveValue("£12.99");
  console.log("Hidden-tab suspension, draft recovery and browser Back passed");
}

async function guidedSetup() {
  await page.setViewportSize({ width: 390, height: 844 });
  await button("Add a web sensor").click();
  await screenshot("guide-start");
  await root.getByRole("button", { name: /On a website/ }).click();
  await field("Website address").pressSequentially(new URL("/page", url).href);
  await field("Value on the page").pressSequentially("£12.99");
  await checkDraftRecovery();
  await root.getByText("Connection options", { exact: true }).click();
  await root.getByText("Paste cURL or use today’s date").click();
  await expect(button("Find this value")).toBeInViewport({ ratio: 1 });
  await root.getByText("Connection options", { exact: true }).click();
  await expect(button("Find this value")).toBeInViewport({ ratio: 1 });
  await screenshot("guide-website");
  await button("Find this value").click();
  await root.locator(".pick").first().click();
  await expect(field("Sensor name")).toHaveValue("Price");
  await expect(field("Unit (optional)")).toHaveValue("GBP");
  await expect(root.locator("wda-value-preview")).toContainText("12.99 GBP");
  await screenshot("guide-price");
  await button("Check readings").click();
  await expect(root.locator(".result")).toContainText("12.99 GBP");
  await screenshot("guide-review");
  await button("Create sensor").click();
  await expect(button("View sensor · Price")).toBeVisible();
  await button("Done").click();
  await root
    .locator(".source-card")
    .filter({ hasText: "12.99" })
    .getByRole("button", { name: "Add reading", exact: true })
    .click();
  await expect(field("Website address")).toHaveCount(0);
  await field("Value on the page").fill("In stock");
  await button("Find this value").click();
  await expect(root.locator(".pick")).toHaveCount(2);
  await root.locator(".pick").last().click();
  await field("Sensor name").fill("Availability");
  await button("Check readings").click();
  await button("Add to source").click();
  await expect(button("View sensor · Availability")).toBeVisible();
  await expect(button("View sensor · Price")).toBeVisible();
  const shop = root.locator(".source-card").filter({ hasText: "Availability" });
  await expect(shop.locator(".reading")).toHaveCount(2);
  await expect(shop).toContainText("12.99");
  await expect(shop).toContainText("In stock");
  await screenshot("guide-complete");
  await removeCreatedSource(shop);

  await page.setViewportSize({ width: 1370, height: 900 });
  await button("Add a web sensor").click();
  await root.getByRole("button", { name: /In a data link/ }).click();
  await field("Data link").fill(new URL("/places", url).href);
  const overview = page.locator("ha-sidebar a[href]").first();
  await expect(overview).toBeVisible();
  let prompt = "";
  page.once("dialog", async (dialog) => {
    prompt = dialog.message();
    await dialog.dismiss();
  });
  await overview.click();
  expect(prompt).toContain("unsaved changes");
  await expect(field("Data link")).toHaveValue(/places$/);
  await button("Show readings").click();
  await root.getByText("Follow an item by name").click();
  await button("Choose from Places · 2 items").click();
  await field("Which item?").selectOption({ label: "Dublin" });
  await root
    .locator(".choose-list")
    .getByRole("checkbox", { name: /Temperature/ })
    .check();
  await expect(button("Continue")).toBeInViewport({ ratio: 1 });
  await screenshot("guide-location");
  await button("Continue").click();
  await expect(field("Sensor name")).toHaveValue("Dublin Temperature");
  await field("How does the website display larger numbers?").selectOption("decimal_dot");
  await expect(root.locator("wda-value-preview")).toContainText("21 °C");
  await button("Check readings").click();
  await expect(root.locator(".result")).toContainText("21 °C");
  await button("Create sensor").click();
  await expect(button("View sensor · Dublin Temperature")).toBeVisible();
  const weather = root.locator(".source-card").filter({ hasText: "Dublin Temperature" });
  await expect(weather.locator(".reading")).toContainText("69.8");
  await expect(weather).toContainText("Working");
  await expect(weather).toContainText("Next check");
  await removeCreatedSource(weather);
  console.log("Guided website, shared connection and reordered list checks passed");
}

async function checkExistingSource() {
  const station = root.locator(".source-card").filter({ hasText: "Local weather" });
  await expect(station).toContainText("The service sent no value");
  await expect(station).toContainText("Working");
  await station.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(field("Source name")).toHaveValue("Local weather");
  await button("Save changes").click();
  await station.getByRole("button", { name: "Add reading", exact: true }).click();
  await button("Show readings").click();
  await root.getByRole("checkbox", { name: /Energy price/i }).check();
  await button("Continue").click();
  await expect(field("Unit (optional)")).toHaveValue("EUR/kWh");
  await button("Check readings").click();
  await button("Add to source").click();
  await expect(station).toContainText("0.25");
  await expect(station).toContainText("The service sent no value");
  await button("Done").click();
  console.log("HA rename, editing with a null reading and price history settings passed");
}

try {
  await open("/web-data-assistant");
  await expect(root.locator(".source-card")).toHaveCount(1, { timeout: 15000 });
  await expect(root.locator(".reading").first()).toContainText("69.8");
  await screenshot("initial");
  // Exercise an actual cached HA route before going Back, not just history entries.
  const sidebar = page.locator("ha-sidebar");
  const home = sidebar.locator("a[href]").first();
  const prior = await home.getAttribute("href");
  await home.click();
  await expect(root).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(new URL(prior, page.url()).pathname));
  await sidebar.locator('a[href="/web-data-assistant"]').click();
  await button("Add a web sensor").click();
  await root.getByRole("button", { name: /In a data link/ }).click();
  await field("Data link").fill(url);
  const back = page.waitForEvent("dialog");
  await page.evaluate(() => history.back());
  await (await back).dismiss();
  await expect(field("Data link")).toHaveValue(url);
  const exit = page.waitForEvent("dialog");
  await page.evaluate(() => history.back());
  await (await exit).accept();
  await expect(root).toHaveCount(0);
  await page.evaluate(() => history.forward());
  await expect(button("Add a web sensor")).toBeVisible();
  console.log("Back and Forward with a cached HA panel passed");
  await button("Add a web sensor").click();
  await button("Full editor").click();
  await field("Source name").fill("Kitchen");
  await field("Website address").pressSequentially(url);
  await button("Show readings").click();
  await root.locator('.json-check[data-path="/temp"]').check();
  await root.locator(".json-unit").pressSequentially("°C");
  await expect(root.locator("wda-value-preview")).toContainText("21");
  await field("How does the website display larger numbers?").selectOption("decimal_dot");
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
  await field("Website address").fill(url + "/expired");
  await button("Save changes").click();
  await expect(root.locator(".save [role=alert]")).toContainText("API key");
  await field("Save now and reconnect later").check();
  await button("Save changes").click();
  await expect(updated).toContainText("401");
  await expect(updated).not.toContainText("expired");
  await updated.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(field("Website address")).toHaveValue(url + "/expired");
  await field("Website address").fill(url);
  await button("Save changes").click();
  await expect(updated.locator(".reading")).toContainText("69.8");
  await updated.getByRole("button", { name: "More actions" }).click();
  await updated.getByRole("button", { name: "Delete", exact: true }).click();
  await button("Delete source").click();
  await expect(root.locator(".source-card")).toHaveCount(1);
  await expect(root.locator(".source-card")).toContainText("Local weather");
  await page.setViewportSize({ width: 1370, height: 900 });
  await button("Add a web sensor").click();
  await button("Full editor").click();
  await button("Web page").click();
  await field("Source name").fill("Market");
  await field("Website address").pressSequentially(new URL("/page", url).href);
  await field("Current text or value").fill("£12.99");
  await button("Find matches").click();
  await field("New sensor name").fill("Price");
  await field("New sensor unit (optional)").pressSequentially("GBP");
  await expect(root.locator("wda-value-preview")).toContainText("12.99 GBP");
  await button("Add sensor").click();
  await button("Look for hidden data").click();
  await field("New sensor name").fill("Town");
  await button("Add sensor").click();
  await button("Create in Home Assistant").click();
  const market = root.locator(".source-card").filter({ hasText: "Market" });
  await expect(market).toContainText("12.99");
  await expect(market).toContainText("Dublin");
  await market.getByRole("button", { name: "More actions" }).click();
  await market.getByRole("button", { name: "Delete", exact: true }).click();
  await button("Delete source").click();
  await expect(root.locator(".source-card")).toHaveCount(1);
  await guidedSetup();
  await checkExistingSource();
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
