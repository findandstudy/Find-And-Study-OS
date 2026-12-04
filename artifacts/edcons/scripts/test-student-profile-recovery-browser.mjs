// Real built UI, synthetic API fixtures only. No database, staging, Apply,
// provider, customer account, credential, or external network is accessed.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import path from "node:path";

const requireApi = createRequire(new URL("../../api-server/package.json", import.meta.url));
const { chromium } = requireApi("playwright-core");
const root = fileURLToPath(new URL("../dist/public/", import.meta.url));
const mime = { ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2" };
const server = createServer(async (req, res) => {
  try {
    const pathname = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
    const target = path.resolve(root, path.extname(pathname) ? pathname.slice(1) : "index.html");
    if (!target.startsWith(path.resolve(root) + path.sep)) { res.writeHead(404).end(); return; }
    res.setHeader("Content-Type", mime[path.extname(target)] || "text/html");
    res.end(await readFile(target));
  } catch { res.writeHead(404).end(); }
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const browser = await chromium.launch({ headless: true, ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } : { channel: "chrome" }) });
try {
  const base = `http://127.0.0.1:${server.address().port}`;
  for (const [locale, width] of [["en", 1440], ["tr", 390], ["ar", 390]]) {
  const copy = JSON.parse(await readFile(new URL(`../src/lib/i18n/translations/${locale}.json`, import.meta.url), "utf8"));
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  await page.clock.install();
  const errors = [], writes = [], unexpectedWrites = [];
  let getStatus = 503, putStatus = 200;
  let stored = { id: 777, userId: 987654, firstName: "SYNTHETIC", lastName: "STUDENT", nationality: "Turkey", passportNumber: "TEST12345", address: "EXISTING ADDRESS", highSchool: "EXISTING SCHOOL", gpa: "", languageScore: "", profileVersion: "2026-12-04T00:00:00.123456Z" };
  page.on("pageerror", error => errors.push(error.message));

  await page.addInitScript(lang => localStorage.setItem("edcons_lang", lang), locale);
  await page.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.origin !== base) { await route.abort(); return; }
    if (!url.pathname.startsWith("/api/")) { await route.continue(); return; }
    const method = route.request().method();
    let body = {}, status = 200;
    if (url.pathname === "/api/auth/me") body = { id: 987654, firstName: "SYNTHETIC", lastName: "STUDENT", role: "student", language: locale, email: "synthetic@example.test", isActive: true, emailVerified: true, permissions: [] };
    else if (url.pathname === "/api/students/me" && method === "GET") { status = getStatus; body = status === 200 ? stored : { error: "Synthetic unavailable" }; }
    else if (url.pathname === "/api/students/me" && method === "PUT") {
      const data = route.request().postDataJSON(); writes.push(data); status = putStatus;
      if (status === 200 && data.expectedProfileVersion !== stored.profileVersion) { status = 409; body = { error: "Synthetic profile changed; reload before saving", code: "PROFILE_VERSION_CONFLICT" }; }
      else if (status === 200) { stored = { ...stored, ...data, profileVersion: "2026-12-04T00:00:02.123456Z" }; body = stored; } else body = { error: "Synthetic save unavailable" };
    } else if (url.pathname === "/api/notification-preferences") body = { preferences: { popup: false } };
    else if (["/api/activity/session/start", "/api/activity/event", "/api/activity/page-visit", "/api/activity/heartbeat"].includes(url.pathname) && method === "POST") body = { id: 1, sessionId: 1 };
    else if (method !== "GET") { unexpectedWrites.push(`${method} ${url.pathname}`); status = 405; }
    else if (url.pathname === "/api/settings/available-years") body = { years: [2026] };
    else if (url.pathname.includes("popup") || url.pathname.includes("notifications")) body = [];
    else if (url.pathname === "/api/countries" || url.pathname.startsWith("/api/catalog/")) body = { data: [] };
    if (url.pathname.endsWith("/events")) { await route.fulfill({ status: 200, contentType: "text/event-stream", body: ": synthetic\n\n" }); return; }
    await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  });

  await page.goto(`${base}/student/profile`);
  const card = page.getByTestId("student-record");
  const save = card.getByRole("button", { name: copy.account.saveStudentInfo, exact: true });
  await card.getByRole("alert").waitFor().catch(async error => { if(await page.getByRole("button",{name:"Technical details",exact:true}).count()) await page.getByRole("button",{name:"Technical details",exact:true}).click(); console.error("PROFILE_TEST_STATE",page.url(),errors,unexpectedWrites,await page.locator("body").textContent()); throw error; });
  assert.equal(await save.count(), 0, "failed profile read must not expose an empty writable record");
  assert.equal(writes.length, 0);
  getStatus = 200;
  await card.getByRole("button", { name: copy.common.retry, exact: true }).click();
  await card.locator('input[value="TEST12345"]').waitFor();
  assert.equal(await save.isEnabled(), true);
  await card.locator('input[value="TEST12345"]').fill("TEST98765");

  // Simulate a stale-cache reconnect, using the application's real query cache
  // and event handling. A newer server snapshot must not overwrite a dirty form.
  stored = { ...stored, passportNumber: "SERVER54321", profileVersion: "2026-12-04T00:00:01.123456Z" };
  await page.clock.fastForward(301_000);
  const refresh = page.waitForResponse(r => new URL(r.url()).pathname === "/api/students/me" && r.request().method() === "GET");
  await page.evaluate(() => { window.dispatchEvent(new Event("offline")); window.dispatchEvent(new Event("online")); });
  await refresh;
  await card.locator('input[value="TEST98765"]').waitFor();
  assert.equal(await card.locator('input[value="EXISTING SCHOOL"]').count(), 1);

  putStatus = 503;
  await save.evaluate(button => { button.click(); button.click(); });
  await page.getByText("Synthetic save unavailable", { exact: false }).waitFor();
  await card.locator('input[value="TEST98765"]').waitFor();
  assert.equal(stored.passportNumber, "SERVER54321", "failed save must not mutate storage");
  assert.equal(writes.length, 1, "same-turn double click must issue one save");
  assert.equal(writes[0].highSchool, "EXISTING SCHOOL", "successful hydration preserves unrelated fields in the payload");
  assert.equal(writes[0].expectedProfileVersion, "2026-12-04T00:00:00.123456Z", "dirty refetch must not silently rebase the draft");
  putStatus = 200;
  await save.click();
  await page.getByText("Synthetic profile changed; reload before saving", { exact: false }).waitFor();
  await card.locator('input[value="TEST98765"]').waitFor();
  assert.equal(stored.passportNumber, "SERVER54321", "stale draft cannot overwrite another session");
  // A deliberate page reload obtains the latest baseline; it is not automatic
  // conflict resolution or a silent overwrite of the still-visible draft.
  await page.reload();
  await card.locator('input[value="SERVER54321"]').fill("TEST98765");
  await save.click();
  await page.getByText(copy.account.toastStudentUpdated, { exact: true }).waitFor();
  assert.equal(stored.passportNumber, "TEST98765");
  assert.equal(stored.highSchool, "EXISTING SCHOOL");
  await page.reload();
  await page.getByTestId("student-record").locator('input[value="TEST98765"]').waitFor();

  getStatus = 404;
  await page.reload();
  await save.waitFor();
  assert.equal(await save.isEnabled(), true, "a confirmed 404 still permits first-profile creation");
  const before = writes.length;
  await page.goto(`${base}/student/documents`);
  getStatus = 503;
  await page.reload();
  await page.getByRole("alert").waitFor();
  assert.equal(await page.getByRole("button", { name: copy.account.uploadDocument, exact: true }).count(), 0, "failed profile load must not masquerade as a missing profile/document library");
  assert.equal(writes.length, before, "reads, retry, navigation and cancellation must not create records");
  assert.deepEqual(unexpectedWrites, []);
  assert.deepEqual(errors, []);
  console.log("PASS: failed-read save fence, retry hydration, dirty reconnect preservation, failed-save persistence, successful save+reload, 404 first-profile compatibility, documents error state, no unintended mutations/external requests");
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${locale} error-state overflow`);
  console.log(`PASS ${locale}/${width}px profile recovery and draft preservation`);
  await page.close();
  }
} finally {
  await browser.close();
  await new Promise(resolve => server.close(resolve));
}
