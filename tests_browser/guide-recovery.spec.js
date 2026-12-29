const { test, expect } = require("./fixtures");
const { setup, begin, connect, button, field, calls, reply, sample, weather } = require("./guided");

test("which option to use, example exit and import have separate drafts", async ({ page }) => {
  const root = await setup(page);
  await button(root, "Add a web sensor").click();
  await root.getByText("Which one should I choose?").click();
  await expect(root.getByText(/normally visit/)).toBeVisible();
  await button(root, "Try an example").click();
  await root.getByRole("button", { name: /Product price/ }).click();
  await button(root, "Find this value").click();
  await root.locator(".pick").click();
  await button(root, "Review").click();
  await expect(root.locator(".result")).toContainText("£12.99");
  await button(root, "Finish example").click();
  await button(root, "Use my own link").click();
  await root.getByRole("button", { name: /On a website/ }).click();
  await expect(field(root, "Website address")).toHaveValue("");
  await field(root, "Website address").fill("https://private.test");
  await button(root, "Back").click();
  page.once("dialog", (dialog) => dialog.dismiss());
  await root.getByRole("button", { name: /Import a setup/ }).click();
  await expect(button(root, "Full editor")).toBeVisible();
  page.once("dialog", (dialog) => dialog.dismiss());
  await button(root, "Try an example").click();
  await expect(button(root, "Full editor")).toBeVisible();
  page.once("dialog", (dialog) => dialog.accept());
  await root.getByRole("button", { name: /Import a setup/ }).click();
  await expect(field(root, "Source recipe")).toHaveValue("");
  await expect(field(root, "Source recipe")).not.toBeVisible();
  await expect(field(root, "Recipe file")).toBeVisible();
  expect(await calls(page, "search_html")).toHaveLength(0);
});

test("incomplete inputs explain what is missing without a request", async ({ page }) => {
  const root = await setup(page);
  await begin(root);
  await button(root, "Find this value").click();
  await expect(root.getByRole("alert")).toBeFocused();
  await expect(root.getByRole("alert")).toContainText("full address");
  await field(root, "Website address").fill("https://example.test");
  await button(root, "Find this value").click();
  await expect(root.getByRole("alert")).toContainText("Enter a value");
  expect(await calls(page, "search_html")).toHaveLength(0);
});

test("missing text offers hidden readings, recovery, filtering and safe preview", async ({ page }) => {
  const root = await setup(page, { search_html: { matches: [] }, discover_page_data: { matches: [] } });
  await connect(root);
  await expect(root.getByRole("alert")).toContainText("Copy it again");
  await button(root, "Look for hidden data").click();
  await expect(root.getByRole("alert")).toContainText("hidden readings");
  const town = {
    text: "Dublin",
    context: "Town",
    selector: "script",
    index: 0,
    embedded_path: "/town",
    value_type: "str",
  };
  await reply(page, "discover_page_data", {
    matches: [
      town,
      ...Array.from({ length: 5 }, (_, i) => ({ ...town, text: "Value " + i, context: "Other" })),
    ],
  });
  await expect(button(root, "Look for hidden data")).toBeVisible();
  await button(root, "Look for hidden data").click();
  const find = field(root, "Search readings");
  await find.pressSequentially("nowhere");
  await expect(find).toBeFocused();
  await expect(root.getByRole("status")).toContainText("No readings");
  await find.fill("Dublin");
  await expect(root.locator(".pick")).toHaveCount(1);
  await root.getByText("How was this found?").click();
  await expect(root.locator("code").last()).toContainText("script");
  await root.locator(".pick").click();
  await field(root, "Sensor name").fill("Town");
  await button(root, "Check readings").click();
  await button(root, "Create sensor").click();
  await expect(root.locator(".completion")).toBeVisible();
  const [msg] = await calls(page, "create_source");
  expect(msg.entities[0]).toMatchObject({
    name: "Town",
    selector: "script",
    embedded_path: "/town",
    value_type: "text",
  });
});

