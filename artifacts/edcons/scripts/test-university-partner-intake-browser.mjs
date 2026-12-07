import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const { chromium } = createRequire(new URL("../../api-server/package.json", import.meta.url))("playwright-core");
const dist = path.resolve(fileURLToPath(new URL("../dist/public/", import.meta.url)));
const types = { ".js": "text/javascript", ".css": "text/css", ".html": "text/html", ".svg": "image/svg+xml" };
const server = createServer(async (req, res) => {
  try {
    const pathname = new URL(req.url, "http://localhost").pathname;
    const file = path.resolve(dist, pathname === "/university-onboarding" ? "index.html" : pathname.slice(1));
    if (!file.startsWith(dist + path.sep)) return res.writeHead(404).end();
    res.setHeader("Content-Type", types[path.extname(file)] || "application/octet-stream");
    res.end(await readFile(file));
  } catch { res.writeHead(404).end(); }
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const origin = "http://127.0.0.1:" + server.address().port;
const token = "a".repeat(43);
const intake = "/api/public/university-onboarding/partner-intake";
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || "/usr/bin/chromium", headless: true });
  for (const [width, locale] of [[1440, "en"], [390, "tr"]]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    page.setDefaultTimeout(9000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    const tr = locale === "tr";
    await page.addInitScript(locale => localStorage.setItem("edcons_lang", locale), locale);
    const draft = { university: "Synthetic University", academicYear: 2027, aiEnabled: true, revision: 1, submittedAt: null,
      answers: {}, findings: {}, documents: [] };
    let reads = 0;
    await page.route("**/*", async route => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin !== origin) { await route.abort(); return; }
      if (!url.pathname.startsWith("/api/")) { await route.continue(); return; }
      if (!url.pathname.startsWith(intake)) { await route.fulfill({ status: 404 }); return; }
      assert.equal(req.headers()["x-university-onboarding-token"], token);
      let body = draft;
      if (req.method() === "PUT" && url.pathname === intake + "/documents") {
        assert.equal(Number(req.headers()["x-onboarding-revision"]), draft.revision);
        const name = decodeURIComponent(req.headers()["x-onboarding-filename"]);
        draft.documents.push({ id: String(draft.documents.length + 1), name, state: "uploaded", bytes: 12 });
        body = { revision: ++draft.revision };
      } else if (url.pathname === intake + "/ai/disclosure") {
        body = { hash: "b".repeat(64), provider: "openai", model: "synthetic" };
      } else if (req.method() === "POST" && url.pathname.endsWith("/read")) {
        const id = url.pathname.split("/").at(-2);
        assert.deepEqual(req.postDataJSON(), { revision: draft.revision, policyHash: "b".repeat(64) });
        draft.documents.find(doc => doc.id === id).state = "read";
        if (id === "1") draft.findings.languageScores = [{ value: "IELTS 6.5", documentId: id, location: "Page 1" }];
        if (id === "2") draft.findings.deposit = [{ value: "EUR 500", documentId: id, location: "Admissions" }];
        if (id === "3") draft.findings.deposit.push({ value: "EUR 700", documentId: id, location: "Sheet 1" });
        reads++;
        body = { revision: ++draft.revision, state: "read" };
      } else if (req.method() === "PATCH" && url.pathname === intake) {
        assert.equal(req.postDataJSON().submit, false);
        draft.answers = req.postDataJSON().answers;
        body = { revision: ++draft.revision, submittedAt: null };
      } else assert.equal(req.method(), "GET");
      await route.fulfill({ json: body, status: 200 });
    });
    await page.goto(origin + "/university-onboarding?mode=documents&lang=" + locale + "#" + token);
    await page.getByText("Synthetic University", { exact: false }).waitFor();
    assert.equal(await page.locator("#intake-ageLimit").count(),0,"initial screen starts with documents");
    await page.locator("input[type=file]").setInputFiles(["pdf", "docx", "xlsx", "pptx", "jpeg"].map(extension =>
      ({ name: "Admission." + extension, mimeType: "application/octet-stream", buffer: Buffer.from("fixture") })));
    await page.getByText("Admission.jpeg", { exact: true }).waitFor();
    await page.getByRole("button", { name: tr ? "Belgeleri AI ile oku" : "Read documents with AI" }).click();
    const approve = page.getByRole("button", { name: tr ? "AI’ın bu dosyaları okumasına izin ver" : "Allow AI to read these files" });
    await approve.waitFor();
    assert.equal(reads, 0);
    await approve.click();
    await page.getByText(tr ? "Farklı bilgileri kontrol edin" : "Check different values", { exact: true }).waitFor();
    assert.equal(reads, 5);
    assert.equal(await page.getByRole("list", { name: tr ? "Tamamlanan maddeler" : "Completed items" }).getByText(tr ? "Dil sınavları ve puanları" : "Language tests and scores").isVisible(), true);
    const age = page.locator("#intake-ageLimit");
    await age.pressSequentially(tr ? "Yas siniri yok" : "No age limit");
    assert.equal(await age.isVisible(), true, "an incomplete field must not disappear while typing");
    await age.locator("..").getByRole("button", { name: tr ? "Yanıtı tamamla" : "Confirm answer" }).click();
    await page.getByRole("button", { name: tr ? "Taslağı kaydet" : "Save draft" }).click();
    await page.getByText(tr ? "Taslak kaydedildi." : "Draft saved.", {exact: false}).waitFor();
    assert.equal(draft.answers.ageLimit, tr ? "Yas siniri yok" : "No age limit");
    assert.equal(await page.getByRole("button", { name: tr ? "Find & Study’ye gönder" : "Send to Find & Study" }).isDisabled(), true);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ locale, width, files: draft.documents.length, finds: reads, manualCompletion: true, conflictDetected: true, externalRequests: 0 }));
    await page.close();
  }
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
