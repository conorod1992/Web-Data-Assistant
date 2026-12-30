const { test, expect } = require("./fixtures");
const { setup, begin, connect, button, field, calls, sample, reply } = require("./guided");
const { mount } = require("./dashboard");

// Give the panel a real origin so browser history and storage are available.
// A new custom element models HA evicting an inactive route, including the guide.
async function origin(page) {
  await page.route("https://ha.test/**", (route) =>
    route.fulfill({ contentType: "text/html", body: "<html></html>" }),
  );
  await page.goto("https://ha.test/overview");
  await page.evaluate(() => history.pushState({ route: 1 }, "", "/web-data-assistant"));
}

async function signIn(root) {
  await root.evaluate((el) => {
    el.hass = { ...el.hass, user: { id: "owner" }, connection: {} };
  });
}
async function remount(root, { asOther = false, reuse = false, late = false } = {}) {
  await root.evaluate(
    (p, { asOther, reuse, late }) => {
      const hass = { ...p.hass };
      if (asOther) hass.user = { id: "different" };
      const next = reuse ? p : document.createElement(p.localName);
      const parent = p.parentNode;
      p.remove();
      if (late) parent.append(next);
      next.hass = hass;
      if (!late) parent.append(next);
    },
    { asOther, reuse, late },
  );
}

test("a hidden website draft keeps the selected match, settings and step privately", async ({
  page,
}) => {
  await origin(page);
  await page.clock.install();
  const root = await setup(page);
  await signIn(root);
  await connect(root);
  await root.locator(".pick").first().click();
  await field(root, "Sensor name").press("End");
  await field(root, "Sensor name").pressSequentially(" at home");
  await root.getByText("Reading options", { exact: true }).click();
  await field(root, "History and statistics").selectOption("none");
  await page.clock.fastForward(301000);
  await remount(root);
  await expect(root.getByRole("heading", { name: "Continue where you left off?" })).toBeVisible();
  expect(await root.innerText()).not.toContain("private");
  const persisted = await page.evaluate(() =>
    JSON.stringify([history.state, localStorage, sessionStorage, location.href]),
  );
  expect(persisted).not.toContain("private");
  await button(root, "Continue setup").click();
  await expect(field(root, "Sensor name")).toHaveValue("Temperature at home");
  await expect(field(root, "History and statistics")).toHaveValue("none");
  await button(root, "Back").click();
  await root.locator(".pick").click();
  await expect(field(root, "Sensor name")).toHaveValue("Temperature at home");
  await button(root, "Check readings").click();
  await remount(root, { reuse: true });
  await button(root, "Continue setup").click();
  await expect(root.locator(".result")).toContainText("14.6");
  await button(root, "Create sensor").click();
  await expect(root.locator(".completion")).toBeVisible();
  await remount(root);
  await expect(root.locator(".source-card")).toHaveCount(1);
  await expect(button(root, "Continue setup")).toHaveCount(0);
  expect(await calls(page, "search_html")).toHaveLength(1);
  expect(await calls(page, "create_source")).toHaveLength(1);
});

test("a resumed hidden-data search keeps its mode and chosen selector without another request", async ({
  page,
}) => {
  const root = await setup(page, {
    discover_page_data: {
      matches: [
        {
          text: "Dublin",
          context: "Town",
          selector: "script",
          index: 0,
          embedded_path: "/town",
          value_type: "str",
        },
      ],
    },
  });
  await signIn(root);
  await begin(root);
  await field(root, "Website address").fill("https://example.test");
  await root.getByText("Can’t see the reading?").click();
  await button(root, "Look for hidden data").click();
  await root.locator(".pick").click();
  await field(root, "Sensor name").fill("Town");
  await remount(root);
  await button(root, "Continue setup").click();
  await button(root, "Back").click();
  await button(root, "Back").click();
  await root.getByText("Can’t see the reading?").click();
  await button(root, "Look for hidden data").click();
  await root.locator(".pick").click();
  await expect(field(root, "Sensor name")).toHaveValue("Town");
  await button(root, "Check readings").click();
  await button(root, "Create sensor").click();
  await expect(root.locator(".completion")).toBeVisible();
  expect((await calls(page, "create_source"))[0].entities[0]).toMatchObject({
    name: "Town",
    embedded_path: "/town",
  });
  expect(await calls(page, "discover_page_data")).toHaveLength(1);
});

