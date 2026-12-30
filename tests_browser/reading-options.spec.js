const { test, expect } = require("./fixtures");
const { setup, connect, button, field, calls, sample, reply } = require("./guided");
const { mount } = require("./dashboard");

async function website(page, value) {
  const panel = await setup(page, { search_html: { matches: [{ ...sample, text: value }] } });
  await connect(panel);
  await panel.locator(".pick").first().click();
  return panel;
}
const options = (panel) => panel.getByText("Reading options", { exact: true }).click();

for (const name of ["Energy price", "Power price"]) {
  test(name + " is a price, its decimal format and history survive saving", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const panel = await website(page, "€0.25/kWh");
    await field(panel, "Sensor name").fill(name);
    await expect(field(panel, "Unit (optional)")).toHaveValue("EUR/kWh");
    await expect(panel.locator(".tag")).toHaveText("Statistics enabled");
    await expect(panel.locator(".number-hint")).toContainText("1,234.56");
    await options(panel);
    await expect(field(panel, "Number format")).toHaveValue("decimal_dot");
    await expect(field(panel, "What does this reading represent?").locator("option:checked")).toHaveText(
      /no suggestion/,
    );
    await expect(field(panel, "History and statistics").locator("option:checked")).toContainText(
      "Measurement",
    );
    await button(panel, "Check readings").click();
    await panel.getByText("Change update settings").click();
    await field(panel, "When an update fails").selectOption("keep_last_reading");
    await field(panel, "Maximum age of retained value (minutes)").fill("25");
    await expect(panel.locator(".guide")).toContainText("25 min if the website or reading fails");
    await button(panel, "Create sensor").click();
    await expect(panel.locator(".completion")).toBeVisible();
    const [request] = await calls(page, "create_source");
    expect(request).toMatchObject({ failure_mode: "keep_last_reading", max_stale_minutes: 25 });
    expect(request.entities[0]).toMatchObject({
      name,
      unit: "EUR/kWh",
      state_class: "measurement",
      number_format: "decimal_dot",
    });
    expect(request.entities[0]).not.toHaveProperty("device_class");
  });
}

test("a plain numeric price prompts for a currency and allows an explicit statistics opt-out", async ({
  page,
}) => {
  const panel = await website(page, "0.25");
  await field(panel, "Sensor name").fill("Energy price");
  await expect(panel.locator(".hint")).toContainText("Add the currency");
  await expect(panel.locator(".tag")).toHaveText("Statistics enabled");
  await field(panel, "Unit (optional)").fill("EUR/kWh");
  await expect(panel.getByText(/Add the currency/)).toHaveCount(0);
  await options(panel);
  await field(panel, "History and statistics").selectOption("none");
  await button(panel, "Check readings").click();
  await button(panel, "Create sensor").click();
  const [submitted] = await calls(page, "create_source");
  expect(submitted.entities[0].unit).toBe("EUR/kWh");
  expect(submitted.entities[0]).not.toHaveProperty("device_class");
  expect(submitted.entities[0]).not.toHaveProperty("state_class");
});

test("plain integer sample explains ambiguous separators and offers a choice", async ({ page }) => {
  const panel = await website(page, "999");
  await expect(panel.locator(".number-hint")).toContainText("before saving");
  await options(panel);
  await field(panel, "Number format").selectOption("decimal_comma");
  await expect(panel.locator(".number-hint")).toContainText("1.234,56");
  await button(panel, "Check readings").click();
  await button(panel, "Create sensor").click();
  expect((await calls(page, "create_source"))[0].entities[0].number_format).toBe("decimal_comma");
});

test("on and off use whole phrases, multiple labels and exact user input", async ({ page }) => {
  const panel = await website(page, "Open now");
  await options(panel);
  await expect(field(panel, "Value type")).toHaveValue("binary");
  await expect(field(panel, "Other words for on")).toHaveValue("Open now");
  await expect(field(panel, "Other words for off")).toHaveValue("Closed now");
  await field(panel, "Other words for on").press("End");
  await field(panel, "Other words for on").press("Enter");
  await field(panel, "Other words for on").pressSequentially("Open, come in");
  await field(panel, "Other words for off").fill("Back later");
  await field(panel, "Use only my words").check();
  await button(panel, "Check readings").click();
  await button(panel, "Back").click();
  await options(panel);
  await expect(field(panel, "Other words for on")).toHaveValue("Open now\nOpen, come in");
  await button(panel, "Check readings").click();
  await button(panel, "Create sensor").click();
  expect((await calls(page, "create_source"))[0].entities[0]).toMatchObject({
    value_type: "binary",
    on_words: ["Open now", "Open, come in"],
    off_words: ["Back later"],
    custom_words_only: true,
  });
});

