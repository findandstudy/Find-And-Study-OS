// Built UI, isolated Chromium profile, synthetic conversations. No real session or delivery.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const { chromium } = createRequire(new URL("../../api-server/package.json", import.meta.url))("playwright-core");
const root = fileURLToPath(new URL("../dist/public", import.meta.url));
const origin = "http://127.0.0.1:25197";
const mime = { ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".woff2": "font/woff2" };
const browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL || "chrome" });
const chats = [11, 22].map(id => ({
  id, type: "direct", title: "Team " + id, participants: [{ userId: id, firstName: "Member", lastName: String(id), role: "staff" }],
  unreadCount: 0, lastMessageAt: "2026-12-10T08:00:00Z", lastMessagePreview: "Team preview",
}));

async function fixture(portal, lang = "en") {
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, serviceWorkers: "block", timezoneId: "America/Los_Angeles" });
  page.setDefaultTimeout(9000);
  const state = { mode: "ok", posts: [], uploads: 0, errors: [], overview: {} };
  page.on("pageerror", error => state.errors.push(error.message));
  await page.addInitScript(language => {
    localStorage.setItem("edcons_client_state_version", "2026-12-01");
    localStorage.setItem("edcons_lang", language);
    localStorage.setItem("edcons_lang_hint_987654", language);
    localStorage.setItem("edcons_selected_season", "2026");
  }, lang);
  await page.route("**/*", async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    const name = url.pathname;
    if (!name.startsWith("/api/")) {
      if (request.method() !== "GET") return route.abort();
      const asset = path.resolve(root, path.extname(name) ? "." + name : "index.html");
      if (!asset.startsWith(root + path.sep)) return route.abort();
      const body = await readFile(asset).catch(() => null);
      return body ? route.fulfill({ body, contentType: mime[path.extname(name)] || "text/html" }) : route.fulfill({ status: 404 });
    }
    if (name.endsWith("/events")) return route.fulfill({ status: 204 });
    const role = portal === "admin" ? "super_admin" : portal;
    let json = [];
    if (name === "/api/auth/me") json = { id: 987654, firstName: "Test", lastName: "Account", role, language: lang, isActive: true, emailVerified: true };
    else if (name === "/api/settings/available-years") json = { years: [2026] };
    else if (name === "/api/notification-preferences") json = { preferences: { popup: false, sound: false, browser: false } };
    else if (name === "/api/stats/overview") {
      if (state.overviewStatus) return route.fulfill({ status: state.overviewStatus, json: { error: "test" } });
      json = { totalLeads: 24, totalStudents: 3, totalApplications: 4, activeApplications: 1, enrolledStudents: 2, ...state.overview };
    } else if (name === "/api/staff-cards/me/revenue-month") {
      if (state.personalStatus) return route.fulfill({ status: state.personalStatus, json: { error: "test" } });
      json = { pendingSalaryByCurrency: { CAD: 12.75 }, potentialBonus: 0 };
    }
    else if (name === "/api/v1/activity/summary" || name === "/api/stats/kommo-summary") {
      const kind = name.includes("/activity/") ? "activity" : "kommo";
      state[kind] = ["from", "to", "staffId"].map(key => url.searchParams.get(key));
      if (state.fail === kind) return route.fulfill({ status: state.status, json: state.status === 200 ? {} : { error: "test" } });
      json = kind === "activity"
        ? { range: url.searchParams.get("range"), leadsViewed: state.zero ? 0 : 37, studentsViewed: 1, applicationsViewed: 0,
            messagesViewed: 0, activeDurationSeconds: 20, idleDurationSeconds: 0, totalDurationSeconds: 20 }
        : { avgReplyTime: 0, medianReplyTime: 0, replySamples: 0, activeLeads: 28, wonLeads: 0, lostLeads: 0,
            incomingMessages: 0, outgoingMessages: 0 };
    }
    else if (name === "/api/stats/growth/trends") json = { date: "2026-12-13", from: "2026-12-01", through: "2026-12-31", buckets: [] };
    else if (name === "/api/users") json = { data: [] };
    else if (name.endsWith("/conversations")) {
      if (url.searchParams.get("summary") === "unread") {
        state.receivedBadge = true;
        json = { total: 60, mine: 5 };
      } else {
        state.loadedList = true;
        json = { data: chats };
      }
    }
    else if (name.endsWith("/participants")) json = { data: chats.find(c => name.includes("/" + c.id + "/")).participants };
    else if (name.endsWith("/messages")) {
      const id = Number(name.split("/").at(-2));
      if (request.method() === "POST") {
        state.posts.push({ id, ...request.postDataJSON() });
        if (state.post) await state.post.promise;
        json = { ok: true };
      } else {
        const mode = id === 22 ? state.mode : "ok";
        if (mode === "503" || mode === "403") return route.fulfill({ status: Number(mode), json: { error: "offline" } });
        if (mode === "slow") {
          await state.delayed.promise;
        }
        const conversationId = mode === "mismatch" ? 11 : id;
        json = { data: [{ id, conversationId, content: "Content-" + conversationId, senderId: id,
          senderFirstName: "Member", senderLastName: String(id), channel: "internal", status: "read", createdAt: "2026-12-13T12:00:00Z" }] };
      }
    } else if (name === "/api/storage/uploads/request-url") {
      state.uploads++;
      json = { uploadURL: origin + "/api/fixture/upload", objectPath: "/objects/synthetic" };
    } else if (name === "/api/storage/uploads/finalize" && state.finalize) {
      await state.finalize.promise;
      json = { ok: true };
    } else if (request.method() !== "GET") json = { ok: true };
    await route.fulfill({ json });
  });
  return { page, state };
}

