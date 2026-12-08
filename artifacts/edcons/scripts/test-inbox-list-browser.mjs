// Run against the local build with synthetic API responses and live events.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const requireApi = createRequire(new URL("../../api-server/package.json", import.meta.url));
const { chromium } = requireApi("playwright-core");
const root = fileURLToPath(new URL("../dist/public", import.meta.url));
const mime = { ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".woff2": "font/woff2" };
const liveReady = Promise.withResolvers();
const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  const asset = path.resolve(root, path.extname(url.pathname) ? "." + url.pathname : "index.html");
  if (!asset.startsWith(root + path.sep)) return res.writeHead(404).end();
  try {
    res.setHeader("Content-Type", mime[path.extname(asset)] || "text/html");
    res.end(await readFile(asset));
  } catch {
    res.writeHead(404).end();
  }
});

const row = (id, title) => ({ id, title, channel: "web_form", status: "open", unreadCount: 0 });
const rows = (data = [], nextCursor = null) => ({ data, nextCursor, hasMore: !!nextCursor });
const firstResponse = Promise.withResolvers();
const olderResponse = Promise.withResolvers();
let initialRequests = 0;
let retryRequests = 0;
let browser;
let page;
const pageErrors = [];
const navigations = [];
const apiPaths = new Set();

try {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE
    ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE }
    : { channel: "chrome" });
  page = await browser.newPage();
  page.setDefaultTimeout(12_000);
  page.on("pageerror", error => pageErrors.push(error.message));
  page.on("console", message => { if (message.type() === "error") pageErrors.push(message.text()); });
  page.on("framenavigated", frame => { if (frame === page.mainFrame()) navigations.push(frame.url()); });
  await page.addInitScript(() => {
    localStorage.setItem("edcons_lang", "en");
    localStorage.setItem("inbox.pinnedTab", "mine");
  });
  await page.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.origin !== base) return route.abort();
    if (!url.pathname.startsWith("/api/")) return route.continue();
    apiPaths.add(url.pathname);
    if (url.pathname === "/api/inbox/events") {
      await liveReady.promise;
      return route.fulfill({ contentType: "text/event-stream", body: "event: inbox_message\ndata: {}\n\n" });
    }
    if (route.request().headers().accept === "text/event-stream") return route.fulfill({ status: 204 });
    let json = {};
    let status = 200;
    if (url.pathname === "/api/inbox/conversations") {
      const search = url.searchParams.get("search");
      const cursor = url.searchParams.get("cursor");
      if (search === "temporary failure") {
        status = ++retryRequests === 1 ? 503 : 200;
        json = rows();
      } else if (search === "first filter") {
        if (cursor === "older") {
          await olderResponse.promise;
          json = rows([row(2, "Superseded conversation")]);
        } else {
          json = rows([row(1, "First conversation")], "older");
        }
      } else if (search === "second filter") {
        json = rows([row(3, "Current conversation")]);
      } else {
        assert.equal(url.searchParams.get("assignment"), "mine");
        if (++initialRequests === 1) await firstResponse.promise;
        json = rows();
      }
    } else if (url.pathname === "/api/auth/me") {
      json = { id: 987654, firstName: "Test", lastName: "Admin", role: "super_admin", language: "en", isActive: true, emailVerified: true };
    } else if (url.pathname === "/api/inbox/filter-accounts") {
      json = { accounts: [], staffInboxFeatures: { waiting: true, urgency: true } };
    } else if (url.pathname === "/api/settings/available-years") {
      json = { years: [2026] };
    } else if (url.pathname === "/api/notification-preferences") {
      json = { preferences: { popup: false, sound: false, browser: false } };
    } else if (url.pathname.includes("popup") || url.pathname.includes("notifications")) {
      json = [];
    }
    await route.fulfill({ status, json }).catch(error => {
      if (!url.searchParams.has("cursor")) throw error;
    });
  });

  const liveConnection = page.waitForRequest(request => request.url() === base + "/api/inbox/events");
  await page.goto(base + "/staff/messages");
  await page.getByTestId("inbox-list-loading").waitFor();
  await liveConnection;
  const liveResponse = page.waitForResponse(response => response.url() === base + "/api/inbox/events");
  liveReady.resolve();
  await liveResponse;
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 300)));
  assert.equal(initialRequests, 1, "live updates wait behind the active Mine load");
  const refreshResponse = page.waitForResponse(response =>
    initialRequests === 2 && response.url().includes("/api/inbox/conversations") && response.ok());
  firstResponse.resolve();
  const empty = page.getByText("No conversations", { exact: true });
  await empty.waitFor();
  await refreshResponse;
  assert.equal(initialRequests, 2, "one coalesced refresh follows the foreground load");
  assert.equal(await page.getByTestId("inbox-list-loading").count(), 0);

  const search = page.getByTestId("input-inbox-search");
  await search.fill("temporary failure");
  const retry = page.getByRole("alert").getByRole("button", { name: "Retry" });
  await retry.waitFor();
  assert.equal(await empty.count(), 0);
  await retry.click();
  await empty.waitFor();
  assert.equal(retryRequests, 2);

  await search.fill("first filter");
  await page.getByText("First conversation", { exact: true }).waitFor();
  const olderRequest = page.waitForRequest(request => new URL(request.url()).searchParams.get("cursor") === "older");
  await page.getByTestId("button-load-more-conversations").click();
  await olderRequest;
  await search.fill("second filter");
  await page.getByText("Current conversation", { exact: true }).waitFor();
  olderResponse.resolve();
  assert.equal(await page.getByText("Superseded conversation", { exact: true }).count(), 0);
  assert.equal(await page.getByTestId("inbox-list-loading").count(), 0);
  assert.equal(await page.getByTestId("button-load-more-conversations").count(), 0);
  console.log("Inbox browser regression passed: Mine, live refresh, retry and filter changes during pagination.");
} catch (error) {
  await page?.getByRole("button", { name: "Technical details" }).click({ timeout: 800 }).catch(() => {});
  console.error("Synthetic Inbox fixture", {
    initialRequests,
    retryRequests,
    pageErrors,
    navigations,
    apiPaths: [...apiPaths],
    body: (await page?.locator("body").innerText().catch(() => ""))?.slice(0, 1800),
  });
  throw error;
} finally {
  liveReady.resolve();
  firstResponse.resolve();
  olderResponse.resolve();
  await browser?.close();
  server.close();
}
