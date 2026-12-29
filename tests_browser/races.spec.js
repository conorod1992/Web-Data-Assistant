const { test, expect } = require("./fixtures");
const { button, calls, field, mount, start } = require("./dashboard");

const firstCard = (panel) => panel.locator(".source-card").first();
const delay = { delay: true };
const fail = { fail: true };

async function release(page, cmd, result, failed = false) {
  await page.waitForFunction((cmd) => !!window.pending[cmd], cmd);
  await page.evaluate(
    ({ cmd, result, failed }) => {
      const job = window.pending[cmd];
      delete window.pending[cmd];
      if (failed) job.reject(new Error("obsolete failure"));
      else job.resolve(result);
    },
    { cmd, result, failed },
  );
}

test("edit refuses a stale identifier and recovers after a failed lookup", async ({ page }) => {
  const panel = await mount(page, { replies: { get_source: { entry_id: "different" } } });
  const edit = button(firstCard(panel), "Edit");
  await edit.click();
  await expect(panel.getByRole("alert")).toContainText("Source changed");
  await page.evaluate(() => (window.replies.get_source = { fail: true }));
  await edit.click();
  await expect(panel.getByRole("alert")).toContainText("Could not open");
  await page.evaluate(() => delete window.replies.get_source);
  await edit.click();
  await expect(field(panel, "Sensor name")).toHaveValue("Outdoor");
  await button(panel, "← Sources").click();
  await expect(edit).toBeVisible();
  expect(await calls(page, "update_source")).toEqual([]);
});

test("reconnecting the panel invalidates a pending editor and reloads the list", async ({ page }) => {
  const panel = await mount(page, { replies: { get_source: delay } });
  await button(firstCard(panel), "Edit").click();
  await panel.evaluate((p) => {
    // A second queued event before the browser paints the disabled button.
    p.open(p.items[1], "edit");
    p.refresh(p.items[2]);
    p.remove();
    document.body.append(p);
  });
  await release(page, "get_source", { entry_id: "s0", source_name: "Obsolete" });
  await expect(firstCard(panel)).toContainText("Station 0");
  expect(await calls(page, "get_source")).toHaveLength(1);
  expect(await calls(page, "refresh_source")).toEqual([]);
  expect(await calls(page, "list_sources")).toHaveLength(2);
  await expect(field(panel, "Source name")).toHaveCount(0);
});

for (const failed of [false, true]) {
  test(
    "ignore stale source list and refresh responses after navigation " +
      (failed ? "(error)" : "(success)"),
    async ({ page }) => {
      const panel = await mount(page, { replies: { refresh_source: delay } });
      await panel.evaluate((p) => {
        window.replies.list_sources = { delay: true };
        p.loadSources();
        p.refresh(p.items[0]);
        delete window.replies.list_sources;
        p.remove();
        window.revision = 1;
        document.body.append(p);
      });
      await release(page, "list_sources", { sources: [] }, failed);
      await release(page, "refresh_source", { entry_id: "s0", title: "Obsolete" }, failed);
      await expect(firstCard(panel)).toContainText("Station 0 refreshed");
      await expect(panel.getByRole("alert")).toHaveCount(0);
    },
  );

  test(
    "ignore obsolete JSON and page searches when the URL changes " + (failed ? "(error)" : "(success)"),
    async ({ page }) => {
      const panel = await mount(page, { replies: { preview_json: delay, search_html: delay } });
      await start(panel);
      await button(panel, "Show readings").click();
      await panel.evaluate((p) => p.loadJSON(p.draft));
      await field(panel, "Website address").fill("https://example.test/other");
      await release(page, "preview_json", { values: [] }, failed);
      await expect(panel.getByText(/Loaded 0/)).toHaveCount(0);
      await button(panel, "Web page").click();
      await field(panel, "Current text or value").fill("price");
      await button(panel, "Find matches").click();
      await field(panel, "Website address").fill("https://example.test/changed");
      await release(page, "search_html", { matches: [{ selector: "p", text: "obsolete" }] }, failed);
      await expect(panel.getByText(/obsolete/)).toHaveCount(0);
      expect(await calls(page, "preview_json")).toHaveLength(1);
      await expect(button(panel, "Find matches")).toBeEnabled();
    },
  );

  test(
    "a test result cannot validate a subsequently edited draft " + (failed ? "(error)" : "(success)"),
    async ({ page }) => {
      const panel = await mount(page, { replies: { test_source: delay } });
      await button(firstCard(panel), "Edit").click();
      await button(panel, "Test readings").click();
      await expect(button(panel, "Save changes")).toBeDisabled();
      await panel.evaluate(async (p) => {
        await p.test(p.draft);
        await p.save(p.draft);
      });
      await field(panel, "Sensor name").fill("Different name");
      await release(page, "test_source", { values: { temp: "stale" }, errors: {} }, failed);
      await expect(button(panel, "Test readings")).toBeEnabled();
      await expect(panel.getByText(/Readings verified|obsolete failure/)).toHaveCount(0);
      expect(await calls(page, "test_source")).toHaveLength(1);
      expect(await calls(page, "update_source")).toEqual([]);
    },
  );

  test(
    "a delayed conversion cannot replace a newer numeric preview " + (failed ? "(error)" : "(success)"),
    async ({ page }) => {
      const panel = await mount(page, { replies: { preview_value: delay } });
      await button(firstCard(panel), "Edit").click();
      await button(panel, "Show readings").click();
      await page.waitForFunction(() => window.pending.preview_value != null);
      await page.evaluate(() => (window.replies.preview_value = { preview: "99" }));
      await field(panel, "Unit (optional)").fill("°F");
      await expect(panel.locator(".value-preview")).toContainText("99 °F");
      await release(page, "preview_value", { preview: "4" }, failed);
      await expect(panel.locator(".value-preview")).toContainText("99 °F");
      await expect(panel.locator(".value-error")).toHaveCount(0);
    },
  );
}

