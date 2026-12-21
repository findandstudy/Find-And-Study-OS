import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

const require = createRequire(import.meta.url);
const xlsx = require("xlsx");
const { chromium } = createRequire(new URL("../../api-server/package.json", import.meta.url))("playwright-core");
const origin = "http://127.0.0.1:4182";
const root = path.resolve(fileURLToPath(new URL("../dist/public/", import.meta.url)));
const longUniversity = "Fictional International University of Applied Sciences and Advanced Research";
const longCountry = "FictionalFederationOfInternationalResearchAndAppliedScienceRegions";
const programs = [
  { id: 11, name: "Fictional Business", fullProgramServiceFee: 0 },
  { id: 22, name: "Fictional Design", fullProgramServiceFee: 275 },
  { id: 33, name: "Fictional Engineering", fullProgramServiceFee: 600 },
].map(program => ({ ...program, universityId: 7, universityName: "Fictional University", tuitionFee: 3500, currency: "USD", isActive: true }));
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || "/usr/bin/chromium" });

async function verify(selection, viewport, checkScholarship = false) {
  const page = await browser.newPage({ acceptDownloads: true, serviceWorkers: "block", viewport });
  const exportRequests = [];
  const listRequests = [];
  const edits = [];
  const importRequests = [];
  let pricing = { tuitionFee: 3500, discountedFee: 2500, scholarship: 12 };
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
    if (url.pathname.endsWith("/events")) return route.fulfill({ contentType: "text/event-stream", body: ": synthetic\n\n" });
    let data = [];
    if (url.pathname === "/api/auth/me") data = {
      id: 1, role: "super_admin", firstName: "Synthetic", lastName: "User", email: "catalogue@example.invalid",
      language: "en", isActive: true, emailVerified: true, permissions: [],
    };
    if (url.pathname === "/api/settings/available-years") data = { years: [2026] };
    if (url.pathname === "/api/settings/client") data = { companyName: "Fictional" };
    if (url.pathname === "/api/notification-preferences") data = { preferences: { popup: false } };
    if (url.pathname === "/api/universities/options") data = { data: [{ id: 7, name: longUniversity }] };
    if (url.pathname === "/api/catalog-options") data = { grouped: {
      degree: [{ value: "Bachelor", isActive: true }],
      field: [{ value: "Business", isActive: true }],
      language: [{ value: "English", isActive: true }],
    } };
    const programDetail = request.method() === "GET" && url.pathname.match(/^\/api\/programs\/(\d+)$/);
    if (programDetail) data = programs.find(row => row.id === Number(programDetail[1])) ?? {};
    if (url.pathname === "/api/countries") data = { data: [{ id: 1, name: longCountry }], meta: { total: 1 } };
    if (checkScholarship && url.pathname === "/api/programs/11" && request.method() === "PATCH") {
      const { tuitionFee, discountedFee, scholarship, quota } = request.postDataJSON();
      const changes = Object.fromEntries(Object.entries({ tuitionFee, discountedFee, scholarship, quota }).filter(([, value]) => value !== undefined));
      pricing = { ...pricing, ...changes };
      edits.push(changes);
      return route.fulfill({ json: { ...programs[0], ...pricing } });
    }
    if (checkScholarship && request.method() === "POST" && ["/api/programs/bulk/preview", "/api/programs/bulk"].includes(url.pathname)) {
      importRequests.push({ rows: request.postDataJSON(), revision: request.headers()["x-program-import-preview"] });
      return route.fulfill({ json: url.pathname.endsWith("/preview")
        ? { summary: { add: 0, update: 1, error: 0 }, canImport: true, revision: "fixture-revision",
          rows: [{ row: 2, action: "update", program: programs[0].name, university: programs[0].universityName, currency: "USD", errors: [] }] }
        : { inserted: 0, updated: 1, errors: [] } });
    }
    if (url.pathname === "/api/programs") {
      const currentPrograms = checkScholarship ? [{ ...programs[0], ...pricing }, ...programs.slice(1)] : programs;
      const rawIds = url.searchParams.get("ids");
      if (rawIds != null) {
        const ids = rawIds.split(",").map(Number);
        exportRequests.push([...url.searchParams.entries()]);
        data = { data: currentPrograms.filter(row => ids.includes(row.id)), meta: { total: ids.length } };
      } else {
        if (url.searchParams.get("limit") !== "30") {
          exportRequests.push([...url.searchParams.entries()]);
          return route.fulfill({ status: 400, json: { error: "Unscoped export request" } });
        }
        listRequests.push(Object.fromEntries(url.searchParams));
        data = {
          data: currentPrograms,
          meta: { total: 152834, totalPages: 5095, page: 1, limit: 30 },
        };
      }
    }
    return route.fulfill({ json: data });
  });

  const browserErrors = [];
  page.on("pageerror", error => browserErrors.push(error.message));
  page.on("console", message => { if (message.type() === "error") browserErrors.push(message.text().slice(0, 400)); });
  page.on("requestfailed", request => browserErrors.push(new URL(request.url()).pathname + " " + request.failure()?.errorText));
  page.setDefaultTimeout(10000);
  try {
    await page.goto(origin + "/admin/catalog");
    await page.getByRole("tab", { name: "Programs", exact: true }).click();
    if (checkScholarship) {
      const dialog = page.getByRole("dialog");
      const tuition = dialog.locator("#catalog-program-tuition");
      const discount = dialog.locator("#catalog-program-discounted-fee");
      const scholarship = dialog.getByLabel("Scholarship", { exact: true });
      async function openEditor() {
        await page.getByRole("button", { name: "Actions · Fictional Business", exact: true }).click();
        await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
        await scholarship.waitFor();
      }
      async function saveEditor() {
        await dialog.getByRole("button", { name: "Save", exact: true }).click();
        await dialog.waitFor({ state: "hidden" });
      }
      await openEditor();
      assert.equal(await scholarship.getAttribute("readonly"), "");
      assert.equal(await scholarship.inputValue(), "12");
      await tuition.fill("3600");
      assert.equal(await scholarship.inputValue(), "1100");
      await tuition.fill("3500");
      assert.equal(await scholarship.inputValue(), "12");
      await dialog.getByText("Quota", { exact: true }).locator("..").locator("input").fill("17");
      await saveEditor();
      await openEditor();
      assert.equal(await scholarship.inputValue(), "12");
      await tuition.fill("4000.50");
      assert.equal(await scholarship.inputValue(), "1500.5");
      await saveEditor();
      await openEditor();
      assert.equal(await scholarship.inputValue(), "1500.5");
      assert.equal(await discount.inputValue(), "2500");
      await discount.fill("0");
      assert.equal(await scholarship.inputValue(), "4000.5");
      await discount.fill("4000.50");
      assert.equal(await scholarship.inputValue(), "0");
      await discount.fill("4100");
      assert.equal(await scholarship.inputValue(), "");
      await discount.fill("2800.20");
      assert.equal(await scholarship.inputValue(), "1200.3");
      await saveEditor();

      await page.getByRole("checkbox", { name: "Select row Fictional Business", exact: true }).check();
      const [download] = await Promise.all([
        page.waitForEvent("download"),
        page.getByRole("button", { name: "Export Selected (1)", exact: true }).click(),
      ]);
      const file = await readFile(await download.path());
      const workbook = xlsx.read(file);
      const [row] = xlsx.utils.sheet_to_json(workbook.Sheets.Programs);
      assert.deepEqual([row["Tuition Fee"], row["Discounted Fee"], row.Scholarship], [4000.5, 2800.2, 1200.3]);
      await page.getByRole("button", { name: "Import Excel / CSV", exact: true }).click();
      await dialog.locator("input[type=file]").setInputFiles({
        name: "synthetic-programs.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: file,
      });
      const confirmed = page.waitForResponse(response => new URL(response.url()).pathname === "/api/programs/bulk" && response.ok());
      await dialog.getByRole("button", { name: /confirm.*import|onayla ve içe aktar/i }).click();
      await confirmed;
      assert.equal(importRequests.length, 2);
      assert.equal(importRequests[1].revision, "fixture-revision");
      assert.deepEqual(importRequests[0].rows, importRequests[1].rows);
      const imported = importRequests[1].rows[0];
      assert.deepEqual([imported["Tuition Fee"], imported["Discounted Fee"], imported.Scholarship], ["4000.5", "2800.2", "1200.3"]);
      await dialog.press("Escape");
      await dialog.waitFor({ state: "hidden" });

      await openEditor();
      assert.equal(await scholarship.inputValue(), "1200.3");
      await tuition.clear();
      assert.equal(await scholarship.inputValue(), "");
      await saveEditor();
      assert.deepEqual(edits.map(({ quota, ...prices }) => prices), [
        {},
        { tuitionFee: 4000.5, discountedFee: 2500, scholarship: 1500.5 },
        { tuitionFee: 4000.5, discountedFee: 2800.2, scholarship: 1200.3 },
        { tuitionFee: null, discountedFee: 2800.2, scholarship: null },
      ]);
      assert.equal(edits[0].quota, 17);
      console.log("PASS separate scholarship saves and selected XLSX export/import round trip");
      return;
    }
    if (!selection) {
      async function assertWrapped(locator) {
        assert.equal(await locator.evaluate(element => {
          const style = getComputedStyle(element);
          return element.scrollWidth <= element.clientWidth + 1
            && element.getBoundingClientRect().height > parseFloat(style.lineHeight) * 1.5;
        }), true);
      }
      async function assertInsideViewport(locator) {
        assert.equal(await locator.evaluate(element => {
          const rect = element.getBoundingClientRect();
          return rect.left >= 0 && rect.right <= document.documentElement.clientWidth;
        }), true);
      }
      const toolbar = page.getByTestId("program-catalog-filters");
      await toolbar.getByRole("button", { name: "University · All Universities", exact: true }).click();
      const universityOption = page.getByRole("button", { name: longUniversity, exact: true });
      await universityOption.waitFor();
      await assertInsideViewport(universityOption);
      await assertWrapped(universityOption.locator("span").first());
      await universityOption.click();
      await assertWrapped(toolbar.getByRole("button", { name: "University · " + longUniversity, exact: true }).locator("span").first());
      await page.getByRole("button", { name: "Filter · Language", exact: true }).click();
      await Promise.all([
        page.waitForResponse(response => new URL(response.url()).searchParams.get("language") === "English"),
        page.getByRole("dialog", { name: "Language", exact: true }).getByRole("button", { name: "English", exact: true }).click(),
      ]);
      assert.equal(await toolbar.getByRole("button", { name: "Language · English", exact: true }).isVisible(), true);
      const applied = toolbar.getByRole("button", { name: "Clear filters · Language · English", exact: true });
      await applied.click();
      await page.getByRole("button", { name: "Filter · Fee", exact: true }).click();
      assert.equal(await toolbar.locator("details").getAttribute("open"), "");
      assert.equal(await toolbar.getByRole("spinbutton").first().isDisabled(), true);

      const country = page.getByRole("combobox", { name: "Country", exact: true });
      await country.press("Space");
      const countryOption = page.getByRole("option", { name: longCountry, exact: true });
      await countryOption.waitFor();
      await assertInsideViewport(page.getByRole("listbox"));
      await assertWrapped(countryOption.locator("span").last());
      await countryOption.focus();
      await countryOption.press("Enter");
      await assertWrapped(country.locator("span").first());
      assert.equal(listRequests.some(request => request.country === longCountry), false);
      await Promise.all([
        page.waitForResponse(response => new URL(response.url()).searchParams.get("country") === longCountry),
        page.getByRole("button", { name: "Apply filters", exact: true }).click(),
      ]);
      await toolbar.locator("form").getByRole("button", { name: "Clear filters", exact: true }).click();
      assert.equal((await country.innerText()).trim(), "All");
      await toolbar.getByTestId("program-clear-filters").click();
      assert.equal(await toolbar.getByTestId("program-clear-filters").isVisible(), false);
      await page.getByRole("tab", { name: "Options", exact: true }).click();
      await page.getByText("Advanced filters", { exact: true }).click();
      const order = page.getByRole("combobox", { name: "Order", exact: true });
      await order.press("Space");
      await page.getByRole("option", { name: "Name (A–Z)", exact: true }).click();
      assert.equal((await order.innerText()).trim(), "Name (A–Z)");
      console.log("PASS catalogue dropdowns:", viewport.width, "px, label wrapping, keyboard, apply and clear");
      return;
    }
    for (const program of selection) await page.getByRole("checkbox", { name: "Select row " + program.name, exact: true }).click();
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("button", { name: "Export Selected (" + selection.length + ")", exact: true }).click(),
    ]);
    const workbook = xlsx.read(await readFile(await download.path()));
    const data = xlsx.utils.sheet_to_json(workbook.Sheets.Programs);
    assert.deepEqual(data.map(row => [row.Program, row["Full Service Fee"]]), selection.map(row => [row.name, row.fullProgramServiceFee]));
    assert.deepEqual(exportRequests, [[["ids", selection.map(row => row.id).join(",")], ["limit", String(selection.length)]]]);
    console.log("PASS unfiltered selected XLSX:", selection.length, "rows, one scoped request");
    const [proposal] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("button", { name: "Download selected PDF (" + selection.length + ")", exact: true }).click(),
    ]);
    const pdfTask = getDocument({ data: new Uint8Array(await readFile(await proposal.path())), useSystemFonts: true });
    try {
      const pdf = await pdfTask.promise;
      const pages = [];
      for (let index = 1; index <= pdf.numPages; index++) {
        const content = await (await pdf.getPage(index)).getTextContent();
        pages.push(content.items.map(item => item.str || "").join(" "));
      }
      const exported = pages.join(" ");
      for (const program of programs) assert.equal(exported.includes(program.name), selection.includes(program), program.name);
    } finally { await pdfTask.destroy(); }
    console.log("PASS selected proposal PDF:", selection.length, "rows");
  } catch (error) {
    const details = page.getByRole("button", { name: "Technical details" });
    if (await details.isVisible()) await details.click();
    console.error(page.url(), browserErrors, (await page.locator("body").textContent())?.slice(-1800));
    throw error;
  } finally {
    await page.close();
  }
}

try {
  await verify([programs[1]]);
  await verify([programs[2], programs[0]]);
  await verify(null, { width: 1440, height: 900 });
  await verify(null, { width: 375, height: 812 });
  await verify(null, { width: 1440, height: 900 }, true);
} finally {
  await browser.close();
}