test("date order and time units are explicit and survive a full editor edit", async ({ page }) => {
  const panel = await website(page, "03/04/2026");
  await options(panel);
  await field(panel, "Value type").selectOption("date");
  await field(panel, "Date order").selectOption("day_first");
  await button(panel, "Check readings").click();
  await button(panel, "Create sensor").click();
  await button(panel, "Done").click();
  await button(panel, "Edit").click();
  await expect(field(panel, "Date order")).toHaveValue("day_first");
  await field(panel, "Value type").selectOption("timestamp");
  await expect(panel.getByText(/Home Assistant time zone/)).toBeVisible();
  await field(panel, "Time format").selectOption("unix_ms");
  await button(panel, "Save changes").click();
  const entity = (await calls(page, "update_source"))[0].entities[0];
  expect(entity.time_format).toBe("unix_ms");
  expect(entity).not.toHaveProperty("date_format");
});

test("explicit null is not posted as text or presented as a failed connection", async ({ page }) => {
  const panel = await setup(page, {
    preview_json: { values: [{ path: "/gust", preview: "Unknown", value_type: "NoneType" }] },
    preview_value: { preview: "Unknown" },
    test_source: { values: { gust: "Unknown" }, errors: {}, empty_keys: ["gust"] },
  });
  await connect(panel, false);
  await panel.getByRole("checkbox").check();
  await button(panel, "Continue").click();
  await options(panel);
  await field(panel, "Value type").selectOption("number");
  await field(panel, "Unit (optional)").fill("km/h");
  await expect(panel.locator("wda-value-preview")).toContainText("Converted value: Unknown");
  expect((await calls(page, "preview_value")).at(-1).value).toBeNull();
  await button(panel, "Check readings").click();
  await expect(panel.locator(".result")).toContainText("empty");
  await expect(panel.locator(".result")).not.toContainText("km/h");
  await button(panel, "Create sensor").click();
  await button(panel, "Done").click();
  await panel.evaluate(
    (p) => (p.hass = { ...p.hass, states: { "sensor.gust": { state: "unknown", attributes: {} } } }),
  );
  await expect(panel.locator(".health")).toHaveText("Working");
  await expect(panel.locator(".reading")).toContainText("The service sent no value");
});

test("the literal word Unknown is a text reading", async ({ page }) => {
  const panel = await website(page, "Unknown");
  await reply(page, "test_source", { values: { reading: "Unknown" }, errors: {} });
  await button(panel, "Check readings").click();
  await expect(panel.locator(".result strong")).toHaveText("Unknown");
  await expect(panel.locator(".result")).not.toContainText("empty");
});

test("recovery guidance uses the specific error and points to the failed reading", async ({ page }) => {
  const panel = await website(page, "14.6 °C");
  await reply(page, "test_source", {
    values: {},
    errors: { temperature: "Object key '403' was not found" },
    error_codes: { temperature: "missing_reading" },
  });
  await button(panel, "Check readings").click();
  await expect(panel.getByRole("alert")).toContainText("reading again");
  await expect(button(panel, "Choose number format")).toHaveCount(0);
  await button(panel, "Choose another reading").click();
  await panel.locator(".pick").click();
  await reply(page, "test_source", {
    failure: "Garden · Choose a valid unit for temperature",
    code: "invalid_unit",
  });
  await button(panel, "Check readings").click();
  await expect(panel.getByRole("alert")).toContainText("Garden");
  await expect(panel.getByRole("alert")).toContainText("doesn’t match");
  await expect(panel.getByRole("alert")).not.toContainText("connection settings");
});

