const { test, expect } = require("./fixtures");
const { button, calls, field, mount, start } = require("./dashboard");

async function edit(panel) {
  await button(panel.locator(".source-card").first(), "Edit").click();
  await expect(button(panel, "Save changes")).toBeVisible();
}

test("edit manual JSON paths, whole-list operations and stored text policy without fetching", async ({
  page,
}) => {
  const panel = await mount(page);
  await edit(panel);
  await button(panel, "Create a sensor for each value").click();
  await field(panel, "JSON path").fill("/corrected");
  await button(panel, "Add JSON path").click();
  await field(panel, "JSON path").last().fill("/news/body");
  await field(panel, "Long text handling").last().selectOption("attribute_only");
  await panel.getByText("Pick list items by content or calculate a result").click();
  await button(panel, "Add list sensor").click();
  await field(panel, "Array path").fill("/rows");
  await field(panel, "Filter by content").check();
  await field(panel, "Where field").fill("/town");
  await field(panel, "Equals").fill("Dublin");
  await field(panel, "Return field").fill("/temp");
  await button(panel, "Save changes").click();
  const [change] = await calls(page, "update_source");
  expect(change.entities).toMatchObject([
    { path: "/corrected", key: "temp" },
    { path: "/news/body", long_text_policy: "attribute_only" },
    {
      path: "/rows",
      operation: "first",
      filter_path: "/town",
      filter_value: "Dublin",
      item_path: "/temp",
    },
  ]);
  expect(await calls(page, "preview_json")).toHaveLength(0);
});

test("stored compound sensor supports editing, requiring and removing attributes", async ({ page }) => {
  const panel = await mount(page, {
    config: {
      entities: [
        {
          key: "weather",
          name: "Weather",
          path: "/sky",
          value_type: "text",
          attributes: { rain: "/rain", snow: "/snow", fog: "/fog" },
          optional_attributes: ["snow", "fog"],
        },
        { key: "other", name: "Other", path: "/other", value_type: "text" },
      ],
    },
  });
  await edit(panel);
  await field(panel, "Attribute path · rain").fill("/new/rain");
  const toggles = field(panel, "Optional if missing");
  await toggles.nth(0).check();
  await toggles.nth(1).uncheck();
  await button(panel, "Remove attribute").last().click();
  await button(panel, "Save changes").click();
  const [change] = await calls(page, "update_source");
  expect(change.entities[1].attributes).toEqual({ rain: "/new/rain", snow: "/snow" });
  expect(change.entities[1].optional_attributes).toEqual(["rain"]);
});

test("switch an aggregate to a fixed state and add a required manual attribute", async ({ page }) => {
  const panel = await mount(page, {
    config: {
      entities: [
        {
          key: "weather",
          name: "Weather",
          path: "/current",
          value_type: "text",
          attributes: { rain: "/rain" },
        },
      ],
    },
  });
  await edit(panel);
  await field(panel, "Aggregate sensor name").fill("Conditions");
  await panel.getByRole("radio", { name: /Loaded/ }).check();
  await button(panel, "Add attribute path").click();
  await field(panel, "Attribute name").last().fill("storm");
  await field(panel, "JSON path").last().fill("/unknown");
  await field(panel, "Optional if missing").last().uncheck();
  await button(panel, "Save changes").click();
  const [change] = await calls(page, "update_source");
  expect(change.entities).toEqual([
    {
      name: "Conditions",
      key: "weather",
      value_type: "text",
      attributes: { current: "/current", rain: "/rain", storm: "/unknown" },
    },
  ]);
});

test("switch nested objects and split structured fields without stringifying them", async ({ page }) => {
  const row = { path: "/group/items", name: "items", preview: "[1]", value_type: "list" };
  const panel = await mount(page, {
    replies: {
      preview_json: {
        values: [{ path: "/group/items/0", preview: "1", value_type: "int" }],
        object_nodes: [
          { path: "", fields: [{ path: "/group", name: "group", value_type: "dict" }] },
          { path: "/group", fields: [row], truncated: true },
        ],
        arrays: [{ path: "", length: 1 }],
      },
    },
  });
  await start(panel);
  await button(panel, "Show readings").click();
  await panel.locator("#json-filter").fill("nothing matches me");
  await expect(panel.getByText("No matching values.")).toBeVisible();
  await button(panel, "Keep a complete group of data").click();
  await field(panel, "Object to import").selectOption("/group");
  await expect(panel.getByText(/This object is too large/)).toBeVisible();
  await button(panel, "Create a sensor for each value").click();
  await button(panel, "Create in Home Assistant").click();
  const [saved] = await calls(page, "create_source");
  expect(saved.entities).toMatchObject([{ path: "/group/items", value_type: "json" }]);
});

test("fix a stored selector, attribute and index, then report a partial test failure", async ({
  page,
}) => {
  const panel = await mount(page, {
    config: {
      source_type: "scrape",
      entities: [{ key: "price", name: "Cost", selector: "div", index: 0, value_type: "text" }],
    },
    replies: { test_source: { values: {}, errors: { price: "Price is missing" } } },
  });
  await edit(panel);
  await panel.getByText("Edit extraction").click();
  await field(panel, "Stored selector").fill(".cost");
  await field(panel, "Attribute to read").fill("data-price");
  await field(panel, "Stored match index").fill("2");
  await button(panel, "Test readings").click();
  await expect(panel.getByText("Price is missing")).toBeVisible();
  await expect(panel.getByText(/Check the highlighted/)).toBeVisible();
  const [sample] = await calls(page, "test_source");
  expect(sample.entities[0]).toMatchObject({ selector: ".cost", index: 2, attribute: "data-price" });
  expect(await calls(page, "update_source")).toEqual([]);
});

test("change POST settings then filter embedded data and switch back to a scalar", async ({ page }) => {
  const panel = await mount(page, {
    config: { source_type: "scrape", entities: [] },
    replies: {
      discover_page_data: {
        matches: ["Cork", "Dublin"].map((text, index) => ({
          text,
          index,
          selector: "script",
          match_count: 2,
          context: "Weather",
          embedded_path: "/city",
        })),
      },
    },
  });
  await edit(panel);
  await panel.getByText("Advanced request settings").click();
  await field(panel, "Request method").selectOption("POST");
  await field(panel, "Body format").selectOption("json");
  await field(panel, "Request body").fill('{"query":1}');
  await button(panel, "Look for hidden data").click();
  await field(panel, "Filter embedded data").pressSequentially("Dub");
  await expect(panel.locator(".match")).toHaveCount(1);
  await panel.locator(".match").click();
  await field(panel, "Use an embedded list").check();
  await field(panel, "Array path").fill("/towns");
  await field(panel, "Filter by content").check();
  await field(panel, "Filter by content").uncheck();
  await field(panel, "Use an embedded list").uncheck();
  await field(panel, "New sensor name").fill("City");
  await button(panel, "Add sensor").click();
  await field(panel, "Website address").fill("https://example.test/changed");
  await expect(panel.getByText(/Search again to refresh/)).toBeVisible();
  await button(panel, "Save changes").click();
  const [change] = await calls(page, "update_source");
  expect(change.entities[0]).toMatchObject({ index: 1, embedded_path: "/city" });
  expect(change.entities[0].operation).toBeUndefined();
  expect(change.body_format).toBe("json");
  expect(change.payload).toBe('{"query":1}');
});

test("a blank cURL import, a closed header editor and a repeated source tab preserve the draft", async ({
  page,
}) => {
  const panel = await mount(page);
  await start(panel);
  await button(panel, "Data link (JSON / API)").click();
  await panel.getByText("Paste cURL or use today’s date").click();
  await button(panel, "Fill from cURL").click();
  await expect(panel.getByRole("alert")).toContainText("Start with curl");
  await panel.getByText("Advanced request settings").click();
  const raw = panel.locator("summary").filter({ hasText: "Raw headers JSON" });
  await raw.click();
  await raw.click();
  await expect(field(panel, "Website address")).toHaveValue("https://example.test/ok");
  expect(await calls(page, "preview_json")).toEqual([]);
});

test("a missing embedded document is distinct from a network failure and duplicate searches", async ({
  page,
}) => {
  const panel = await mount(page, {
    replies: { discover_page_data: { matches: [] }, search_html: { fail: true } },
  });
  await start(panel);
  await button(panel, "Web page").click();
  await button(panel, "Look for hidden data").click();
  await expect(panel.getByText(/No JSON blocks/)).toBeVisible();
  await field(panel, "Current text or value").fill("price");
  await button(panel, "Find matches").evaluate((b) => {
    b.click();
    b.click();
  });
  await expect(panel.getByRole("alert")).toContainText("Unable to search the page");
  expect(await calls(page, "search_html")).toHaveLength(1);
});

