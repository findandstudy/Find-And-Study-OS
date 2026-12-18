import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const require = createRequire(import.meta.url);
const xlsx = require("xlsx");
const { chromium } = createRequire(new URL("../../api-server/package.json", import.meta.url))("playwright-core");
const origin = "http://127.0.0.1:4182";
const root = path.resolve(fileURLToPath(new URL("../dist/public/", import.meta.url)));
const programs = [
  { id: 11, name: "Fictional Business", fullProgramServiceFee: 0 },
  { id: 22, name: "Fictional Design", fullProgramServiceFee: 275 },
  { id: 33, name: "Fictional Engineering", fullProgramServiceFee: 600 },
].map(program => ({ ...program, universityId: 7, universityName: "Fictional University", tuitionFee: 3500, currency: "USD", isActive: true }));
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || "/usr/bin/chromium" });

async function verify(selection) {
  const page = await browser.newPage({ acceptDownloads: true, serviceWorkers: "block" });
  const exportRequests = [];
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
    if (url.pathname === "/api/universities/options") data = { data: [{ id: 7, name: "Fictional University" }] };
    if (url.pathname === "/api/programs") {
      const rawIds = url.searchParams.get("ids");
      if (rawIds != null) {
        const ids = rawIds.split(",").map(Number);
        exportRequests.push([...url.searchParams.entries()]);
        data = { data: programs.filter(row => ids.includes(row.id)), meta: { total: ids.length } };
      } else {
        if (url.searchParams.get("limit") !== "30") {
          exportRequests.push([...url.searchParams.entries()]);
          return route.fulfill({ status: 400, json: { error: "Unscoped export request" } });
        }
        data = { data: programs, meta: { total: 152834, totalPages: 5095, page: 1, limit: 30 } };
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
} finally {
  await browser.close();
}