test("request failures without a server message still show useful recovery advice", async ({ page }) => {
  const panel = await mount(page, {
    replies: {
      refresh_source: fail,
      test_source: fail,
      update_source: fail,
      preview_value: fail,
      preview_json: fail,
    },
  });
  await button(firstCard(panel), "Refresh now").click();
  await expect(panel.getByRole("alert")).toContainText("Action failed");
  await button(firstCard(panel), "Edit").click();
  await button(panel, "Show readings").click();
  await expect(panel.getByText(/Unable to load JSON/)).toBeVisible();
  await page.evaluate(() => delete window.replies.preview_json);
  await button(panel, "Show readings").click();
  await expect(panel.locator(".value-error")).toContainText("Test the reading");
  await button(panel, "Test readings").click();
  await expect(panel.locator(".save [role=alert]")).toContainText("Unable to test");
  await button(panel, "Save changes").click();
  await expect(panel.locator(".save [role=alert]")).toContainText("Unable to save");
  await expect(button(panel, "Save changes")).toBeEnabled();
});

test("navigation during save clears credentials and prevents updating a reopened panel", async ({
  page,
}) => {
  const panel = await mount(page, { replies: { update_source: delay } });
  await button(firstCard(panel), "Edit").click();
  await button(panel, "Save changes").click();
  await panel.evaluate((p) => {
    p.remove();
    document.body.append(p);
  });
  await release(page, "update_source", {});
  await expect(button(panel, "Add a web sensor")).toBeEnabled();
  await expect(panel.getByText(/Updated Saved station/)).toHaveCount(0);
  expect(await panel.evaluate((p) => p.draft)).toBeNull();
});

test("live state updates and polling leave the focused editor alone", async ({ page }) => {
  await page.clock.install();
  const panel = await mount(page);
  await button(firstCard(panel), "Edit").click();
  const name = field(panel, "Sensor name");
  await name.focus();
  await panel.evaluate((p) => {
    p.hass = { ...p.hass, states: {} };
    p.loadSources();
  });
  await page.clock.fastForward(16_000);
  await expect(name).toBeFocused();
  expect(await calls(page, "list_sources")).toHaveLength(1);
  await button(panel, "Cancel edit").click();
  await page.evaluate(() => (window.replies.list_sources = { fail: true }));
  await page.clock.fastForward(16_000);
  await expect(panel.getByRole("alert")).toContainText("Unable to load sources");
});

test("a stale editor failure after a sidebar round trip does not leak into a new source", async ({
  page,
}) => {
  const panel = await mount(page, { replies: { get_source: delay } });
  await button(firstCard(panel), "Edit").click();
  await panel.evaluate((p) => {
    p.remove();
    document.body.append(p);
  });
  await start(panel);
  await release(page, "get_source", null, true);
  await expect(field(panel, "Source name")).toHaveValue("New source");
  await expect(panel.getByRole("alert")).toHaveCount(0);
});

test("an invalidated selector error is discarded after changing its attribute", async ({ page }) => {
  const panel = await mount(page, { replies: { test_html_selector: delay } });
  await start(panel);
  await button(panel, "Web page").click();
  await panel.getByText("Change how this value is found").click();
  await panel.locator("#custom-selector").fill("p");
  await button(panel, "Test selector").click();
  await panel.locator("#custom-attribute").fill("title");
  await release(page, "test_html_selector", null, true);
  await expect(button(panel, "Use tested selector")).toBeDisabled();
  await expect(panel.getByRole("alert")).toHaveCount(0);
});
