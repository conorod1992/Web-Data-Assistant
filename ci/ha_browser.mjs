// Run by ha_smoke.py with a fresh, disposable Home Assistant instance.
import { readFileSync } from "node:fs";
import { chromium, expect } from "@playwright/test";

const { auth, url } = JSON.parse(readFileSync(0, "utf8"));
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1370, height: 900 } });
page.setDefaultTimeout(15000);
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
  await page.goto(auth.hassUrl + path);
  // HA may ask to keep the loopback binding on a fresh install.
  const confirm = page.getByRole("button", { name: "Confirm", exact: true });
  if (
    await page
      .getByText("Confirm new HTTP server configuration")
      .waitFor({ timeout: 2000 })
      .then(
        () => true,
        () => false,
      )
  ) {
    await confirm.click();
    await expect(confirm).toBeHidden();
  }
}