test("a saved embedded list can return to a scalar without unused filter paths", async ({ page }) => {
  const panel = await mount(page, {
    config: {
      source_type: "scrape",
      entities: [
        {
          key: "price",
          name: "Cost",
          selector: "script",
          index: 0,
          embedded_path: "",
          value_type: "number",
          operation: "min",
          item_path: "/cost",
        },
      ],
    },
  });
  await edit(panel);
  await field(panel, "Use an embedded list").uncheck();
  await button(panel, "Save changes").click();
  const [change] = await calls(page, "update_source");
  expect(change.entities[0].embedded_path).toBe("");
  expect(change.entities[0].operation).toBeUndefined();
  expect(change.entities[0].item_path).toBeUndefined();
});

test("stored embedded paths can be edited directly and a count suppresses the return field", async ({
  page,
}) => {
  const panel = await mount(page, {
    config: {
      source_type: "scrape",
      entities: [
        {
          key: "price",
          name: "Cost",
          selector: "script",
          index: 0,
          embedded_path: "/old",
          value_type: "text",
        },
      ],
    },
  });
  await edit(panel);
  await panel.getByText("Edit extraction").click();
  await field(panel, "Embedded JSON path").fill("/offers");
  await field(panel, "Use an embedded list").check();
  await field(panel, "List operation").selectOption("count");
  await expect(field(panel, "Return field")).toHaveCount(0);
  await button(panel, "Save changes").click();
  const [change] = await calls(page, "update_source");
  expect(change.entities).toMatchObject([
    { embedded_path: "/offers", operation: "count", value_type: "number" },
  ]);
});

test("choosing another suggested selector preserves dynamic selection and an unqualified value", async ({
  page,
}) => {
  const candidates = [
    { selector: ".old", index: 0, match_count: 2 },
    { selector: ".new", index: 0, match_count: 2 },
  ];
  const panel = await mount(page, {
    replies: {
      search_html: { matches: [{ ...candidates[0], text: "", candidates }] },
      preview_value: { preview: "1" },
    },
  });
  await start(panel);
  await button(panel, "Web page").click();
  await field(panel, "Current text or value").fill("item");
  await button(panel, "Find matches").click();
  await field(panel, "Value type").selectOption("number");
  await expect(panel.locator(".value-preview")).toHaveText("Converted value: 1");
  await field(panel, "New sensor name").fill("Total");
  await field(panel, "When the list changes").selectOption("sum");
  await panel.getByText("Change how this value is found").click();
  await expect(panel.getByText("Selected sample: (Empty text)")).toBeVisible();
  const radios = panel.locator("input[name=candidate]");
  await radios.last().check();
  await button(panel, "Add sensor").click();
  await button(panel, "Create in Home Assistant").click();
  const [saved] = await calls(page, "create_source");
  expect(saved.entities[0]).toMatchObject({ name: "Total", operation: "sum", selector: ".new" });
  expect(saved.entities[0].expected_match_count).toBeUndefined();
});

test("refreshing and repairing a root path do not overwrite other cards", async ({ page }) => {
  const refreshed = {
    entry_id: "s0",
    title: "Refreshed",
    source_type: "json",
    state: "loaded",
    source_available: false,
    failure_mode: "keep_last",
    scan_interval: 5,
    sensors: [{ entity_id: "sensor.temperature_0", name: "Temp" }],
    entity_count: 1,
  };
  const panel = await mount(page, {
    config: { entities: [{ key: "temp", name: "Root", path: "", value_type: "text" }] },
    replies: {
      refresh_source: refreshed,
      repair_entity: { source: { ...refreshed, entry_id: "s1", title: "Repaired source" } },
    },
  });
  const cards = panel.locator(".source-card");
  await button(cards.first(), "Refresh now").click();
  await expect(cards.first()).toContainText("retained");
  await button(panel, "Fix reading").click();
  await expect(panel.getByText(/Current stored path/)).toContainText("(root)");
  await panel.locator(".repair-option input").first().check();
  await page.evaluate(() => (window.replies.list_sources = { delay: true }));
  await button(panel, "Apply repair").click();
  await expect(cards.first()).toContainText("Refreshed");
  await expect(cards.nth(1)).toContainText("Repaired source");
  await expect(cards.last()).toContainText("Station 5");
  await page.evaluate(() => window.pending.list_sources.resolve({ sources: [] }));
  await expect(cards).toHaveCount(0);
});
