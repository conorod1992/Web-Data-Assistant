const { test, expect } = require("./fixtures");
const { setup, begin, button, field } = require("./guided");
const { mount } = require("./dashboard");

// Provide the landmarks and palette normally supplied by the HA shell.
// Include status colours because the foreground must work on tinted cards too.
async function theme(page, dark) {
  await page.emulateMedia({ colorScheme: dark ? "dark" : "light" });
  await page.evaluate(() => {
    document.documentElement.lang = "en";
    document.title = "Home Assistant";
  });
  await page.addStyleTag({
    content: `body{
    margin:0;height:100dvh;font:16px Arial;--primary-color:#03a9f4;--text-primary-color:#fff;
    --error-color:#db4437;--success-color:#43a047;--warning-color:#ffa600;
    --primary-text-color:#212121;--secondary-text-color:#727272;--primary-background-color:#fafafa;
    --card-background-color:#fff;--divider-color:#dadada;
  }
  @media (prefers-color-scheme:dark) {body{
    --primary-text-color:#e1e1e1;--secondary-text-color:#9b9b9b;
    --primary-background-color:#111;--card-background-color:#1c1c1c;--divider-color:#444;
  }}`,
  });
  await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
}

async function scan(page, state) {
  const result = await page.evaluate(async () => {
    const report = await window.axe.run(document, {
      runOnly: {
        type: "tag",
        values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"],
      },
    });
    return {
      checkedContrast: report.passes.some((rule) => rule.id === "color-contrast"),
      violations: report.violations.map((rule) => ({
        id: rule.id,
        nodes: rule.nodes.map((node) => [node.target, node.failureSummary]),
      })),
    };
  });
  expect(result.violations, state).toEqual([]);
  expect(result.checkedContrast, state + " must test text contrast in the panel").toBe(true);
}

for (const dark of [false, true]) {
  const mode = dark ? "dark" : "light";
  test("guided setup accessibility in the " + mode + " theme", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const root = await setup(page);
    await theme(page, dark);
    await scan(page, "empty dashboard");
    await button(root, "Add a web sensor").click();
    await scan(page, "starting choices");
    await root.getByRole("button", { name: /On a website/ }).click();
    await field(root, "Website address").fill("https://example.test");
    await button(root, "Find this value").click();
    await expect(root.getByRole("alert")).toBeFocused();
    await scan(page, "missing reading");
    await field(root, "Value on the page").fill("14.6 °C");
    await button(root, "Find this value").click();
    await scan(page, "match");
    await root.locator(".pick").first().click();
    await expect(root.locator("wda-value-preview")).toContainText("14.6");
    await scan(page, "name, preview and statistics hint");
    await button(root, "Check readings").click();
    await scan(page, "review");
    await button(root, "Create sensor").click();
    await expect(button(root, "Done")).toBeVisible();
    await scan(page, "confirmation");
    await button(root, "Done").click();
    await scan(page, "saved connection");
    await begin(root, false);
    await field(root, "Data link").fill("https://example.test");
    await button(root, "Show readings").click();
    await root.getByRole("checkbox").first().check();
    await scan(page, "selected data reading");
    await button(root, "Continue").click();
    await root.getByText("Reading options", { exact: true }).click();
    await scan(page, "expanded reading options");
    const type = field(root, "Value type");
    await type.selectOption("binary");
    await scan(page, "custom words for on and off");
    await type.selectOption("date");
    await scan(page, "date order");
    await type.selectOption("timestamp");
    await scan(page, "Unix time settings");
    await root.evaluate((el) => {
      el.hass = { ...el.hass, user: { id: "owner" }, connection: {} };
    });
    // Login changes clear drafts. Start a new one to test suspension.
    await begin(root);
    await field(root, "Website address").fill("https://example.test");
    await root.evaluate((el) => {
      const parent = el.parentNode;
      el.remove();
      parent.append(el);
    });
    await expect(button(root, "Continue setup")).toBeVisible();
    await scan(page, "draft recovery");
  });

  test(
    "dashboard, repairs and full editor accessibility in the " + mode + " theme",
    async ({ page }) => {
      const root = await mount(page);
      await theme(page, dark);
      await scan(page, "six sources and an extraction issue");
      await button(root.locator(".source-card").first(), "Edit").click();
      await scan(page, "edit");
      await button(root, "Cancel edit").click();
      await button(root, "Fix reading").click();
      await expect(root.locator(".repair-option")).toHaveCount(80);
      await scan(page, "fix a reading");
    },
  );
}
