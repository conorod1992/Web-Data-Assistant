const path = require("node:path");
const { test, expect } = require("@playwright/test");

const bundle = path.resolve(
  __dirname,
  "../custom_components/web_data_assistant/frontend/web-data-assistant-panel.js",
);
const button = (root, name) => root.getByRole("button", { name, exact: true });
const field = (root, name) => root.getByLabel(name, { exact: true });
const calls = (page, command) =>
  page.evaluate((cmd) => window.messages.filter((m) => m.type === "web_data_assistant/" + cmd), command);

async function mount(page, options = {}) {
  await page.setContent("<web-data-assistant-panel></web-data-assistant-panel>");
  await page.addScriptTag({ path: bundle });
  await page.evaluate((opts) => {
    const panel = document.querySelector("web-data-assistant-panel");
    window.messages = [];
    window.sourceError = opts.error;
    window.revision = 0;
    window.addEventListener("hass-more-info", (event) => (window.opened = event.detail.entityId));
    const issue = {
      key: "temp",
      name: "Temperature",
      repairable: true,
      error: "Missing path",
      target: "/old",
    };
    const sources = Array.from({ length: 6 }, (_, i) => ({
      entry_id: "s" + i,
      title: "Station " + i,
      url: "https://example.test",
      source_type: "json",
      state: "loaded",
      source_available: true,
      scan_interval: 5,
      entity_count: 1,
      sensors: [{ name: "Temperature", entity_id: "sensor.temperature_" + i }],
      extraction_error_count: i === 1 ? 1 : 0,
      extraction_issues: i === 1 ? [issue] : [],
    }));
    const values = Array.from({ length: 80 }, (_, i) => ({
      path: "/weather/rows/" + i + "/temperature",
      display_path: "weather.rows[" + i + "].temperature",
      value_type: "str",
      preview: "14.6 °C",
    }));
    const temp = {
      key: "temp",
      name: "Outdoor",
      path: "/weather/rows/0/temperature",
      value_type: "number",
      unit: "°C",
      device_class: "temperature",
      state_class: "measurement",
    };
    const original = {
      source_name: "Saved station",
      source_type: "json",
      url: "https://example.test/bad",
      method: "GET",
      entities: [temp],
    };
    const recipe = {
      version: 1,
      source_name: "Recipe",
      source_type: "json",
      entities: [temp],
      method: "GET",
    };
    panel.hass = {
      states: { "sensor.temperature_0": { state: "12", attributes: { unit_of_measurement: "°C" } } },
      async callWS(message) {
        window.messages.push(structuredClone(message));
        switch (message.type.split("/")[1]) {
          case "list_sources":
            return {
              sources: sources.map((s, i) =>
                i === 0 ? { ...s, title: "Station " + i + (window.revision ? " refreshed" : "") } : s,
              ),
            };
          case "get_source":
            return { ...original, entry_id: message.entry_id, ...opts.config };
          case "preview_json":
            if (window.sourceError) throw Error(window.sourceError);
            return {
              values,
              arrays: [{ path: "/weather/rows", length: 80, fields: ["temperature", "name"] }],
            };
          case "preview_value":
            return { preview: "14.6" };
          case "test_source":
            return { values: { weather_rows: "14.6" }, errors: {} };
          case "repair_entity":
            return { entry_id: message.entry_id };
          case "discover_page_data":
            return {
              matches: [
                {
                  text: "£12.99",
                  selector: "script",
                  index: 0,
                  match_count: 1,
                  embedded_path: opts.embedded || "/price",
                  context: "application/ld+json",
                },
              ],
            };
          case "search_html":
            return {
              matches: [1, 2].map((n) => ({
                text: "Price " + n,
                context: "Offer " + n,
                selector: ".price",
                index: n - 1,
                match_count: 2,
              })),
            };
          case "export_source":
            return recipe;
          case "import_source":
            return { ...message.recipe, url: "" };
          case "update_source":
          case "create_source":
            if (opts.saveFailure) throw Error("Invalid number format");
            return { entry_id: "saved" };
          default:
            throw Error("Unexpected " + message.type);
        }
      },
    };
  }, options);
  const panel = page.locator("web-data-assistant-panel");
  await expect(panel.locator(".source-card")).toHaveCount(6);
  return panel;
}

async function start(panel) {
  await button(panel, "Add source").click();
  await field(panel, "Source name").fill("New source");
  await field(panel, "URL").fill("https://example.test/ok");
}

