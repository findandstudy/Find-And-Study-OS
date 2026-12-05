// Real built UI with synthetic intercepted API only. No external requests or business writes.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import path from "node:path";
const { chromium } = createRequire(new URL("../../api-server/package.json", import.meta.url))("playwright-core");
const root = path.resolve(fileURLToPath(new URL("../dist/public/", import.meta.url)));
const server = createServer(async (req, res) => {
  try {
    const pathname = new URL(req.url, "http://localhost").pathname;
    const target = path.resolve(root, path.extname(pathname) ? pathname.slice(1) : "index.html");
    if (!target.startsWith(root + path.sep)) { res.writeHead(404).end(); return; }
    res.setHeader("Content-Type", ({ ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".png": "image/png" })[path.extname(target)] || "text/html");
    res.end(await readFile(target));
  } catch { res.writeHead(404).end(); }
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || "/usr/bin/chromium" });
await mkdir("/tmp/course-finder-nationality-browser", { recursive: true });
const countries = [{ code: "PK", name: "Pakistan" }, { code: "TR", name: "Türkiye" }];
const program = { id: 101, name: "TEST Nationality Engineering", universityId: 201, universityName: "TEST Nationality University", country: "Türkiye", city: "Istanbul", degree: "Bachelor", language: "English", duration: "4 Years", tuitionFee: 10000, discountedFee: null, currency: "USD", feeType: "Per Year", universityType: "Private", universityStatus: "open", scholarship: 0, intakes: "September", tuition: { status: "unverified", amount: null, currency: null } };
const facets = { countries: ["Türkiye"], cities: ["Istanbul"], universityTypes: ["Private"], universities: [{ id: 201, name: program.universityName }], degrees: ["Bachelor"], languages: ["English"], fields: [], feeRange: { min: 10000, max: 10000 } };
try {
  for (const [role, locale, width, known] of [[null, "en", 1440, false], ["student", "tr", 390, true], ["agent", "ar", 390, false]]) {
    const page = await browser.newPage({ viewport: { width, height: 950 } });
    const errors = [], writes = [], reads = [];
    page.setDefaultTimeout(15000);
    page.on("pageerror", error => errors.push(error.message));
    await page.addInitScript(lang => localStorage.setItem("edcons_lang", lang), locale);
    await page.route("**/*", async route => {
      const url = new URL(route.request().url()), method = route.request().method();
      if (url.origin !== base) { await route.abort(); return; }
      if (!url.pathname.startsWith("/api/")) { await route.continue(); return; }
      let body = [], status = 200;
      if (url.pathname === "/api/auth/me") {
        if (role) body = { id: 987654, role, firstName: "SYNTHETIC", lastName: "NATIONALITY", email: "nat-browser@findandstudy.com", language: locale, isActive: true, emailVerified: true, permissions: [] };
        else { status = 401; body = { error: "Unauthorized" }; }
      } else if (url.pathname === "/api/course-finder/applicant-context") body = { schemaVersion: 1, authorizationEffect: "NONE", countries, nationalityCode: known ? "PK" : null, source: known ? "student" : "missing" };
      else if (url.pathname === "/api/course-finder" || url.pathname === "/api/course-finder/filters") {
        reads.push(url.searchParams);
        assert.equal(url.searchParams.get("applicationSearch"), "1");
        assert.equal(url.searchParams.get("nationalityCode"), "PK");
        body = url.pathname.endsWith("/filters") ? facets : { data: [program], meta: { total: 1, page: 1, limit: 24, totalPages: 1 } };
      } else if (url.pathname === "/api/students/me") body = { id: 999, userId: 987654, firstName: "SYNTHETIC", lastName: "NATIONALITY", nationality: "Pakistani" };
      else if (url.pathname === "/api/settings/available-years") body = { years: [2026] };
      else if (url.pathname === "/api/notification-preferences") body = { preferences: { popup: false } };
      else if (url.pathname.endsWith("/events")) { await route.fulfill({ status: 200, contentType: "text/event-stream", body: ": synthetic\n\n" }); return; }
      else if (method !== "GET") {
        if (["/api/activity/session/start", "/api/activity/event", "/api/activity/page-visit", "/api/activity/heartbeat"].includes(url.pathname)) body = { id: 1, sessionId: 1 };
        else { writes.push(`${method} ${url.pathname}`); status = 405; }
      }
      await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    });
    await page.goto(base + (role ? `/${role}/course-finder` : `/${locale}/programs`));
    const nationality = page.locator("[data-applicant-nationality] select");
    await nationality.waitFor();
    if (known) { await page.waitForFunction(() => document.querySelector("[data-applicant-nationality] select")?.value === "PK"); assert.equal(await nationality.isDisabled(), true); }
    else { assert.equal(reads.length, 0, "no applicant search before nationality"); await nationality.selectOption("PK"); }
    await page.getByText(program.name, { exact: true }).first().waitFor();
    assert.ok(reads.length > 0);
    if (!known) {
      await nationality.selectOption("");
      await page.waitForFunction(() => !document.body.textContent.includes("TEST Nationality Engineering"));
      await nationality.selectOption("PK");
      await page.getByText(program.name, { exact: true }).first().waitFor();
    }
    assert.deepEqual(errors, []); assert.deepEqual(writes, []);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${role ?? "public"} overflow`);
    await page.screenshot({ path: `/tmp/course-finder-nationality-browser/${role ?? "public"}-${locale}-${width}.png`, fullPage: true });
    console.log(JSON.stringify({ role: role ?? "public", locale, width, mandatoryNationality: true, knownNationalityReused: known, businessWrites: 0, errors }));
    await page.close();
  }
  // HTML is produced by the real widget route in the guarded PostgreSQL suite,
  // not a separately maintained copy of its JavaScript or markup.
  const widgetHtml = await readFile("/tmp/nationality-search-widget.html", "utf8");
  const widgetPage = await browser.newPage({ viewport: { width: 390, height: 950 } });
  const widgetErrors = [], widgetSearches = [];
  widgetPage.on("pageerror", error => widgetErrors.push(error.message));
  await widgetPage.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.origin === base && url.pathname === "/widget-fixture") {
      await route.fulfill({ status: 200, contentType: "text/html", body: widgetHtml }); return;
    }
    let body;
    if (url.pathname.endsWith("/config")) body = { mode: "course_finder", presetFilters: {}, lockedFilters: [], hiddenFilters: [] };
    else if (url.pathname.endsWith("/applicant-context")) body = { schemaVersion: 1, authorizationEffect: "NONE", countries, nationalityCode: null, source: "missing" };
    else if (url.pathname.endsWith("/programs") || url.pathname.endsWith("/filters")) {
      widgetSearches.push(url.searchParams);
      assert.equal(url.searchParams.get("nationalityCode"), "PK");
      body = url.pathname.endsWith("/filters") ? facets : { data: [program], meta: { total: 1, page: 1, totalPages: 1 } };
    } else { await route.abort(); return; }
    assert.equal(route.request().method(), "GET");
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
  });
  await widgetPage.goto(base + "/widget-fixture");
  await widgetPage.locator("#ew-f-nationality").waitFor();
  assert.equal(widgetSearches.length, 0, "widget must not query options before nationality");
  await widgetPage.locator("#ew-f-nationality").selectOption("PK");
  await widgetPage.getByText(program.name, { exact: true }).first().waitFor();
  assert.deepEqual(widgetErrors, []);
  assert.ok(await widgetPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await widgetPage.screenshot({ path: "/tmp/course-finder-nationality-browser/widget-en-390.png", fullPage: true });
  console.log(JSON.stringify({ role: "generated-widget", width: 390, mandatoryNationality: true, externalRequests: 0, businessWrites: 0, errors: widgetErrors }));
  await widgetPage.close();
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }
