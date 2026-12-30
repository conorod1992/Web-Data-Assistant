const { expect, PANEL_SCRIPT } = require("./fixtures");
const { button, field, calls } = require("./dashboard");

const sample = {
  text: "14.6 °C",
  context: "Weather • Outside",
  selector: ".temp",
  index: 0,
  match_count: 1,
  candidates: [{ stability: "strong" }],
};
const weather = {
  values: [
    { path: "/current/temperature", preview: "14.6 °C", value_type: "str" },
    { path: "/current/humidity", preview: "78", value_type: "int" },
    { path: "/open", preview: "True", value_type: "bool" },
  ],
};

async function setup(page, overrides = {}) {
  await page.setContent(
    "<style>body{margin:0;height:100dvh}</style><web-data-assistant-panel></web-data-assistant-panel>",
  );
  await page.addScriptTag({ path: PANEL_SCRIPT });
  await page.evaluate(
    ({ sample, weather, overrides }) => {
      window.messages = [];
      window.replies = { preview_json: weather, search_html: { matches: [sample] }, ...overrides };
      window.addEventListener("hass-more-info", (e) => (window.opened = e.detail.entityId));
      const p = document.querySelector("web-data-assistant-panel");
      const states = {};
      p.hass = {
        states,
        async callWS(request) {
          window.messages.push(structuredClone(request));
          const op = request.type.split("/")[1];
          if (Object.hasOwn(window.replies, op)) {
            const answer = window.replies[op];
            if (answer.delayed) return new Promise((resolve) => (window.release = resolve));
            if (answer.failure) throw Object.assign(new Error(answer.failure), { code: answer.code });
            return answer;
          }
          const s = window.saved;
          switch (op) {
            case "list_sources":
              return {
                sources: s
                  ? [
                      {
                        entry_id: "abc",
                        title: s.source_name,
                        url: new URL(s.url).origin,
                        source_type: s.source_type,
                        state: "loaded",
                        source_available: true,
                        last_successful_update: new Date().toISOString(),
                        scan_interval: s.scan_interval,
                        entity_count: s.entities.length,
                        sensors: s.entities.map((e) => ({ name: e.name, entity_id: "sensor." + e.key })),
                      },
                    ]
                  : [],
              };
            case "preview_value":
              return { preview: "14.6" };
            case "test_source":
              return {
                values: Object.fromEntries(request.entities.map((e, i) => [e.key, i ? "78" : "14.6"])),
                errors: {},
              };
            case "get_source":
              return { ...structuredClone(s), entry_id: "abc" };
            case "create_source":
            case "update_source":
              window.saved = structuredClone(request);
              for (const e of request.entities)
                states["sensor." + e.key] = {
                  state: "14.6",
                  attributes: { unit_of_measurement: e.unit },
                };
              return { entry_id: "abc" };
            default:
              throw Error("Unexpected request " + op);
          }
        },
      };
    },
    { sample, weather, overrides },
  );
  const panel = page.locator("web-data-assistant-panel");
  await expect(panel.locator(".empty")).toBeVisible();
  return panel;
}
async function begin(root, page = true) {
  await button(root, "Add a web sensor").click();
  await root.getByRole("button", { name: page ? /On a website/ : /In a data link/ }).click();
}
async function connect(root, page = true) {
  await begin(root, page);
  await field(root, page ? "Website address" : "Data link").fill(
    "https://example.test/secret?key=private",
  );
  if (page) await field(root, "Value on the page").fill(sample.text);
  await button(root, page ? "Find this value" : "Show readings").click();
}
async function reply(page, key, value) {
  await page.evaluate(
    ({ key, value }) => {
      if (value === null) delete window.replies[key];
      else window.replies[key] = value;
    },
    { key, value },
  );
}
module.exports = { setup, begin, connect, button, field, calls, reply, sample, weather };
