import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const requireApi = createRequire(new URL("../../api-server/package.json", import.meta.url));
const { chromium } = requireApi("playwright-core");
const archive = path.resolve(process.argv[2]);
const group = process.argv[3] ?? "all";
assert.ok(["all", "core", "resources", "universities", "priority", "outlines", "banners"].includes(group), `Unknown browser test group: ${group}`);
const dist = path.resolve(fileURLToPath(new URL("../dist/public/", import.meta.url)));
const { routes } = JSON.parse(await readFile(path.join(archive, "routes.json"), "utf8"));
const origin = "https://staging.findandstudy.com";
const mime = { ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".webp": "image/webp", ".woff2": "font/woff2" };
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || "/usr/bin/chromium" });
const context = await browser.newContext({ serviceWorkers: "block" });

async function openPage(relative, width) {
  const page = await context.newPage();
  await page.setViewportSize({ width, height: 800 });
  page.setDefaultTimeout(25000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname.startsWith("/api/")) {
      if (url.pathname === "/api/auth/me") return route.fulfill({ status: 401, json: {} });
      if (url.pathname === "/api/public/web/content-links") return route.fulfill({ json: { links: [] } });
      if (url.pathname.startsWith("/api/public/catalog/universities/")) {
        return route.fulfill({ status: 404, json: { error: "Synthetic catalogue entry not found" } });
      }
      return route.fulfill({ json: [] });
    }
    const entry = routes[url.pathname];
    if (entry?.kind === "redirect") return route.fulfill({ status: 301, headers: { location: entry.target } });
    const base = entry?.file ? archive : dist;
    const file = path.resolve(base, entry?.file ?? "." + url.pathname);
    if (!file.startsWith(base + path.sep)) return route.abort();
    try {
      return route.fulfill({ contentType: entry?.type ?? mime[path.extname(file)] ?? "application/octet-stream", body: await readFile(file) });
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      return route.fulfill({ status: 404, body: "" });
    }
  });
  await page.goto(origin + relative, { waitUntil: "domcontentloaded" });
  return { page, errors };
}

async function assertFits(page) {
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2), "Unexpected horizontal overflow");
}

