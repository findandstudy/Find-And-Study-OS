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
let inboxConnections = 0;
const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  if (url.pathname === "/api/inbox/events") {
    inboxConnections++;
    await liveReady.promise;
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
    res.write("event: inbox_message\ndata: {}\n\n");
    return;
  }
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
const actionStyle = button => button.evaluate(element => {
  const { height, width } = element.getBoundingClientRect();
  const style = getComputedStyle(element);
  return { height, width, border: style.borderColor, background: style.backgroundColor, radius: style.borderRadius };
});
const firstResponse = Promise.withResolvers();
const olderResponse = Promise.withResolvers();
let initialRequests = 0;
let retryRequests = 0;
let availableChannels = ["whatsapp", "web_form"];
let browser;
let page;
let sandboxPage;
const pageErrors = [];
const navigations = [];
const apiPaths = new Set();

try {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({
    ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } : { channel: "chrome" }),
    args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
  });
  page = await browser.newPage();
  // An isolated CI browser may report offline even though the local SSE
  // fixture and intercepted APIs are available. Simulate an online browser.
  const simulateOnline = () => Object.defineProperty(navigator, "onLine", { configurable: true, get: () => true });
  await page.addInitScript(simulateOnline);
  page.setDefaultTimeout(12_000);
  page.on("pageerror", error => pageErrors.push(error.message));
  page.on("console", message => { if (message.type() === "error") pageErrors.push(message.text()); });
  page.on("framenavigated", frame => { if (frame === page.mainFrame()) navigations.push(frame.url()); });
  await page.addInitScript(() => {
    localStorage.setItem("edcons_lang", "en");
    localStorage.setItem("inbox.pinnedTab", "mine");
    localStorage.setItem("inbox_show_tests", "true");
  });
  await page.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.origin !== base) return route.abort();
    if (!url.pathname.startsWith("/api/")) return route.continue();
    apiPaths.add(url.pathname);
    if (url.pathname === "/api/inbox/events") return route.continue();
    if (route.request().headers().accept === "text/event-stream") return route.fulfill({ status: 204 });
    let json = {};
    let status = 200;
    if (url.pathname === "/api/inbox/conversations") {
      assert.equal(url.searchParams.has("showTests"), false);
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
      json = { accounts: [{ id: 28, channel: "whatsapp", displayName: "Synthetic receiving line", isActive: true }],
        availableChannels, staffInboxFeatures: { waiting: true, urgency: true } };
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
  assert.equal(inboxConnections, 1, "sidebar and inbox share the open event stream");
  assert.equal(await page.getByTestId("inbox-list-loading").count(), 0);

  const toolbar = page.getByTestId("inbox-list-toolbar");
  assert.equal((await toolbar.innerText()).trim(), "All");
  assert.equal(await page.getByTestId("button-inbox-show-tests").count(), 0);
  const filterButtons = ["button-inbox-tab-filter", "button-inbox-person-filter", "button-inbox-channel-filter", "select-inbox-account-filter"];
  const filterStyles = await Promise.all(filterButtons.map(id => page.getByTestId(id).evaluate(button => {
    const style = getComputedStyle(button);
    return {
      height: button.getBoundingClientRect().height,
      border: style.border,
      background: style.backgroundColor,
      radius: style.borderRadius,
      padding: style.paddingInline,
      chevronInset: button.getBoundingClientRect().right - button.lastElementChild.getBoundingClientRect().right,
    };
  })));
  for (const style of filterStyles.slice(1)) assert.deepEqual(style, filterStyles[0]);
  const connection = toolbar.getByRole("button", { name: "Live", exact: true });
  await connection.waitFor();
  assert.match(await connection.locator("span").getAttribute("class"), /bg-emerald-600/);
  assert.equal(await connection.innerText(), "");
  const newConversation = toolbar.getByRole("button", { name: "New Conversation", exact: true });
  assert.equal(await newConversation.innerText(), "");
  const primaryStyle = await actionStyle(newConversation);
  assert.equal(primaryStyle.height, filterStyles[0].height);
  assert.equal(primaryStyle.width, primaryStyle.height);
  assert.notEqual(primaryStyle.background, filterStyles[0].background);
  await newConversation.click();
  await page.getByRole("dialog", { name: "New WhatsApp Conversation" }).waitFor();
  await page.keyboard.press("Escape");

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
  const allChannels = page.getByRole("button", { name: "All Channels", exact: true });
  await allChannels.click();
  const channelMenu = page.getByRole("menu");
  const whatsAppOption = channelMenu.getByRole("menuitem", { name: "WhatsApp", exact: true });
  await whatsAppOption.waitFor();
  assert.equal(await channelMenu.getByRole("menuitem", { name: "All Channels", exact: true }).getAttribute("aria-current"), "true");
  assert.deepEqual((await channelMenu.getByRole("menuitem").allTextContents()).map(label => label.trim()),
    ["All Channels", "WhatsApp", "Web Form"]);
  const filteredRequest = page.waitForRequest(request => {
    const url = new URL(request.url());
    return url.pathname === "/api/inbox/conversations" && url.searchParams.get("channel") === "whatsapp";
  });
  await whatsAppOption.click();
  const filteredUrl = new URL((await filteredRequest).url());
  assert.equal(filteredUrl.searchParams.get("search"), "second filter");
  assert.equal(filteredUrl.searchParams.get("assignment"), "mine");

  availableChannels = [];
  await page.getByRole("button", { name: "WhatsApp", exact: true }).click();
  await whatsAppOption.waitFor({ state: "detached" });
  assert.deepEqual((await channelMenu.getByRole("menuitem").allTextContents()).map(label => label.trim()), ["All Channels"]);
  await page.keyboard.press("Escape");
  await allChannels.waitFor();
  const accountFilter = page.getByTestId("select-inbox-account-filter");
  const normalShadow = await accountFilter.evaluate(button => getComputedStyle(button).boxShadow);
  await accountFilter.press("Enter");
  const allAccounts = page.getByRole("menuitem", { name: "All receiving accounts", exact: true });
  await allAccounts.waitFor();
  assert.equal(await allAccounts.getAttribute("aria-current"), "true");
  const accountRequest = page.waitForRequest(request => {
    const url = new URL(request.url());
    return url.pathname === "/api/inbox/conversations" && url.searchParams.get("channelAccountId") === "28";
  });
  const receivingOption = page.getByRole("menuitem", { name: "WhatsApp · Synthetic receiving line · #28", exact: true });
  await receivingOption.press("Enter");
  await accountRequest;
  await accountFilter.waitFor();
  assert.equal(await accountFilter.innerText(), "WhatsApp · Synthetic receiving line · #28");
  await page.waitForFunction(() => document.activeElement?.matches('[data-testid="select-inbox-account-filter"]:focus-visible'));
  const accountFocus = await accountFilter.evaluate(button => {
    const style = getComputedStyle(button);
    return { outline: style.outlineStyle, width: style.outlineWidth, shadow: style.boxShadow };
  });
  assert.deepEqual(accountFocus, { outline: "solid", width: "2px", shadow: normalShadow });
  await toolbar.getByTestId("button-inbox-tab-filter").click();
  const openInboxRequest = page.waitForRequest(request => {
    const url = new URL(request.url());
    return url.pathname === "/api/inbox/conversations" && url.searchParams.get("tab") === "open";
  });
  await page.getByRole("menuitem", { name: "Open", exact: true }).click();
  await openInboxRequest;
  console.log("Inbox browser regression passed: aligned filters, account selection, keyboard focus, live refresh, retry and pagination.");

  // The sandbox adapter supplies the normal Inbox feed and conversation.
  // Every request to the staging-shaped origin is intercepted.
  const sandboxOrigin = "https://staging.findandstudy.com";
  const sandboxPath = "/api/integrations/zernio/whatsapp-sandbox/chat";
  const setupId = "40adfdec-90ed-4fe2-a45c-793a14b068e3";
  const threadId = 701;
  const mediaReplies = [];
  const templateSamples = [
    { id: 901, name: "greeting", content: "Hello there", channel: "whatsapp", isActive: true },
    { id: 902, name: "offer", externalTemplateName: "offer_follow_up", content: "Welcome {{ 1 }}", variables: [], approvalStatus: "approved", channel: "whatsapp", isActive: true },
    { id: 903, name: "hold", externalTemplateName: "pending", content: "Pending review", approvalStatus: "pending", channel: "whatsapp", isActive: true },
    { id: 904, name: "off", content: "Inactive", channel: "whatsapp", isActive: false },
  ];
  const lead = {
    id: 321, firstName: "Synthetic", lastName: "Lead", email: "sandbox@example.invalid",
    phone: "+12025550167", interestedLevel: "Bachelor", interestedCountry: "Turkey",
    interestedUniversity: "Synthetic University", interestedProgram: "Synthetic Management", status: "new",
  };
  const student = {
    ...lead, id: 322, firstName: "SYNTHETIC", lastName: "REVIEW",
    motherName: "İpek Örnek", fatherName: "Emre Örnek",
    email: "qa-inbox-student-20261213@example.invalid",
    status: "active", originDisplayName: "Find And Study",
  };
  const attachment = { name: "Synthetic admission.pdf", mimeType: "application/pdf", type: "file", url: "/api/inbox/media/703/0" };
  const policyHash = "a".repeat(64);
  const { PDFDocument } = requireApi("pdf-lib");
  const pdf = await PDFDocument.create();
  pdf.addPage().drawText("Synthetic WhatsApp attachment");
  const pdfBytes = Buffer.from(await pdf.save());
  const messages = [];
  const addMessage = (id, content, metadata = {}, direction = "inbound") => {
    messages.push({ id, conversationId: threadId, channel: "whatsapp", content, status: "received",
      senderId: null, direction, sentAt: new Date().toISOString(), createdAt: new Date().toISOString(), metadata });
  };
  addMessage(702, "STAGING OK");
  addMessage(703, "", { attachments: [attachment] });
  let synced = false;
  let linkedLead = false;
  let linkedStudent = false;
  let savedDocument = null;
  let savedApplication = null;
  let profileApplications = null;
  let savedApplicationDocument = null;
  let taskArchived = false;
  let failedSync = false;
  const calls = { replies: [], extracts: [], apps: [], stageDocuments: [], stageChanges: [], documentSaves: [], generalMessages: [], providerBlocks: [], localBlocks: [], taskArchives: [] };
  const localBlocksById = new Map();
  const nativeDialogs = [];
  const testAccount = { id: 28, channel: "whatsapp", provider: "zernio", displayName: "Synthetic receiving line", isActive: true };
  const ordinaryConversation = { ...row(9, "Ordinary test conversation"), channel: "whatsapp", channelAccountId: testAccount.id, channelAccount: testAccount };
  const unreadConversation = {
    ...row(78, "Synthetic Applicant With an Exceptionally Long Conversation Name"),
    unreadCount: 7,
    awaitingReply: true,
    staffWaitingSince: new Date(Date.now() - 129 * 60 * 60_000).toISOString(),
    staffSourceBadge: { domain: "example.invalid", form: null, branded: false },
    lastMessagePreview: "Synthetic preview",
  };
  let providerBlock = null;
  let swipeFixtures = [];
  const swipeRequests = [];
  let sandboxLanguage = "en";
  const deferredAssets = new Set();
  sandboxPage = await browser.newPage({ viewport: { width: 1440, height: 900 }, serviceWorkers: "block", hasTouch: true });
  await sandboxPage.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: sandboxOrigin });
  sandboxPage.on("pageerror", error => pageErrors.push(error.message));
  sandboxPage.on("console", message => { if (message.type() === "error") pageErrors.push(message.text()); });
  sandboxPage.on("dialog", async dialog => {
    nativeDialogs.push(dialog.type());
    await dialog.dismiss();
  });
  sandboxPage.setDefaultTimeout(12_000);
  await sandboxPage.addInitScript(simulateOnline);
  await sandboxPage.clock.install();
  await sandboxPage.addInitScript(() => {
    localStorage.setItem("edcons_client_state_version", "2026-12-01");
    sessionStorage.setItem("edcons_recover:/staff/messages", String(Date.now()));
    localStorage.setItem("edcons_lang", "en");
    localStorage.setItem("inbox.pinnedTab", "mine");
    localStorage.setItem("inbox.listWidth", "400");
  });
  const conversation = () => ({
    id: threadId, title: "WhatsApp Sandbox", channel: "whatsapp", status: "open", unreadCount: 0,
    metadata: { sandboxSetupId: setupId }, unmatched: !linkedLead, isArchived: false,
    lastMessageAt: messages.at(-1).sentAt, lastMessagePreview: messages.at(-1).content || messages.at(-1).metadata.attachments[0].name,
  });

  const routeSandbox = async route => {
    const request = route.request();
    const url = new URL(request.url());
    const pathname = url.pathname;
    if (url.origin !== sandboxOrigin) return route.abort();
    if (!pathname.startsWith("/api/")) {
      if (/^\/assets\/(?:pdf-|pdf\.worker|jspdf\.|vendor-excel-)/.test(pathname)) deferredAssets.add(pathname);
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
    } else if (pathname === "/api/message-templates") {
      json = { data: templateSamples };
    } else if (pathname === "/api/inbox/whatsapp-templates/available") {
      assert.equal(url.searchParams.get("conversationId"), "9");
      json = { data: [templateSamples[1]] };
    } else if (pathname === thread + "/template-preview") {
      json = { content: request.postDataJSON().content };
    } else if (pathname === sandboxPath && posting && request.headers()["content-type"]?.startsWith("multipart/form-data")) {
      const form = await new Response(request.postDataBuffer(), { headers: request.headers() }).formData();
      assert.equal(form.get("conversationId"), String(threadId));
      assert.equal(form.get("setupId"), setupId);
      assert.match(form.get("requestId"), /^[a-f0-9-]{36}$/);
      const file = form.get("attachment");
      const id = 910 + mediaReplies.length;
      const url = "/api/inbox/media/" + id + "/0";
      const type = file.type.startsWith("audio/") ? "audio" : file.type.startsWith("image/") ? "image" : "file";
      mediaReplies.push({ type, file, url, text: form.get("message") });
      addMessage(id, form.get("message"), { attachments: [{ name: file.name, mimeType: file.type, type, url }] }, "outbound");
      json = { ok: true };
    } else if (mediaReplies.some(row => row.url === pathname)) {
      const { file } = mediaReplies.find(row => row.url === pathname);
      return route.fulfill({ contentType: file.type, body: Buffer.from(await file.arrayBuffer()) });
    } else if (pathname === sandboxPath && posting) {
      const payload = request.postDataJSON();
      calls.replies.push(payload);
      addMessage(710, payload.message, {}, "outbound");
      json = { ok: true };
    } else if (pathname === "/api/inbox/conversations") {
      const search = url.searchParams.get("search");
      const matching = !search || messages.some(message => message.content.includes(search));
      const archived = url.searchParams.get("tab") === "archived";
      json = rows([ordinaryConversation, unreadConversation, ...(synced && matching ? [conversation()] : []), ...swipeFixtures]
        .filter(item => Boolean(item.isArchived) === archived));
    } else if (pathname === "/api/inbox/conversations/78/read-state" && posting) {
      const { unread } = request.postDataJSON();
      unreadConversation.unreadCount = unread ? 1 : 0;
      swipeRequests.push({ action: "read-state", unread });
      json = { unreadCount: unreadConversation.unreadCount };
    } else if (pathname === "/api/inbox/conversations/9/star" && posting) {
      ordinaryConversation.isStarred = !ordinaryConversation.isStarred;
      swipeRequests.push({ action: "star" });
      json = { starred: ordinaryConversation.isStarred };
    } else if (pathname === "/api/inbox/conversations/9/subscribe" && posting) {
      ordinaryConversation.isSubscribed = !ordinaryConversation.isSubscribed;
      swipeRequests.push({ action: "subscribe" });
      json = { subscribed: ordinaryConversation.isSubscribed };
    } else if (posting && /^\/api\/inbox\/conversations\/bulk-(?:un)?archive$/.test(pathname)) {
      const { ids } = request.postDataJSON();
      const restoring = pathname.endsWith("bulk-unarchive");
      assert.deepEqual(ids, [ordinaryConversation.id]);
      ordinaryConversation.isArchived = !restoring;
      swipeRequests.push({ action: restoring ? "restore" : "archive", ids });
      json = restoring ? { restored: 1 } : { archived: 1 };
    } else if (pathname === "/api/inbox/conversations/9") {
      json = { conversation: ordinaryConversation, externalContact: { id: 308, displayName: "Synthetic Contact", isBlocked: localBlocksById.get(9) ?? false },
        withinWindow: true, messages: [], providerBlock };
    } else if (pathname === "/api/inbox/conversations/78") {
      json = { conversation: unreadConversation, externalContact: { id: 309, displayName: "Synthetic Web Contact", isBlocked: localBlocksById.get(78) ?? false },
        withinWindow: true, messages: [], student: { ...student, id: 88 } };
    } else if (pathname === "/api/inbox/conversations/9/staff-assist") {
      json = {
        draft: false, review: false, snooze: { until: null, lastInboundId: 1 }, source: null, identity: null,
        requests: { applications: [{ id: 83, program: "Synthetic Management", university: null, documents: ["Academic transcript"] }], tooMany: false },
      };
    } else if (pathname === "/api/inbox/conversations/9/provider-block") {
      assert.equal(request.method(), "PATCH");
      const payload = request.postDataJSON();
      calls.providerBlocks.push(payload);
      providerBlock = { blocked: payload.blocked, confirmedAt: new Date().toISOString() };
      json = { confirmed: true, confirmation: providerBlock };
    } else if (pathname.endsWith("/block") && request.method() === "PATCH") {
      const id = Number(pathname.split("/").at(-2));
      const payload = request.postDataJSON();
      calls.localBlocks.push({ id, ...payload });
      localBlocksById.set(id, payload.blocked);
      json = { data: { isBlocked: payload.blocked } };
    } else if (pathname === thread) {
      json = {
        conversation: conversation(),
        externalContact: { id: 307, displayName: "WhatsApp Sandbox", leadId: linkedLead ? lead.id : null, studentId: linkedStudent ? student.id : null, phone: null },
        withinWindow: true, messages, lead: linkedLead ? lead : null, student: linkedStudent ? student : null,
      };
    } else if (pathname === thread + "/match-suggestions") {
      json = { candidates: [{ type: "lead", id: lead.id, name: "Synthetic Lead", firstName: "Synthetic", lastName: "Lead" }], outcome: "strong" };
    } else if (pathname === thread + "/staff-assist") {
      json = {
        draft: false, review: false, snooze: null, requests: null,
        source: { domain: "example.invalid", page: "https://example.invalid/admissions", source: "Website", form: null, firstSeenAt: "2026-12-13T06:00:00Z", utm: {} },
        identity: { leadStage: "New", studentStage: linkedStudent ? "Active" : null, nameDifference: null },
      };
    } else if (pathname === thread + "/match" && posting) {
      const body = request.postDataJSON();
      if (body.entityType === "student" || body.type === "student" || body.studentId === student.id) linkedStudent = true;
      linkedLead = true;
    } else if (pathname === "/api/inbox/media/703/0") {
      return route.fulfill({ contentType: "application/pdf", body: pdfBytes });
    } else if (pathname === thread + "/messages/703/attachments/0/save-as-document") {
      calls.documentSaves.push(request.postDataJSON());
      savedDocument = { id: 17, name: attachment.name, type: "passport", status: "pending", sourceMessageId: 703, sourceAttachmentId: "703:0" };
      return route.fulfill({ status: 201, json: savedDocument });
    } else if (pathname === thread + "/messages/703/attachments/0/extract-for-student") {
      calls.extracts.push(request.postDataJSON());
      json = { extracted: {
        firstName: "Synthetic", lastName: "Review", email: "sandbox@example.invalid", passportNumber: "SYNTH1234",
        dateOfBirth: "2002-05-30", nationality: "Turkey", highSchool: "Synthetic School", graduationYear: 2020, gpa: "88/100",
      } };
    } else if (pathname === thread + "/messages" && posting) {
      calls.generalMessages.push(request.postDataJSON());
    } else if (pathname === "/api/ai/document-provider-policy") {
      json = { hash: policyHash, providers: [{ provider: "openai", model: "gpt-4.1" }] };
    } else if (pathname === "/api/students" && posting) {
      return route.fulfill({ status: 201, json: student });
    } else if (pathname === "/api/students/" + student.id) {
      json = student;
    } else if (pathname === "/api/students/" + student.id + "/portal-readiness") {
      json = { applicable: false, supported: true, ready: false, missing: [], incompatible: [] };
    } else if (pathname === "/api/students") {
      json = { data: [student] };
    } else if (pathname === "/api/leads") {
      json = { data: [lead] };
    } else if (pathname === "/api/public/countries" || pathname === "/api/countries") {
      json = [{ id: 1, name: "Turkey", code: "TR" }];
    } else if (pathname === "/api/catalog-options") {
      json = { grouped: { documents: [{ id: 5, category: "documents", value: "passport", isActive: true, sortOrder: 0 }] } };
    } else if (pathname === "/api/document-requirements/effective") {
      json = { requirements: [{ id: 55, documentType: "passport", label: "Passport", mandatory: true, sortOrder: 0 }] };
    } else if (/^\/api\/(?:students|leads)\/\d+\/documents$/.test(pathname)) {
      json = savedDocument ? [savedDocument] : [];
    } else if (pathname === "/api/students/88/application-doc-preflight") {
      json = { missingDocs: [{ type: "passport", label: "Passport" }, { type: "transcript", label: "Academic transcript" }], mandatoryCount: 2 };
    } else if (pathname.endsWith("/application-doc-preflight")) {
      json = { missingDocs: savedDocument ? [] : [{ type: "passport", label: "Passport" }], mandatoryCount: 1 };
    } else if (pathname === "/api/course-finder/filters") {
      json = { countries: ["Turkey"] };
    } else if (pathname === "/api/universities") {
      json = { data: [{ id: 51, name: "Synthetic University" }] };
    } else if (pathname === "/api/universities/51/logo") {
      return route.fulfill({
        contentType: "image/svg+xml",
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="navy"/></svg>',
      });
    } else if (pathname === "/api/universities/53/logo") {
      return route.fulfill({ status: 404, json: { error: "Logo not found" } });
    } else if (pathname === "/api/programs") {
      json = { data: [{ id: 52, name: "Synthetic Management" }] };
    } else if (pathname === "/api/applications" && posting) {
      calls.apps.push(request.postDataJSON());
      savedApplication = { id: 991, programName: "Synthetic Management", universityName: "Synthetic University", stage: "review_pending_legacy" };
      return route.fulfill({ status: 201, json: savedApplication });
    } else if (pathname === "/api/applications") {
      const studentApps = url.searchParams.get("studentId") === String(student.id);
      json = { data: studentApps ? profileApplications ?? (savedApplication ? [savedApplication] : []) : [] };
    } else if (pathname === "/api/applications/991/stage-documents") {
      if (posting) {
        const payload = request.postDataJSON();
        calls.stageDocuments.push({ stage: payload.stage, validUntil: payload.validUntil, fileName: payload.fileName });
        savedApplicationDocument = { id: 81, stage: payload.stage, fileName: payload.fileName, hasFileData: true };
        return route.fulfill({ status: 201, json: savedApplicationDocument });
      }
      json = savedApplicationDocument ? [savedApplicationDocument] : [];
    } else if (pathname === "/api/applications/991" && request.method() === "PATCH") {
      calls.stageChanges.push(request.postDataJSON());
      json = savedApplication;
    } else if (pathname === "/api/tasks") {
      json = { data: taskArchived ? [] : [{ id: 91, title: "Synthetic task for confirmation", priority: "medium", status: "todo", createdAt: new Date().toISOString() }] };
    } else if (pathname === "/api/tasks/91" && request.method() === "DELETE") {
      taskArchived = true;
      calls.taskArchives.push(91);
      json = { ok: true };
    } else if (pathname === "/api/integrations/live-mode") {
      json = { live: false, zernioWhatsAppSandbox: true };
    } else if (pathname === "/api/auth/me") {
      json = { id: 987654, firstName: "Test", lastName: "Admin", role: "super_admin", language: sandboxLanguage, isActive: true, emailVerified: true };
    } else if (pathname === "/api/inbox/filter-accounts") {
      json = { accounts: [testAccount], availableChannels: ["whatsapp"], providerBlockEnabled: true, staffInboxFeatures: { source: true, identityReview: true, digest: true, snooze: true } };
    } else if (pathname === "/api/settings/available-years") {
      json = { years: [2026] };
    } else if (pathname === "/api/notification-preferences") {
      json = { preferences: { popup: false, sound: false, browser: false } };
    } else if (pathname === "/api/pipeline-stages/student") {
      json = [{ key: "active", label: "Active", entityType: "student" }];
    } else if (pathname === "/api/pipeline-stages/lead") {
      json = [{ key: "new", label: "New", entityType: "lead" }];
    } else if (pathname === "/api/pipeline-stages/application") {
      json = [
        { key: "inquiry", label: "Inquiry", uploadPermissionLevel: "none" },
        { key: "application_fee_paid", label: "Application Fee Paid", uploadPermissionLevel: "staff_only" },
        { key: "offer_received", label: "Offer Letter", uploadPermissionLevel: "admin_only", requiresValidUntil: true },
      ];
    } else if (pathname.startsWith("/api/pipeline-stages/") || pathname.endsWith("/stage-documents") || pathname.includes("popup") || pathname.includes("notifications")) {
      json = [];
    }
    return route.fulfill({ json });
  };
  await sandboxPage.route("**/*", routeSandbox);
  const device = await sandboxPage.context().newCDPSession(sandboxPage);
  await device.send("Emulation.setTouchEmulationEnabled", { enabled: false });
  // Some Linux headless builds report neither a mouse nor touch after
  // disabling touch emulation. Provide the missing mouse in this fixture.
  // Re-enabling touch below still exercises the actual tablet breakpoint.
  await sandboxPage.addInitScript(() => {
    const media = window.matchMedia.bind(window);
    if (media("(pointer: fine)").matches || media("(pointer: coarse)").matches) return;
    window.matchMedia = query => media(query === "(min-width: 1024px) and (hover: hover) and (pointer: fine)"
      ? "(min-width: 1024px) and (not (pointer: coarse))"
      : query);
  });

  sandboxPage.on("requestfailed", request => { if (request.url().startsWith(sandboxOrigin)) pageErrors.push(new URL(request.url()).pathname + " " + request.failure()?.errorText); });
  await sandboxPage.goto(sandboxOrigin + "/staff/messages");
  const sandboxRow = sandboxPage.getByTestId("inbox-conversation-item").filter({ hasText: "WhatsApp Sandbox" });
  await sandboxRow.waitFor();
  assert.equal(await sandboxRow.count(), 1);
  await sandboxPage.getByText("Ordinary test conversation", { exact: true }).click();
  await sandboxPage.setViewportSize({ width: 1250, height: 900 });
  const compactToolbar = sandboxPage.getByTestId("inbox-list-toolbar");
  const conversationList = sandboxPage.getByTestId("inbox-conversation-list");
  const selectOnList = sandboxPage.getByTestId("button-inbox-select-mode");
  const listActionsFit = () => conversationList.evaluate(list => {
    const actions = list.querySelector('[data-testid="inbox-list-actions"]');
    const bounds = actions.getBoundingClientRect();
    const buttons = Array.from(actions.children).map(button => button.getBoundingClientRect());
    return buttons.every(button => button.left >= bounds.left - 0.5 && button.right <= bounds.right + 0.5
      && Math.abs(button.top - buttons[0].top) < 1);
  });
  const waitForToolbarLayout = () => sandboxPage.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  });
  await selectOnList.waitFor();
  await waitForToolbarLayout();
  assert.equal(await listActionsFit(), true, "Select fits at the compact breakpoint");
  const compactListWidth = (await conversationList.boundingBox()).width;
  const offlineStatus = compactToolbar.getByRole("button", { name: "Offline · Retry", exact: true });
  await offlineStatus.waitFor();
  assert.match(await offlineStatus.locator("span").getAttribute("class"), /bg-red-600/);
  assert.equal(await compactToolbar.evaluate(node => node.scrollWidth <= node.clientWidth), true);
  const reconnect = sandboxPage.waitForRequest(request => new URL(request.url()).pathname === "/api/inbox/events");
  await offlineStatus.click();
  await reconnect;
  await sandboxPage.setViewportSize({ width: 1440, height: 900 });
  const resizeHandle = sandboxPage.getByTestId("inbox-list-resizer");
  await resizeHandle.waitFor();
  await waitForToolbarLayout();
  assert.ok((await conversationList.boundingBox()).width > compactListWidth);
  const unreadRow = sandboxPage.getByTestId("inbox-conversation-item").filter({ hasText: unreadConversation.title });
  await unreadRow.scrollIntoViewIfNeeded();
  const unreadLabel = unreadRow.getByText("Unread", { exact: true });
  assert.equal(await unreadLabel.isVisible(), true);
  const handle = await resizeHandle.boundingBox();
  assert.ok(handle);
  await sandboxPage.mouse.move(handle.x + handle.width / 2, handle.y + 50);
  await sandboxPage.mouse.down();
  await sandboxPage.mouse.move(Math.max(1, handle.x - 360), handle.y + 50, { steps: 6 });
  await sandboxPage.mouse.up();
  await sandboxPage.waitForFunction(width => localStorage.getItem("inbox.listWidth") === String(width), compactListWidth);
  assert.equal((await conversationList.boundingBox()).width, compactListWidth);
  assert.equal(await listActionsFit(), true, "Select still fits after dragging past the minimum");
  const name = unreadRow.getByTestId("inbox-conversation-name");
  const wait = unreadRow.getByTestId("staff-inbox-wait-duration");
  const count = unreadRow.getByTestId("unread-badge-78");
  assert.equal(await name.getAttribute("title"), unreadConversation.title);
  assert.equal(await name.evaluate(element => getComputedStyle(element).webkitLineClamp), "2");
  assert.equal(await unreadLabel.isVisible(), false);
  assert.equal(await wait.getAttribute("data-overdue"), "true");
  assert.equal(await count.textContent(), "7");
  assert.equal(await unreadRow.getByTestId("button-read-state-78").isVisible(), true);
  const [rowBounds, nameBounds, waitBounds, countBounds] = await Promise.all(
    [unreadRow, name, wait, count].map(locator => locator.boundingBox()),
  );
  assert.ok(rowBounds && nameBounds && waitBounds && countBounds);
  assert.ok(nameBounds.width > rowBounds.width * 0.7, "The name occupies most of the compact row");
  assert.ok(waitBounds.y >= nameBounds.y + nameBounds.height, "Waiting time has a separate line from the name");
  assert.ok(waitBounds.x + waitBounds.width <= countBounds.x, "Waiting time and unread count do not overlap");
  const blockOnWhatsApp = sandboxPage.getByRole("button", { name: "Block on WhatsApp", exact: true });
  const unblockOnWhatsApp = sandboxPage.getByRole("button", { name: "Unblock on WhatsApp", exact: true });
  const threadActions = sandboxPage.getByTestId("inbox-thread-actions");
  const snooze = threadActions.getByRole("button", { name: "Snooze", exact: true });
  const assign = threadActions.getByTestId("button-assign-staff");
  const markUnread = threadActions.getByTestId("button-mark-conversation-unread");
  const subscribe = threadActions.getByRole("button", { name: "Subscribe", exact: true });
  const neutralStyle = await actionStyle(markUnread);
  assert.deepEqual(await actionStyle(subscribe), neutralStyle);
  for (const action of [snooze, assign]) {
    const { width, ...style } = await actionStyle(action);
    const { width: iconWidth, ...reference } = neutralStyle;
    assert.deepEqual(style, reference);
    assert.ok(width >= iconWidth);
  }
  const dangerStyle = await actionStyle(blockOnWhatsApp);
  assert.equal(dangerStyle.height, neutralStyle.height);
  assert.equal(dangerStyle.width, neutralStyle.width);
  assert.notEqual(dangerStyle.background, neutralStyle.background);
  await snooze.click();
  await sandboxPage.getByRole("menuitem", { name: "For one hour", exact: true }).waitFor();
  await sandboxPage.keyboard.press("Escape");
  await assign.click();
  await sandboxPage.getByTestId("input-assign-staff-search").waitFor();
  await sandboxPage.keyboard.press("Escape");
  const blockDialog = sandboxPage.getByRole("alertdialog");
  const confirmBlock = blockDialog.getByRole("button", { name: "Block", exact: true });
  const confirmUnblock = blockDialog.getByRole("button", { name: "Unblock", exact: true });
  await blockOnWhatsApp.click();
  await blockDialog.getByRole("heading", { name: "Block on WhatsApp", exact: true }).waitFor();
  await blockDialog.getByText("Synthetic receiving line", { exact: true }).waitFor();
  await blockDialog.getByText("Synthetic Contact", { exact: true }).waitFor();
  await sandboxPage.waitForFunction(() => document.activeElement?.textContent.trim() === "Cancel");
  await sandboxPage.setViewportSize({ width: 375, height: 720 });
  const mobileDialogBounds = await blockDialog.boundingBox();
  assert.ok(mobileDialogBounds && mobileDialogBounds.x > 0 && mobileDialogBounds.x + mobileDialogBounds.width < 375);
  await sandboxPage.setViewportSize({ width: 1440, height: 900 });
  await sandboxPage.keyboard.press("Escape");
  await blockDialog.waitFor({ state: "hidden" });
  assert.deepEqual(calls.providerBlocks, []);
  await sandboxPage.waitForFunction(() => document.activeElement?.matches('[data-testid="button-toggle-whatsapp-block"]'));
  await blockOnWhatsApp.click();
  await confirmBlock.click();
  await unblockOnWhatsApp.waitFor({ state: "visible" });
  await unblockOnWhatsApp.click();
  await blockDialog.getByRole("heading", { name: "Unblock on WhatsApp", exact: true }).waitFor();
  assert.match(await blockDialog.innerText(), /removal of the block/);
  await confirmUnblock.click();
  await blockOnWhatsApp.waitFor({ state: "visible" });
  assert.deepEqual(calls.providerBlocks, [
    { blocked: true, confirm: "PROVIDER_BLOCK_CHANGE" },
    { blocked: false, confirm: "PROVIDER_BLOCK_CHANGE" },
  ]);
  assert.deepEqual(calls.localBlocks, []);

  const draftTools = sandboxPage.getByTestId("inbox-draft-tools");
  const requestDocuments = draftTools.getByRole("button", { name: "Request missing documents", exact: true });
  const dismissDraft = draftTools.getByRole("button", { name: "Dismiss", exact: true });
  const suggestionPanel = draftTools.getByTestId("inbox-draft-suggestion");
  const replyEditor = sandboxPage.getByPlaceholder("Type a reply…", { exact: true });
  await requestDocuments.click();
  await dismissDraft.waitFor();
  const documentDraft = await replyEditor.inputValue();
  assert.match(documentDraft, /Academic transcript/);
  assert.equal(await suggestionPanel.count(), 0);
  assert.ok(Math.abs((await dismissDraft.boundingBox()).y - (await requestDocuments.boundingBox()).y) < 2);
  await dismissDraft.click();
  await dismissDraft.waitFor({ state: "detached" });
  assert.equal(await replyEditor.inputValue(), documentDraft);
  await requestDocuments.click();
  await suggestionPanel.getByRole("button", { name: "Dismiss", exact: true }).click();
  await suggestionPanel.waitFor({ state: "detached" });
  assert.equal(await replyEditor.inputValue(), documentDraft);

  assert.equal(deferredAssets.size, 0, "ordinary messages do not preload document tools");
  await sandboxRow.click();
  await sandboxPage.locator('canvas[aria-label="Synthetic admission.pdf"]').first().waitFor({ state: "visible" });
  assert.ok([...deferredAssets].some(asset => asset.startsWith("/assets/pdf.worker")));
  assert.ok(![...deferredAssets].some(asset => /vendor-excel|jspdf/.test(asset)));
  await sandboxPage.getByTestId("button-toggle-whatsapp-block").waitFor({ state: "visible" });
  assert.equal(await sandboxPage.getByTestId("button-toggle-whatsapp-block").isDisabled(), true);
  assert.notEqual((await actionStyle(sandboxPage.getByTestId("button-toggle-whatsapp-block"))).background, dangerStyle.background);
  const sidebar = sandboxPage.getByTestId("lead-detail-sidebar").filter({ visible: true });
  async function verifyCopiedValue(label, value, singleLine = false) {
    const copyButton = sidebar.getByRole("button", { name: ["Copy", label, value].join(" · "), exact: true });
    if (singleLine) {
      const lines = await copyButton.locator("span").evaluate(span => {
        const range = document.createRange();
        range.selectNodeContents(span);
        return new Set(Array.from(range.getClientRects(), rect => rect.top)).size;
      });
      assert.equal(lines, 1, label + " should use the available width");
    }
    await copyButton.click();
    await sandboxPage.waitForFunction(expected => navigator.clipboard.readText().then(text => text === expected), value);
  }
  // An unmatched test phone stays unlinked until staff chooses a record by name.
  await sandboxPage.getByTestId("lead-detail-sidebar-unmatched").waitFor();
  await sandboxPage.getByRole("button", { name: "Match", exact: true }).click();
  const matchPanel = sandboxPage.getByRole("dialog").filter({ hasText: /match/i });
  await matchPanel.getByTestId("sandbox-match-search").fill("Synthetic Lead");
  await sandboxPage.clock.runFor(350);
  await matchPanel.getByRole("button", { name: "Link", exact: true }).first().click();
  await sidebar.getByRole("button", { name: "Documents", exact: true }).waitFor();
  await sidebar.getByRole("button", { name: "Documents", exact: true }).click();
  await sidebar.getByText(attachment.name, { exact: true }).waitFor();
  await sidebar.getByRole("button", { name: "Add", exact: true }).last().click();
  const assignType = sandboxPage.getByRole("dialog", { name: "What type of document is this?" });
  await assignType.getByRole("button", { name: "Passport", exact: true }).click();
  const analyze = sidebar.getByRole("button", { name: "Create Student with AI", exact: true });
  await sandboxPage.getByTestId("document-ai-disclosure").getByText("openai · gpt-4.1").waitFor();
  assert.equal(await analyze.isDisabled(), true);
  await sandboxPage.getByTestId("document-ai-disclosure").getByRole("checkbox").check();
  await analyze.click();
  await sidebar.locator("input").filter({ visible: true }).first().waitFor();
  assert.deepEqual(calls.extracts, [{ docType: "passport", providerPolicyHash: policyHash, providerConsent: true }]);
  await sidebar.getByRole("button", { name: "Create Student", exact: true }).click();
  const addApplication = sidebar.getByRole("button", { name: "Add Application", exact: true });
  await addApplication.waitFor();
  assert.equal(await addApplication.getAttribute("aria-expanded"), "false");
  await addApplication.click();
  await sidebar.getByText("Synthetic Management", { exact: true }).waitFor();
  await sidebar.getByRole("button", { name: "Create Application", exact: true }).click();
  const applicationCard = sidebar.getByTestId("inbox-application-card-991");
  await applicationCard.getByText("Synthetic Management", { exact: true }).waitFor();
  assert.equal(await addApplication.getAttribute("aria-expanded"), "false");
  assert.equal(calls.documentSaves[0]?.ownerId, lead.id);
  assert.equal(calls.apps.length, 1);
  assert.equal(calls.apps[0].sandboxConversationId, threadId);
  assert.equal(calls.apps[0].studentId, student.id);
  assert.equal(calls.apps[0].programId, 52);
  const applicationStatus = applicationCard.getByTestId("inbox-application-status-select");
  assert.equal((await applicationStatus.textContent()).trim(), "review pending legacy");
  await applicationStatus.click();
  await sandboxPage.getByRole("option", { name: "Inquiry", exact: true }).waitFor();
  await sandboxPage.keyboard.press("Escape");

  await applicationCard.getByRole("button", { name: "Upload Document", exact: true }).click();
  const stageUpload = sandboxPage.getByRole("dialog", { name: "Upload Document", exact: true });
  const upload = stageUpload.getByRole("button", { name: "Upload Document", exact: true });
  await stageUpload.locator('input[type="file"]').setInputFiles({ name: "Synthetic offer.pdf", mimeType: "application/pdf", buffer: pdfBytes });
  assert.equal(await upload.isDisabled(), true, "An upload without an eligible selected stage is blocked");
  await stageUpload.getByRole("combobox", { name: "Stage", exact: true }).click();
  await sandboxPage.getByRole("option", { name: "Offer Letter", exact: true }).click();
  await stageUpload.locator('input[type="date"]').fill("2035-01-01");
  await upload.click();
  await stageUpload.waitFor({ state: "hidden" });
  await applicationCard.getByText("Synthetic offer.pdf", { exact: true }).waitFor();
  assert.deepEqual(calls.stageDocuments, [{ stage: "offer_received", validUntil: "2035-01-01", fileName: "Synthetic offer.pdf" }]);
  assert.deepEqual(calls.stageChanges, []);
  assert.equal((await applicationStatus.textContent()).trim(), "review pending legacy");
  await sidebar.getByRole("button", { name: "Student", exact: true }).click();
  for (const [label, value] of [
    ["Name", "SYNTHETIC REVIEW"],
    ["Mother's Name", student.motherName],
    ["Father's Name", student.fatherName],
    ["Email", student.email],
    ["Phone", student.phone],
    ["Interested level", student.interestedLevel],
    ["Origin", student.originDisplayName],
  ]) {
    await verifyCopiedValue(label, value);
  }
  const studentStatus = sidebar.getByTestId("inbox-student-status-select");
  assert.equal(await studentStatus.textContent(), "Active");
  assert.equal(await sidebar.getByRole("button", { name: /^Copy · Student · Status/ }).count(), 0);
  await studentStatus.click();
  await sandboxPage.getByRole("option", { name: "Active", exact: true }).waitFor();
  await sandboxPage.keyboard.press("Escape");
  await sidebar.getByRole("button", { name: "Lead", exact: true }).click();
  for (const [label, value] of [
    ["Name", "Synthetic Lead"],
    ["First Name", lead.firstName],
    ["Last Name", lead.lastName],
    ["Email", lead.email],
    ["Phone", lead.phone],
    ["Interested level", student.interestedLevel],
    ["Origin", student.originDisplayName],
  ]) {
    await verifyCopiedValue(label, value, ["First Name", "Last Name", "Email", "Phone"].includes(label));
  }
  await sidebar.getByText("Lead source", { exact: true }).click();
  await verifyCopiedValue("Source page", "https://example.invalid/admissions");
  await sidebar.getByText("CRM record check", { exact: true }).click();
  assert.equal(await sidebar.getByTestId("inbox-lead-status-select").textContent(), "New");
  assert.equal(await studentStatus.count(), 0, "The student status selector belongs only on the Student tab");
  assert.equal(await sidebar.getByText(/Student\s*·?\s*status/i).count(), 0, "The Lead tab also omits the student's status in the CRM summary");
  await sidebar.locator("dd").filter({ hasText: /^New$/ }).waitFor();
  assert.equal(await sidebar.getByRole("button", { name: /^Copy · (Lead|Student)( · | )Status/i }).count(), 0);
  await sidebar.getByRole("button", { name: "Edit · Email", exact: true }).click();
  const emailInput = sidebar.getByTestId("sidebar-input-email");
  assert.equal(await emailInput.inputValue(), lead.email);
  await emailInput.press("Escape");
  assert.equal(await emailInput.count(), 0);
  assert.equal([...apiPaths].some(path => /^sandbox PATCH \/api\/(leads|students)\/\d+$/.test(path)), false);
  const reply = sandboxPage.getByTestId("inbox-sandbox-reply");
  const testInput = reply.getByRole("textbox", { name: "Test reply" });
  const testSend = reply.getByRole("button", { name: "Send reply" });
  const list = reply.getByTestId("inbox-reply-templates");
  await testInput.fill("Draft /");
  await list.getByText("/greeting", { exact: true }).waitFor();
  assert.equal(await list.getByRole("option").count(), 2);
  await testInput.press("ArrowDown");
  await testInput.press("Enter");
  await sandboxPage.waitForFunction(() => document.querySelector('[data-testid="inbox-reply"]').value === "Draft Hello there");
  await testInput.fill("/unknown");
  await testInput.press("Enter");
  assert.equal(calls.replies.length, 0);
  await testInput.press("Escape");
  await list.waitFor({ state: "hidden" });
  assert.equal(await testInput.inputValue(), "/unknown");
  await testInput.fill("Next /greeting");
  await list.getByText("/greeting", { exact: true }).click();
  await sandboxPage.waitForFunction(() => document.querySelector('[data-testid="inbox-reply"]').value === "Next Hello there");
  // Simulate selecting the inserted text for immediate replacement. No pending
  // focus callback may collapse that selection before the next input event.
  await testInput.evaluate(async field => {
    field.select();
    await new Promise(resolve => requestAnimationFrame(() => resolve()));
    if (field.selectionStart !== 0 || field.selectionEnd !== field.value.length) {
      throw new Error("Template insertion stole the user's new selection");
    }
  });
  await sandboxPage.keyboard.insertText("/unknown");
  await testInput.press("Enter");
  assert.equal(calls.replies.length, 0);
  await testInput.press("Escape");
  await list.waitFor({ state: "hidden" });
  assert.equal(await testInput.inputValue(), "/unknown");
  // Moving the caret hides the inline picker. That must not turn a command
  // into an outbound message, even after Escape on an earlier draft.
  await testInput.fill("/unmatched");
  await list.getByRole("status").waitFor();
  await testInput.press("Home");
  await list.waitFor({ state: "hidden" });
  await testInput.press("Enter");
  await testInput.press("End");
  await list.getByRole("status").waitFor();
  await testInput.press("Escape");
  assert.equal(await testInput.inputValue(), "/unmatched");
  assert.equal(calls.replies.length, 0);
  await testInput.fill("");
  async function verifyTemplateSearch(compact) {
    const menu = sandboxPage.getByTestId("inbox-reply-templates");
    const field = menu.getByTestId("inbox-reply-template-search");
    await field.waitFor();
    const bounds = await field.evaluate(input => {
      const frame = input.parentElement;
      const rect = frame.getBoundingClientRect();
      const panel = input.closest('[data-testid="inbox-reply-templates"]').getBoundingClientRect();
      return {
        focused: document.activeElement === input,
        font: parseFloat(getComputedStyle(input).fontSize),
        outline: getComputedStyle(input).outlineStyle,
        ring: getComputedStyle(frame).boxShadow,
        inset: Math.min(rect.top - panel.top, rect.left - panel.left, panel.right - rect.right),
        visible: panel.left >= 0 && panel.right <= innerWidth && panel.top >= 0 && panel.bottom <= innerHeight,
      };
    });
    assert.ok(bounds.focused && bounds.visible && bounds.inset >= 6, JSON.stringify(bounds));
    // Chromium can keep the global outline width even when no line is painted.
    assert.equal(bounds.outline, "none");
    assert.match(bounds.ring, /\b0px 0px 0px 2px\b/, "The whole search frame should have a focus ring");
    if (compact) assert.ok(bounds.font >= 16);
    await field.fill("/OFFER follow");
    const approved = menu.getByRole("option", { selected: true });
    await approved.getByText("/offer_follow_up", { exact: true }).waitFor();
    assert.equal(await menu.getByRole("option").count(), 1);
    await field.fill("no_such_template");
    await menu.getByRole("status").waitFor();
    await field.press("Enter");
    assert.equal(await field.inputValue(), "no_such_template");
    const clear = menu.getByRole("button", { name: "Clear", exact: true });
    if (compact) await clear.tap();
    else await clear.click();
    assert.equal(await field.inputValue(), "");
    assert.ok(await field.evaluate(input => document.activeElement === input));
    await menu.getByText("/greeting", { exact: true }).waitFor();
    return field;
  }

  await reply.getByTestId("inbox-templates").click();
  const templateSearch = await verifyTemplateSearch(false);
  await templateSearch.fill("welcome");
  assert.equal(await list.getByRole("option").count(), 1);
  await list.getByText("/offer_follow_up", { exact: true }).click();
  const draftDialog = sandboxPage.getByRole("dialog");
  await draftDialog.getByPlaceholder("{{1}}").fill("Test");
  await draftDialog.getByRole("button", { name: "Insert as text" }).click();
  assert.equal(await testInput.inputValue(), "Welcome Test");
  assert.equal(calls.replies.length, 0);
  await testInput.fill("Synthetic reply from Inbox");
  await reply.getByRole("button", { name: "Send reply" }).click();
  await sandboxRow.getByText("Synthetic reply from Inbox", { exact: true }).waitFor();
  assert.equal(calls.replies.length, 1);
  assert.equal(calls.replies[0].setupId, setupId);
  assert.match(calls.replies[0].requestId, /^[a-f0-9-]{36}$/);
  assert.equal(calls.replies[0].conversationId, threadId);
  await sandboxPage.waitForFunction(() => !document.querySelector('[data-testid="inbox-reply"]').value);
  const selectAttachment = async (button, file) => {
    const chooser = sandboxPage.waitForEvent("filechooser");
    await reply.getByTestId(button).click();
    await (await chooser).setFiles(file);
  };
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLztAAAAABJRU5ErkJggg==", "base64");
  await selectAttachment("inbox-photo", { name: "photo.png", mimeType: "image/png", buffer: png });
  await reply.locator('img[src^="blob:"]').waitFor();
  await testInput.fill("A photo");
  await testSend.click();
  await sandboxPage.locator('img[src="/api/inbox/media/910/0"]').waitFor();
  await selectAttachment("inbox-attach", { name: "sample.pdf", mimeType: "application/pdf", buffer: pdfBytes });
  await reply.getByText("sample.pdf", { exact: true }).waitFor();
  await testSend.click();
  await sandboxPage.locator('a[download][href="/api/inbox/media/911/0"]').first().waitFor({ state: "attached" });
  await reply.getByTestId("inbox-voice").click();
  const stop = reply.getByRole("button", { name: "Stop voice recording" });
  await stop.waitFor();
  await sandboxPage.waitForTimeout(1300);
  await stop.click();
  const audioPreview = reply.locator("audio");
  await audioPreview.waitFor();
  await audioPreview.evaluate(async node => { await node.play(); node.pause(); });
  await testSend.click();
  const sentAudio = sandboxPage.locator('audio[src="/api/inbox/media/912/0"]');
  await sentAudio.waitFor();
  await sentAudio.evaluate(async node => { await node.play(); node.pause(); });
  assert.deepEqual(mediaReplies.map(row => row.type), ["image", "file", "audio"]);
  assert.deepEqual(mediaReplies.map(row => row.text), ["A photo", "", ""]);
  assert.ok(mediaReplies[2].file.size > 0);
  assert.deepEqual(calls.generalMessages, []);
  console.log("Inbox sandbox quick replies, approved drafts, photo, PDF, microphone, preview and playback passed.");
  failedSync = true;
  await sandboxPage.clock.runFor(30_500);
  await reply.getByRole("alert").waitFor();
  addMessage(711, "Reply after a temporary read error");
  await sandboxPage.clock.runFor(30_500);
  await sandboxRow.getByText("Reply after a temporary read error", { exact: true }).waitFor();
  assert.equal(await reply.getByRole("alert").count(), 0);
  await unreadRow.click();
  const localToggle = sandboxPage.getByTestId("button-toggle-contact-block");
  await localToggle.click();
  await blockDialog.getByRole("heading", { name: "Block contact", exact: true }).waitFor();
  await blockDialog.getByText("Synthetic Web Contact", { exact: true }).waitFor();
  assert.match(await blockDialog.innerText(), /only in Find & Study/);
  await confirmBlock.click();
  await blockDialog.waitFor({ state: "hidden" });
  await localToggle.click();
  await blockDialog.getByRole("heading", { name: "Unblock contact", exact: true }).waitFor();
  await confirmUnblock.click();
  await blockDialog.waitFor({ state: "hidden" });
  assert.deepEqual(calls.localBlocks, [{ id: 78, blocked: true }, { id: 78, blocked: false }]);

  await sidebar.getByRole("button", { name: "Application", exact: true }).click();
  await addApplication.click();
  const missingDocuments = sidebar.getByTestId("app-missing-docs-warning");
  assert.equal(await missingDocuments.count(), 0);
  await sidebar.getByRole("button", { name: "Select country", exact: true }).click();
  await sandboxPage.getByRole("button", { name: "Turkey", exact: true }).click();
  await missingDocuments.waitFor();
  assert.deepEqual(await missingDocuments.getByRole("listitem").allTextContents(), ["Passport", "Academic transcript"]);
  assert.equal(await sidebar.getByRole("button", { name: "Create Application", exact: true }).isDisabled(), true);

  await selectOnList.click();
  await unreadRow.click();
  await sandboxPage.getByTestId("inbox-conversation-item").filter({ hasText: "Ordinary test conversation" }).click();
  const bulkBlock = sandboxPage.getByTestId("button-bulk-block");
  await bulkBlock.click();
  await sandboxPage.getByRole("menuitem", { name: "Block in this system", exact: true }).click();
  await blockDialog.getByText("2 selected", { exact: true }).waitFor();
  await sandboxPage.waitForFunction(() => document.activeElement?.textContent.trim() === "Cancel");
  await blockDialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await blockDialog.waitFor({ state: "hidden" });
  assert.equal(calls.localBlocks.length, 2);
  await bulkBlock.click();
  await sandboxPage.getByRole("menuitem", { name: "Block in this system", exact: true }).click();
  await confirmBlock.click();
  await blockDialog.waitFor({ state: "hidden" });
  assert.deepEqual(calls.localBlocks.slice(2).sort((a, b) => a.id - b.id), [
    { id: 9, blocked: true },
    { id: 78, blocked: true },
  ]);
  assert.equal(calls.providerBlocks.length, 2);

  swipeFixtures = Array.from({ length: 8 }, (_, i) => row(800 + i, "Synthetic mobile row " + i));
  await sandboxPage.setViewportSize({ width: 375, height: 780 });
  await sandboxPage.goto(sandboxOrigin + "/staff/messages");
  const ordinaryRow = sandboxPage.getByTestId("inbox-conversation-item").filter({ hasText: ordinaryConversation.title });
  const swipeRow = rowItem => rowItem.locator("xpath=../..");
  const swipeAction = (rowItem, name) => swipeRow(rowItem).locator(".inbox-swipe-actions").getByRole("button", { name, exact: true });
  const nextListResponse = () => sandboxPage.waitForResponse(response =>
    new URL(response.url()).pathname === "/api/inbox/conversations" && response.ok());
  async function swipe(rowItem, dx, dy = 0, touchDevice = device) {
    const wrapper = swipeRow(rowItem);
    await wrapper.click({ trial: true });
    const box = await wrapper.boundingBox();
    assert.ok(box);
    const x = Math.round(box.x + box.width / 2);
    const y = Math.round(box.y + 18);
    await touchDevice.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    for (let step = 1; step <= 5; step++) {
      await touchDevice.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x: x + dx * step / 5, y: y + dy * step / 5 }],
      });
    }
    await touchDevice.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  }

  await sandboxPage.setViewportSize({ width: 1440, height: 900 });
  await sandboxPage.locator('[data-layout="desktop"]').waitFor();
  const desktopRow = swipeRow(ordinaryRow);
  await desktopRow.click({ trial: true });
  const desktopBox = await desktopRow.boundingBox();
  assert.ok(desktopBox);
  const desktopX = desktopBox.x + desktopBox.width / 2;
  const desktopY = desktopBox.y + 18;
  async function dragDesktop(distance) {
    await sandboxPage.mouse.move(desktopX, desktopY);
    await sandboxPage.mouse.down();
    await sandboxPage.mouse.move(desktopX + distance, desktopY, { steps: 6 });
    await sandboxPage.mouse.up();
  }
  await dragDesktop(130);
  assert.equal(await desktopRow.getAttribute("data-swipe-side"), "start", "A desktop drag reveals read and star actions");
  await swipeAction(ordinaryRow, "Star").waitFor();
  await sandboxPage.keyboard.press("Escape");
  await dragDesktop(-130);
  await swipeAction(ordinaryRow, "Archive").waitFor();
  await sandboxPage.keyboard.press("Escape");
  await sandboxPage.mouse.move(desktopX, desktopY);
  await sandboxPage.mouse.wheel(130, 0);
  await swipeAction(ordinaryRow, "Archive").waitFor();
  assert.equal(await desktopRow.getAttribute("data-swipe-side"), "end");
  assert.equal(await threadActions.count(), 0, "Dragging or scrolling the row does not open the conversation");
  assert.deepEqual(swipeRequests, [], "Desktop gestures reveal actions without changing the conversation");
  await sandboxPage.keyboard.press("Escape");

  await sandboxPage.setViewportSize({ width: 375, height: 780 });
  await device.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
  await sandboxPage.locator('[data-layout="single"]').waitFor();
  await swipe(ordinaryRow, 20);
  assert.equal(await swipeRow(ordinaryRow).getAttribute("data-swipe-side"), null);
  await swipe(unreadRow, 1, -100);
  await sandboxPage.waitForFunction(() => document.querySelector(".inbox-conversation-feed").scrollTop > 0);
  assert.equal(await swipeRow(unreadRow).getAttribute("data-swipe-side"), null);
  await swipe(unreadRow, 145);
  await swipeAction(unreadRow, "Mark as read").waitFor();
  assert.equal(await swipeRow(unreadRow).getAttribute("data-swipe-side"), "start");
  assert.equal(await threadActions.count(), 0);
  assert.deepEqual(swipeRequests, [], "A swipe reveals actions without making a request");
  await Promise.all([nextListResponse(), swipeAction(unreadRow, "Mark as read").click()]);
  await unreadRow.getByTestId("button-read-state-78").waitFor();
  assert.deepEqual(swipeRequests, [{ action: "read-state", unread: false }]);
  await swipe(unreadRow, 145);
  await swipeAction(unreadRow, "Mark as unread").waitFor();
  await swipe(ordinaryRow, 145);
  await swipeAction(ordinaryRow, "Star").waitFor();
  assert.equal(await swipeRow(unreadRow).getAttribute("data-swipe-side"), null);
  await swipeAction(ordinaryRow, "Star").click();
  await swipe(ordinaryRow, 145);
  await swipeAction(ordinaryRow, "Unstar").waitFor();
  await sandboxPage.keyboard.press("Escape");
  assert.equal(await swipeRow(ordinaryRow).getAttribute("data-swipe-side"), null);
  await swipe(ordinaryRow, -145);
  await Promise.all([nextListResponse(), swipeAction(ordinaryRow, "Subscribe").click()]);
  await ordinaryRow.waitFor();
  await swipe(ordinaryRow, -145);
  await swipeAction(ordinaryRow, "Unsubscribe").waitFor();
  await swipeAction(ordinaryRow, "Archive").click();
  const archiveDialog = sandboxPage.getByRole("dialog", { name: "Archive conversations?" });
  await archiveDialog.getByText(ordinaryConversation.title, { exact: true }).waitFor();
  await archiveDialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await sandboxPage.locator('[role="dialog"]').waitFor({ state: "detached" });
  assert.deepEqual(swipeRequests.slice(1), [{ action: "star" }, { action: "subscribe" }]);
  await swipe(ordinaryRow, -145);
  await swipeAction(ordinaryRow, "Archive").click();
  await archiveDialog.getByTestId("button-bulk-confirm").click();
  await archiveDialog.waitFor({ state: "hidden" });
  await ordinaryRow.waitFor({ state: "hidden" });
  const filterSheet = sandboxPage.getByTestId("inbox-filter-sheet");
  async function chooseMobileInboxTab(name) {
    await sandboxPage.getByTestId("button-inbox-filters").click();
    await filterSheet.getByTestId("button-inbox-tab-filter").tap();
    await sandboxPage.getByRole("menuitem", { name, exact: true }).tap();
    await sandboxPage.locator('[role="menu"]').waitFor({ state: "detached" });
    await filterSheet.getByRole("button", { name: "Close", exact: true }).tap();
    await filterSheet.waitFor({ state: "hidden" });
  }
  await chooseMobileInboxTab("Archived");
  await swipe(ordinaryRow, -145);
  await swipeAction(ordinaryRow, "Restore").click();
  const restoreDialog = sandboxPage.getByRole("dialog", { name: "Restore conversations?" });
  await restoreDialog.getByTestId("button-bulk-confirm").click();
  await restoreDialog.waitFor({ state: "hidden" });
  await ordinaryRow.waitFor({ state: "hidden" });
  assert.deepEqual(swipeRequests.slice(3), [{ action: "archive", ids: [9] }, { action: "restore", ids: [9] }]);
  await chooseMobileInboxTab("All");
  await selectOnList.click();
  await swipe(ordinaryRow, 145);
  assert.equal(await swipeRow(ordinaryRow).getAttribute("data-swipe-side"), null);
  await ordinaryRow.getByTestId("checkbox-conv-9").tap();
  assert.equal(await ordinaryRow.getByTestId("checkbox-conv-9").isChecked(), true);
  await selectOnList.click();
  localBlocksById.set(ordinaryConversation.id, false);
  providerBlock = null;
  await ordinaryRow.getByTestId("inbox-conversation-name").tap();
  const inbox = sandboxPage.getByTestId("inbox-viewport");
  const mobileReply = sandboxPage.getByTestId("inbox-reply");
  await mobileReply.waitFor();
  assert.equal(await inbox.getAttribute("data-layout"), "single");
  assert.equal(await conversationList.isVisible(), false);
  await sandboxPage.getByTestId("button-inbox-thread-more").tap();
  await threadActions.waitFor();
  await sandboxPage.getByTestId("inbox-thread-action-sheet").getByRole("button", { name: "Close", exact: true }).tap();

  await sandboxPage.getByTestId("inbox-templates").tap();
  const mobileSearch = await verifyTemplateSearch(true);
  await mobileSearch.press("Escape");
  await mobileSearch.waitFor({ state: "hidden" });
  assert.equal(await mobileReply.inputValue(), "");
  await mobileReply.fill("/offer");
  const approvedOption = sandboxPage.getByTestId("inbox-reply-templates").getByText("/offer_follow_up", { exact: true });
  await approvedOption.waitFor();
  await approvedOption.tap();
  await sandboxPage.getByRole("dialog").getByPlaceholder("{{1}}").waitFor();
  await sandboxPage.keyboard.press("Escape");
  await sandboxPage.getByRole("dialog").waitFor({ state: "hidden" });
  await mobileReply.fill("Responsive inbox test draft");
  for (const visibleHeight of [440, 315]) {
    await sandboxPage.evaluate(height => {
      Object.defineProperty(visualViewport, "height", { configurable: true, value: height });
      visualViewport.dispatchEvent(new Event("resize"));
    }, visibleHeight);
    const send = sandboxPage.getByTestId("inbox-send");
    await sandboxPage.waitForFunction(height => {
      const panel = document.querySelector("[data-keyboard-open]");
      return panel && panel.getBoundingClientRect().bottom <= height + 1;
    }, visibleHeight);
    for (const control of [mobileReply, send]) {
      const bounds = await control.boundingBox();
      assert.ok(bounds && bounds.y >= 0 && bounds.y + bounds.height <= visibleHeight, "Composer fits over the keyboard");
    }
    assert.equal(await send.isEnabled(), true);
    assert.equal(await mobileReply.evaluate(element => document.activeElement === element), true);
  }
  await sandboxPage.evaluate(() => {
    Reflect.deleteProperty(visualViewport, "height");
    visualViewport.dispatchEvent(new Event("resize"));
  });

  await sandboxPage.setViewportSize({ width: 768, height: 1024 });
  assert.equal(await conversationList.isVisible(), false);
  await sandboxPage.getByTestId("button-open-lead-info").tap();
  const infoSheet = sandboxPage.getByTestId("inbox-info-sheet");
  await infoSheet.getByRole("button", { name: "Student", exact: true }).waitFor();
  await infoSheet.getByRole("button", { name: "Close", exact: true }).tap();
  await infoSheet.waitFor({ state: "hidden" });
  await sandboxPage.setViewportSize({ width: 1024, height: 768 });
  await sandboxPage.locator('[data-layout="split"]').waitFor();
  assert.equal(await conversationList.isVisible(), true);
  assert.equal(await sandboxPage.getByTestId("inbox-pinned-info").count(), 0);
  assert.equal(await mobileReply.inputValue(), "Responsive inbox test draft");
  await sandboxPage.setViewportSize({ width: 768, height: 1024 });
  await sandboxPage.locator('[data-layout="single"]').waitFor();
  await sandboxPage.getByTestId("button-inbox-back").tap();
  await ordinaryRow.waitFor();
  await device.detach();
  console.log("Inbox phone keyboard viewport, filters, actions and tablet rotation passed.");

  sandboxLanguage = "ar";
  const rtlPage = await browser.newPage({ viewport: { width: 375, height: 780 }, serviceWorkers: "block", hasTouch: true });
  await rtlPage.addInitScript(simulateOnline);
  await rtlPage.addInitScript(() => {
    localStorage.setItem("edcons_client_state_version", "2026-12-01");
    localStorage.setItem("edcons_lang", "ar");
    localStorage.setItem("edcons_lang_hint_987654", "ar");
  });
  await rtlPage.route("**/*", routeSandbox);
  await rtlPage.goto(sandboxOrigin + "/staff/messages");
  await rtlPage.locator('html[dir="rtl"]').waitFor();
  const rtlDevice = await rtlPage.context().newCDPSession(rtlPage);
  const rtlRow = rtlPage.getByTestId("inbox-conversation-item").filter({ hasText: ordinaryConversation.title });
  await swipe(rtlRow, -145, 0, rtlDevice);
  const rtlRead = swipeAction(rtlRow, "وضع علامة كغير مقروء");
  await rtlRead.waitFor();
  await rtlPage.waitForFunction(() => {
    const activeRow = document.querySelector('.inbox-swipe-row[data-swipe-side="start"]');
    return activeRow && activeRow.querySelector(".inbox-swipe-content").getBoundingClientRect().left < activeRow.getBoundingClientRect().left;
  });
  await rtlPage.close();
  sandboxLanguage = "en";
  console.log("Inbox mouse drag, horizontal wheel, and touch swipe passed: read state, star, follow, confirmed archive/restore, scrolling, and selection.");

  await sandboxPage.goto(sandboxOrigin + "/staff/tasks");
  const archiveTask = sandboxPage.getByTestId("button-archive-91");
  await archiveTask.click();
  await blockDialog.getByText("Archive this task?", { exact: true }).waitFor();
  await blockDialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await blockDialog.waitFor({ state: "hidden" });
  assert.deepEqual(calls.taskArchives, []);
  await archiveTask.click();
  await blockDialog.getByRole("button", { name: "Confirm", exact: true }).click();
  await archiveTask.waitFor({ state: "hidden" });
  assert.deepEqual(calls.taskArchives, [91]);
  await sandboxPage.setViewportSize({ width: 1440, height: 900 });
  profileApplications = [
    { id: 991, universityId: 51, universityName: "Synthetic University", createdSource: "staff" },
    { id: 992, universityId: 53, universityName: "Synthetic University Without Logo", createdSource: "student" },
    { id: 993, universityId: null, universityName: "Manual University Record", createdSource: "automation" },
  ].map(application => ({
    studentId: student.id, programName: "Synthetic Management", stage: "inquiry",
    createdAt: new Date().toISOString(), ...application,
  }));
  await sandboxPage.goto(sandboxOrigin + "/staff/students/" + student.id);
  const profileTab = sandboxPage.getByRole("tab", { name: "Profile", exact: true });
  await profileTab.waitFor();
  const profileTabs = sandboxPage.getByRole("tablist").filter({ has: profileTab });
  assert.deepEqual(
    (await profileTabs.getByRole("tab").allTextContents()).map(text => text.replace(/\s*\(\d+\)$/, "").trim()),
    ["Profile", "Documents", "Applications", "Messages", "Follow-ups", "Notes"],
  );
  await profileTabs.getByRole("tab", { name: "Applications (3)", exact: true }).click();
  const profileApplicationRow = name => sandboxPage.getByRole("tabpanel").getByText(name, { exact: true }).locator("xpath=../..");
  const universityImage = profileApplicationRow("Synthetic University").locator('img[src="/api/universities/51/logo"]');
  await universityImage.waitFor();
  assert.equal(await universityImage.evaluate(image => image.complete && image.naturalWidth > 0), true);
  for (const name of ["Synthetic University Without Logo", "Manual University Record"]) {
    await profileApplicationRow(name).locator("svg.lucide-graduation-cap").waitFor();
    assert.equal(await profileApplicationRow(name).locator("img").count(), 0);
  }
  console.log("Student detail tab order, university logos, and missing-logo fallbacks passed.");
  assert.deepEqual(nativeDialogs, []);
  await sandboxPage.close();
  console.log("Inbox resizing, block confirmation, draft dismissal, sandbox documents, application creation and card copying passed.");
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
