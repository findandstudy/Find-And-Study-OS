// Real widget markup and simulated submissions. Both sites bind to localhost.
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { chromium, type Browser } from "playwright-core";
import { GRADE_DEFAULTS } from "@workspace/api-zod/grades";
import { EXAM_DEFAULTS } from "@workspace/api-zod/exams";
import { isStagingApplicationDocumentAiEnabled } from "../src/lib/documentAiRuntime";
import { registeredEmbedMeasurementOrigin, signEmbedMeasurementContext, verifyEmbedMeasurementOrigin } from "../src/lib/embedMeasurementOrigin";
import { generateEmbedScript, generateWidgetHTML } from "../src/routes/embed";

const slug = "local-widget";
const catalogueSlug = "local-catalogue";
const secret = "synthetic-widget-browser-test";
const allowlist: string[] = [];
const applicationSubmissions: Array<Record<string, unknown>> = [];
const submissions: Array<Record<string, unknown>> = [];
const savedDocumentLabels: string[] = [];
const analysisRequests: Array<Record<string, unknown>> = [];
const documentSession = "fixture-document-session";
const providerPolicyHash = "d".repeat(64);
let widgetOrigin: string;
const widgetServer = createServer(async (req, res) => {
  const pathname = new URL(req.url!, widgetOrigin).pathname;
  const catalogue = pathname.startsWith("/api/public/embed/" + catalogueSlug + "/");
  if (pathname.endsWith("/embed.js")) {
    return res.writeHead(200, { "Content-Type": "application/javascript" }).end(generateEmbedScript(widgetOrigin));
  }
  if (pathname.endsWith("/widget")) {
    const parentOrigin = registeredEmbedMeasurementOrigin(req.headers.referer, allowlist);
    const context = parentOrigin ? signEmbedMeasurementContext(secret, slug, parentOrigin) : null;
    return res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(
      generateWidgetHTML(catalogue ? catalogueSlug : slug, widgetOrigin, { mode: catalogue ? "combined" : "lead_form" },
        {}, [["+1", "US", "United States"]], "en", false, catalogue ? null : context),
    );
  }
  const json = (data: unknown, code = 200) =>
    res.writeHead(code, { "Content-Type": "application/json" }).end(JSON.stringify(data));
  if (pathname.endsWith("/token")) {
    res.setHeader("Access-Control-Allow-Origin", "*");
    return json({});
  }
  if (pathname.endsWith("/config")) return json({ presetFilters: {}, mode: catalogue ? "combined" : "lead_form", name: "Test widget" });
  if (pathname.endsWith("/applicant-context")) {
    return json({ countries: [{ name: "United States", code: "US" }] });
  }
  if (catalogue && pathname.endsWith("/filters")) return json({});
  if (catalogue && pathname.endsWith("/programs")) {
    return json({ data: [{ id: 21, name: "Test programme", universityName: "Test university", degree: "Bachelor" }], meta: { totalPages: 1 } });
  }
  if (pathname.endsWith("/document-requirements")) {
    return json([{ documentType: "passport", mandatory: true }, { documentType: "photo", mandatory: true }]);
  }
  if (pathname.endsWith("/catalog-options")) {
    return json({ grouped: {
      grading_systems: GRADE_DEFAULTS.map(option => ({ ...option, isActive: true })),
      exams: EXAM_DEFAULTS.map(option => ({ ...option, isActive: true })),
    } });
  }
  if (pathname.endsWith("/document-provider-policy")) {
    assert.equal(req.headers["x-application-session"], documentSession);
    return json({ hash: providerPolicyHash, providers: [{ provider: "openai", model: "fixture" }] });
  }
  if (pathname.endsWith("/lead-documents") || pathname.endsWith("/extract-document")) {
    const parts: Buffer[] = [];
    for await (const part of req) parts.push(part);
    const body = JSON.parse(Buffer.concat(parts).toString("utf8"));
    if (pathname.endsWith("/lead-documents")) {
      assert.equal(body.documentSessionToken, documentSession);
      savedDocumentLabels.push(...body.documents.map((doc: {label:string}) => doc.label));
      return json({ saved: 1 });
    }
    assert.equal(req.headers["x-application-session"], documentSession);
    analysisRequests.push(body);
    if (analysisRequests.length === 1) return json({ error: "AI_DOCUMENT_UNAVAILABLE" }, 503);
    if (analysisRequests.length === 2) return json({ extracted: { confidence: "low" } });
    return json({ extracted: {
      passportNumber: "STG00081", dateOfBirth: "2004-04-12", gender: "female", nationality: "United States",
      gpa: "3.72 / 4", languageScore: "IELTS_ACADEMIC 6.5", email: "old@example.invalid",
      passportExpiry: "2025-01-08", passportExpired: true,
    }, warnings: ["Check the details shown in your document."] });
  }
  if (catalogue && pathname.endsWith("/apply") && req.method === "POST") {
    const parts: Buffer[] = [];
    for await (const part of req) parts.push(part);
    applicationSubmissions.push(JSON.parse(Buffer.concat(parts).toString("utf8")));
    if (applicationSubmissions.length === 1) {
      // Simulate a proxy failure after the server accepted the application.
      return json({ error: "Retry your application." }, 503);
    }
    return json({ success: true, applicationId: 91, submissionId: 72, status: "missing_documents", passportRenewal: "expired" });
  }
  if (pathname.endsWith("/lead") && req.method === "POST") {
    const parts: Buffer[] = [];
    for await (const part of req) parts.push(part);
    submissions.push(JSON.parse(Buffer.concat(parts).toString("utf8")));
    return json({ success: true, leadId: 732, created: true, ...(catalogue ? {documentSessionToken:documentSession} : {}) }, 201);
  }
  return json({}, 404);
});