test("edit, repair another source, cancel and create cannot overwrite the first entry", async ({
  page,
}) => {
  const panel = await mount(page);
  await button(panel.locator(".source-card").first(), "Edit").click();
  await expect(panel.locator(".source-card")).toHaveCount(0);
  await button(panel, "Cancel edit").click();
  await button(panel, "Repair").click();
  await field(panel, "Search replacements").pressSequentially("temperature", { delay: 15 });
  await expect(field(panel, "Search replacements")).toHaveValue("temperature");
  await expect(field(panel, "Search replacements")).toBeFocused();
  await button(panel, "Cancel repair").click();
  await start(panel);
  await button(panel, "Load JSON").click();
  await panel.locator("#json-filter").pressSequentially("rows[10]");
  await panel.locator(".json-check").check();
  await button(panel, "Create in Home Assistant").click();
  expect(await calls(page, "update_source")).toEqual([]);
  const [created] = await calls(page, "create_source");
  expect(created.entry_id).toBeUndefined();
  expect(created.source_name).toBe("New source");
});

test("mobile editor opens at the top even offline and removes a missing attribute", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const panel = await mount(page, {
    error: "HTTP 401. Check the API key.",
    config: {
      entities: [
        {
          key: "a",
          name: "Station",
          value_type: "number",
          path: "/temperature",
          attributes: { rain: "/old/rain", cloud: "/cloud" },
        },
      ],
    },
  });
  await expect(panel.locator("ha-menu-button")).toHaveCount(1);
  await button(panel.locator(".source-card").last(), "Edit").click();
  await expect(field(panel, "Source name")).toBeInViewport();
  expect(await calls(page, "preview_json")).toEqual([]);
  await button(panel, "Load JSON").click();
  await expect(panel.getByRole("alert")).toContainText("401");
  await field(panel, "URL").fill("https://example.test/moved");
  await panel
    .locator(".sensor-review-row")
    .filter({ hasText: "old.rain" })
    .getByRole("button", { name: "Remove" })
    .click();
  await field(panel, "Save without live verification").check();
  await button(panel, "Save changes").click();
  const [update] = await calls(page, "update_source");
  expect(update).toMatchObject({
    entry_id: "s5",
    save_unverified: true,
    url: "https://example.test/moved",
  });
  expect(update.entities[0].attributes).toEqual({ cloud: "/cloud" });
});

test("sequential typing, tree expansion, scroll and first click survive review updates", async ({
  page,
}) => {
  const panel = await mount(page);
  await start(panel);
  await button(panel, "Load JSON").click();
  const search = panel.locator("#json-filter");
  await search.pressSequentially("temperature", { delay: 15 });
  await expect(search).toHaveValue("temperature");
  await expect(search).toBeFocused();
  await search.fill("");
  const tree = panel.locator(".json-tree");
  await tree
    .locator("summary")
    .filter({ hasText: /^rows$/ })
    .click();
  const branch = tree.locator("summary").filter({ hasText: /^\[47\]$/ });
  await branch.click();
  const target = tree.locator('[data-path="/weather/rows/47/temperature"]');
  await target.scrollIntoViewIfNeeded();
  const before = await tree.evaluate((node) => node.scrollTop);
  expect(before).toBeGreaterThan(200);
  await target.check();
  await expect(target).toBeVisible();
  expect(await tree.evaluate((node) => node.scrollTop)).toBe(before);
  await field(panel, "Sensor name").fill("My temperature");
  await field(panel, "Unit (optional)").pressSequentially("°C");
  await expect(panel.getByText("Converted value: 14.6 °C")).toBeVisible();
  await button(panel, "Create in Home Assistant").click();
  const [created] = await calls(page, "create_source");
  expect(created.entities[0]).toMatchObject({
    unit: "°C",
    name: "My temperature",
    value_type: "number",
    device_class: "temperature",
    state_class: "measurement",
  });
});

test("Load JSON merges metadata and save errors appear beside Save", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const panel = await mount(page, { saveFailure: true });
  await button(panel.locator(".source-card").first(), "Edit").click();
  await field(panel, "Sensor name").fill("Edited reading");
  await field(panel, "Unit (optional)").fill("°F");
  await button(panel, "Load JSON").click();
  await expect(field(panel, "Sensor name")).toHaveValue("Edited reading");
  await expect(field(panel, "Unit (optional)")).toHaveValue("°F");
  await button(panel, "Save changes").click();
  await expect(panel.locator(".save [role=alert]")).toBeInViewport();
  await expect(panel.locator(".save [role=alert]")).toHaveText("Invalid number format");
  await expect(button(panel, "Save changes")).toBeInViewport();
  expect((await calls(page, "update_source"))[0].entities[0].key).toBe("temp");
});