test("Add reading on a saved card targets only its connection and retains old readings", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const p = await mount(page);
  await expect(button(p, "Add reading")).toHaveCount(6);
  await button(p.locator(".source-card").nth(4), "Add reading").click();
  await expect(field(p, "Data link")).toHaveCount(0);
  await button(p, "Show readings").click();
  await expect(p.getByRole("checkbox").first()).toBeDisabled();
  await p.getByRole("checkbox").nth(1).check();
  await button(p, "Continue").click();
  await button(p, "Check readings").click();
  await button(p, "Add to source").click();
  const [submitted] = await calls(page, "update_source");
  expect(submitted.entry_id).toBe("s4");
  expect(submitted.entities).toHaveLength(2);
  expect(submitted.entities[0]).toMatchObject({ key: "temp", name: "Outdoor", unit: "°C" });
  expect(submitted.entities[1].path).toBe("/weather/rows/1/temperature");
});

test("a legacy unitless reading allows unrelated edits, but new mismatches name the reading", async ({
  page,
}) => {
  const root = await mount(page, {
    config: {
      entities: [
        {
          key: "temp",
          name: "Old sensor",
          value_type: "number",
          device_class: "temperature",
          path: "/temp",
        },
      ],
    },
  });
  await button(root.locator(".source-card").first(), "Edit").click();
  await expect(root.getByText(/older reading has no temperature unit/)).toBeVisible();
  await field(root, "Source name").fill("New source name");
  await expect(button(root, "Save changes")).toBeEnabled();
  await field(root, "Unit (optional)").fill("W");
  await expect(root.locator(".save [role=alert]")).toContainText("Old sensor");
  await expect(button(root, "Save changes")).toBeDisabled();
  await field(root, "Unit (optional)").fill("°C");
  await button(root, "Save changes").click();
  expect((await calls(page, "update_source"))[0].entities[0].unit).toBe("°C");
});

test("the dashboard identifies retained readings and marks only those readings as stale", async ({
  page,
}) => {
  const root = await mount(page);
  await root.evaluate((el) => {
    el.hass = {
      ...el.hass,
      states: {
        "sensor.temperature_0": {
          state: "16",
          attributes: {
            unit_of_measurement: "°C",
            last_successful_update: new Date(Date.now() - 120000).toISOString(),
          },
        },
        "sensor.temperature_1": { state: "17", attributes: { unit_of_measurement: "°C" } },
      },
    };
  });
  await expect(root.locator(".reading").first()).toContainText("Last good reading · 2 min ago");
  await expect(root.locator(".reading").nth(1)).not.toContainText("Last good reading");
  await root.evaluate((el) => {
    Object.assign(el.items[0], {
      source_available: false,
      failure_mode: "keep_last_reading",
      max_stale_minutes: 10,
      last_successful_update: new Date().toISOString(),
    });
    el.requestUpdate();
  });
  const first = root.locator(".source-card").first();
  await expect(first).toContainText("Each reading expires 10 min after its last good update");
  await expect(first).not.toContainText("remain valid until");
});

for (const value of ["$999", "€999", "¥999", "950 kWh"]) {
  test("confirm separators for " + value + " before saving", async ({ page }) => {
    const p = await website(page, value);
    await expect(button(p, "Check readings")).toBeDisabled();
    await field(p, "How does the website display larger numbers?").selectOption("decimal_dot");
    await button(p, "Check readings").click();
    await button(p, "Create sensor").click();
    expect((await calls(page, "create_source"))[0].entities[0].number_format).toBe("decimal_dot");
  });
}

test("extract a selected price in text and round it", async ({ page }) => {
  const p = await website(page, "Was £15.50 now £12.99");
  await options(p);
  await field(p, "Value type").selectOption("number");
  await field(p, "Unit (optional)").fill("GBP");
  const mode = field(p, "Read number from");
  await mode.selectOption("0");
  await mode.selectOption("whole");
  await mode.selectOption("1");
  await field(p, "Decimal places").selectOption("1");
  await button(p, "Check readings").click();
  await button(p, "Create sensor").click();
  expect((await calls(page, "create_source"))[0].entities[0]).toMatchObject({
    number_index: 1,
    decimals: 1,
    unit: "GBP",
  });
});

