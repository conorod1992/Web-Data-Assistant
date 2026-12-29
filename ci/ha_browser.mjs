// Run by ha_smoke.py with a fresh, disposable Home Assistant instance.
import { readFileSync } from "node:fs";
import { chromium } from "@playwright/test";

const { auth, url } = JSON.parse(readFileSync(0, "utf8"));
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1370, height: 900 } });
const page = await context.newPage();
page.setDefaultTimeout(30000);
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));

page.on("response", (response) => {
  const { origin, pathname } = new URL(response.url());
  if (origin === auth.hassUrl && response.status() >= 500) {
    errors.push(`${response.status()} on ${pathname}`);
  }
});

export { browser, page, errors, url };

export async function open(path) {
  await page.addInitScript((tokens) => {
    if (location.origin !== tokens.hassUrl) return;
    localStorage.setItem("hassTokens", JSON.stringify(tokens));
  }, auth);
  // On a fresh instance HA can ask to confirm the new HTTP binding after
  // the dashboard is interactive. Handle that dialog whenever it appears.
  await page.addLocatorHandler(page.getByText("Confirm new HTTP server configuration"), async () => {
    await page.getByRole("button", { name: "Confirm", exact: true }).click();
  });
  await page.goto(auth.hassUrl + path);
}
