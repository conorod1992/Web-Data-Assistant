const { test, expect } = require("./fixtures");
const { setup, begin, connect, button, field, calls, sample } = require("./guided");
const { mount } = require("./dashboard");

test("group selected values with the first reading as the state and optional details", async ({
  page,
}) => {
  const root = await setup(page);
  await connect(root, false);
  await root.getByRole("checkbox", { name: /Temperature/ }).check();
  await root.getByRole("checkbox", { name: /Humidity/ }).check();
  await root.getByText("More ways to set up").click();
  await button(root, "Group selected readings on one sensor").click();
  await expect(root.locator(".json-state").first()).toBeChecked();
  await expect(field(root, "Attribute name")).toHaveValue("humidity");
  await button(root, "Create in Home Assistant").click();
  await expect(root.locator(".source-card")).toHaveCount(1);
  const [msg] = await calls(page, "create_source");
  expect(msg.entities).toHaveLength(1);
  expect(msg.entities[0]).toMatchObject({
    path: "/current/temperature",
    unit: "°C",
    attributes: { humidity: "/current/humidity" },
    optional_attributes: ["humidity"],
  });
});

test("a raw attribute needs no number format until promoted to the sensor state", async ({ page }) => {
  const root = await setup(page, {
    preview_json: {
      values: [
        { path: "/city", preview: "Dublin", value_type: "str" },
        { path: "/price", preview: "€999", value_type: "str" },
      ],
    },
  });
  await connect(root, false);
  await root.getByRole("checkbox", { name: /City/ }).check();
  await root.getByRole("checkbox", { name: /Price/ }).check();
  await root.getByText("More ways to set up").click();
  await button(root, "Group selected readings on one sensor").click();
  const save = button(root, "Create in Home Assistant");
  await expect(save).toBeEnabled();
  await root.locator(".json-state").last().check();
  await expect(save).toBeDisabled();
  await expect(field(root, "How does the website display larger numbers?")).toBeVisible();
  await root.locator(".json-state").first().check();
  await save.click();
  const [msg] = await calls(page, "create_source");
  expect(msg.entities[0]).toMatchObject({ path: "/city", attributes: { price: "/price" } });
});

test("hand off to a calculation with list names and prior selections intact", async ({ page }) => {
  const root = await setup(page, {
    preview_json: {
      arrays: [{ path: "/values", length: 2 }],
      values: [{ path: "/price", preview: "34", value_type: "int" }],
    },
  });
  await connect(root, false);
  await root.getByRole("checkbox").check();
  await root.getByText("More ways to set up").click();
  await button(root, "Calculate a total, average or other result").click();
  await expect(root.locator(".list-tools summary")).toBeFocused();
  await root.getByRole("button", { name: /Use \/values/ }).click();
  await field(root, "List operation").selectOption("average");
  await button(root, "Create in Home Assistant").click();
  await expect(root.locator(".source-card")).toHaveCount(1);
  const [msg] = await calls(page, "create_source");
  expect(msg.entities).toMatchObject([
    { path: "/price", value_type: "number" },
    { path: "/values", operation: "average", value_type: "number" },
  ]);
});

test("switching before a search keeps the link and prepares a private source name", async ({ page }) => {
  const root = await setup(page);
  await begin(root);
  await field(root, "Website address").fill("https://www.example.org/key-secret?zone=west");
  await root.getByText("More ways to set up").click();
  await button(root, "Open full editor").click();
  await expect(field(root, "Source name")).toHaveValue("example.org");
  await expect(field(root, "Website address")).toHaveValue(/key-secret/);
  expect(await calls(page, "search_html")).toHaveLength(0);
});

test("removing a saved reading warns on Cancel even without typing, leaving an untouched source is immediate", async ({
  page,
}) => {
  const root = await mount(page);
  const first = root.locator(".source-card").first();
  await button(first, "Edit").click();
  await button(root, "Cancel edit").click();
  await button(first, "Edit").click();
  await root.locator(".sensor-review-row button").first().click();
  await expect(root.locator(".sensor-review-row")).toHaveCount(0);
  page.once("dialog", async (d) => {
    expect(d.message()).toMatch(/unsaved changes/);
    await d.dismiss();
  });
  await button(root, "Cancel edit").click();
  await expect(button(root, "Save changes")).toBeDisabled();
  page.once("dialog", (d) => d.accept());
  await button(root, "Cancel edit").click();
  await expect(first).toBeVisible();
  expect(await calls(page, "update_source")).toHaveLength(0);
});