async function checkThread(portal) {
  const { page, state } = await fixture(portal);
  const composer = page.getByTestId("internal-composer");
  const input = composer.locator("input:visible");
  const file = { name: "synthetic11.pdf", mimeType: "application/pdf", buffer: Buffer.from("synthetic") };
  const attach = () => composer.locator("input[type=file]").setInputFiles(file);
  const open = id => page.getByText((portal === "staff" ? "Team " : "Member ") + id, { exact: true }).first().click();
  const loaded = async id => {
    await page.getByText("Content-" + id, { exact: true }).waitFor();
    await input.waitFor();
  };
  const absent = async () => {
    assert.equal(await page.getByText("Content-11", { exact: true }).count(), 0);
    assert.equal(await page.getByText(file.name).count(), 0);
    assert.equal(await composer.count(), 0);
  };
  await page.goto(origin + "/" + portal + "/messages" + (portal === "staff" ? "?tab=internal&conversation=11" : ""));
  await loaded(11);
  await input.fill("Private A");
  await attach();
  await composer.getByText(file.name).waitFor();
  await open(22);
  await loaded(22);
  assert.equal(await input.inputValue(), "");
  assert.equal(await composer.getByText(file.name).count(), 0);
  assert.equal(await composer.locator('button[type="submit"]').isDisabled(), true);
  await input.fill("Private B");
  await open(11);
  await loaded(11);
  assert.equal(await input.inputValue(), "Private A");
  assert.equal(await composer.getByText(file.name).count(), 0);

  for (const mode of ["503", "403", "mismatch"]) {
    state.mode = mode;
    await open(22);
    const retry = page.getByRole("alert").getByRole("button", { name: "Retry" });
    await retry.waitFor();
    await absent();
    state.mode = "ok";
    await retry.click();
    await loaded(22);
    assert.equal(await input.inputValue(), "Private B");
    await open(11);
    await loaded(11);
  }

  state.mode = "slow";
  state.delayed = Promise.withResolvers();
  const waiting = page.waitForRequest(req => new URL(req.url()).pathname.endsWith("/22/messages"));
  await open(22);
  await waiting;
  await absent();
  await open(11);
  await loaded(11);
  state.delayed.resolve();
  state.mode = "ok";
  assert.equal(await input.inputValue(), "Private A");

  state.finalize = Promise.withResolvers();
  const finalizing = page.waitForRequest(req => req.url().endsWith("/uploads/finalize"));
  await attach();
  await input.press("Enter");
  await finalizing;
  await open(22);
  await loaded(22);
  state.finalize.resolve();
  assert.equal(await input.inputValue(), "Private B");
  state.post = Promise.withResolvers();
  const pending = page.waitForRequest(req => req.method() === "POST" && req.url().endsWith("/22/messages"));
  await input.press("Enter");
  await pending;
  await open(11);
  await loaded(11);
  await input.fill("Keep this draft");
  state.post.resolve();
  await page.waitForTimeout(200);
  assert.deepEqual(state.posts.map(p => [p.id, p.content, p.metadata]), [[22, "Private B", undefined]]);
  assert.equal(await input.inputValue(), "Keep this draft");
  assert.equal(await page.getByText("Content-22", { exact: true }).count(), 0);
  assert.equal(state.uploads, 1);
  await attach();
  const sent = page.waitForRequest(req => req.method() === "POST" && req.url().endsWith("/11/messages"));
  await input.press("Enter");
  const payload = (await sent).postDataJSON();
  assert.equal(payload.content, "Keep this draft");
  assert.deepEqual(payload.metadata.attachment, {
    fileName: file.name, fileUrl: "/api/storage/objects/synthetic", fileType: file.mimeType, fileSize: file.buffer.length,
  });
  await page.waitForFunction(() => document.querySelector('[data-testid="internal-composer"] input:not([type="file"])')?.value === "");
  assert.equal(await composer.getByText(file.name).count(), 0);
  assert.deepEqual(state.posts.map(p => p.id), [22, 11]);
  assert.deepEqual(state.errors, []);
  await page.close();
  console.log("PASS", portal, "switch, draft, file, failure, retry, wrong ID, late read, pending upload, late send and valid attachment");
}