async function readingBannerContrast(banner) {
  return banner.evaluate(panel => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const context = canvas.getContext("2d");
    const luminance = color => {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      const [r, g, b] = Array.from(context.getImageData(0, 0, 1, 1).data.slice(0, 3), value => {
        const channel = value / 255;
        return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const panelLuminance = luminance(getComputedStyle(panel).backgroundColor);
    const textNodes = document.createTreeWalker(panel, NodeFilter.SHOW_TEXT);
    const ratios = [];
    while (textNodes.nextNode()) {
      const text = textNodes.currentNode;
      if (!text.nodeValue.trim()) continue;
      const element = text.parentElement;
      const button = element.closest(".blog-html-button, .priority-reading-body-action");
      const background = button ? luminance(getComputedStyle(button).backgroundColor) : panelLuminance;
      const foreground = luminance(getComputedStyle(element).color);
      ratios.push((Math.max(background, foreground) + 0.05) / (Math.min(background, foreground) + 0.05));
    }
    return Math.min(...ratios);
  });
}

try {
  if (group === "all" || group === "banners") {
    for (const width of [1440, 390]) {
      const { page, errors } = await openPage("/tr/kampus-elcisi/", width);
      const existing = page.locator('.guide-html [data-reading-chapter="action"]');
      await existing.waitFor();
      assert.ok(await existing.locator("strong").count(), "Expected the original bold banner description");
      assert.ok(await readingBannerContrast(existing) >= 4.5, "Campus ambassador banner text contrast");
      await page.locator(".priority-article-content .guide-html").evaluate(prose => {
        const banner = document.createElement("section");
        banner.className = "blog-html-cta";
        banner.innerHTML = '<h2>Apply</h2><p><strong>Important</strong> <em>application details</em></p>' +
          '<a href="#guide-section-2">Read more</a><a class="blog-html-button" href="#guide-section-2"><strong>Get started</strong></a>';
        prose.append(banner);
      });
      const generated = page.locator(".blog-html-cta");
      assert.ok(await readingBannerContrast(generated) >= 4.5, "Generated guide banner text contrast");
      for (const banner of [existing, generated]) {
        const button = banner.locator(".blog-html-button, .priority-reading-body-action");
        assert.ok((await button.boundingBox())?.height >= 44, "Banner button must remain easy to tap");
      }
      await assertFits(page);
      assert.deepEqual(errors, []);
      console.log("PASS banners", width, "campus and generated guide");
      await page.close();
    }
    for (const relative of ["/tr/yildiz-teknik-university/", "/ar/national-defense-university/"]) {
      const { page, errors } = await openPage(relative, 1440);
      const hero = page.locator(".detail-university .detail-hero-card .detail-actions");
      await hero.waitFor({ state: "attached" });
      await page.addStyleTag({ content: ".detail-actions a { transition: none !important; }" });
      for (const width of [1440, 390, 320]) {
        await page.setViewportSize({ width, height: 800 });
        for (const dark of [false, true]) {
          await page.evaluate(value => document.documentElement.classList.toggle("dark", value), dark);
          // The imported university falls back to the advisor link when no catalogue payload exists.
          const actions = await page.locator(".detail-hero-card .detail-actions a:visible, .detail-mobile-actions .detail-actions a:visible").all();
          assert.ok(actions.length > 0, relative);
          for (const action of actions) {
            const ratio = await readingBannerContrast(action);
            assert.ok(ratio >= 4.5, `${relative} ${width} dark=${dark}: ${ratio.toFixed(2)}`);
            const box = await action.boundingBox();
            assert.ok(box && box.height >= 44 && box.x >= -2 && box.x + box.width <= width + 2, relative);
          }
          await assertFits(page);
        }
      }
      assert.deepEqual(errors, []);
      console.log("PASS shared detail CTA light/dark 1440+390+320", relative);
      await page.close();
    }
  }
  if (group === "outlines") {
    const { JSDOM } = requireApi("jsdom");
    let checked = 0;
    for (const [relative, entry] of Object.entries(routes)) {
      if (entry.kind !== "page") continue;
      const content = await readFile(path.join(archive, entry.file), "utf8");
      const marker = content.match(/<script\b[^>]*\bid="staging-imported-page"[^>]*>([\s\S]*?)<\/script>/)?.[1];
      if (!marker) continue;
      const data = JSON.parse(marker);
      if (data.priorityArticle || !["guide", "blog"].includes(data.kind)) continue;
      const { window } = new JSDOM(content);
      const h2Count = window.document.querySelectorAll("[data-imported-content] h2").length;
      window.close();
      if (h2Count < 2) continue;
      for (const width of [1440, 390]) {
        const { page, errors } = await openPage(relative, width);
        await page.locator(".inner-guide-article .guide-html:not([data-imported-content])").first().waitFor();
        const links = await page.locator(".guide-contents a").evaluateAll(items => items.map(link => {
          const id = link.getAttribute("href").slice(1);
          const target = document.getElementById(id);
          return { title: link.textContent, tag: target?.tagName, position: Array.from(document.querySelectorAll(".guide-html h2")).indexOf(target) + 1 };
        }));
        assert.ok(links.length === 0 || (links.length >= 2 && links.length <= 6), relative);
        assert.equal(new Set(links.map(item => item.title.normalize("NFKC").toLowerCase())).size, links.length, relative);
        assert.ok(links.every(item => item.tag === "H2" && item.position > 0), relative);
        if (relative.endsWith("/kampus-elcisi/")) {
          assert.deepEqual(links.map(item => item.position), [2, 3, 11, 14, 15, 16], relative);
        }
        await assertFits(page);
        assert.deepEqual(errors, []);
        checked++;
        console.log("PASS outline", width, relative, links.length);
        await page.close();
      }
    }
    assert.ok(checked >= 28, "Expected remaining guide and blog pages in the candidate archive");
    console.log("PASS additional outline viewports", checked);
  }
  for (const width of group === "all" || group === "core" ? [1440, 390] : []) {
    const { page, errors } = await openPage("/en/study-resources/?seo=pass", width);
    const search = page.getByRole("searchbox", { name: "Search pages" });
    const cards = page.locator(".imported-directory-card");
    await search.waitFor();
    await page.waitForURL("**/study-resources/");
    assert.ok(await page.locator(".imported-directory-featured a").count() >= 2);
    assert.equal(await page.getByRole("combobox").count(), 2);
    assert.equal(await page.getByText(/Checks passed|SEO status/i).count(), 0);
    assert.equal(await page.locator('a[href*="#seo-quality"]').count(), 0);
    assert.equal(await cards.count(), 24);
    const cols = await page.locator(".imported-directory-cards").evaluate(e => getComputedStyle(e).gridTemplateColumns.split(" ").length);
    assert.equal(cols, width < 580 ? 1 : 3);
    await page.getByRole("button", { name: "Next", exact: true }).click();
    await page.waitForURL("**/study-resources/?page=2");
    await page.getByRole("button", { name: "Previous", exact: true }).click();
    await page.waitForURL("**/study-resources/");
    await search.fill("TÖMER");
    assert.equal(await page.locator(".imported-directory-featured").count(), 0);
    await page.getByRole("combobox", { name: /Page type/ }).selectOption("guide");
    await page.getByRole("combobox", { name: /Page language/ }).selectOption("en");
    await page.locator('.imported-directory-card a[href="/en/tomer/"]').waitFor();
    assert.ok(await cards.count() > 0 && await cards.count() < 24);
    await page.getByRole("button", { name: "Clear filters" }).click();
    assert.equal(await search.inputValue(), "");
    assert.equal(await cards.count(), 24);
    await assertFits(page);
    assert.deepEqual(errors, []);
    console.log("PASS", width, "New Pages cards, search, filters, clear, pagination");
    await page.close();

    const guide = await openPage("/ru/yos/", width);
    const body = guide.page.locator(".priority-article-content");
    const imgs = body.locator(".guide-html > img");
    await body.waitFor();
    assert.ok(await imgs.count() > 3);
    const gap = await imgs.evaluateAll(elements => Math.max(...elements.map(el => el.getBoundingClientRect().height)));
    assert.ok(gap <= 136, "Consecutive guide graphics are still oversized");
    await guide.page.locator(".priority-article-outline a[href='#guide-section-2']").click();
    await guide.page.waitForURL("**/#guide-section-2");
    assert.equal(await guide.page.locator("#guide-section-2").count(), 1);
    await assertFits(guide.page);
    assert.deepEqual(guide.errors, []);
    console.log("PASS", width, "Russian guide media, contents and section targets");
    await guide.page.close();
  }

  const samples = [
    ["/tr/study-resources/", ".imported-directory-card", "tr"],
    ["/tr/kampus-elcisi/", ".priority-article-faq", "tr"],
    ["/en/ales/", ".priority-article-content", "en"],
    ["/fr/student-visa-and-acceptance-letter/", "main h1", "fr"],
    ["/fr/possibilites-demploi-pour-les-etudiants-etrangers-en-turquie/", "main h1", "fr"],
    ["/ar/act-exam/", ".inner-guide-cover img", "ar"],
    ["/ar/service/airport-transfer/", ".sd-detail-cover", "ar"],
    ["/az/azerbaijan-polytechnic-university/", "main h1", "az"],
    ["/ar/national-defense-university/", "main h1", "ar"],
    ["/tr/yildiz-teknik-university/", "main h1", "tr"],
  ];
  for (const [relative, selector, locale] of samples) {
    const sampleGroup = selector === "main h1" && locale !== "fr" ? "universities" : "resources";
    if (group !== "all" && group !== sampleGroup) continue;
    const { page, errors } = await openPage(relative, 390);
    await page.locator(selector).first().waitFor();
    await page.locator(".public-site-header").waitFor();
    assert.equal(await page.locator("html").getAttribute("lang"), locale);
    if (selector.endsWith("img") || selector === ".sd-detail-cover") {
      const image = page.locator(selector).first();
      await image.waitFor();
      assert.equal(await image.evaluate(el => getComputedStyle(el).objectFit), "contain");
      await page.setViewportSize({ width: 320, height: 800 });
      await assertFits(page);
      assert.ok((await image.boundingBox()).height <= 290);
    }
    if (selector === ".sd-detail-cover") {
      const article = await page.locator(".sd-service-main").boundingBox();
      const sidebar = await page.locator(".sd-service-sidebar").boundingBox();
      assert.ok(article.y < sidebar.y, "Service article should precede the sidebar on mobile");
    }
    if (relative === "/tr/kampus-elcisi/") {
      const first = page.locator(".priority-article-faq").first();
      const answer = first.locator(":scope > :not(summary)").first();
      if (await first.getAttribute("open") !== null) await first.locator("summary").click();
      assert.equal(await answer.isVisible(), false);
      await first.locator("summary").click();
      assert.equal(await answer.isVisible(), true);
    }
    await assertFits(page);
    assert.deepEqual(errors, []);
    console.log("PASS mobile imported", relative);
    await page.close();
  }

  if (group === "all" || group === "priority") {
    const redesigned = [];
    for (const [relative, entry] of Object.entries(routes)) {
      if (entry.kind !== "page") continue;
      const document = await readFile(path.join(archive, entry.file), "utf8");
      if (document.includes("data-reading-treatment=")) redesigned.push(relative);
    }
    assert.equal(redesigned.length, 20);

    for (const relative of redesigned) {
      const { page, errors } = await openPage(relative, 1440);
      await page.locator(".public-site-header").waitFor();
      const hero = page.locator(".priority-reading-feature");
      const jump = page.locator(".priority-reading-jump");
      const article = page.locator(".priority-article-content");
      const outlineLinks = await page.locator(".priority-article-outline a").evaluateAll(
        links => links.map(link => ({ href: link.getAttribute("href"), title: link.textContent.trim() })),
      );
      assert.ok(outlineLinks.length <= 6, `Too many outline links on ${relative}`);
      assert.equal(new Set(outlineLinks.map(link => link.title.toLowerCase())).size, outlineLinks.length);
      for (const link of outlineLinks) {
        assert.equal(await article.locator(`[id="${link.href.slice(1)}"]`).count(), 1);
      }
      if (relative === "/tr/kampus-elcisi/") {
        assert.deepEqual(outlineLinks.map(link => link.href),
          [2, 6, 14, 17, 22, 23].map(index => `#guide-section-${index}`));
      }
      if (/^\/(az|en|fr)\/yos\/$/.test(relative)) {
        assert.equal(outlineLinks.length, 6);
        assert.ok(outlineLinks.every(link => !/^(Turkish|English|German|French|Russian|Arabic)$/i.test(link.title)));
      }
      assert.equal(await hero.locator("h1").count(), 1);
      assert.ok(await hero.locator(".priority-article-intro p").isVisible());
      assert.ok(await article.isVisible());
      assert.equal(await page.locator("#seo-quality").count(), 0);
      assert.equal(await page.locator('[data-imported-reading-seo]').count(), 0);
      assert.match(await page.locator('meta[name="robots"]').getAttribute("content"), /noindex/);
      assert.equal(await page.locator('link[rel="canonical"]').count(), 1);
      const anchors = await jump.locator("a").evaluateAll(links => links.map(link => link.getAttribute("href")));
      assert.ok(anchors.length > 0 && anchors.length <= 4);
      assert.equal(new Set(anchors).size, anchors.length);
      for (const anchor of anchors) {
        assert.equal(await page.locator(`[id="${anchor.slice(1)}"]`).count(), 1);
      }
      if (relative === "/tr/kampus-elcisi/") {
        const steps = article.locator('[data-reading-cards="steps"]');
        assert.equal(await steps.evaluate(el => getComputedStyle(el).gridTemplateColumns.split(" ").length), 2);
      }
      await assertFits(page);
      await page.setViewportSize({ width: 390, height: 800 });
      await assertFits(page);
      if (relative === "/tr/kampus-elcisi/") {
        const bodyCards = article.locator("[data-reading-card]");
        assert.equal(await bodyCards.count(), 18);
        const steps = article.locator('[data-reading-cards="steps"]');
        assert.equal(await steps.locator(":scope > li").count(), 4);
        assert.equal(await steps.evaluate(el => getComputedStyle(el).gridTemplateColumns.split(" ").length), 1);
        const faq = article.locator(".priority-article-faq").first();
        assert.equal(await faq.getAttribute("open"), null);
        const answer = faq.locator(":scope > :not(summary)").first();
        assert.equal(await answer.isVisible(), false);
        await faq.locator("summary").click();
        assert.equal(await answer.isVisible(), true);
        assert.equal(await article.locator(".priority-reading-body-action").getAttribute("href"),
          await hero.locator(".priority-article-action").getAttribute("href"));
      }
      await jump.locator("a").first().click();
      assert.equal(new URL(page.url()).hash, anchors[0]);
      assert.deepEqual(errors, []);
      console.log("PASS priority 1440+390", relative);
      await page.close();
    }
  }
} finally {
  await browser.close();
}