test("plain text keeps options out of the way, numbers allow opting out of statistics", async ({
  page,
}) => {
  const root = await setup(page, { search_html: { matches: [{ ...sample, text: "Light rain" }] } });
  await connect(root);
  await root.locator(".pick").click();
  await expect(field(root, "Unit (optional)")).toHaveCount(0);
  await root.getByText("Reading options").click();
  await field(root, "Value type").selectOption("number");
  await field(root, "Unit (optional)").fill("°C");
  await field(root, "History and statistics").selectOption("none");
  await expect(root.locator(".tag")).toHaveText("Temperature");
  await field(root, "Value type").selectOption("text");
  await expect(root.locator(".tag")).toHaveCount(0);
  await expect(field(root, "Long text handling")).toBeVisible();
});

test("a data key named constructor is a reading and never confused with an error", async ({ page }) => {
  const root = await setup(page, {
    preview_json: { values: [{ path: "/constructor", preview: "Dublin", value_type: "str" }] },
  });
  await connect(root, false);
  await root.getByRole("checkbox").check();
  await button(root, "Continue").click();
  await button(root, "Check readings").click();
  await expect(button(root, "Create sensor")).toBeEnabled();
  await button(root, "Create sensor").click();
  await expect(root.locator(".completion")).toBeVisible();
  expect((await calls(page, "create_source"))[0].entities[0]).toMatchObject({
    key: "constructor",
    path: "/constructor",
  });
});

test("sidebar navigation protects the draft and allows modified clicks and non-navigation controls", async ({
  page,
}) => {
  const root = await setup(page);
  await page.evaluate(() => {
    const bar = document.createElement("ha-sidebar");
    const shadow = bar.attachShadow({ mode: "open" });
    shadow.innerHTML =
      '<a href="#overview"><span>Overview</span></a><button>Expand</button><a href="#elsewhere" target="_blank">External</a>';
    document.body.prepend(bar);
    window.actions = [];
    shadow.addEventListener("click", (event) => {
      window.actions.push(event.target.textContent);
      event.preventDefault();
    });
  });
  const bar = page.locator("ha-sidebar");
  const link = bar.getByText("Overview");
  await link.click();
  await begin(root, false);
  await field(root, "Data link").fill("https://example.test");
  await bar.getByRole("button").click();
  await bar.getByText("External").click();
  for (const modifier of ["Control", "Meta", "Shift", "Alt"])
    await link.click({ modifiers: [modifier] });
  await link.evaluate((a) =>
    a.dispatchEvent(new MouseEvent("click", { button: 1, bubbles: true, composed: true })),
  );
  const before = await page.evaluate(() => actions.length);
  expect(before).toBe(8);
  page.once("dialog", (d) => d.dismiss());
  await link.click();
  expect(await page.evaluate(() => actions.length)).toBe(before);
  await expect(field(root, "Data link")).toHaveValue("https://example.test");
  page.once("dialog", (d) => d.accept());
  await link.click();
  expect(await page.evaluate(() => actions.length)).toBe(before + 1);
  await root.evaluate((el) => el.remove());
  await link.click();
  expect(await page.evaluate(() => actions.length)).toBe(before + 2);
});

test("phone search in a large response preserves focus, selection and the primary action", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 520 });
  const values = Array.from({ length: 250 }, (_, i) => ({
    path: "/sensor_" + i,
    preview: i === 249 ? "X".repeat(180) : String(i),
    value_type: "str",
  }));
  const root = await setup(page, { preview_json: { values } });
  await connect(root, false);
  const last = root.locator(".choices input").last();
  await last.check();
  await expect(button(root, "Continue")).toBeInViewport({ ratio: 1 });
  const query = field(root, "Search readings");
  await query.pressSequentially("sensor 186");
  await expect(query).toBeFocused();
  await expect(root.locator(".choices input")).toHaveCount(1);
  await query.press("Tab");
  await page.keyboard.press("Space");
  await expect(root.getByRole("status")).toContainText("2 selected");
  await query.clear();
  await expect(last).toBeChecked();
  await button(root, "Continue").click();
  await expect(field(root, "Sensor name")).toHaveCount(2);
  expect(await root.evaluate((p) => p.scrollWidth <= p.clientWidth)).toBe(true);
  await button(root, "Back").click();
  await expect(last).toBeChecked();
});