test("page URL, keyboard selection and dynamic list controls retain meaningful values", async ({
  page,
}) => {
  const panel = await mount(page);
  await button(panel, "Add source").click();
  await button(panel, "Web page").click();
  await field(panel, "Source name").fill("Headlines");
  await field(panel, "URL").pressSequentially("https://example.test/news", { delay: 10 });
  await expect(field(panel, "URL")).toBeFocused();
  await expect(panel.getByRole("link")).toHaveAttribute("href", "https://example.test/news");
  await field(panel, "Current text or value").fill("Price");
  await button(panel, "Find matches").click();
  const match = panel.locator(".match").first();
  await match.focus();
  await match.press("Enter");
  await field(panel, "New sensor name").fill("Price");
  await field(panel, "When the list changes").selectOption("last");
  await button(panel, "Add sensor").click();
  await button(panel, "Create in Home Assistant").click();
  const [created] = await calls(page, "create_source");
  expect(created.entities[0].operation).toBe("last");
  expect(created.entities[0].expected_match_count).toBeUndefined();
});

test("renaming and reusing a scraped name allocates a different key", async ({ page }) => {
  const panel = await mount(page, {
    config: {
      source_type: "scrape",
      entities: [{ name: "Price", key: "price", value_type: "text", selector: ".first", index: 0 }],
    },
  });
  await button(panel.locator(".source-card").first(), "Edit").click();
  await field(panel, "Sensor name").fill("Current Price");
  await button(panel, "Find embedded data").click();
  await field(panel, "New sensor name").fill("Price");
  await field(panel, "New sensor unit (optional)").fill("GBP");
  await button(panel, "Add sensor").click();
  await button(panel, "Save changes").click();
  const [update] = await calls(page, "update_source");
  expect(update.entities.map((e) => e.key)).toEqual(["price", "price_2"]);
  expect(update.entities[1]).toMatchObject({
    embedded_path: "/price",
    unit: "GBP",
    value_type: "number",
  });
});

test("source cards track HA state updates, launch more-info and refresh status", async ({ page }) => {
  await page.clock.install();
  const panel = await mount(page);
  const reading = panel.locator(".reading").first();
  await expect(reading).toContainText("12 °C");
  await panel.evaluate((el) => {
    window.revision++;
    el.hass = {
      ...el.hass,
      states: { "sensor.temperature_0": { state: "15", attributes: { unit_of_measurement: "°C" } } },
    };
  });
  await expect(reading).toContainText("15 °C");
  await reading.click();
  expect(await page.evaluate(() => window.opened)).toBe("sensor.temperature_0");
  await page.clock.fastForward(16000);
  await expect(panel.locator(".source-card").first()).toContainText("Station 0 refreshed");
});

test("cURL import is local, accepts quoted JSON and rejects files or shell syntax", async ({ page }) => {
  const panel = await mount(page);
  await button(panel, "Add source").click();
  await field(panel, "Source name").fill("Prices");
  await panel.getByText("Paste cURL or use today’s date").click();
  const cmd = field(panel, "cURL command");
  for (const bad of [
    "curl https://example.test -d @secret",
    "curl https://example.test ; echo bad",
    "curl https://example.test -k",
    "curl -X DELETE https://example.test",
  ]) {
    await cmd.fill(bad);
    await button(panel, "Fill from cURL").click();
    await expect(panel.getByRole("alert")).toBeVisible();
    await expect(field(panel, "URL")).toHaveValue("");
  }
  await cmd.fill(
    "curl 'https://example.test/{today}?a=one&b=two' \\\n-H 'X-Key: api key' --json '{\"town\":\"Dublin City\"}'",
  );
  await button(panel, "Fill from cURL").click();
  await expect(field(panel, "URL")).toHaveValue("https://example.test/{today}?a=one&b=two");
  await expect(cmd).toHaveValue("");
  await panel.getByText("Advanced request settings").click();
  await expect(field(panel, "Header value 1")).toHaveValue("api key");
  await expect(field(panel, "Request method")).toHaveValue("POST");
  await expect(field(panel, "Body format")).toHaveValue("json");
  expect(await calls(page, "preview_json")).toHaveLength(0);
  await button(panel, "Load JSON").click();
  expect((await calls(page, "preview_json"))[0]).toMatchObject({
    body_format: "json",
    payload: '{"town":"Dublin City"}',
    headers: { "X-Key": "api key" },
  });
});

