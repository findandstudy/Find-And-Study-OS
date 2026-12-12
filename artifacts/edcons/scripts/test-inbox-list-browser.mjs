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
const mime = { ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".woff2": "font/woff2" };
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

  // Intercept the staging origin entirely to exercise its Inbox without a real account or a network send.
  const sandboxOrigin = "https://staging.findandstudy.com";
  const sandboxPath = "/api/integrations/zernio/whatsapp-sandbox/chat";
  const setupId = "40adfdec-90ed-4fe2-a45c-793a14b068e3";
  const attachmentId = "a".repeat(64);
  const attachment = { id: attachmentId, name: "Synthetic admission.pdf", mimeType: "application/pdf", kind: "file" };
  const { PDFDocument } = requireApi("pdf-lib");
  const pdf = await PDFDocument.create();
  pdf.addPage().drawText("Synthetic WhatsApp attachment");
  const pdfBytes = Buffer.from(await pdf.save());
  const sandboxMessages = [{ id: "synthetic-inbound", direction: "incoming", text: "STAGING OK", sentAt: new Date().toISOString() }];
  const sandboxSends = [];
  const sandboxDocumentAdds = [];
  const otherMessageSends = [];
  let rateLimitNextSandboxRead = false;
  const sandboxPage = await browser.newPage({ viewport: { width: 1440, height: 900 }, serviceWorkers: "block" });
  sandboxPage.setDefaultTimeout(12_000);
  await sandboxPage.clock.install();
  await sandboxPage.addInitScript(() => {
    localStorage.setItem("edcons_lang", "en");
    localStorage.setItem("inbox.pinnedTab", "mine");
  });
  await sandboxPage.route("**/*", async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== sandboxOrigin) return route.abort();
    if (!url.pathname.startsWith("/api/")) {
      const asset = path.resolve(root, path.extname(url.pathname) ? "." + url.pathname : "index.html");
      if (!asset.startsWith(root + path.sep)) return route.fulfill({ status: 404 });
      try {
        return route.fulfill({ body: await readFile(asset), contentType: mime[path.extname(asset)] || "text/html" });
      } catch {
        return route.fulfill({ status: 404 });
      }
    }
    if (request.headers().accept === "text/event-stream" || url.pathname === "/api/inbox/events") {
      return route.fulfill({ status: 204 });
    }
    let json = {};
    if (url.pathname === sandboxPath) {
      if (request.method() === "POST") {
        const payload = request.postDataJSON();
        sandboxSends.push(payload);
        sandboxMessages.push({ id: "synthetic-outbound", direction: "outgoing", text: payload.message, sentAt: new Date().toISOString() });
        json = { ok: true };
      } else {
        if (rateLimitNextSandboxRead) {
          rateLimitNextSandboxRead = false;
          return route.fulfill({ status: 429, json: { error: "sandbox_rate_limited" } });
        }
        json = {
          configured: true, setupId, phoneEnding: "0152", status: "active", senderNumber: "+12025550153",
          conversation: { replyAllowed: true, messages: sandboxMessages },
        };
      }
    } else if (url.pathname === sandboxPath + "/attachments/" + attachmentId) {
      assert.equal(request.method(), "GET");
      return route.fulfill({ contentType: "application/pdf", body: pdfBytes });
    } else if (url.pathname === sandboxPath + "/attachments/" + attachmentId + "/save-as-document") {
      assert.equal(request.method(), "POST");
      sandboxDocumentAdds.push(request.postDataJSON());
      return route.fulfill({ status: 201, json: { id: 17, alreadySaved: false } });
    } else if (url.pathname === "/api/students") {
      json = { data: [{ id: 321, firstName: "Synthetic", lastName: "Student" }] };
    } else if (url.pathname === "/api/leads") {
      json = { data: [] };
    } else if (url.pathname === "/api/catalog-options") {
      json = { grouped: { documents: [{ id: 5, category: "documents", value: "passport", isActive: true, sortOrder: 0 }] } };
    } else if (url.pathname === "/api/integrations/live-mode") {
      json = { live: false, zernioWhatsAppSandbox: true };
    } else if (url.pathname === "/api/inbox/conversations") {
      json = rows([row(9, "Ordinary test conversation")]);
    } else if (url.pathname.startsWith("/api/inbox/conversations/") && request.method() === "POST") {
      otherMessageSends.push(url.pathname);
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
    return route.fulfill({ json });
  });
  await sandboxPage.goto(sandboxOrigin + "/staff/messages");
  const sandboxRow = sandboxPage.getByTestId("inbox-sandbox-conversation");
  await sandboxRow.getByText("STAGING OK", { exact: true }).waitFor();
  await sandboxPage.getByText("Ordinary test conversation", { exact: true }).waitFor();
  assert.equal(await sandboxRow.evaluate(el => !!el.parentElement?.querySelector('[data-testid="inbox-conversation-item"]')), true);
  await sandboxRow.click();
  const sandboxThread = sandboxPage.getByTestId("inbox-sandbox-thread");
  await sandboxThread.getByText("STAGING OK", { exact: true }).waitFor();
  sandboxMessages.push({ id: "synthetic-document", direction: "incoming", text: "", sentAt: new Date().toISOString(), attachments: [attachment] });
  await sandboxThread.getByRole("button", { name: "Refresh test conversation" }).click();
  const documentCard = sandboxThread.getByRole("complementary", { name: "Documents" }).getByTestId("sandbox-document-card");
  await documentCard.getByText(attachment.name, { exact: true }).waitFor();
  await sandboxThread.getByRole("list", { name: "Test messages" }).getByText(attachment.name, { exact: true }).waitFor();
  await documentCard.getByRole("button", { name: "Preview" }).click();
  const pdfPreview = sandboxPage.getByRole("dialog", { name: attachment.name });
  await pdfPreview.locator("canvas").first().waitFor();
  await pdfPreview.getByRole("button", { name: "Close" }).click();
  const download = sandboxPage.waitForEvent("download");
  await documentCard.getByRole("button", { name: "Download" }).click();
  assert.equal((await download).suggestedFilename(), attachment.name);
  await documentCard.getByRole("button", { name: "Add", exact: true }).click();
  const addDocument = sandboxPage.getByRole("dialog", { name: "Add to Profile" });
  assert.equal(await addDocument.getByRole("button", { name: "Add", exact: true }).isDisabled(), true);
  await addDocument.getByRole("textbox").fill("Synthetic Student");
  await addDocument.getByRole("button", { name: /Synthetic Student/ }).click();
  await addDocument.getByRole("combobox", { name: "Select document type" }).click();
  await sandboxPage.getByRole("option", { name: "Passport", exact: true }).click();
  await addDocument.getByRole("button", { name: "Add", exact: true }).click();
  await addDocument.waitFor({ state: "hidden" });
  assert.deepEqual(sandboxDocumentAdds, [{ setupId, ownerType: "student", ownerId: 321, documentType: "passport" }]);
  assert.deepEqual(sandboxSends, []);
  assert.equal(await sandboxPage.getByRole("dialog", { name: "WhatsApp Sandbox" }).count(), 0);
  await sandboxThread.getByRole("textbox", { name: "Test reply" }).fill("Synthetic reply from Inbox");
  await sandboxThread.getByRole("button", { name: "Send reply" }).click();
  await sandboxThread.getByText("Synthetic reply from Inbox", { exact: true }).waitFor();
  await sandboxRow.getByText("Synthetic reply from Inbox", { exact: true }).waitFor();
  assert.equal(sandboxSends.length, 1);
  assert.equal(sandboxSends[0].action, "reply");
  assert.equal(sandboxSends[0].setupId, setupId);
  assert.equal(sandboxSends[0].message, "Synthetic reply from Inbox");
  assert.match(sandboxSends[0].requestId, /^[a-f0-9-]{36}$/);
  assert.deepEqual(otherMessageSends, []);

  rateLimitNextSandboxRead = true;
  await sandboxThread.getByRole("button", { name: "Refresh test conversation" }).click();
  await sandboxThread.getByRole("alert").getByText("The test conversation could not be refreshed.").waitFor();
  await sandboxPage.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  sandboxMessages.push({ id: "synthetic-late-reply", direction: "incoming", text: "Reply after a temporary read error", sentAt: new Date().toISOString() });
  await sandboxPage.clock.runFor(30_500);
  await sandboxThread.getByText("Reply after a temporary read error", { exact: true }).waitFor();
  await sandboxRow.getByText("Reply after a temporary read error", { exact: true }).waitFor();
  assert.equal(await sandboxThread.getByRole("alert").count(), 0);
  await sandboxPage.evaluate(() => {
    Reflect.deleteProperty(document, "visibilityState");
    document.dispatchEvent(new Event("visibilitychange"));
  });

  await sandboxPage.getByTestId("input-inbox-search").fill("a missing sandbox term");
  await sandboxRow.waitFor({ state: "hidden" });
  await sandboxPage.getByTestId("input-inbox-search").fill("STAGING OK");
  await sandboxRow.waitFor({ state: "visible" });
  await sandboxPage.setViewportSize({ width: 390, height: 844 });
  await sandboxRow.waitFor({ state: "hidden" });
  await sandboxThread.getByRole("button", { name: "Documents", exact: true }).click();
  const mobileDocuments = sandboxPage.getByRole("dialog", { name: "Chat Attachments" });
  await mobileDocuments.getByText(attachment.name, { exact: true }).waitFor();
  await mobileDocuments.getByRole("button", { name: "Close" }).click();
  await sandboxThread.getByRole("button", { name: "Back to conversations" }).click();
  await sandboxRow.waitFor({ state: "visible" });
  await sandboxPage.close();
  console.log("Sandbox Inbox regression passed: file-only cards, PDF preview and download, explicit profile add, desktop and mobile document panels, and sandbox-only replies.");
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