async function checkRevokedRevenue(portal) {
  const { page, state } = await fixture(portal);
  state.overview = { revenueMonth: "2026-12", monthlyRevenueByCurrency: { EUR: 7600 } };
  const staff = portal === "staff";
  const card = page.getByTestId(staff ? "personal-revenue" : "monthly-revenue");
  await page.goto(origin + "/" + portal + "/dashboard");
  for (const status of [403, 503]) {
    await card.getByText(staff ? /CAD 12\.75/ : /EUR 7,600/).waitFor();
    state[staff ? "personalStatus" : "overviewStatus"] = status;
    // Background revalidation in the same page, after a successful financial response.
    const path = staff ? "/api/staff-cards/me/revenue-month" : "/api/stats/overview";
    await Promise.all([
      page.waitForResponse(r => new URL(r.url()).pathname === path && r.status() === status),
      page.evaluate(() => document.dispatchEvent(new Event("visibilitychange", { bubbles: true }))),
    ]);
    const alert = page.getByRole("alert").filter({ hasText: status === 403 ? /permission/ : /Something went wrong/ });
    await alert.waitFor();
    if (staff) assert.equal((await card.innerText()).trim(), "—");
    else assert.equal(await card.count(), 0);
    state[staff ? "personalStatus" : "overviewStatus"] = 0;
    await alert.getByRole("button", { name: "Retry" }).click();
    await alert.waitFor({ state: "detached" });
  }
  await card.getByText(staff ? /CAD 12\.75/ : /EUR 7,600/).waitFor();
  assert.deepEqual(state.errors, []);
  await page.close();
  console.log("PASS", portal, "no stale money after 403/503 and retry");
}

