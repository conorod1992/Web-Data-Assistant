const { openEditor } = require("./fixtures");
const { expect, PANEL_SCRIPT } = require("./fixtures");
const button = (root, name) => root.getByRole("button", { name, exact: true });
const field = (root, name) => root.getByLabel(name, { exact: true });
const calls = (page, command) =>
  page.evaluate((cmd) => window.messages.filter((m) => m.type === "web_data_assistant/" + cmd), command);

async function mount(page, options = {}) {
  await page.setContent("<web-data-assistant-panel></web-data-assistant-panel>");
  await page.addScriptTag({ path: PANEL_SCRIPT });
  await page.evaluate((opts) => {
    const panel = document.querySelector("web-data-assistant-panel");
    window.messages = [];
    window.sourceError = opts.error;
    window.revision = 0;
    window.replies = opts.replies || {};
    window.pending = {};
    window.delay = (cmd) => {
      const job = Promise.withResolvers();
      window.pending[cmd] = job;
      return job.promise;
    };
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
        const cmd = message.type.split("/")[1];
        if (Object.hasOwn(window.replies, cmd)) {
          const reply = window.replies[cmd];
          if (reply?.delay) return window.delay(cmd);
          if (reply?.fail) throw new Error(reply.message);
          return reply;
        }
        switch (cmd) {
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
  await openEditor(panel);
  await field(panel, "Source name").fill("New source");
  await field(panel, "Website address").fill("https://example.test/ok");
}

module.exports = { mount, start, button, field, calls };
