import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const { chromium } = createRequire(new URL("../../api-server/package.json", import.meta.url))("playwright-core");
const origin = "http://127.0.0.1:4182";
const root = path.resolve(fileURLToPath(new URL("../dist/public/", import.meta.url)));
const routePath = "/en/universities/fictional-institute";
const instituteId = 301;
const longWord = "InterdisciplinaryInternationalProgrammeOfAppliedScienceAndTechnology".repeat(2);
const fixtures = [
  { key: "level", facet: "degrees", placeholder: "All Levels", values: [`Degree A ${longWord}`, `Degree B ${longWord}`] },
  { key: "language", facet: "languages", placeholder: "All Languages", values: [`Language A ${longWord}`, `Language B ${longWord}`] },
  { key: "field", facet: "fields", placeholder: "All Fields", values: [`Field A ${longWord}`, `Field B ${longWord}`] },
];
const institute = {
  id: instituteId, name: "Fictional Institute", country: "Fictional Country", city: "Fictional City",
  universityType: "Private", canonicalPath: routePath, isActive: true,
};
const program = {
  id: 501, name: "Fictional Programme", universityId: instituteId, universityName: institute.name,
  universityPath: routePath, degree: "Degree A", language: "Language A", field: "Field A",
  universityCountry: institute.country, universityCity: institute.city, universityType: institute.universityType,
  isActive: true, universityIsActive: true,
};
const facets = {
  countries: [institute.country], cities: [institute.city], universityTypes: [institute.universityType],
  universities: [{ id: instituteId, name: institute.name }], feeRange: { min: 1000, max: 5000 },
  ...Object.fromEntries(fixtures.map(({ facet, values }) => [facet, values])),
};
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || "/usr/bin/chromium" });

async function assertWrap(locator, expected) {
  const geometry = await locator.evaluate(element => {
    const range = document.createRange();
    range.selectNodeContents(element);
    return { label: element.textContent.trim(), width: element.clientWidth, needed: element.scrollWidth, lines: range.getClientRects().length };
  });
  assert.equal(geometry.label, expected);
  assert.ok(geometry.lines > 1 && geometry.needed <= geometry.width + 1, `Label clipped: ${JSON.stringify(geometry)}`);
}

async function verify(width, height) {
  const mobile = width < 480;
  const page = await browser.newPage({ viewport: { width, height }, isMobile: mobile, hasTouch: mobile, serviceWorkers: "block" });
  const errors = [];
  const writes = [];
  const requests = [];
  const endpoints = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(() => localStorage.setItem("edcons_lang", "en"));
  await page.route("**/*", async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith("/api/")) {
      const file = path.resolve(root, path.extname(url.pathname) ? url.pathname.slice(1) : "index.html");
      if (!file.startsWith(root + path.sep)) return route.abort();
      return route.fulfill({ path: file }).catch(() => route.abort());
    }
    if (request.method() !== "GET") {
      writes.push(url.pathname);
      return route.fulfill({ status: 405, json: {} });
    }
    endpoints.push(url.pathname);
    if (url.pathname === "/api/auth/me") return route.fulfill({ status: 401, json: {} });
    if (url.pathname === "/api/public/web/content-links") return route.fulfill({ json: { links: [] } });
    if (url.pathname === "/api/public/catalog/universities/fictional-institute") return route.fulfill({ json: {
      data: institute, programs: [program], meta: {
        programCount: 1, canonicalPath: routePath, alternatePaths: { en: routePath },
        indexable: true, requestedPathIsCanonical: true, programLinkPolicy: "PUBLISHED_INDEXABLE_ONLY",
      },
    } });
    if (["/api/course-finder", "/api/course-finder/filters"].includes(url.pathname)) {
      requests.push(Object.fromEntries(url.searchParams));
      return route.fulfill({ json: url.pathname.endsWith("/filters") ? facets : { data: [program], meta: { total: 1, totalPages: 1 } } });
    }
    return route.fulfill({ json: [] });
  });
  page.setDefaultTimeout(12000);
  try {
    await page.goto(origin + routePath);
    const programsSection = page.locator(".detail-university #programs");
    await programsSection.waitFor();
    await programsSection.scrollIntoViewIfNeeded();
    const catalog = page.locator(".university-program-browser");
    await catalog.getByText(program.name, { exact: true }).waitFor();
    await catalog.getByRole("button", { name: "More Filters", exact: true }).click();
    for (const { key, placeholder, values } of fixtures) {
      const trigger = catalog.getByRole("button", { name: placeholder, exact: true });
      await trigger.click();
      const menu = page.locator("[data-multi-select-menu]");
      const controls = await trigger.getAttribute("aria-controls");
      assert.ok(controls);
      const activeTrigger = catalog.locator(`button[aria-controls="${controls}"]`);
      for (const [index, label] of values.entries()) {
        const option = menu.getByRole("button", { name: label, exact: true });
        await assertWrap(option.locator("span").last(), label);
        await Promise.all([
          page.waitForResponse(response => {
            const url = new URL(response.url());
            return url.pathname === "/api/course-finder" && url.searchParams.get(key) === values.slice(0, index + 1).join(",");
          }),
          option.click(),
        ]);
        await assertWrap(activeTrigger.locator("span > span").first(), values.slice(0, index + 1).join(", "));
      }
      await menu.getByRole("button", { name: "Clear All Filters", exact: true }).click();
      await trigger.waitFor();
    }
    assert.ok(requests.length >= 12);
    for (const request of requests) {
      assert.equal(request.scope, "public");
      assert.equal(request.universityId, String(instituteId));
      assert.equal(request.detailUniversityId, String(instituteId));
      assert.equal(request.country, undefined);
      assert.equal(request.city, undefined);
    }
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    assert.deepEqual(errors, []);
    assert.deepEqual(writes, []);
    console.log(`PASS university detail ${width}px: all three menus, single and multiple selections, clearing and university scope`);
  } catch (error) {
    console.error({ width, endpoints: [...new Set(endpoints)], errors, headings: await page.getByRole("heading").allTextContents() });
    throw error;
  } finally {
    await page.close();
  }
}

try {
  await verify(1440, 900);
  await verify(375, 812);
} finally {
  await browser.close();
}
