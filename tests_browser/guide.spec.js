const { test, expect } = require("./fixtures");
const { setup, begin, connect, button, field, calls, reply, sample, weather } = require("./guided");

async function simple(root) {
  const text = await root.evaluate((panel) => panel.shadowRoot.querySelector("main").innerText);
  expect(text).not.toMatch(
    /cURL|JSON|CSS|request method|match index|selectors?|headers|attributes|255 characters|entity key|device class/i,
  );
  expect(await root.evaluate((p) => p.scrollWidth <= p.clientWidth)).toBe(true);
}

for (const width of [390, 1280]) {
  test("first website sensor without technical steps at " + width + "px", async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    const root = await setup(page);
    await simple(root);
    await button(root, "Add a web sensor").click();
    await expect(root.getByRole("heading", { level: 2 })).toBeFocused();
    await simple(root);
    await page.keyboard.press("Tab");
    await expect(root.getByRole("button", { name: /On a website/ })).toBeFocused();
    await page.keyboard.press("Enter");
    await simple(root);
    await expect(root.getByRole("textbox")).toHaveCount(2);
    const url = field(root, "Website address");
    await url.pressSequentially("https://weather.test/hidden?key=private");
    await expect(url).toBeFocused();
    await expect(root.getByRole("link")).toHaveAttribute("rel", "noopener noreferrer");
    const target = field(root, "Value on the page");
    await target.pressSequentially("14.6 °C");
    await expect(target).toBeFocused();
    await expect(button(root, "Find this value")).toBeInViewport();
    await button(root, "Find this value").click();
    await expect(root.locator(".pick")).toContainText(sample.context);
    await expect(root.getByRole("progressbar")).toHaveAttribute("value", "2");
    await simple(root);
    await root.locator(".pick").press("Enter");
    await expect(field(root, "Sensor name")).toHaveValue("Temperature");
    await expect(field(root, "Unit (optional)")).toHaveValue("°C");
    await simple(root);
    await field(root, "Sensor name").fill("Garden");
    await button(root, "Back").click();
    await root.locator(".pick").click();
    await expect(field(root, "Sensor name")).toHaveValue("Garden");
    await button(root, "Check readings").click();
    await expect(root.locator(".result")).toContainText("14.6 °C");
    await simple(root);
    await expect(root.locator(".guide")).not.toContainText("private");
    await expect(button(root, "Create sensor")).toBeInViewport();
    await button(root, "Create sensor").click();
    await expect(root.locator(".completion")).toBeVisible();
    await expect(root.getByRole("heading", { name: "Setup complete" })).toBeFocused();
    expect(await calls(page, "search_html")).toHaveLength(1);
    expect(await calls(page, "test_source")).toHaveLength(1);
    const [created] = await calls(page, "create_source");
    expect(created).toMatchObject({
      source_type: "scrape",
      source_name: "weather.test",
      url: "https://weather.test/hidden?key=private",
      entities: [
        {
          key: "temperature",
          name: "Garden",
          selector: ".temp",
          expected_match_count: 1,
          index: 0,
          value_type: "number",
          unit: "°C",
          state_class: "measurement",
          device_class: "temperature",
        },
      ],
    });
    await expect(root.locator(".source-card")).not.toContainText("hidden");
    await expect(root.locator(".source-card")).toContainText("Just now");
    await expect(root.locator(".source-card")).toContainText("Next check in about 5 min");
    await button(root, "View sensor · Garden").click();
    expect(await page.evaluate(() => window.opened)).toBe("sensor.temperature");
    await button(root, "Done").click();
    await expect(root.locator(".completion")).toHaveCount(0);
  });
}

test("a data link creates separate sensors, with names and units preserved when going back", async ({
  page,
}) => {
  const root = await setup(page);
  await connect(root, false);
  await simple(root);
  await expect(button(root, "Continue")).toBeDisabled();
  await root.getByRole("checkbox", { name: /Temperature/ }).check();
  await root.getByRole("checkbox", { name: /Humidity/ }).check();
  await button(root, "Continue").click();
  await expect(root.getByText("Name your sensors")).toBeFocused();
  await field(root, "Sensor name").first().fill("Bedroom");
  await field(root, "Unit (optional)").last().fill("%");
  for (let i = 0; i < 3; i++) await button(root, "Back").click();
  await root.getByRole("button", { name: /In a data link/ }).click();
  await expect(field(root, "Data link")).toHaveValue(/private/);
  await button(root, "Show readings").click();
  await root.getByRole("checkbox", { name: /Temperature/ }).uncheck();
  await root.getByRole("checkbox", { name: /Temperature/ }).check();
  await button(root, "Continue").click();
  await expect(field(root, "Sensor name").last()).toHaveValue("Bedroom");
  await expect(field(root, "Unit (optional)").first()).toHaveValue("%");
  await button(root, "Check readings").click();
  await root.getByText("Change update settings").click();
  await field(root, "Update interval (minutes)").fill("0");
  await expect(button(root, "Create sensors")).toBeDisabled();
  await field(root, "Update interval (minutes)").fill("10");
  await field(root, "If the source cannot be reached").selectOption("keep_last");
  await expect(root.locator(".guide")).toContainText("Keep the last reading while offline");
  await field(root, "Maximum age of retained value (minutes)").fill("90");
  await expect(root.locator(".guide")).toContainText("90 min");
  const title = field(root, "Website or service name");
  await title.fill("");
  await expect(button(root, "Create sensors")).toBeDisabled();
  await title.fill("Weather");
  await button(root, "Create sensors").click();
  await expect(root.locator(".reading")).toHaveCount(2);
  expect(await calls(page, "preview_json")).toHaveLength(1);
  const [message] = await calls(page, "create_source");
  expect(message).toMatchObject({
    source_name: "Weather",
    source_type: "json",
    scan_interval: 10,
    max_stale_minutes: 90,
    entities: [
      { path: "/current/humidity", device_class: "humidity", unit: "%" },
      { name: "Bedroom", path: "/current/temperature", unit: "°C" },
    ],
  });
});

