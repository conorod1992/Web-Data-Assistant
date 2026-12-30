// The same disk cache and HA origin span both processes. No request interception,
// cache disabling, hard refresh or manually fabricated responses.
import { readFileSync } from "node:fs";
import { chromium, expect } from "@playwright/test";

const { auth, profile, phase } = JSON.parse(readFileSync(0, "utf8"));
const context = await chromium.launchPersistentContext(profile, { headless: true });
try {
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript((tokens) => {
    if (location.origin === tokens.hassUrl) localStorage.setItem("hassTokens", JSON.stringify(tokens));
  }, auth);
  const old = "/web_data_assistant/frontend/web-data-assistant-panel.js";
  const panel = page.locator("web-data-assistant-panel");
  const cards = panel.locator(".source-card");
  const cardAction = cards.getByRole("button", { name: "Add reading", exact: true });
  const loaded = [];
  page.on("response", (response) => {
    const path = new URL(response.url());
    if (path.pathname === old && response.request().resourceType() === "script") {
      loaded.push(path.search);
    }
  });
  await page.goto(auth.hassUrl + "/web-data-assistant");
  await expect(cards).toHaveCount(2, { timeout: 30000 });
  if (phase === "previous") {
    expect(loaded).toEqual([""]);
    await expect(cardAction).toHaveCount(0);
  } else {
    await expect(cardAction).toHaveCount(2);
    expect(loaded).toHaveLength(1);
    expect(loaded[0]).toMatch(/^\?v=\d/);
    await page.reload();
    await expect(cardAction).toHaveCount(2, { timeout: 30000 });
    expect(loaded).toEqual([loaded[0], loaded[0]]);
  }
  // Confirm the original response is actually present in the profile.
  const cached = await page.evaluate(async (path) => {
    const response = await fetch(path, { mode: "same-origin", cache: "only-if-cached" });
    return {
      status: response.status,
      old: !(await response.text()).includes("Continue where you left off?"),
    };
  }, old);
  expect(cached).toEqual({ status: 200, old: true });
  expect(errors).toEqual([]);
  console.log("Chromium cached panel check passed", phase, loaded);
} finally {
  await context.close();
}