test("filtering items by a field previews a result before creation", async ({ page }) => {
  const panel = await mount(page);
  await start(panel);
  await button(panel, "Load JSON").click();
  await panel.getByText("Pick list items by content or calculate a result").click();
  await panel.getByRole("button", { name: /Use \/weather\/rows/ }).click();
  await field(panel, "List operation").selectOption("unique");
  await field(panel, "Filter by content").check();
  await field(panel, "Equals").fill("Dublin");
  await field(panel, "Return field").fill("/temperature");
  await field(panel, "Value type").selectOption("number");
  await field(panel, "Number format").selectOption("decimal_comma");
  await button(panel, "Test readings").click();
  await expect(panel.locator(".ha-create-preview")).toContainText("14.6");
  expect(await calls(page, "create_source")).toEqual([]);
  await button(panel, "Create in Home Assistant").click();
  const [created] = await calls(page, "create_source");
  expect(created.entities[0]).toMatchObject({
    operation: "unique",
    filter_path: "/name",
    filter_value: "Dublin",
    item_path: "/temperature",
    number_format: "decimal_comma",
    value_type: "number",
  });
  expect((await calls(page, "test_source"))[0].entities).toEqual(created.entities);
});

test("a cancelled file read cannot replace the next exported recipe", async ({ page }) => {
  const panel = await mount(page);
  await button(panel, "Import").click();
  await page.evaluate(() => {
    File.prototype.text = () => new Promise((resolve) => (window.finishFile = resolve));
  });
  await field(panel, "Recipe file").setInputFiles({
    name: "source.json",
    mimeType: "application/json",
    buffer: Buffer.from("{}"),
  });
  await button(panel, "Cancel").click();
  await button(panel.locator(".source-card").first(), "Export").click();
  const recipe = field(panel, "Source recipe");
  const original = await recipe.inputValue();
  await page.evaluate(() => window.finishFile("Contents of a cancelled import"));
  await expect(recipe).toHaveValue(original, { timeout: 1000 });
});

test("export review and import create an unconnected new draft", async ({ page }) => {
  const panel = await mount(page);
  await button(panel.locator(".source-card").first(), "Export").click();
  const data = await field(panel, "Source recipe").inputValue();
  expect(JSON.parse(data).url).toBeUndefined();
  expect(await calls(page, "get_source")).toEqual([]);
  await button(panel, "Cancel").click();
  await button(panel, "Import").click();
  await field(panel, "Source recipe").fill(data);
  await button(panel, "Review import").click();
  await expect(field(panel, "URL")).toHaveValue("");
  await expect(button(panel, "Create in Home Assistant")).toBeDisabled();
  expect(await calls(page, "preview_json")).toEqual([]);
  await field(panel, "URL").fill("https://example.test/");
  await button(panel, "Create in Home Assistant").click();
  expect((await calls(page, "create_source"))[0].entry_id).toBeUndefined();
  expect(await calls(page, "update_source")).toEqual([]);
});

test("temperature asks for a unit and never sends an unqualified device class", async ({ page }) => {
  const panel = await mount(page);
  await start(panel);
  await button(panel, "Load JSON").click();
  await panel.locator("#json-filter").fill("rows[0]");
  await panel.locator(".json-check").check();
  await field(panel, "Value type").selectOption("number");
  await expect(panel.getByText(/Enter a unit.*°C/)).toBeVisible();
  await button(panel, "Create in Home Assistant").click();
  expect((await calls(page, "create_source"))[0].entities[0].device_class).toBeUndefined();
});

test("clearing a strict match count keeps the field editable and blocks an invalid save", async ({
  page,
}) => {
  const panel = await mount(page, {
    config: {
      source_type: "scrape",
      entities: [{ name: "Headline", key: "story", selector: "li", index: 2, expected_match_count: 10 }],
    },
  });
  await button(panel.locator(".source-card").first(), "Edit").click();
  await panel.getByText("Edit extraction", { exact: true }).click();
  const count = field(panel, "Expected matches");
  await count.clear();
  await expect(count).toBeFocused();
  await expect(button(panel, "Save changes")).toBeDisabled();
  await count.pressSequentially("1");
  await expect(button(panel, "Save changes")).toBeDisabled();
  await count.pressSequentially("2");
  await field(panel, "When the list changes").selectOption("flexible");
  await field(panel, "When the list changes").selectOption("strict");
  await expect(count).toHaveValue("12");
  await button(panel, "Save changes").click();
  expect((await calls(page, "update_source"))[0].entities[0].expected_match_count).toBe(12);
});

