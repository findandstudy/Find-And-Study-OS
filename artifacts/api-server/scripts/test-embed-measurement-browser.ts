// Real widget markup and simulated submissions. Both sites bind to localhost.
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { chromium, type Browser } from "playwright-core";
import { registeredEmbedMeasurementOrigin, signEmbedMeasurementContext, verifyEmbedMeasurementOrigin } from "../src/lib/embedMeasurementOrigin";
import { generateWidgetHTML } from "../src/routes/embed";

const slug = "local-widget";
const secret = "synthetic-widget-browser-test";
const allowlist: string[] = [];
const submissions: Array<Record<string, unknown>> = [];
let widgetOrigin: string;
const widgetServer = createServer(async (req, res) => {
  const pathname = new URL(req.url!, widgetOrigin).pathname;
  if (pathname.endsWith("/widget")) {
    const parentOrigin = registeredEmbedMeasurementOrigin(req.headers.referer, allowlist);
    const context = parentOrigin ? signEmbedMeasurementContext(secret, slug, parentOrigin) : null;
    return res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(
      generateWidgetHTML(slug, widgetOrigin, { mode: "lead_form" }, {}, [["+1", "US", "United States"]], "en", false, context),
    );
  }
  const json = (data: unknown, code = 200) =>
    res.writeHead(code, { "Content-Type": "application/json" }).end(JSON.stringify(data));
  if (pathname.endsWith("/config")) return json({ presetFilters: {}, mode: "lead_form", name: "Test lead form" });
  if (pathname.endsWith("/applicant-context")) return json({});
  if (pathname.endsWith("/lead") && req.method === "POST") {
    const parts: Buffer[] = [];
    for await (const part of req) parts.push(part);
    submissions.push(JSON.parse(Buffer.concat(parts).toString("utf8")));
    return json({ success: true, leadId: 732, created: true }, 201);
  }
  return json({}, 404);
});

function newParent() {
  return createServer((req, res) => {
    const noReferrer = req.url === "/private";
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
} finally {
  await browser?.close();
  widgetServer.close();
  registered.close();
  unregistered.close();
}
