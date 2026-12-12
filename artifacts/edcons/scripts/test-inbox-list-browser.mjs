// Run against the local build with synthetic API responses and live events.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const requireApi = createRequire(new URL("../../api-server/package.json", import.meta.url));
const { chromium } = requireApi("playwright-core");
const root = fileURLToPath(new URL("../dist/public", import.meta.url));
const mime = { ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".woff2": "font/woff2" };
const screenshotDir = process.env.INBOX_BROWSER_SCREENSHOTS;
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
let sandboxPage;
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

  // The sandbox adapter supplies the normal Inbox feed and conversation.
  // Every request to the staging-shaped origin is intercepted.
  const sandboxOrigin = "https://staging.findandstudy.com";
  const sandboxPath = "/api/integrations/zernio/whatsapp-sandbox/chat";
  const setupId = "40adfdec-90ed-4fe2-a45c-793a14b068e3";
  const threadId = 701;
  const lead = {
    id: 321, firstName: "Synthetic", lastName: "Lead", email: "sandbox@example.invalid",
    phone: "+12025550167", interestedLevel: "Bachelor", interestedCountry: "Turkey",
    interestedUniversity: "Synthetic University", interestedProgram: "Synthetic Management",
  };
  const student = { ...lead, id: 322, firstName: "SYNTHETIC", lastName: "REVIEW" };
  const attachment = { name: "Synthetic admission.pdf", mimeType: "application/pdf", type: "file", url: "/api/inbox/media/703/0" };
  const transcript = { ...attachment, name: "Synthetic transcript.pdf", url: "/api/inbox/media/704/0" };
  const policyHash = "a".repeat(64);
  const { PDFDocument } = requireApi("pdf-lib");
  const pdf = await PDFDocument.create();
  pdf.addPage().drawText("Synthetic WhatsApp attachment");
  pdf.addPage().drawText("Synthetic academic evidence");
  const pdfBytes = Buffer.from(await pdf.save());
  const messages = [];
  const addMessage = (id, content, metadata = {}, direction = "inbound") => {
    messages.push({ id, conversationId: threadId, channel: "whatsapp", content, status: "received",
      senderId: null, direction, sentAt: new Date().toISOString(), createdAt: new Date().toISOString(), metadata });
  };
  addMessage(702, "STAGING OK");
  addMessage(703, "", { attachments: [attachment] });
  addMessage(704, "", { attachments: [transcript] });
  let synced = false;
  let linkedLead = false;
  let linkedStudent = false;
  const savedDocuments = [];
  let savedApplication = null;
  let failedSync = false;
  const calls = { replies: [], extracts: [], students: [], apps: [], documentSaves: [], generalMessages: [], providerBlocks: [], localBlocks: [] };
  const testAccount = { id: 28, channel: "whatsapp", provider: "zernio", displayName: "Synthetic receiving line", isActive: true };
  const ordinaryConversation = { ...row(9, "Ordinary test conversation"), channel: "whatsapp", channelAccountId: testAccount.id, channelAccount: testAccount };
  let providerBlock = null;
  sandboxPage = await browser.newPage({ viewport: { width: 1440, height: 900 }, serviceWorkers: "block" });
  sandboxPage.on("pageerror", error => pageErrors.push(error.message));
  sandboxPage.on("console", message => { if (message.type() === "error") pageErrors.push(message.text()); });
  sandboxPage.setDefaultTimeout(12_000);
  await sandboxPage.clock.install();
  await sandboxPage.addInitScript(() => {
    localStorage.setItem("edcons_client_state_version", "2026-12-01");
    sessionStorage.setItem("edcons_recover:/staff/messages", String(Date.now()));
    localStorage.setItem("edcons_lang", "en");
    localStorage.setItem("inbox.pinnedTab", "mine");
  });
  const conversation = () => ({
    id: threadId, title: "WhatsApp Sandbox", channel: "whatsapp", status: "open", unreadCount: 0,
    metadata: { sandboxSetupId: setupId }, unmatched: !linkedLead, isArchived: false,
    lastMessageAt: messages.at(-1).sentAt, lastMessagePreview: messages.at(-1).content || messages.at(-1).metadata.attachments[0].name,
  });

  await sandboxPage.route("**/*", async route => {
    const request = route.request();
    const url = new URL(request.url());
    const pathname = url.pathname;
    if (url.origin !== sandboxOrigin) return route.abort();
    if (!pathname.startsWith("/api/")) {
      const asset = path.resolve(root, path.extname(pathname) ? "." + pathname : "index.html");
      if (!asset.startsWith(root + path.sep)) return route.fulfill({ status: 404 });
      try {
        return route.fulfill({ body: await readFile(asset), contentType: mime[path.extname(asset)] || "text/html" });
      } catch { return route.fulfill({ status: 404 }); }
    }
    if (request.headers().accept === "text/event-stream" || pathname === "/api/inbox/events") {
      return route.fulfill({ status: 204 });
    }
    apiPaths.add("sandbox " + request.method() + " " + pathname);
    const posting = request.method() === "POST";
    let json = {};
    const thread = "/api/inbox/conversations/" + threadId;
    if (pathname === sandboxPath + "/sync") {
      assert.equal(request.method(), "POST");
      if (failedSync) {
        failedSync = false;
        return route.fulfill({ status: 429, json: { error: "sandbox_rate_limited" } });
      }
      synced = true;
      json = {
        configured: true, setupId, phoneEnding: "0152", status: "active", senderNumber: "+12025550153",
        inbox: { id: threadId, revision: String(messages.length) }, conversation: { replyAllowed: true },
      };
    } else if (pathname === sandboxPath && posting) {
      const payload = request.postDataJSON();
      calls.replies.push(payload);
      addMessage(710, payload.message, {}, "outbound");
      json = { ok: true };
    } else if (pathname === "/api/inbox/conversations") {
      const search = url.searchParams.get("search");
      const matching = !search || messages.some(message => message.content.includes(search));
      json = rows([ordinaryConversation, ...(synced && matching ? [conversation()] : [])]);
    } else if (pathname === "/api/inbox/conversations/9") {
      json = { conversation: ordinaryConversation, externalContact: { id: 308, displayName: "Synthetic Contact", isBlocked: false },
        withinWindow: true, messages: [], providerBlock };
    } else if (pathname === "/api/inbox/conversations/9/provider-block") {
      assert.equal(request.method(), "PATCH");
      const payload = request.postDataJSON();
      calls.providerBlocks.push(payload);
      providerBlock = { blocked: payload.blocked, confirmedAt: new Date().toISOString() };
      json = { confirmed: true, confirmation: providerBlock };
    } else if (pathname.endsWith("/block") && request.method() === "PATCH") {
      calls.localBlocks.push(pathname);
    } else if (pathname === thread) {
      json = {
        conversation: conversation(),
        externalContact: { id: 307, displayName: "WhatsApp Sandbox", leadId: linkedLead ? lead.id : null, studentId: linkedStudent ? student.id : null, phone: null },
        withinWindow: true, messages, lead: linkedLead ? lead : null, student: linkedStudent ? student : null,
      };
    } else if (pathname === thread + "/match-suggestions") {
      json = { candidates: [{ type: "lead", id: lead.id, name: "Synthetic Lead", firstName: "Synthetic", lastName: "Lead" }], outcome: "strong" };
    } else if (pathname === thread + "/match" && posting) {
      const body = request.postDataJSON();
      if (body.entityType === "student" || body.type === "student" || body.studentId === student.id) linkedStudent = true;
      linkedLead = true;
    } else if (/^\/api\/inbox\/media\/70[34]\/0$/.test(pathname)) {
      return route.fulfill({ contentType: "application/pdf", body: pdfBytes });
    } else if (pathname.startsWith(thread) && /\/messages\/70[34]\/attachments\/0\/save-as-document$/.test(pathname)) {
      const payload = request.postDataJSON();
      calls.documentSaves.push(payload);
      const document = pathname.includes("/704/") ? transcript : attachment;
      const messageId = document === transcript ? 704 : 703;
      const savedDocument = { id: savedDocuments.length + 17, name: document.name, type: payload.documentType, status: "pending", sourceMessageId: messageId, sourceAttachmentId: messageId + ":0" };
      savedDocuments.push(savedDocument);
      return route.fulfill({ status: 201, json: savedDocument });
    } else if (pathname === thread + "/messages/703/attachments/0/extract-for-student") {
      calls.extracts.push(request.postDataJSON());
      json = { extracted: {
        firstName: "Synthetic", lastName: "Review", email: "sandbox@example.invalid", passportNumber: "SYNTH1234",
        dateOfBirth: "2002-05-30", nationality: "Turkey", highSchool: "Synthetic School", graduationYear: 2020,
        documentType: "passport", confidence: "high", gpa: "88/100", pageNumbers: { passportNumber: 1, gpa: 1 },
      } };
    } else if (pathname === thread + "/messages/704/attachments/0/extract-for-student") {
      calls.extracts.push(request.postDataJSON());
      json = { extracted: { documentType: "hs_transcript", confidence: "high", gpa: "89/100", pageNumbers: { gpa: 2 } } };
    } else if (pathname === thread + "/messages" && posting) {
      calls.generalMessages.push(request.postDataJSON());
    } else if (pathname === "/api/ai/document-provider-policy") {
      json = { hash: policyHash, providers: [{ provider: "openai", model: "gpt-4.1" }] };
    } else if (pathname === "/api/students" && posting) {
      calls.students.push(request.postDataJSON());
      return route.fulfill({ status: 201, json: student });
    } else if (pathname === "/api/students") {
      json = { data: [student] };
    } else if (pathname === "/api/leads") {
      json = { data: [lead] };
    } else if (pathname === "/api/public/countries" || pathname === "/api/countries") {
      json = [{ id: 1, name: "Turkey", code: "TR" }];
    } else if (pathname === "/api/catalog-options") {
      json = { grouped: { documents: ["passport", "diploma_transcript"].map((value, index) => ({ id: index + 5, category: "documents", value, isActive: true, sortOrder: index })) } };
    } else if (pathname === "/api/document-requirements/effective") {
      json = { requirements: [{ id: 55, documentType: "passport", label: "Passport", mandatory: true, sortOrder: 0 }] };
    } else if (/^\/api\/(?:students|leads)\/\d+\/documents$/.test(pathname)) {
      json = savedDocuments;
    } else if (pathname.endsWith("/application-doc-preflight")) {
      json = { missingDocs: savedDocuments.length ? [] : [{ type: "passport", label: "Passport" }], mandatoryCount: 1 };
    } else if (pathname === "/api/course-finder/filters") {
      json = { countries: ["Turkey"] };
    } else if (pathname === "/api/universities") {
      json = { data: [{ id: 51, name: "Synthetic University" }] };
    } else if (pathname === "/api/programs") {
      json = { data: [{ id: 52, name: "Synthetic Management" }] };
    } else if (pathname === "/api/applications" && posting) {
      calls.apps.push(request.postDataJSON());
      savedApplication = { id: 991, programName: "Synthetic Management", universityName: "Synthetic University", stage: "inquiry" };
      return route.fulfill({ status: 201, json: savedApplication });
    } else if (pathname === "/api/applications") {
      json = { data: savedApplication ? [savedApplication] : [] };
    } else if (pathname === "/api/integrations/live-mode") {
      json = { live: false, zernioWhatsAppSandbox: true };
    } else if (pathname === "/api/auth/me") {
      json = { id: 987654, firstName: "Test", lastName: "Admin", role: "super_admin", language: "en", isActive: true, emailVerified: true };
    } else if (pathname === "/api/inbox/filter-accounts") {
      json = { accounts: [testAccount], providerBlockEnabled: true, staffInboxFeatures: {} };
    } else if (pathname === "/api/settings/available-years") {
      json = { years: [2026] };
    } else if (pathname === "/api/notification-preferences") {
      json = { preferences: { popup: false, sound: false, browser: false } };
    } else if (pathname.startsWith("/api/pipeline-stages/") || pathname.endsWith("/stage-documents") || pathname.includes("popup") || pathname.includes("notifications")) {
      json = [];
    }
    return route.fulfill({ json });
  });

  sandboxPage.on("requestfailed", request => { if (request.url().startsWith(sandboxOrigin)) pageErrors.push(new URL(request.url()).pathname + " " + request.failure()?.errorText); });
  await sandboxPage.goto(sandboxOrigin + "/staff/messages");
  const sandboxRow = sandboxPage.getByTestId("inbox-conversation-item").filter({ hasText: "WhatsApp Sandbox" });
  await sandboxRow.waitFor();
  assert.equal(await sandboxRow.count(), 1);
  await sandboxPage.getByText("Ordinary test conversation", { exact: true }).click();
  const blockOnWhatsApp = sandboxPage.getByRole("button", { name: "Block on WhatsApp", exact: true });
  const unblockOnWhatsApp = sandboxPage.getByRole("button", { name: "Unblock on WhatsApp", exact: true });
  sandboxPage.once("dialog", (dialog) => dialog.accept());
  await blockOnWhatsApp.click();
  await unblockOnWhatsApp.waitFor({ state: "visible" });
  sandboxPage.once("dialog", (dialog) => dialog.accept());
  await unblockOnWhatsApp.click();
  await blockOnWhatsApp.waitFor({ state: "visible" });
  assert.deepEqual(calls.providerBlocks, [
    { blocked: true, confirm: "PROVIDER_BLOCK_CHANGE" },
    { blocked: false, confirm: "PROVIDER_BLOCK_CHANGE" },
  ]);
  assert.deepEqual(calls.localBlocks, []);

  await sandboxRow.click();
  await sandboxPage.getByTestId("button-toggle-whatsapp-block").waitFor({ state: "visible" });
  assert.equal(await sandboxPage.getByTestId("button-toggle-whatsapp-block").isDisabled(), true);
  const sidebar = sandboxPage.getByTestId("lead-detail-sidebar").filter({ visible: true });
  // An unmatched test phone stays unlinked until staff chooses a record by name.
  await sandboxPage.getByTestId("lead-detail-sidebar-unmatched").waitFor();
  await sandboxPage.getByRole("button", { name: "Match", exact: true }).click();
  const matchPanel = sandboxPage.getByRole("dialog").filter({ hasText: /match/i });
  await matchPanel.getByTestId("sandbox-match-search").fill("Synthetic Lead");
  await sandboxPage.clock.runFor(350);
  await matchPanel.getByRole("button", { name: "Link", exact: true }).first().click();
  await sidebar.getByRole("button", { name: "Documents", exact: true }).waitFor();
  const workspace = sidebar.getByTestId("inbox-workspace-summary");
  await workspace.getByText("2 files received · 2 to review", { exact: true }).waitFor();
  if (screenshotDir) {
    await mkdir(screenshotDir, { recursive: true });
    await sandboxPage.screenshot({ path: path.join(screenshotDir, "conversation-workspace.png") });
  }
  await workspace.getByRole("button", { name: "Review documents" }).click();
  const review = sandboxPage.getByRole("dialog", { name: "Document and AI review" });
  await review.getByRole("img", { name: attachment.name, exact: true }).waitFor();
  const analyze = review.getByRole("button", { name: "Read documents with AI", exact: true });
  await sandboxPage.getByTestId("document-ai-disclosure").getByText("openai · gpt-4.1").waitFor();
  assert.equal(await analyze.isDisabled(), true);
  await sandboxPage.getByTestId("document-ai-disclosure").getByRole("checkbox").check();
  await analyze.click();
  await review.getByText("Different values in the source documents", { exact: true }).waitFor();
  await review.getByRole("button", { name: "Select values without conflicts" }).click();
  assert.equal(await review.getByRole("radio", { name: "88 / 100" }).isChecked(), false);
  assert.equal(await review.getByRole("radio", { name: "89 / 100" }).isChecked(), false);
  await review.getByRole("button", { name: "Synthetic transcript.pdf · Page 2", exact: true }).click();
  await review.getByText("2 / 2", { exact: true }).waitFor();
  if (screenshotDir) {
    const grade = review.getByRole("group", { name: "Grade average" });
    await grade.scrollIntoViewIfNeeded();
    await sandboxPage.screenshot({ path: path.join(screenshotDir, "document-and-ai-review.png") });
  }
  assert.equal(await review.getByLabel("Document type", { exact: true }).inputValue(), "diploma_transcript");
  await review.getByRole("checkbox", { name: "Select file", exact: true }).check();
  await review.getByRole("button", { name: "Synthetic admission.pdf", exact: true }).and(review.locator("[aria-pressed]")).click();
  assert.equal(await review.getByLabel("Document type", { exact: true }).inputValue(), "passport");
  await review.getByRole("checkbox", { name: "Select file", exact: true }).check();
  await review.getByRole("radio", { name: "89 / 100" }).check();
  assert.equal(calls.documentSaves.length, 0);
  await review.getByRole("button", { name: /^Approve \d+ selected$/ }).click();
  await sidebar.locator("input").filter({ visible: true }).first().waitFor();
  assert.deepEqual(calls.extracts, Array.from({ length: 2 }, () => ({ providerPolicyHash: policyHash, providerConsent: true })));
  assert.deepEqual(calls.documentSaves.map(call => call.documentType), ["diploma_transcript", "passport"]);
  await sidebar.getByRole("button", { name: "Create Student", exact: true }).click();
  await sidebar.getByRole("button", { name: "Add Application", exact: true }).waitFor();
  assert.equal(calls.students[0]?.gpa, "89 / 100");
  await sidebar.getByText("Synthetic Management", { exact: true }).first().waitFor();
  await sidebar.getByRole("button", { name: "Add Application", exact: true }).click();
  await sidebar.getByText("Synthetic Management", { exact: true }).first().waitFor();
  assert.equal(calls.documentSaves[0]?.ownerId, lead.id);
  assert.equal(calls.apps.length, 1);
  assert.equal(calls.apps[0].sandboxConversationId, threadId);
  assert.equal(calls.apps[0].studentId, student.id);
  assert.equal(calls.apps[0].programId, 52);
  const reply = sandboxPage.getByTestId("inbox-sandbox-reply");
  await reply.getByRole("textbox", { name: "Test reply" }).fill("Synthetic reply from Inbox");
  await reply.getByRole("button", { name: "Send reply" }).click();
  await sandboxRow.getByText("Synthetic reply from Inbox", { exact: true }).waitFor();
  assert.equal(calls.replies.length, 1);
  assert.equal(calls.replies[0].setupId, setupId);
  assert.match(calls.replies[0].requestId, /^[a-f0-9-]{36}$/);
  assert.deepEqual(calls.generalMessages, []);
  failedSync = true;
  await sandboxPage.clock.runFor(30_500);
  await reply.getByRole("alert").waitFor();
  addMessage(711, "Reply after a temporary read error");
  await sandboxPage.clock.runFor(30_500);
  await sandboxRow.getByText("Reply after a temporary read error", { exact: true }).waitFor();
  assert.equal(await reply.getByRole("alert").count(), 0);
  await sandboxPage.close();
  console.log("Sandbox documents followed normal Inbox matching, disclosure, document assignment, student review and application creation.");
} catch (error) {
  await sandboxPage?.getByRole("button", { name: "Technical details" }).click({ timeout: 800 }).catch(() => {});
  await page?.getByRole("button", { name: "Technical details" }).click({ timeout: 800 }).catch(() => {});
  console.error("Synthetic Inbox fixture", {
    sandboxBody: (await sandboxPage?.locator("body").innerText().catch(() => ""))?.slice(0, 2400),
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