test("a stored document and a new reading on the same JSON path stay independent", async ({ page }) => {
  const panel = await mount(page, {
    config: { entities: [{ key: "doc", path: "", name: "Document", value_type: "json" }] },
  });
  await button(panel.locator(".source-card").first(), "Edit").click();
  await button(panel, "Load JSON").click();
  const path = "/weather/rows/0/temperature";
  await field(panel, "JSON path").fill(path);
  await field(panel, "Search values").fill("rows[0]");
  await panel.locator(".json-check").check();
  await expect(button(panel, "Save changes")).toBeEnabled();
  await button(panel, "Save changes").click();
  const [msg] = await calls(page, "update_source");
  expect(msg.entities).toEqual([
    expect.objectContaining({ path, name: "Temperature", value_type: "text" }),
    { path, name: "Document", key: "doc", value_type: "json" },
  ]);
});

test("a repaired headline can keep its index when new items appear", async ({ page }) => {
  const panel = await mount(page, {
    config: {
      source_type: "scrape",
      entities: [
        {
          name: "Top story",
          key: "temp",
          value_type: "text",
          selector: ".old",
          index: 0,
          expected_match_count: 10,
        },
      ],
    },
  });
  await button(panel, "Repair").click();
  await field(panel, "Current text or value").fill("Offer");
  await button(panel, "Find matches").click();
  await panel.locator(".match").first().click();
  await field(panel, "When the list changes").selectOption("flexible");
  await button(panel, "Apply repair").click();
  const [msg] = await calls(page, "repair_entity");
  expect(msg).toMatchObject({ entry_id: "s1", entity_key: "temp", selector: ".price", index: 0 });
  expect(msg.expected_match_count).toBeUndefined();
});

test("an embedded array can be filtered by content while keeping the script locator", async ({
  page,
}) => {
  const panel = await mount(page, { embedded: "/offers/0/price" });
  await start(panel);
  await button(panel, "Web page").click();
  await button(panel, "Find embedded data").click();
  await field(panel, "New sensor name").fill("Dublin price");
  await field(panel, "New sensor unit (optional)").fill("GBP");
  await field(panel, "Use an embedded list").check();
  await expect(field(panel, "Array path")).toHaveValue("/offers");
  await expect(field(panel, "Return field")).toHaveValue("/price");
  await field(panel, "List operation").selectOption("unique");
  await field(panel, "Filter by content").check();
  await field(panel, "Equals").fill("Dublin");
  await button(panel, "Add sensor").click();
  await button(panel, "Create in Home Assistant").click();
  const [msg] = await calls(page, "create_source");
  expect(msg.entities[0]).toMatchObject({
    selector: "script",
    expected_match_count: 1,
    embedded_path: "/offers",
    operation: "unique",
    filter_path: "/name",
    filter_value: "Dublin",
    item_path: "/price",
    value_type: "number",
  });
  expect(msg.entities[0].path).toBeUndefined();
});

test("changing request settings marks old samples and preserves edited readings", async ({ page }) => {
  const panel = await mount(page);
  await button(panel.locator(".source-card").first(), "Edit").click();
  await button(panel, "Load JSON").click();
  await expect(panel.locator("wda-value-preview")).toContainText("14.6");
  await field(panel, "URL").fill("https://example.test/moved");
  await expect(panel.getByText(/connection changed/)).toBeVisible();
  await expect(panel.locator("wda-value-preview")).toHaveCount(0);
  await button(panel, "Load JSON").click();
  await expect(field(panel, "Sensor name")).toHaveValue("Outdoor");
  await expect(panel.locator("wda-value-preview")).toContainText("14.6");
  await expect(panel.locator(".ha-create-preview")).not.toContainText("°C °C");
});