test("discard and a different HA user cannot revive an earlier draft or its access key", async ({
  page,
}) => {
  await origin(page);
  const root = await setup(page);
  await signIn(root);
  await begin(root, false);
  await field(root, "Data link").fill("https://api.test/path/private");
  await remount(root, { late: true });
  await button(root, "Discard draft").click();
  await remount(root);
  await begin(root, false);
  await expect(field(root, "Data link")).toHaveValue("");
  await field(root, "Data link").fill("https://api.test/path/private");
  await remount(root, { asOther: true });
  await expect(button(root, "Continue setup")).toHaveCount(0);
  await begin(root, false);
  await expect(field(root, "Data link")).toHaveValue("");
  await field(root, "Data link").fill("https://api.test/key");
  await root.evaluate((p) => (p.hass = { ...p.hass, user: { id: "third" } }));
  await expect(button(root, "Add a web sensor")).toBeVisible();
  await expect(field(root, "Data link")).toHaveCount(0);
});

test("losing administrator rights clears a suspended draft even for the same user", async ({ page }) => {
  const root = await setup(page);
  await signIn(root);
  await begin(root, false);
  await field(root, "Data link").fill("https://api.test/path/private");
  await remount(root);
  await expect(button(root, "Continue setup")).toBeVisible();
  await root.evaluate((el) => (el.hass = { ...el.hass, user: { ...el.hass.user, is_admin: false } }));
  await expect(root.getByRole("alert")).toContainText("administrator account");
  await root.evaluate((el) => (el.hass = { ...el.hass, user: { ...el.hass.user, is_admin: true } }));
  await remount(root);
  await expect(button(root, "Continue setup")).toHaveCount(0);
  await expect(button(root, "Add a web sensor")).toBeVisible();
});

test("browser Back can be declined or accepted without leaking history entries", async ({ page }) => {
  await origin(page);
  const root = await setup(page);
  await signIn(root);
  await begin(root);
  await field(root, "Website address").fill("https://private.test");
  await page.evaluate(() => window.dispatchEvent(new PopStateEvent("popstate")));
  const initial = await page.evaluate(() => history.length);
  for (const accept of [false, false, true]) {
    const prompt = page.waitForEvent("dialog");
    await page.evaluate(() => history.back());
    const dialog = await prompt;
    expect(dialog.message()).toMatch(/Discard/);
    if (accept) await dialog.accept();
    else await dialog.dismiss();
    if (!accept) {
      await expect(page).toHaveURL("https://ha.test/web-data-assistant");
      await expect(field(root, "Website address")).toHaveValue("https://private.test");
      expect(await page.evaluate(() => history.length)).toBe(initial);
    }
  }
  await expect(page).toHaveURL("https://ha.test/overview");
  await remount(root);
  await expect(button(root, "Continue setup")).toHaveCount(0);
});

test("declining Back keeps the draft open if HA already started replacing the panel", async ({
  page,
}) => {
  await origin(page);
  const root = await setup(page);
  await signIn(root);
  await begin(root, false);
  await field(root, "Data link").fill("https://api.test/path/private");
  await root.evaluate((el) => {
    window.addEventListener(
      "location-changed",
      () => {
        const parent = el.parentNode;
        el.remove();
        parent.append(el);
      },
      { once: true },
    );
  });
  const prompt = page.waitForEvent("dialog");
  await page.evaluate(() => history.back());
  await (await prompt).dismiss();
  await expect(page).toHaveURL("https://ha.test/web-data-assistant");
  await expect(field(root, "Data link")).toHaveValue("https://api.test/path/private");
  await expect(button(root, "Continue setup")).toHaveCount(0);
});

test("a disconnected search cannot apply its late response to the resumed setup", async ({ page }) => {
  const root = await setup(page, { search_html: { delayed: true } });
  await signIn(root);
  await connect(root);
  await page.waitForFunction(() => !!window.release);
  await remount(root);
  await button(root, "Continue setup").click();
  await page.evaluate(() => window.release({ matches: [] }));
  await expect(field(root, "Value on the page")).toHaveValue(sample.text);
  await expect(button(root, "Find this value")).toBeEnabled();
  await reply(page, "search_html", { matches: [sample] });
  await button(root, "Find this value").click();
  await expect(root.locator(".pick")).toHaveCount(1);
});

