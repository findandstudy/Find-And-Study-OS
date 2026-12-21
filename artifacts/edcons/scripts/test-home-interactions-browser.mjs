// Run in the staging build container against its own assets with no external requests.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import path from "node:path";

const { chromium } = createRequire(new URL("../../api-server/package.json", import.meta.url))("playwright-core");
const root = fileURLToPath(new URL("../dist/public/", import.meta.url));
const mime = { ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".json": "application/json" };
const server = createServer(async (req, res) => {
  const { pathname } = new URL(req.url, "http://localhost");
  const target = path.resolve(root, pathname === "/en" ? "index.html" : pathname.slice(1));
  if (!target.startsWith(root)) return res.writeHead(404).end();
  try {
    const data = await readFile(target);
    res.setHeader("Content-Type", mime[path.extname(target)] || "text/html");
    res.end(data);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const origin = "http://127.0.0.1:" + server.address().port;
const destinations = Array.from({ length: 30 }, (_, index) => {
  const label = String(index + 1).padStart(2, "0");
  return {
    id: index + 1, name: "Fixture country " + label, country: "Fixture country " + label,
    canonicalPath: "/en/countries/fixture-" + label, universityCount: 1, programCount: 4,
  };
});
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || "/usr/bin/chromium" });
  for (const width of [1440, 768, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 844 }, reducedMotion: "reduce", serviceWorkers: "block" });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (!url.pathname.startsWith("/api/")) return route.continue();
      if (url.pathname === "/api/auth/me") return route.fulfill({ status: 401, json: {} });
      if (url.pathname === "/api/public/destinations") return route.fulfill({ json: destinations });
      if (url.pathname === "/api/public/home-universities") return route.fulfill({ json: { data: [] } });
      return route.fulfill({ json: /popup|notifications/.test(url.pathname) ? [] : {} });
    });
    await page.goto(origin + "/en");
    const directory = page.locator("#destination-list");
    const nav = directory.getByRole("navigation");
    const next = nav.getByRole("button", { name: "Next", exact: true });
    const previous = nav.getByRole("button", { name: "Previous", exact: true });
    assert.ok(await previous.isDisabled());
    for (const [button, current, cardCount] of [[next, 2, 12], [next, 3, 6], [previous, 2, 12], [previous, 1, 12]]) {
      await button.click();
      await nav.getByText(current + " / 3", { exact: true }).waitFor();
      assert.equal(await directory.locator("article").count(), cardCount);
      assert.ok(await directory.evaluate(el => {
        const position = el.getBoundingClientRect();
        return document.activeElement === el && position.top >= 75 && position.top <= 125 && position.bottom > 100;
      }), "Country page change must focus and return to the country section");
    }

    const faq = page.locator('.home-future-page [data-cms-block="faq"]');
    const items = faq.locator(".home-faq-list details");
    assert.ok(await items.count() > 1);
    assert.ok(await faq.evaluate((el, isMobile) => {
      const intro = el.querySelector(".cms-inner-faq-intro");
      if (el.querySelector(".home-faq-brand, img")) return false;
      const list = el.querySelector(".home-faq-list");
      const a = intro.getBoundingClientRect(), b = list.getBoundingClientRect();
      return a.width > 0 && b.width > 0 && getComputedStyle(el).minHeight === "0px" &&
        (isMobile ? a.bottom <= b.top : a.right <= b.left);
    }, width <= 760), "FAQ must omit the branding panel, reserve no fixed height, and keep its intro and cards apart");
    for (const item of await items.all()) {
      const question = item.locator("summary");
      const answer = item.locator("p");
      assert.ok(await answer.evaluate(el => getComputedStyle(el).display === "none"));
      assert.equal(await question.evaluate(el => getComputedStyle(el, "::after").content), "none");
      await question.press("Enter");
      assert.ok(await answer.isVisible());
      assert.equal(await item.getAttribute("open"), "");
      await question.press("Space");
      assert.equal(await item.getAttribute("open"), null);
      assert.ok(await answer.evaluate(el => getComputedStyle(el).display === "none" && el.getClientRects().length === 0));
    }
    assert.deepEqual(errors, []);
    console.log("PASS", width, "country pagination including 12 to 6 cards, FAQ layout, keyboard and closed answers");
    await page.close();
  }
} finally {
  await browser?.close();
  server.close();
}