test("finding a different page value asks before clearing the first reading", async ({ page }) => {
  const root = await setup(page, {
    search_html: {
      matches: [
        { ...sample, candidates: [{ stability: "moderate" }] },
        { ...sample, context: "Second", index: 1, candidates: [{ stability: "fragile" }] },
      ],
    },
  });
  await connect(root);
  await expect(root.getByText("Check that the surrounding text looks right.")).toBeVisible();
  await expect(root.getByText(/depends on its position/)).toBeVisible();
  await root.locator(".pick").last().click();
  await field(root, "Sensor name").fill("My temperature");
  await button(root, "Back").click();
  await button(root, "Back").click();
  await field(root, "Value on the page").fill("15 °C");
  page.once("dialog", (d) => d.dismiss());
  await button(root, "Find this value").click();
  expect(await calls(page, "search_html")).toHaveLength(1);
  page.once("dialog", (d) => d.accept());
  await button(root, "Find this value").click();
  await root.locator(".pick").first().click();
  await expect(field(root, "Sensor name")).toHaveValue("Temperature");
  expect(await calls(page, "search_html")).toHaveLength(2);
  await button(root, "Back").click();
  await root.getByText("More ways to set up").click();
  await button(root, "Open full editor").click();
  await expect(field(root, "Sensor name")).toHaveCount(1);
  await expect(button(root, "Add sensor")).toHaveCount(0);
  await button(root, "Create in Home Assistant").click();
  await expect(root.locator(".source-card")).toHaveCount(1);
  const [message] = await calls(page, "create_source");
  expect(message.entities).toHaveLength(1);
});

test("switching input types confirms selection loss and retains connection details", async ({
  page,
}) => {
  const root = await setup(page);
  await connect(root, false);
  await root.getByRole("checkbox").first().check();
  await button(root, "Back").click();
  await button(root, "Back").click();
  page.once("dialog", (d) => d.dismiss());
  await root.getByRole("button", { name: /On a website/ }).click();
  await expect(button(root, "Full editor")).toBeVisible();
  page.once("dialog", (d) => d.accept());
  await root.getByRole("button", { name: /On a website/ }).click();
  await expect(field(root, "Website address")).toHaveValue(/private/);
  await field(root, "Value on the page").fill("14.6");
  await button(root, "Find this value").click();
  await root.locator(".pick").click();
  await button(root, "Check readings").click();
  await button(root, "Create sensor").click();
  await expect(root.locator(".completion")).toBeVisible();
  const [saved] = await calls(page, "create_source");
  expect(saved.entities).toHaveLength(1);
  expect(saved.entities[0].path).toBeUndefined();
});

test("a service that rejects a key allows inline recovery and uses the corrected headers", async ({
  page,
}) => {
  const root = await setup(page, { preview_json: { failure: "HTTP 401" } });
  await connect(root, false);
  await expect(root.getByRole("alert")).toContainText("access key");
  await button(root, "Check connection settings").click();
  await expect(root.getByText("Access keys and request settings", { exact: true })).toBeFocused();
  await button(root, "Add header").click();
  await field(root, "Header name 1").fill("Authorization");
  await field(root, "Header value 1").fill("updated");
  await reply(page, "preview_json", weather);
  await button(root, "Show readings").click();
  await expect(root.getByRole("checkbox")).toHaveCount(3);
  expect((await calls(page, "preview_json"))[1].headers).toEqual({ Authorization: "updated" });
  await expect(root.locator(".guide")).not.toContainText("updated");
});