test("a tested HTML attribute survives panel suspension and is saved exactly as tested", async ({ page }) => {
  const root = await mount(page, {
    config: { source_type: "scrape", entities: [{ key: "stock", name: "Stock", selector: ".stock" }] },
    replies: { test_html_selector: { selector: ".sale", index: 0, match_count: 1, text: "12.99" } },
  });
  await signIn(root);
  await button(root.locator(".source-card").first(), "Edit").click();
  await root.getByText("Change how this value is found").click();
  await root.locator("#custom-selector").fill(".sale");
  await root.locator("#custom-attribute").fill("data-price");
  await button(root, "Test selector").click();
  await expect(button(root, "Use tested selector")).toBeEnabled();
  await remount(root);
  await button(root, "Continue setup").click();
  await expect(root.locator("#custom-attribute")).toHaveValue("data-price");
  await button(root, "Use tested selector").click();
  await field(root, "New sensor name").fill("Offer");
  await button(root, "Save changes").click();
  const [submitted] = await calls(page, "update_source");
  expect(submitted.entities[1]).toMatchObject({ selector: ".sale", attribute: "data-price" });
  expect(await calls(page, "test_html_selector")).toHaveLength(1);
});

test("a restored full editor keeps its source, custom selector and advanced request", async ({
  page,
}) => {
  const root = await mount(page, {
    config: {
      base_revision: "r1",
      source_type: "scrape",
      entities: [
        {
          name: "Price",
          key: "price",
          value_type: "number",
          unit: "GBP",
          selector: ".cost",
          index: 0,
        },
      ],
      headers: { "X-Auth": "private" },
    },
  });
  await signIn(root);
  await button(root.locator(".source-card").first(), "Edit").click();
  await field(root, "Source name").fill("Renamed station");
  await root.getByText("Change how this value is found").click();
  await root.locator("#custom-selector").fill(".sale");
  await remount(root);
  await button(root, "Continue setup").click();
  await expect(field(root, "Source name")).toHaveValue("Renamed station");
  await expect(root.locator("#custom-selector")).toHaveValue(".sale");
  await button(root, "Save changes").click();
  await expect(button(root, "Add a web sensor")).toBeVisible();
  expect((await calls(page, "update_source"))[0]).toMatchObject({
    entry_id: "s0",
    base_revision: "r1",
    source_name: "Renamed station",
    headers: { "X-Auth": "private" },
  });
});

for (const success of [true, false]) {
  test(
    "remount during save waits for the original request · " + (success ? "success" : "failure"),
    async ({ page }) => {
      const root = await mount(page, { replies: { update_source: { delay: true } } });
      await signIn(root);
      await button(root.locator(".source-card").first(), "Edit").click();
      await field(root, "Sensor name").fill("Updated");
      await button(root, "Save changes").click();
      await page.waitForFunction(() => !!window.pending.update_source);
      await remount(root);
      await expect(root.getByText("Finishing your save…")).toBeVisible();
      await remount(root);
      await page.evaluate((ok) => {
        const job = window.pending.update_source;
        if (ok) job.resolve({});
        else job.reject(Error("request failed"));
      }, success);
      if (success) {
        await expect(button(root, "Add a web sensor")).toBeVisible();
        await expect(button(root, "Continue setup")).toHaveCount(0);
      } else {
        await button(root, "Continue setup").click();
        await expect(field(root, "Sensor name")).toHaveValue("Updated");
        await expect(root.getByRole("alert")).toContainText("Saving failed");
        await expect(button(root, "Save changes")).toBeEnabled();
      }
      expect(await calls(page, "update_source")).toHaveLength(1);
    },
  );
}

for (const discard of [true, false]) {
  test(
    "an earlier HA listener removes the panel before popstate · discard " + discard,
    async ({ page }) => {
      await origin(page);
      const root = await setup(page);
      await root.evaluate((el) => {
        window.removeEventListener("popstate", el.warnBeforeBack, true);
        window.addEventListener(
          "popstate",
          () => {
            const el = document.querySelector("web-data-assistant-panel");
            el.remove();
            queueMicrotask(() => document.body.append(el));
          },
          { once: true, capture: true },
        );
        window.addEventListener("popstate", el.warnBeforeBack, true);
      });
      await signIn(root);
      await begin(root, false);
      await field(root, "Data link").fill("https://example.test/unsaved");
      const dialog = page.waitForEvent("dialog");
      await page.evaluate(() => history.back());
      if (discard) {
        await (await dialog).accept();
        await expect(button(root, "Add a web sensor")).toBeVisible();
      } else {
        await (await dialog).dismiss();
        await expect(field(root, "Data link")).toHaveValue("https://example.test/unsaved");
      }
    },
  );
}