test("convert pence or keep the source scale", async ({ page }) => {
  const p = await website(page, "25.3 p/kWh");
  await options(p);
  const check = field(p, "Convert pence to pounds");
  await check.check();
  await expect(field(p, "Unit (optional)")).toHaveValue("GBP/kWh");
  await check.uncheck();
  await field(p, "Unit (optional)").fill("p");
  await check.check();
  await expect(field(p, "Unit (optional)")).toHaveValue("GBP");
  await field(p, "Unit (optional)").fill("p/kWh");
  await check.check();
  await button(p, "Check readings").click();
  await button(p, "Create sensor").click();
  expect((await calls(page, "create_source"))[0].entities[0]).toMatchObject({
    pence: true,
    unit: "GBP/kWh",
  });
});

test("choose word matching and repeated hour rules", async ({ page }) => {
  const p = await website(page, "Closed · Opens 9am");
  await options(p);
  await field(p, "Value type").selectOption("binary");
  await field(p, "Match words by").selectOption("prefix");
  await expect
    .poll(async () => (await calls(page, "preview_value")).at(-1)?.entity.word_match)
    .toBe("prefix");
  await field(p, "Value type").selectOption("timestamp");
  await field(p, "Repeated hour when clocks change").selectOption("second");
  await button(p, "Check readings").click();
  await button(p, "Create sensor").click();
  expect((await calls(page, "create_source"))[0].entities[0].repeated_hour).toBe("second");
});

test("save a pending selection or discard it explicitly", async ({ page }) => {
  const p = await mount(page, {
    config: {
      source_type: "scrape",
      entities: [{ key: "current", name: "Now", selector: ".now", value_type: "text" }],
    },
  });
  await button(p.locator(".source-card").first(), "Edit").click();
  await button(p, "Look for hidden data").click();
  await expect(button(p, "Save changes")).toBeDisabled();
  await button(p, "Discard selected reading").click();
  await expect(button(p, "Save changes")).toBeEnabled();
  await button(p, "Look for hidden data").click();
  await field(p, "New sensor name").fill("Offer");
  await button(p, "Save changes").click();
  expect((await calls(page, "update_source"))[0].entities.map((e) => e.name)).toEqual(["Now", "Offer"]);
});

test("duplicate pending selections cannot be silently ignored", async ({ page }) => {
  const p = await mount(page, {
    config: {
      source_type: "scrape",
      entities: [
        { key: "current", name: "Now", selector: "script", embedded_path: "/price", value_type: "text" },
      ],
    },
  });
  await button(p.locator(".source-card").first(), "Edit").click();
  await button(p, "Look for hidden data").click();
  await field(p, "New sensor name").fill("Offer");
  await button(p, "Save changes").click();
  await expect(p.locator(".save")).toContainText("already been added");
  expect(await calls(page, "update_source")).toEqual([]);
});

for (const source of ["json", "scrape"]) {
  test("Add reading selects another price without duplicating one in " + source, async ({ page }) => {
    const text = "Was £15.50 now £12.99";
    const website = source === "scrape";
    const location = website ? { selector: sample.selector, index: 0 } : { path: "/offer" };
    const first = { key: "old", name: "Old", value_type: "number", number_index: 0, ...location };
    const root = await mount(page, {
      config: { source_type: source, entities: [first] },
      replies: {
        search_html: { matches: [{ ...sample, text }] },
        preview_json: { values: [{ path: "/offer", preview: text, value_type: "str" }] },
      },
    });
    await button(root.locator(".source-card").first(), "Add reading").click();
    if (website) {
      await field(root, "Value on the page").fill("£12.99");
      await button(root, "Find this value").click();
      await root.locator(".pick").click();
    } else {
      await button(root, "Show readings").click();
      await root.getByRole("checkbox").check();
      await button(root, "Continue").click();
    }
    await options(root);
    await field(root, "Value type").selectOption("number");
    const number = field(root, "Read number from");
    await number.selectOption("0");
    await expect(button(root, "Check readings")).toBeDisabled();
    await expect(root.getByRole("alert")).toContainText("already added");
    await number.selectOption("1");
    await field(root, "Sensor name").fill("New");
    await button(root, "Check readings").click();
    await button(root, "Add to source").click();
    const [msg] = await calls(page, "update_source");
    expect(msg.entities).toMatchObject([first, { ...location, number_index: 1, name: "New" }]);
  });
}