async function checkActivity() {
  const { page, state } = await fixture("admin");
  // Los Angeles still sees the previous day. Both queries must agree on Istanbul.
  await page.clock.setFixedTime(new Date("2026-12-12T21:05:00Z"));
  await page.goto(origin + "/admin/dashboard");
  const card = page.getByTestId("dashboard-user-activity");
  await page.getByTestId("badge-messages-total").filter({ hasText: /^60$/ }).waitFor();
  assert.equal(await page.getByTestId("badge-messages-mine").innerText(), "5");
  assert.equal(state.receivedBadge, true);
  assert.equal(state.loadedList, undefined);
  const metrics = card.getByTestId("user-activity-metrics");
  for (const [range, date] of [["Monthly", "2026-11-30"], ["Daily", "2026-12-12"], ["Weekly", "2026-12-06"], ["Yearly", "2025-12-31"]]) {
    if (range !== "Monthly") {
      await card.getByRole("combobox").first().click();
      await page.getByRole("option", { name: range, exact: true }).click();
    }
    await metrics.getByText("37", { exact: true }).waitFor();
    await metrics.getByText("28", { exact: true }).waitFor();
    assert.deepEqual(state.activity, [date + "T21:00:00.000Z", "2026-12-13T21:00:00.000Z", null]);
    assert.deepEqual(state.activity, state.kommo);
  }
  for (const [kind, status] of [["activity", 200], ["activity", 403], ["kommo", 503]]) {
    state.fail = kind;
    state.status = status;
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange", { bubbles: true })));
    const alert = card.getByRole("alert");
    await alert.waitFor();
    assert.equal(await metrics.count(), 0);
    state.fail = null;
    state.zero = status === 503;
    await alert.getByRole("button", { name: "Retry" }).click();
    await alert.waitFor({ state: "detached" });
    await metrics.getByText("28", { exact: true }).waitFor();
  }
  assert.equal(await metrics.getByText("37", { exact: true }).count(), 0);
  assert.ok(await metrics.getByText("0", { exact: true }).count() > 0);
  assert.deepEqual(state.errors, []);
  await page.close();
  console.log("PASS matched Istanbul activity intervals, failed requests, real zero and recovery");
}

try {
  await checkActivity();
  for (const portal of ["staff", "student", "agent"]) await checkThread(portal);
  for (const portal of ["admin", "staff"]) await checkRevokedRevenue(portal);
  for (const lang of ["en", "tr", "ar"]) {
    const { page, state } = await fixture("admin", lang);
    state.overview = { revenueMonth: "2026-12", monthlyRevenue: null, monthlyRevenueByCurrency: { CAD: 15.25, EUR: 80 }, seasonRevenueByCurrency: { USD: 100, EUR: 80, CAD: 15.25 } };
    await page.goto(origin + "/admin/dashboard");
    const card = page.getByTestId("monthly-revenue");
    const text = await card.innerText();
    assert.match(text, /2026-12/);
    assert.match(text, /CAD/);
    assert.match(text, /EUR/);
    assert.doesNotMatch(text, /USD/);
    if (lang === "en") assert.match(text, /15\.25/);
    if (lang === "ar") assert.equal(await page.locator("html").getAttribute("dir"), "rtl");
    state.overview = { revenueMonth: "2026-12", monthlyRevenueByCurrency: { GBP: 23 }, monthlyRevenueNeedsReview: true };
    await page.reload();
    await card.getByRole("alert").waitFor();
    assert.doesNotMatch(await card.innerText(), /GBP|USD/);
    state.overview = { revenueMonth: "2026-12", monthlyRevenueByCurrency: {} };
    await page.reload();
    await card.getByText("0", { exact: true }).waitFor();
    assert.doesNotMatch(await card.innerText(), /GBP|USD/);
    state.overview = { monthlyRevenue: 195 };
    await page.reload();
    await page.getByTestId("dashboard-growth-trends").waitFor();
    assert.equal(await card.count(), 0);
    assert.deepEqual(state.errors, []);
    await page.close();
    console.log("PASS", lang, "monthly currency rows, incomplete and empty figures, no scalar fallback");
  }
} finally {
  await browser.close();
}