test("adding another reading keeps the first sensor on the original connection", async ({ page }) => {
  const root = await setup(page);
  await connect(root, false);
  await root.getByRole("checkbox", { name: /Temperature/ }).check();
  await button(root, "Continue").click();
  await button(root, "Check readings").click();
  await button(root, "Create sensor").click();
  await button(root, "Add another reading").click();
  await expect(field(root, "Data link")).toHaveCount(0);
  await reply(page, "preview_json", { failure: "HTTP 401" });
  await button(root, "Show readings").click();
  await expect(root.getByRole("alert")).toContainText("cancel and choose Edit");
  await expect(button(root, "Check connection settings")).toHaveCount(0);
  await reply(page, "preview_json", weather);
  await button(root, "Try again").click();
  await expect(root.getByRole("checkbox", { name: /Already added/ })).toBeDisabled();
  await root.getByRole("checkbox", { name: /Open/ }).check();
  await button(root, "Continue").click();
  await root.getByText("Reading options").click();
  await expect(field(root, "Value type")).toHaveValue("binary");
  await button(root, "Check readings").click();
  await button(root, "Add to source").click();
  await expect(root.locator(".reading")).toHaveCount(2);
  const [original] = await calls(page, "create_source");
  const [added] = await calls(page, "update_source");
  expect(added.entry_id).toBe("abc");
  expect(added.entities[0]).toEqual(original.entities[0]);
  expect(added.entities[1]).toMatchObject({ value_type: "binary", path: "/open" });
  expect(added.url).toBe(original.url);
  await button(root, "Add another reading").click();
  await button(root, "Cancel").click();
  await expect(root.locator(".source-card")).toHaveCount(1);
});

for (const title of [
  "Outdoor temperature",
  "Product price",
  "Opening status",
  "Weather readings",
  "Electricity price",
]) {
  test("offline example never calls Home Assistant or the network · " + title, async ({ page }) => {
    const traffic = [];
    page.on("request", (r) => traffic.push(r.url()));
    const root = await setup(page);
    const count = await page.evaluate(() => messages.length);
    await button(root, "Try an example").click();
    await root.getByRole("button", { name: new RegExp(title) }).click();
    await expect(root.getByText(/Practice only/)).toBeVisible();
    await expect(root.locator("input").first()).not.toBeEditable();
    const web = await button(root, "Find this value").isVisible();
    if (web) {
      await button(root, "Find this value").click();
      await expect(root.locator(".pick")).toContainText(title);
      await root.locator(".pick").click();
    } else {
      await button(root, "Show readings").click();
      await expect(root.getByRole("checkbox")).toHaveCount(title === "Weather readings" ? 3 : 2);
      await root.getByRole("checkbox").first().check();
      await button(root, "Continue").click();
    }
    await field(root, "Sensor name").fill("Practice");
    await button(root, "Review").click();
    await expect(root.locator(".result")).toContainText("Practice");
    await button(root, "Finish example").click();
    await expect(root.getByText("Example complete")).toBeVisible();
    await button(root, "Try another example").click();
    await root.getByRole("button", { name: /Opening status/ }).click();
    await button(root, "Back").click();
    await button(root, "Back").click();
    expect(await page.evaluate(() => messages.length)).toBe(count);
    expect(traffic).toEqual([]);
  });
}

test("short screens keep actions visible, warn before abandoning real changes and preserve focus", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 480 });
  const root = await setup(page);
  await begin(root);
  const url = field(root, "Website address");
  await url.fill("https://example.test");
  await root.getByText("Connection options", { exact: true }).click();
  await root.getByText("Access keys and request settings").click();
  await expect(button(root, "Find this value")).toBeInViewport({ ratio: 1 });
  expect(await root.evaluate((p) => p.scrollWidth <= p.clientWidth)).toBe(true);
  expect(
    await page.evaluate(() => !window.dispatchEvent(new Event("beforeunload", { cancelable: true }))),
  ).toBe(true);
  page.once("dialog", (dialog) => dialog.dismiss());
  await button(root, "← Sources").click();
  await expect(url).toHaveValue("https://example.test");
  page.once("dialog", (dialog) => dialog.accept());
  await button(root, "← Sources").click();
  await expect(root.locator(".empty")).toBeVisible();
  expect(
    await page.evaluate(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true }))),
  ).toBe(true);
});
