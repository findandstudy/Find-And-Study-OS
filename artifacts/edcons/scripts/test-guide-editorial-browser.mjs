import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const root = fileURLToPath(new URL("../dist/public/", import.meta.url));
const origin = "http://127.0.0.1:38927";
const routeKey = "editorial-fixture-301";
const title = "An example of comparing programmes without losing the source context";
const body = `<section class="blog-html-section"><h2>Compare annual fees</h2>
  <table class="blog-html-table"><caption>Verified annual fees</caption>
  <thead><tr><th scope="col">Programme</th><th scope="col">Language</th><th scope="col">Annual fee</th></tr></thead>
  <tbody><tr><td>Example Economics</td><td>English</td><td>1,500 EUR</td></tr></tbody></table></section>
  <section class="blog-html-section"><h2>Read the official rules</h2><p>Keep the original intake and fee basis.</p></section>`;
const mime = { ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".woff2": "font/woff2" };
const browser = await chromium.launch(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE
  ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE }
  : { channel: "chrome" });

try {
  for (const [locale, width] of [["en", 1440], ["en", 390], ["en", 360], ["ar", 390]]) {
    const context = await browser.newContext({ viewport: { width, height: 850 }, serviceWorkers: "block" });
    try {
      await context.route("**/*", async route => {
        const url = new URL(route.request().url());
        if (url.origin !== origin) return route.abort();
        if (url.pathname === `/api/public/web/guides/${routeKey}`) return route.fulfill({ json: {
          data: { id: 301, title, body, imageUrl: "/fixture-cover.svg", authorName: "Example editorial team",
            publishedAt: "2026-12-22T10:00:00.000Z", updatedAt: "2026-12-22T10:00:00.000Z", readTime: 4,
            editorial: { shortAnswer: "Read the published programme-level fees and compare the same intake.",
              sourceUrls: ["https://example.test/official"], faq: [{ question: "Which year applies?", answer: "Use the year shown in the source." }] } },
          related: [], meta: { title, description: "Example guide", indexable: false,
            canonicalPath: `/${locale}/guides/${routeKey}`, alternatePaths: {}, internalLinkPolicy: "DISABLED_OR_EMPTY" },
        } });
        if (url.pathname.startsWith("/api/")) return route.fulfill({ status: 404, json: {} });
        if (url.pathname === "/fixture-cover.svg") return route.fulfill({
          contentType: "image/svg+xml",
          body: '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630"><rect width="1200" height="630" fill="#143375"/></svg>',
        });
        const file = path.resolve(root, route.request().isNavigationRequest() ? "index.html" : "." + url.pathname);
        if (!file.startsWith(root)) return route.abort();
        try { return route.fulfill({ contentType: mime[path.extname(file)] ?? "text/html", body: await readFile(file) }); }
        catch (error) {
          if (error.code !== "ENOENT") throw error;
          return route.fulfill({ status: 404, body: "" });
        }
      });
      const page = await context.newPage();
      await page.goto(`${origin}/${locale}/guides/${routeKey}`);
      await page.getByRole("heading", { level: 1, name: title }).waitFor();
      await page.locator(".inner-guide-cover img").evaluate(img => img.decode());

      const mobile = width < 880;
      assert.equal(await page.locator(".guide-story-index").isVisible(), mobile);
      assert.equal(await page.locator(".guide-story-rail").isVisible(), !mobile);
      assert.ok(await page.locator(".guide-story-deck").evaluate(deck => deck.getBoundingClientRect().top < innerHeight));
      assert.ok(await page.locator(".inner-guide-cover img").evaluate(img =>
        Math.abs(img.width / img.height - img.naturalWidth / img.naturalHeight) < 0.02));
      assert.equal(await page.locator(".guide-table-scroll").getAttribute("tabindex"), "0");
      assert.equal(await page.locator(".guide-table-scroll caption").textContent(), "Verified annual fees");
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      if (mobile) {
        assert.ok(await page.locator(".guide-table-scroll").evaluate(el =>
          getComputedStyle(el).overflowX === "auto" && el.scrollWidth > el.clientWidth));
        await page.locator(".guide-story-index summary").click();
      }
      const outline = page.locator(mobile ? ".guide-story-index" : ".guide-story-rail");
      await outline.getByRole("link", { name: "Read the official rules" }).click();
      assert.ok(page.url().endsWith("#guide-section-2"));
      assert.equal(await page.getByText("Use the year shown in the source.").isVisible(), false);
      await page.getByText("Which year applies?", { exact: true }).click();
      assert.equal(await page.getByText("Use the year shown in the source.").isVisible(), true);
      assert.equal(await page.locator(".guide-story-sources a").getAttribute("href"), "https://example.test/official");
      console.log(`PASS ${locale} ${width}px: cover, intro, outline, table, FAQ and sources`);
    } finally {
      await context.close();
    }
  }
} finally {
  await browser.close();
}