test("two prices in the same page element can be saved separately", async ({ page }) => {
  const p = await mount(page, {
    config: {
      source_type: "scrape",
      entities: [
        {
          key: "old",
          name: "Old",
          selector: ".temp",
          value_type: "number",
          number_index: 0,
        },
      ],
    },
    replies: {
      search_html: { matches: [{ ...sample, text: "Was £15.50 now £12.99" }] },
    },
  });
  await button(p.locator(".source-card").first(), "Edit").click();
  await field(p, "Current text or value").fill("£12.99");
  await button(p, "Find matches").click();
  await field(p, "New sensor name").fill("Now");
  await field(p, "Value type").first().selectOption("number");
  const number = field(p, "Read number from").first();
  await number.selectOption("0");
  await button(p, "Save changes").click();
  await expect(p.locator(".save")).toContainText("already been added");
  await number.selectOption("1");
  await button(p, "Save changes").click();
  expect((await calls(page, "update_source"))[0].entities.map((e) => e.number_index)).toEqual([0, 1]);
});

test("whole numeric readings still reject a second copy of the same selection", async ({ page }) => {
  const p = await mount(page, {
    config: {
      source_type: "scrape",
      entities: [{ key: "price", name: "Price", selector: ".temp", value_type: "number" }],
    },
    replies: { search_html: { matches: [{ ...sample, hidden: true, text: "12.99" }] } },
  });
  await button(p.locator(".source-card").first(), "Edit").click();
  await field(p, "Current text or value").fill("12.99");
  await button(p, "Find matches").click();
  await expect(p.locator(".match").first()).toContainText("Hidden on the page");
  await p.locator(".match").first().click();
  const mode = field(p, "When the list changes").first();
  await mode.selectOption("first");
  await expect(field(p, "Include hidden matches")).toBeChecked();
  await field(p, "Include hidden matches").uncheck();
  await mode.selectOption("last");
  await expect(field(p, "Include hidden matches")).not.toBeChecked();
  await mode.selectOption("flexible");
  await field(p, "New sensor name").fill("Offer");
  await field(p, "Value type").first().selectOption("number");
  await button(p, "Save changes").click();
  await expect(p.locator(".save")).toContainText("already been added");
  expect(await calls(page, "update_source")).toEqual([]);
});

test("counting price elements clears extraction and conversion settings", async ({ page }) => {
  const p = await mount(page, {
    config: {
      source_type: "scrape",
      entities: [
        {
          key: "cost",
          name: "Offers",
          selector: ".offer",
          value_type: "number",
          number_index: 1,
          unit: "GBP",
          pence: true,
          decimals: 2,
          number_format: "decimal_dot",
        },
      ],
    },
  });
  await button(p.locator(".source-card").first(), "Edit").click();
  await field(p, "When the list changes").selectOption("count");
  await field(p, "Include hidden matches").check();
  await expect(field(p, "Read number from")).toHaveCount(0);
  await expect(field(p, "Convert pence to pounds")).toHaveCount(0);
  await button(p, "Save changes").click();
  expect((await calls(page, "update_source"))[0].entities).toEqual([
    {
      key: "cost",
      name: "Offers",
      selector: ".offer",
      index: 0,
      value_type: "number",
      operation: "count",
      include_hidden: true,
    },
  ]);
});

test("show the next retry after rate limiting", async ({ page }) => {
  const p = await mount(page);
  await p.evaluate((el) => {
    el.items[0].retry_at = new Date(Date.now() + 300000).toISOString();
    el.requestUpdate();
  });
  const card = p.locator(".source-card").first();
  await expect(card).toContainText("Rate limited");
  await expect(button(card, "Try again now")).toBeEnabled();
});

test("guide labels hidden results before selection", async ({page}) => {
  const panel = await setup(page, { search_html: { matches: [{ ...sample, hidden:true }] } });
  await connect(panel);
  await expect(panel.locator(".pick").first()).toContainText("Hidden on the page");
});
