const { openEditor } = require("./fixtures");
const { test, expect, PANEL_SCRIPT } = require("./fixtures");

test("switching source type clears loaded JSON data and selection", async ({ page }) => {
  await page.setContent("<web-data-assistant-panel></web-data-assistant-panel>");
  await page.addScriptTag({ path: PANEL_SCRIPT });
  await page.evaluate(() => {
    const panel = document.querySelector("web-data-assistant-panel");
    panel.hass = {
      callWS: async (message) => {
        if (message.type === "web_data_assistant/list_sources") return { sources: [] };
        if (message.type === "web_data_assistant/preview_json") {
          return {
            status: 200,
            content_type: "application/json",
            truncated: false,
            values: [
              { path: "/temperature", display_path: "temperature", preview: "14.6", value_type: "float" },
            ],
          };
        }
        throw new Error(`Unexpected WebSocket call: ${message.type}`);
      },
    };
  });

  const shadow = page.locator("web-data-assistant-panel").locator(":scope");
  await openEditor(shadow);
  await shadow.getByLabel("Source name").fill("Weather");
  await shadow.getByLabel("Website address", { exact: true }).fill("https://example.test/weather.json");
  await shadow.getByRole("button", { name: "Show readings" }).click();
  await shadow.locator(".json-row").filter({ hasText: "temperature" }).locator("input[type=checkbox]").check();
  await expect(shadow.getByText("1 value selected.")).toBeVisible();
  await expect(shadow.getByRole("button", { name: "Create in Home Assistant" })).toBeEnabled();

  page.once("dialog", dialog=>dialog.dismiss());
  await shadow.getByRole("button", { name: /Web page/ }).click();
  await expect(shadow.getByText("1 value selected.")).toBeVisible();
  page.once("dialog", dialog=>dialog.accept());
  await shadow.getByRole("button", { name: /Web page/ }).click();

  await expect(shadow.getByRole("heading", { name: "2. Choose values from this page", level: 2 })).toBeVisible();
  await expect(shadow.locator(".json-row")).toHaveCount(0);
  await expect(shadow.getByRole("button", { name: "Create in Home Assistant" })).toBeDisabled();

  await shadow.getByRole("button", { name: /JSON \/ API/ }).click();
  await expect(shadow.getByRole("heading", { name: "2. Choose readings", level: 2 })).toBeVisible();
  await expect(shadow.locator(".json-row")).toHaveCount(0);
  await expect(shadow.getByRole("button", { name: "Create in Home Assistant" })).toBeDisabled();
});
