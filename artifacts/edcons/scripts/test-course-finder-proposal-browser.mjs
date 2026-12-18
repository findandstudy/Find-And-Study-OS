// Exercise the built UI, including the real downloaded file. All APIs are
// synthetic. The browser never connects to a server, account or integration.
import assert from "node:assert/strict";
import { readFile, mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

const { chromium } = createRequire(new URL("../../api-server/package.json", import.meta.url))("playwright-core");
const base = "http://127.0.0.1:4182";
const root = path.resolve(fileURLToPath(new URL("../dist/public/", import.meta.url)));
const university = "Example University";
const program = { name: "Business", universityName: university, universityId: 7, degree: "Bachelor",
  language: "English", universityType: "Private", universityStatus: "open", tuitionFee: 5000,
  feeType: "Per Year", currency: "USD", serviceFeeAmount: 250 };
const facets = { countries: [], cities: [], universityTypes: ["Private"], universities: [{ id: 7, name: university }],
  degrees: ["Bachelor"], languages: ["English"], fields: [], feeRange: { min: 5000, max: 5000 } };
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || "/usr/bin/chromium" });
const evidence = process.env.PROPOSAL_UI_EVIDENCE;
if (evidence) await mkdir(evidence, { recursive: true });

async function run(locale, width, mode, role = "super_admin", forced = false) {
  const messages = JSON.parse(await readFile(new URL("../src/lib/i18n/translations/" + locale + ".json", import.meta.url)));
  const ui = messages.proposalTools;
  const page = await browser.newPage({ viewport: { width, height: 915 }, serviceWorkers: "block" });
  const errors = [], writes = [], batches = [];
  const label = [role, locale, width, mode, forced].join("-");
  const shot = async kind => {
    if (evidence) await page.screenshot({ path: path.join(evidence, label + "-" + kind + ".png") });
  };
  page.on("pageerror", e => errors.push(e.message));
  page.setDefaultTimeout(12000);
  await page.addInitScript(({ locale, mode }) => {
    localStorage.setItem("edcons_lang", locale);
    localStorage.setItem("course-finder-view-mode", mode);
  }, { locale, mode });
  await page.route("**/*", async route => {
    const req = route.request(), url = new URL(req.url()), p = url.pathname;
    if (url.origin !== base) return route.abort();
    if (!p.startsWith("/api/")) {
      const ext = path.extname(p);
      const file = path.resolve(root, ext ? p.slice(1) : "index.html");
      if (!file.startsWith(root + path.sep)) return route.abort();
      try { return await route.fulfill({ path: file }); } catch { return route.abort(); }
    }
    if (p.endsWith("/events")) return route.fulfill({ contentType: "text/event-stream", body: ": test\\n\\n" });
    let body = [];
    if (req.method() !== "GET") {
      if (!p.startsWith("/api/activity/")) writes.push(req.method() + " " + p);
      body = { id: 1, sessionId: 1 };
    } else if (p === "/api/auth/me") body = { id: 86412, role, firstName: "Test", lastName: "Proposal",
      email: "proposal@example.invalid", language: locale, isActive: true, emailVerified: true, permissions: [] };
    else if (p === "/api/agents/me") body = { effectiveHideServiceFees: forced, companyName: "Test agency" };
    else if (p === "/api/course-finder/applicant-context") body = { source: "missing", countries: [{ code: "TR", name: "Turkey" }], nationalityCode: null };
    else if (p === "/api/course-finder/filters") body = facets;
    else if (p === "/api/course-finder") {
      const pageNumber = Number(url.searchParams.get("page")), limit = Number(url.searchParams.get("limit"));
      const total = url.searchParams.has("search") ? 2 : 148564;
      if (limit !== 24 && !url.searchParams.has("search")) batches.push([pageNumber, limit]);
      const start = (pageNumber - 1) * limit;
      body = { meta: { page: pageNumber, limit, total, totalPages: Math.ceil(total / limit) },
        data: Array.from({ length: Math.min(limit, total - start) }, (_, i) => ({
          ...program,
          ...(start + i === 0 ? { fullProgramTuitionFee: 18000, fullProgramServiceFee: 975 } : {}),
          id: start + i + 1, name: "Business " + (start + i + 1), currency: i === 1 ? "CAD" : "USD",
        })) };
    } else if (p === "/api/settings/client") body = { companyName: "Example" };
    else if (p === "/api/settings/available-years") body = { years: [2026] };
    else if (p === "/api/notification-preferences") body = { preferences: { popup: false } };
    else if (p.includes("/branding/logo")) return route.fulfill({ status: 404 });
    return route.fulfill({ json: body });
  });

  const button = name => page.getByRole("button", { name, exact: true });
  const toolbar = page.getByRole("group", { name: ui.download, exact: true });
  const adjust = toolbar.getByRole("button", { name: ui.adjust });
  const download = toolbar.getByRole("button", { name: ui.download });
  const dialog = page.getByRole("dialog");
  const input = dialog.getByRole("textbox");
  const clear = button(messages.teamPage.deselectAll);
  const readPdf = async () => {
    const [file] = await Promise.all([page.waitForEvent("download"), download.click()]);
    const task = getDocument({ data: new Uint8Array(await readFile(await file.path())), useSystemFonts: true });
    try {
      const pdf = await task.promise;
      const pages = [];
      for (let index = 1; index <= pdf.numPages; index++) {
        const content = await (await pdf.getPage(index)).getTextContent();
        pages.push(content.items.map(item => item.str || "").join(" "));
      }
      return pages.join("\n");
    } finally { await task.destroy(); }
  };
  try {
    await page.goto(base + "/" + (role === "super_admin" ? "staff" : role) + "/course-finder");
    await toolbar.waitFor();
    assert.equal(await download.isDisabled(), true);
    await button(ui.first.replace("{n}", "5000")).click();
    await toolbar.getByText(messages.common.selectedCount.replace("{n}", "5000"), { exact: true }).waitFor();
    assert.deepEqual(batches.sort((a, b) => a[0] - b[0]), Array.from({length:10}, (_,i)=>[i+1,500]));
    if (locale === "en" && role === "super_admin") {
      const text = await readPdf();
      assert.equal((text.match(/Service fee /g) ?? []).length, 5000);
      assert.equal(new Set([...text.matchAll(/Business (\d+)\b/g)].map(m => Number(m[1]))).size, 5000);
      assert.match(text, /Business 500\b/);
      assert.match(text, /Business 5000\b/);
      assert.doesNotMatch(text, /Business 5001\b/);
    }
    await clear.click();
    if (forced) {
      assert.equal(await page.getByText(/Full Service Fee/).count(), 0);
      await page.getByRole("checkbox", { name: /Business 1$/ }).click();
      assert.doesNotMatch(await readPdf(), /Service fee|Full Service Fee|First year|including visible fees/);
      await clear.click();
      assert.equal(await adjust.count(), 0);
      assert.equal(await toolbar.getByRole("switch").count(), 0);
    } else {
      if (locale === "en" && role === "super_admin") {
        await page.getByRole("checkbox", { name: /Business 1$/ }).click();
        await button(messages.common.next).click();
        await page.getByRole("checkbox", { name: /Business 25$/ }).click();
        assert.match(await download.innerText(), /\(2\)/);
        await button(messages.common.previous).click();
        await page.getByRole("checkbox", { name: /Business 1$/, checked: true }).waitFor();
      }
      await page.getByPlaceholder(messages.courseFinderPage.searchProgramsUniversities).fill("Business");
      await button(messages.common.selectAll + " (2)").click();
      await adjust.click();
      await input.fill("100001");
      assert.ok(await button(ui.apply).isDisabled());
      await input.fill("125");
      await dialog.getByText("$375", { exact: true }).waitFor();
      if (role === "super_admin") {
        await button("CAD").click();
        await button(ui.decrease).click();
        await input.fill("75");
        await dialog.getByText("CA$175", { exact: true }).waitFor();
      } else {
        assert.equal(await button(ui.decrease).count(), 0);
        await input.fill("-75");
        assert.ok(await button(ui.apply).isDisabled());
        await input.fill("125");
      }
      await shot("preview");
      assert.ok(await dialog.evaluate(el => {
        const rect = el.getBoundingClientRect();
        return rect.x >= -1 && rect.right <= innerWidth + 1 && rect.bottom <= innerHeight + 1;
      }), "dialog outside viewport");
      assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1), "dialog overflow");
      if (locale === "ar") assert.equal(await dialog.getAttribute("dir"), "rtl");
      await button(ui.apply).click();
      await dialog.waitFor({ state: "hidden" });
      await shot("selected");
      assert.ok(await toolbar.evaluate(el => el.scrollWidth <= el.clientWidth + 1), "toolbar overflow");
      if (locale === "en" && role === "super_admin") {
        await button("Grid view").click();
        await page.getByText("Full Program Tuition Fee", { exact: true }).first().waitFor();
        await page.getByText(/Full Service Fee.*975/).first().waitFor();
        await page.getByRole("checkbox", { name: /Business 1$/, checked: true }).waitFor();
        assert.match(await download.innerText(), /\(2\)/);
        await adjust.click();
        await input.fill("900");
        await button(messages.common.cancel).click();
        const text = await readPdf();
        assert.match(text, /Service fee \$375/);
        assert.match(text, /Service fee CA\$175/);
        assert.match(text, /Full Program Tuition Fee\s+\$18,000/);
        assert.match(text, /Full Service Fee\s+\$975/);
        assert.match(text, /applicant eligibility has not been checked/);
        assert.doesNotMatch(text, /\$1,150/);
        await toolbar.getByRole("switch").click();
        assert.equal(await adjust.isDisabled(), true);
        const hidden = await readPdf();
        assert.doesNotMatch(hidden, /Service fee|Full Service Fee|First year|incl. fees|including visible fees|\$375|\$175|\$975/);
        await toolbar.getByRole("switch").click();
        await adjust.click();
        assert.equal(await input.inputValue(), "");
        await input.fill("-1000");
        await dialog.getByText(ui.zero).waitFor();
        await button(messages.columnSettings.reset).click();
        assert.equal(await input.inputValue(), "");
        await button(messages.common.cancel).click();
        const original = await readPdf();
        assert.match(original, /Service fee \$250/);
        assert.match(original, /Service fee CA\$250/);
      }
      await clear.click();
    }
    assert.ok(await download.isDisabled());
    assert.deepEqual(errors, []);
    assert.deepEqual(writes, []);
    console.log("PASS", label);
  } catch (e) {
    await shot("failure");
    console.error("FAIL", label, errors, writes, (await toolbar.innerText({ timeout: 400 }).catch(() => "no toolbar")).slice(0, 200));
    throw e;
  } finally { await page.close(); }
}

try {
  await run("en", 1440, "list");
  await run("tr", 390, "grid");
  await run("fr", 360, "grid");
  await run("ar", 768, "grid");
  await run("en", 1024, "grid", "agent");
  await run("en", 1024, "grid", "agent", true);
} finally { await browser.close(); }
