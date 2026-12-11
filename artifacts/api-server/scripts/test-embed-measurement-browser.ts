// Real widget markup and simulated submissions. Both sites bind to localhost.
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { chromium, type Browser } from "playwright-core";
import { registeredEmbedMeasurementOrigin, signEmbedMeasurementContext, verifyEmbedMeasurementOrigin } from "../src/lib/embedMeasurementOrigin";
import { generateEmbedScript, generateWidgetHTML } from "../src/routes/embed";

const slug = "local-widget";
const catalogueSlug = "local-catalogue";
const secret = "synthetic-widget-browser-test";
const allowlist: string[] = [];
const submissions: Array<Record<string, unknown>> = [];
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
  if (pathname.endsWith("/applicant-context")) return json({});
  if (catalogue && pathname.endsWith("/filters")) return json({});
  if (catalogue && pathname.endsWith("/programs")) {
    return json({ data: [{ id: 21, name: "Test programme", universityName: "Test university", degree: "Bachelor" }], meta: { totalPages: 1 } });
  }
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
} finally {
  await browser?.close();
  widgetServer.close();
  registered.close();
  unregistered.close();
}
