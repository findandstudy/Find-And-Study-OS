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
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || "/usr/bin/chromium" });
  for (const [width, height] of [[320, 568], [390, 670], [768, 1024], [1024, 768]]) {
    const page = await browser.newPage({ viewport: { width, height }, hasTouch: true, isMobile: true, serviceWorkers: "block" });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (!url.pathname.startsWith("/api/")) return route.continue();
      if (url.pathname === "/api/auth/me") return route.fulfill({ status: 401, json: {} });
      return route.fulfill({ json: /destinations|popup|notifications/.test(url.pathname) ? [] : {} });
    });
    await page.goto(origin + "/en");
    const trigger = page.locator("header button[aria-haspopup=dialog]");
    const panel = page.getByRole("dialog");
    const nav = panel.getByRole("navigation");
    const close = panel.getByRole("button", { name: "Close", exact: true });
    await trigger.tap();
    await close.waitFor();
    // A fixed-height header must never clip the menu or leave links on the hero.
    assert.ok(await panel.evaluate(el => {
      const rect = el.getBoundingClientRect();
      const bg = getComputedStyle(el).backgroundColor;
      return rect.top === 0 && Math.abs(rect.bottom - innerHeight) < 2 &&
        rect.width <= innerWidth && el.scrollWidth <= el.clientWidth && !bg.includes("rgba") && bg !== "transparent";
    }));
    const top = (await close.boundingBox()).y;
    const before = await page.evaluate(() => scrollY);
    await panel.locator("button[aria-controls=mobile-services]").tap();
    await panel.locator("#mobile-services a").first().waitFor();
    await panel.locator("button[aria-controls=mobile-languages]").tap();
    const last = panel.locator("#mobile-languages button").last();
    await last.scrollIntoViewIfNeeded();
    assert.ok(await nav.evaluate(el => el.scrollTop > 0 && el.clientHeight < el.scrollHeight && el.scrollWidth <= el.clientWidth));
    assert.equal(await page.evaluate(() => scrollY), before);
    assert.equal((await close.boundingBox()).y, top);
    assert.ok(await last.evaluate(el => el.contains(document.elementFromPoint(el.getBoundingClientRect().x + 10, el.getBoundingClientRect().y + 10))));
    await close.tap();
    await panel.waitFor({ state: "detached" });
    await trigger.tap();
    await page.keyboard.press("Escape");
    await panel.waitFor({ state: "detached" });
    await trigger.tap();
    await page.setViewportSize({ width: 1366, height: 768 });
    await panel.waitFor({ state: "detached" });
    assert.ok(await page.locator("header nav").isVisible());
    assert.deepEqual(errors, []);
    console.log("PASS", width, height, "scroll, close, Escape, desktop");
    await page.close();
  }
} finally {
  await browser?.close();
  server.close();
}