test("empty responses can be retried, with no silent loss when switching to the tree", async ({
  page,
}) => {
  const root = await setup(page, { preview_json: { values: [] } });
  await connect(root, false);
  await expect(root.getByRole("alert")).toContainText("individual readings");
  await reply(page, "preview_json", {
    values: [...weather.values, ...weather.values.map((v) => ({ ...v, path: "/today" + v.path }))],
    truncated: true,
  });
  await button(root, "Try again").click();
  await expect(root.getByText(/Only part/)).toBeVisible();
  await field(root, "Search readings").fill("absent");
  await expect(root.getByText(/No readings match/)).toBeVisible();
  await field(root, "Search readings").fill("humidity");
  await root.getByRole("checkbox").last().check();
  await root.getByText("More ways to set up").click();
  await button(root, "Open full editor").click();
  await expect(field(root, "Sensor name")).toHaveValue("Humidity");
  await expect(field(root, "Website address")).toHaveValue(/private/);
});

test("failed conversions and save errors are visible beside the operation, then recover", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 580 });
  const root = await setup(page, {
    test_source: { values: {}, errors: { temperature: "Ambiguous number" } },
  });
  await connect(root);
  await root.locator(".pick").click();
  await field(root, "Sensor name").fill("");
  await expect(button(root, "Check readings")).toBeDisabled();
  await field(root, "Sensor name").fill("Garden");
  await button(root, "Check readings").click();
  await expect(root.getByRole("alert")).toContainText("number format");
  await expect(root.getByRole("alert")).toBeInViewport();
  await button(root, "Choose number format").click();
  await expect(field(root, "Number format")).toBeFocused();
  await field(root, "Number format").selectOption("decimal_dot");
  await reply(page, "test_source", { failure: "HTTP 403" });
  await button(root, "Check readings").click();
  await expect(root.getByRole("alert")).toContainText("denied");
  await reply(page, "test_source", null);
  await reply(page, "create_source", { failure: "HTTP 404" });
  await button(root, "Check readings").click();
  await button(root, "Create sensor").click();
  await expect(root.getByRole("alert")).toBeInViewport();
  await expect(root.getByRole("alert")).toContainText("moved");
  await root.getByText("Technical details").click();
  await expect(root.getByText("HTTP 404")).toBeVisible();
  await reply(page, "create_source", null);
  await button(root, "Create sensor").click();
  await expect(root.locator(".completion")).toBeVisible();
  expect((await calls(page, "create_source"))[1].entities[0]).toMatchObject({
    name: "Garden",
    number_format: "decimal_dot",
  });
});

test("a late response cannot advance an abandoned step or a replacement draft", async ({ page }) => {
  const root = await setup(page, { preview_json: { delayed: true } });
  await connect(root, false);
  await expect(root.getByRole("status")).toContainText("Checking");
  await button(root, "Back").click();
  await page.evaluate((value) => window.release(value), weather);
  await expect(button(root, "Full editor")).toBeVisible();
  page.once("dialog", (d) => d.accept());
  await button(root, "← Sources").click();
  await reply(page, "preview_json", weather);
  await reply(page, "test_source", { delayed: true });
  await connect(root, false);
  await root.getByRole("checkbox").first().check();
  await button(root, "Continue").click();
  await button(root, "Check readings").click();
  await expect(button(root, "Back")).toBeDisabled();
  page.once("dialog", (d) => d.accept());
  await button(root, "← Sources").click();
  await begin(root);
  await page.evaluate(() => window.release({ values: {}, errors: {} }));
  await expect(field(root, "Website address")).toHaveValue("");
  expect(await calls(page, "create_source")).toEqual([]);
});