function newParent() {
  return createServer((req, res) => {
    const noReferrer = req.url === "/private";
    if (req.url === "/catalogue") {
      return res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(`
        <!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
        <style>body{margin:0}main{width:76%;margin:0 auto}header{height:180px}footer{height:900px}</style>
        <header>Header</header><main><div data-edcons-widget="${catalogueSlug}"></div></main><footer>Footer</footer>
        <script src="${widgetOrigin}/api/public/embed/embed.js"></script>`);
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(`
      <!doctype html><script>
        window.signals = [];
        addEventListener("message", event => {
          const frame = document.querySelector("iframe");
          if (event.origin !== ${JSON.stringify(widgetOrigin)} || event.source !== frame?.contentWindow) return;
          window.signals.push(event.data);
          if (event.data.type === "edcons-analytics-request") {
            frame.contentWindow.postMessage({
              type: "edcons-source-context", slug: "${slug}", sourcePageUrl: location.href + "?sample=test#form",
              utmSource: "local-test"
            }, event.origin);
          }
        });
      </script>
      <iframe width="760" height="720" ${noReferrer ? 'referrerpolicy="no-referrer"' : ""}
        src="${widgetOrigin}/api/public/embed/${slug}/widget"></iframe>`);
  });
}

async function listen(server: Server) {
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  return "http://127.0.0.1:" + (server.address() as AddressInfo).port;
}

const registered = newParent();
const unregistered = newParent();
const stagingPolicyEnvironment = {
  STAGING_EMBED_DOCUMENT_AI_SLUG: catalogueSlug,
  WORK_PIPELINES_ENV: "staging",
  BASE_URL: "https://staging.findandstudy.com",
  ALLOW_LIVE_INTEGRATIONS: "false",
  EMAIL_DELIVERY_DISABLED: "true",
  BACKGROUND_JOBS_ENABLED: "false",
};
const embedReview = {scope:"embed",applicationReview:true,verifiedEmbedSlug:catalogueSlug} as const;
assert.equal(isStagingApplicationDocumentAiEnabled(embedReview, stagingPolicyEnvironment), true);
assert.equal(isStagingApplicationDocumentAiEnabled({...embedReview,verifiedEmbedSlug:slug}, stagingPolicyEnvironment), false);
assert.equal(isStagingApplicationDocumentAiEnabled({scope:"public_apply",applicationReview:true}, stagingPolicyEnvironment), false);
const applicationPolicyEnvironment = {...stagingPolicyEnvironment,STAGING_APPLICATION_DOCUMENT_AI_ENABLED:"true"};
for (const scope of ["public_apply","staff","agent","student_intake"] as const) {
  assert.equal(isStagingApplicationDocumentAiEnabled({scope,applicationReview:true}, applicationPolicyEnvironment), true);
  assert.equal(isStagingApplicationDocumentAiEnabled({scope}, applicationPolicyEnvironment), false);
}
assert.equal(isStagingApplicationDocumentAiEnabled({...embedReview,verifiedEmbedSlug:undefined}, applicationPolicyEnvironment), false);
assert.equal(isStagingApplicationDocumentAiEnabled(embedReview, {...applicationPolicyEnvironment, BACKGROUND_JOBS_ENABLED:"true"}), false);
let browser: Browser | undefined;
try {
  widgetOrigin = await listen(widgetServer);
  const partner = await listen(registered);
  const other = await listen(unregistered);
  allowlist.push(partner);
  const origins = new Set([widgetOrigin, partner, other]);
  browser = await chromium.launch(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE
    ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE }
    : { channel: "chrome" });
  const page = await browser.newPage();
  page.setDefaultTimeout(10_000);
  await page.route("**/*", route => origins.has(new URL(route.request().url()).origin) ? route.continue() : route.abort());

  for (const url of [partner + "/contact", other + "/contact", partner + "/private"]) {
    await page.goto(url);
    const frame = page.frameLocator("iframe");
    await frame.locator('input[name="firstName"]').fill("Test");
    await frame.locator('input[name="lastName"]').fill("Contact");
    await frame.locator('input[name="email"]').fill("test@example.invalid");
    await frame.locator(".ew-cc-trigger").click();
    await frame.getByRole("option", { name: /United States/ }).first().click();
    await frame.locator('input[name="phone"]').fill("2025550141");
    await frame.locator("#ew-next-personal").click();
    await frame.locator(".ew-success").waitFor();
    const signals = await page.evaluate(() => (window as unknown as { signals: Array<Record<string, unknown>> }).signals);
    const relevant = signals.filter(signal => [
      "edcons-analytics-request", "edcons-form-start", "edcons-lead-submitted",
      "edcons-documents-uploaded", "edcons-application-submitted",
    ].includes(String(signal.type)));
    const body = submissions.at(-1);
    assert.ok(body);
    if (url === partner + "/contact") {
      assert.deepEqual(relevant, [
        { type: "edcons-analytics-request", slug },
        { type: "edcons-form-start", slug, lang: "en" },
        { type: "edcons-lead-submitted", slug, created: true },
      ]);
      assert.equal(verifyEmbedMeasurementOrigin(secret, body.embedMeasurementToken, slug, allowlist), partner);
      assert.equal(body.sourcePageUrl, url);
      assert.equal(body.utmSource, "local-test");
    } else {
      assert.deepEqual(relevant, []);
      assert.equal(body.embedMeasurementToken, undefined);
      assert.equal(body.sourcePageUrl, undefined);
      assert.equal(body.utmSource, undefined);
    }
  }
  assert.equal(submissions.length, 3);
  console.log("Embed browser regression passed: registered, unregistered and referrer-free forms complete.");

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(partner + "/catalogue");
  const catalogueFrame = page.frameLocator("main iframe");
  const backdrop = page.locator('[data-edcons-modal-backdrop="' + catalogueSlug + '"]');
  const popup = catalogueFrame.locator(".ew-modal");
  await catalogueFrame.getByRole("button", { name: /Apply Now/i }).click();
  await backdrop.waitFor();
  await popup.waitFor();
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 800 });
    await page.waitForFunction(() => {
      const backdrop = document.querySelector("[data-edcons-modal-backdrop]");
      const iframe = document.querySelector("main iframe");
      if (!backdrop || !iframe) return false;
      const cover = backdrop.getBoundingClientRect();
      const frame = iframe.getBoundingClientRect();
      const style = getComputedStyle(backdrop);
      return cover.left === 0 && Math.abs(cover.right - document.documentElement.clientWidth) <= 1
        && parseFloat(style.borderLeftWidth) > 0 && parseFloat(style.borderRightWidth) > 0
        && Math.abs(cover.left + parseFloat(style.borderLeftWidth) - frame.left) <= 1
        && Math.abs(cover.right - parseFloat(style.borderRightWidth) - frame.right) <= 1;
    });
    const popupWidth = await popup.evaluate(element => ({
      actual: element.getBoundingClientRect().width,
      expected: Math.min(540, element.ownerDocument.documentElement.clientWidth - 32),
    }));
    assert.ok(Math.abs(popupWidth.actual - popupWidth.expected) <= 1, "application popup keeps the existing width");
  }
  await catalogueFrame.locator("#ew-modal-close").click();
  await backdrop.waitFor({ state: "detached" });
  await popup.waitFor({ state: "detached" });
  assert.equal(await page.evaluate(() => document.body.style.position), "");
  assert.equal(submissions.length, 3);
  console.log("Embed application backdrop passed: full host width, existing popup width, resize and close.");

  await catalogueFrame.getByRole("button", { name: /Apply Now/i }).click();
  await popup.locator('input[name="firstName"]').fill("Test");
  await popup.locator('input[name="lastName"]').fill("Applicant");
  await popup.locator('input[name="email"]').fill("applicant@example.invalid");
  await popup.locator(".ew-cc-trigger").click();
  await popup.getByRole("option", { name: /United States/ }).first().click();
  await popup.locator('input[name="phone"]').fill("2025550141");
  await popup.locator("#ew-next-personal").click();
  for (const label of ["passport", "photo"]) {
    await popup.locator('[data-doc-input="' + label + '"]').setInputFiles({
      name: label + ".pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\nTest fixture\n%%EOF"),
    });
    await popup.locator('[data-doc-key="' + label + '"].uploaded').waitFor();
  }
  const analyze = popup.locator("#ew-analyze-btn");
  const consent = popup.locator("#ew-provider-consent");
  assert.equal(await analyze.isEnabled(), false);
  await consent.check();
  for (const error of [/could not finish/, /could not find form details/]) {
    await analyze.click();
    await popup.getByRole("alert").filter({hasText:error}).waitFor();
    assert.equal(await popup.locator("#ew-form").count(), 0);
    assert.equal(await popup.locator(".ew-doc-slot.uploaded").count(), 2);
    assert.equal(await popup.locator("#ew-skip-btn").isEnabled(), true);
  }
  await analyze.click();
  await popup.getByRole("heading", { name: /Review & Submit/ }).waitFor();
  await popup.locator("#ew-grade-score:enabled").waitFor();
  await popup.getByLabel("Score", {exact:true}).waitFor();
  assert.equal(await popup.locator('input[name="passportNumber"]').inputValue(), "STG00081");
  assert.equal(await popup.locator('input[name="dateOfBirth"]').inputValue(), "2004-04-12");
  assert.equal(await popup.locator('select[name="gender"]').inputValue(), "female");
  assert.equal(await popup.locator('select[name="nationality"]').inputValue(), "United States");
  assert.equal(await popup.getByLabel("Grading system").inputValue(), "4");
  assert.equal(await popup.getByLabel("GPA score").inputValue(), "3.72");
  assert.equal(await popup.getByLabel("Exam", {exact:true}).inputValue(), "IELTS_ACADEMIC");
  assert.equal(await popup.getByLabel("Score", {exact:true}).inputValue(), "6.5");
  assert.equal(await popup.locator('input[name="email"]').inputValue(), "applicant@example.invalid");
  await popup.getByRole("status").filter({hasText:"Check the details shown in your document."}).waitFor();
  assert.deepEqual(savedDocumentLabels, ["passport", "photo"]);
  assert.equal(analysisRequests.length, 3);
  for (const command of analysisRequests) {
    assert.equal(command.scope, "embed");
    assert.equal(command.widgetSlug, catalogueSlug);
    assert.equal(command.providerConsent, true);
    assert.equal(command.providerPolicyHash, providerPolicyHash);
    assert.deepEqual((command.documents as Array<{label:string}>).map(doc => doc.label), ["passport"]);
  }
  await popup.locator('input[name="motherName"]').fill("Taylor Test");
  await popup.locator('input[name="fatherName"]').fill("Morgan Test");
  assert.equal(await popup.locator('input[name="passportExpiry"]').inputValue(), "2025-01-08");
  await popup.getByLabel("Email me if my passport needs attention").check();
  await popup.getByLabel("Message me on WhatsApp if my passport needs attention").check();
  await popup.locator('textarea[name="address"]').fill("Test address");
  await popup.getByRole("button", { name: "Submit Application" }).click();
  const retryNotice = catalogueFrame.getByRole("alertdialog", { name: "Check this step" });
  await retryNotice.getByText("Retry your application.", { exact: true }).waitFor();
  await retryNotice.getByRole("button", { name: "Close", exact: true }).click();
  await retryNotice.waitFor({ state: "hidden" });
  await popup.getByRole("button", { name: "Submit Application" }).click();
  await popup.locator(".ew-success").waitFor();

  await popup.getByRole("heading",{name:"We received your application."}).waitFor();
  assert.equal(applicationSubmissions[1].passportRenewalEmail,true);
  assert.equal(applicationSubmissions[1].passportRenewalWhatsApp,true);
  assert.equal(applicationSubmissions.length, 2);
  assert.match(String(applicationSubmissions[0].applicationSubmissionKey), /^[a-f0-9-]{36}$/i);
  assert.deepEqual(applicationSubmissions[0], applicationSubmissions[1]);
  assert.equal(applicationSubmissions[1].documentSessionToken, documentSession);
  assert.deepEqual(applicationSubmissions[1].documentLabels, ["passport", "photo"]);
  assert.equal(applicationSubmissions[1].documents, undefined);
  assert.deepEqual(savedDocumentLabels, ["passport", "photo"]);
  console.log("Embed submission retry keeps the original key and document manifest.");
  console.log("Embed document analysis passed: consent, retry, no empty review, native GPA and exam scores, and preserved contact information.");
} finally {
  await browser?.close();
  widgetServer.close();
  registered.close();
  unregistered.close();
}