test("a saved aggregate can be split into separate sensors without copying its attributes", async ({
  page,
}) => {
  const panel = await mount(page, {
    config: {
      entities: [
        {
          key: "summary",
          name: "Summary",
          value_type: "number",
          unit: "°C",
          path: "/temperature",
          attributes: { rain: "/rain" },
          optional_attributes: ["rain"],
        },
      ],
    },
  });
  await button(panel.locator(".source-card").first(), "Edit").click();
  await button(panel, "Separate sensors").click();
  await button(panel, "Save changes").click();
  const [msg] = await calls(page, "update_source");
  expect(msg.entities).toHaveLength(2);
  expect(msg.entities[0]).toMatchObject({
    key: "summary",
    path: "/temperature",
    value_type: "number",
    unit: "°C",
  });
  expect(msg.entities[0].attributes).toBeUndefined();
  expect(msg.entities[1]).toMatchObject({ key: "rain", path: "/rain" });
});

test("compact cURL is imported without executing it and the URL link uses HA local time", async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date("2026-12-30T01:00:00Z"));
  const panel = await mount(page);
  await panel.evaluate((el) => (el.hass = { ...el.hass, config: { time_zone: "America/New_York" } }));
  await start(panel);
  await button(panel, "Web page").click();
  await panel.getByText("Paste cURL or use today’s date").click();
  await field(panel, "cURL command").fill(
    "curl --url='https://example.test/{today}' -XPOST -H'X-Mode: test' -d'{\"a\":2}'",
  );
  await button(panel, "Fill from cURL").click();
  await expect(panel.getByRole("link")).toHaveAttribute("href", "https://example.test/2026-12-29");
  await field(panel, "Current text or value").fill("Offer");
  await button(panel, "Find matches").click();
  const [msg] = await calls(page, "search_html");
  expect(msg).toMatchObject({
    url: "https://example.test/{today}",
    headers: { "X-Mode": "test" },
    method: "POST",
    payload: '{"a":2}',
  });
});

test("binary and ISO types send native metadata without leftover numeric options", async ({ page }) => {
  const panel = await mount(page);
  for (const kind of ["binary", "date", "timestamp"]) {
    await button(panel.locator(".source-card").first(), "Edit").click();
    await field(panel, "Value type").selectOption(kind);
    if (kind === "binary") await field(panel, "Binary sensor type").selectOption("door");
    await button(panel, "Save changes").click();
    const [msg] = (await calls(page, "update_source")).slice(-1);
    expect(msg.entities).toEqual([
      {
        key: "temp",
        name: "Outdoor",
        path: "/weather/rows/0/temperature",
        value_type: kind,
        ...(kind === "binary" ? { device_class: "door" } : {}),
      },
    ]);
  }
});

test("distinct filters can read two cities from one embedded list", async ({ page }) => {
  const panel = await mount(page, { embedded: "/offers/0/price" });
  await start(panel);
  await button(panel, "Web page").click();
  for (const name of ["Dublin", "Cork"]) {
    await button(panel, "Find embedded data").click();
    await field(panel, "New sensor name").fill(name);
    // The existing reading has the same controls. Scope to the new selection.
    await field(panel, "Use an embedded list").first().check();
    await field(panel, "Filter by content").first().check();
    await field(panel, "Equals").first().fill(name);
    await button(panel, "Add sensor").click();
  }
  await expect(panel.locator(".scrape-value")).toHaveCount(2);
  await button(panel, "Create in Home Assistant").click();
  const [msg] = await calls(page, "create_source");
  expect(msg.entities.map((e) => e.filter_value)).toEqual(["Dublin", "Cork"]);
});

test("counting matches clears the unit and device class of the item", async ({ page }) => {
  const panel = await mount(page);
  await start(panel);
  await button(panel, "Web page").click();
  await field(panel, "Current text or value").fill("Examples");
  await button(panel, "Find matches").click();
  await panel.locator(".match").first().click();
  await field(panel, "New sensor name").fill("Temperatures");
  await field(panel, "New sensor unit (optional)").fill("°C");
  await field(panel, "Home Assistant type").selectOption("temperature");
  await field(panel, "Statistics behavior").selectOption("measurement");
  await field(panel, "When the list changes").selectOption("count");
  await expect(field(panel, "New sensor unit (optional)")).toHaveValue("");
  await button(panel, "Add sensor").click();
  await button(panel, "Create in Home Assistant").click();
  const [msg] = await calls(page, "create_source");
  const [item] = msg.entities;
  expect(item).toMatchObject({ operation: "count", value_type: "number" });
  for (const key of ["unit", "device_class", "state_class", "expected_match_count"])
    expect(item[key]).toBeUndefined();
});