test("guided POST warns before sending and retains advanced options", async ({ page }) => {
  const root = await setup(page);
  await begin(root, false);
  await root.getByText("Connection options", { exact: true }).click();
  await root.getByText("Paste cURL or use today’s date").click();
  await field(root, "cURL command").fill("curl https://service.test --json '{}'");
  await button(root, "Fill from cURL").click();
  await expect(root.locator(".warning")).toContainText("POST");
  await button(root, "Show readings").click();
  await root.getByRole("checkbox").first().check();
  await button(root, "Continue").click();
  await button(root, "Check readings").click();
  await expect(root.locator(".warning")).toContainText("another request");
  await button(root, "Create sensor").click();
  await expect(root.locator(".completion")).toBeVisible();
  expect((await calls(page, "create_source"))[0]).toMatchObject({
    method: "POST",
    payload: "{}",
    body_format: "json",
  });
  await button(root, "More actions").click();
  await button(root, "More actions").click();
  await expect(button(root, "Delete")).toHaveCount(0);
  await button(root, "More actions").press("Enter");
  await button(root, "More actions").press("Tab");
  await expect(button(root, "Duplicate")).toBeFocused();
  await button(root, "Export").press("Escape");
  await expect(button(root, "More actions")).toBeFocused();
  await expect(button(root, "Delete")).toHaveCount(0);
});
test("revisiting a match restores its own name and adding another reading cannot duplicate it", async ({
  page,
}) => {
  const root = await setup(page, {
    search_html: {
      matches: [
        sample,
        { ...sample, index: 1, context: "Kitchen" },
        { ...sample, selector: "#other", context: "Elsewhere" },
      ],
    },
  });
  await connect(root);
  await root.locator(".pick").first().click();
  await field(root, "Sensor name").fill("Garden");
  await button(root, "Back").click();
  await root.locator(".pick").last().click();
  await expect(field(root, "Sensor name")).toHaveValue("Temperature");
  await button(root, "Back").click();
  await root.locator(".pick").first().click();
  await expect(field(root, "Sensor name")).toHaveValue("Garden");
  await button(root, "Check readings").click();
  await button(root, "Create sensor").click();
  await button(root, "Add another reading").click();
  await field(root, "Value on the page").fill("14.6");
  await button(root, "Find this value").click();
  await expect(root.locator(".pick").first()).toBeDisabled();
  await expect(root.locator(".pick").first()).toContainText("Already added");
  await expect(root.locator(".pick").nth(1)).toBeEnabled();
  await root.locator(".pick").last().click();
  await button(root, "Check readings").click();
  await button(root, "Add to source").click();
  await expect(root.locator(".reading")).toHaveCount(2);
  const [msg] = await calls(page, "update_source");
  expect(msg.entities.map((row) => row.key)).toEqual(["temperature", "temperature_2"]);
});

test("immediate Back after submitting an empty form leaves focus on the new step", async ({ page }) => {
  const root = await setup(page);
  await begin(root, false);
  await root.evaluate((panel) => {
    const bar = panel.shadowRoot.querySelector(".guide-actions");
    bar.querySelector(".primary").click();
    bar.querySelector("button").click();
  });
  await expect(root.getByRole("heading", { level: 2 })).toBeFocused();
  await expect(root.getByRole("alert")).toHaveCount(0);
  expect(await calls(page, "preview_json")).toHaveLength(0);
});

test("adding another reading respects missing default indexes and distinct page attributes", async ({
  page,
}) => {
  const old = {
    name: "Existing",
    key: "existing",
    value_type: "text",
    selector: "a",
    attribute: "href",
  };
  const root = await setup(page, {
    discover_page_data: {
      matches: [
        { text: "example", selector: "a", attribute: "href" },
        { text: "Invitation", selector: "a", attribute: "title" },
      ],
    },
  });
  await connect(root);
  await root.locator(".pick").click();
  await button(root, "Check readings").click();
  await button(root, "Create sensor").click();
  await expect(root.locator(".completion")).toBeVisible();
  await page.evaluate((row) => window.saved.entities.push(row), old);
  await button(root, "Add another reading").click();
  await root.getByText("Can’t see the reading?").click();
  await button(root, "Look for hidden data").click();
  await expect(root.locator(".pick").first()).toBeDisabled();
  await expect(root.locator(".pick").last()).toBeEnabled();
  await root.locator(".pick").last().click();
  await button(root, "Check readings").click();
  await button(root, "Add to source").click();
  await expect(root.locator(".reading")).toHaveCount(3);
  const [updated] = await calls(page, "update_source");
  expect(updated.entities[1]).toEqual(old);
  expect(updated.entities[2]).toMatchObject({ selector: "a", attribute: "title", index: 0 });
});
