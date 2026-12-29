const { test, expect } = require("./fixtures");
const { button, calls, field, mount } = require("./dashboard");
const fs = require("node:fs/promises");

test("download the reviewed recipe and load it back from disk without a request", async ({ page }) => {
  await page.clock.install();
  const panel = await mount(page);
  await button(panel.locator(".source-card").first(), "More actions").click();
  await button(panel.locator(".source-card").first(), "Export").click();
  const reviewed = await field(panel, "Source recipe").inputValue();
  const downloaded = page.waitForEvent("download");
  await button(panel, "Download JSON").click();
  const file = await downloaded;
  expect(file.suggestedFilename()).toBe("web-data-source.json");
  const content = await fs.readFile(await file.path(), "utf8");
  expect(content).toBe(reviewed);
  expect(JSON.parse(content).url).toBeUndefined();
  await page.clock.fastForward(1100);
  await button(panel, "Cancel").click();
  await button(panel, "Import").click();
  await field(panel, "Recipe file").setInputFiles(await file.path());
  await expect(field(panel, "Source recipe")).toHaveValue(content);
  await button(panel, "Review import").click();
  await expect(field(panel, "Website address")).toHaveValue("");
  expect(await calls(page, "preview_json")).toEqual([]);
});

test("reject malformed and oversized recipes locally and recover from backend validation", async ({
  page,
}) => {
  const panel = await mount(page, {
    replies: { import_source: { fail: true, message: "Invalid recipe version" } },
  });
  await button(panel, "Import").click();
  const recipe = field(panel, "Source recipe");
  const review = button(panel, "Review import");
  await field(panel, "Recipe file").setInputFiles({
    name: "big.json",
    mimeType: "application/json",
    buffer: Buffer.alloc(2_000_001),
  });
  await expect(panel.getByText(/smaller than 2 MB/)).toBeVisible();
  await panel.getByText("Paste or inspect setup text").click();
  await recipe.fill("{");
  await review.click();
  await expect(panel.getByText("Paste valid recipe JSON.")).toBeVisible();
  // Dispatch a paste as one input event without transferring 2 MB through Playwright.
  await recipe.evaluate((textarea) => {
    textarea.value = "x".repeat(2_000_001);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await review.click();
  await expect(panel.getByText(/smaller than 2 MB/)).toBeVisible();
  expect(await calls(page, "import_source")).toEqual([]);
  await recipe.fill('{"version":2}');
  await review.click();
  await expect(panel.getByText("Invalid recipe version")).toBeVisible();
  await expect(review).toBeEnabled();
  expect(await calls(page, "create_source")).toEqual([]);
});

for (const fail of [true, false]) {
  test(
    "cancel import while the server is " + (fail ? "rejecting" : "validating") + " a recipe",
    async ({ page }) => {
      const panel = await mount(page, { replies: { import_source: { delay: true } } });
      await button(panel, "Import").click();
      await panel.getByText("Paste or inspect setup text").click();
      await field(panel, "Source recipe").fill("{}");
      await button(panel, "Review import").click();
      await expect(button(panel, "Review import")).toBeDisabled();
      await panel.evaluate((p) => p.importSource());
      expect(await calls(page, "import_source")).toHaveLength(1);
      await button(panel, "Cancel").click();
      await page.evaluate((fail) => {
        const job = window.pending.import_source;
        if (fail) job.reject(Error("cancelled failure"));
        else job.resolve({ source_name: "Old" });
      }, fail);
      await expect(button(panel, "Add a web sensor")).toBeEnabled();
      await expect(panel.locator(".source-card")).toHaveCount(6);
      await expect(panel.getByText("cancelled failure")).toHaveCount(0);
    },
  );
}

test("a late file read failure cannot replace a pasted recipe or trigger a request", async ({
  page,
}) => {
  const panel = await mount(page);
  await button(panel, "Import").click();
  await panel.evaluate((p) => {
    p.readFile(null);
    p.readFile({ size: 2, text: () => window.delay("file") });
  });
  await panel.getByText("Paste or inspect setup text").click();
  await field(panel, "Source recipe").fill('{"version":1}');
  await page.evaluate(() => window.pending.file.reject(Error("late file error")));
  await expect(field(panel, "Source recipe")).toHaveValue('{"version":1}');
  await expect(panel.getByText("late file error")).toHaveCount(0);
  expect(await calls(page, "import_source")).toEqual([]);
});

test("not-loaded sources, unavailable readings, retained values and status links", async ({ page }) => {
  const panel = await mount(page);
  await panel.evaluate((p) => {
    const now = new Date().toISOString();
    Object.assign(p.items[0], {
      status_entity_id: "sensor.status",
      state: "setup_error",
      source_available: false,
    });
    Object.assign(p.items[1], {
      extraction_error_count: 2,
      extraction_issues: [
        { name: "Compound", target: "Attributes", error: "Missing attribute", repairable: false },
      ],
    });
    Object.assign(p.items[2], {
      failure_mode: "keep_last",
      source_available: false,
      last_successful_update: now,
      sensors: [],
    });
    p.items[3].sensors = [{ name: "No entity" }];
    p.hass = {
      ...p.hass,
      states: {
        "sensor.temperature_0": { state: "unavailable", attributes: { unit_of_measurement: "°C" } },
      },
    };
  });
  const cards = panel.locator(".source-card");
  await expect(cards.first()).toContainText("Home Assistant has not loaded this source");
  await expect(cards.first().locator(".reading")).not.toContainText("°C");
  await button(cards.first(), "Not loaded").click();
  expect(await page.evaluate(() => window.opened)).toBe("sensor.status");
  await expect(cards.nth(1)).toContainText("Needs attention · 2 readings");
  await expect(cards.nth(2)).toContainText("Last known values are being retained");
  await expect(cards.nth(3).locator(".reading")).toBeDisabled();
  await button(cards.nth(1), "Use Edit").click();
  await expect(button(panel, "Save changes")).toBeVisible();
});
