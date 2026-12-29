// The normal suite always uses the shipped bundle. A second run instruments only
// our Lit source files, in a private directory, for source-level coverage.
const { test: base, expect } = require("@playwright/test");
const fs = require("node:fs");
const path = require("node:path");

const staging = process.env.WDA_INSTRUMENTED;
const FRONTEND = staging || path.resolve(__dirname, "../custom_components/web_data_assistant/frontend");
const PANEL_SCRIPT = path.join(FRONTEND, "web-data-assistant-panel.js");

const test = base.extend({
  page: async ({ page }, use, testInfo) => {
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await use(page);
    expect(errors, "Unexpected browser exception").toEqual([]);
    if (staging) {
      const counts = await page.evaluate(() => window.__coverage__);
      if (!counts) throw new Error("Missing instrumented panel for " + testInfo.title);
      fs.writeFileSync(path.join(staging, testInfo.testId + ".json"), JSON.stringify(counts));
    }
  },
});

async function openEditor(panel) {
  await panel.getByRole("button", { name: "Add a web sensor", exact: true }).click();
  await panel.getByRole("button", { name: "Full editor", exact: true }).click();
}

module.exports = { openEditor, test, expect, FRONTEND, PANEL_SCRIPT };
