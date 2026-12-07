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
    const draft = { university: "Synthetic University", academicYear: 2029, aiEnabled: true, revision: 1, submittedAt: null,
      answers: {}, findings: {}, documents: [], programs: [] };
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
        const kind = req.headers()["x-onboarding-document-kind"];
        draft.documents.push({ id: String(draft.documents.length + 1), name, state: "uploaded", kind, bytes: 12 });
        body = { revision: ++draft.revision };
      } else if (url.pathname === intake + "/ai/disclosure") {
        body = { hash: "b".repeat(64), provider: "openai", model: "synthetic" };
      } else if (req.method() === "POST" && url.pathname.endsWith("/read")) {
        const id = url.pathname.split("/").at(-2);
        assert.deepEqual(req.postDataJSON(), { policyHash: "b".repeat(64) });
        const file = draft.documents.find(doc => doc.id === id);
        assert.ok(file.kind !== "logo" && file.kind !== "gallery");
        file.state = "read";
        if (id === "1") draft.findings.languageScores = [{ value: "IELTS 6.5", documentId: id, location: "Page 1" }];
        if (id === "2") draft.findings.deposit = [{ value: "EUR 500", documentId: id, location: "Admissions" }];
        if (id === "3") draft.findings.deposit.push({ value: "EUR 700", documentId: id, location: "Sheet 1" });
        if (file.kind === "programs") draft.programs = ["Engineering", "Business"].map((name, n) => ({
          id: "00000000-0000-4000-8000-000000000001:0:" + (n + 2), values: { name, degree: "Bachelor", language: "English" }, issues: [],
        }));
        reads++;
        body = { revision: draft.revision, state: "read" };
      } else if (req.method() === "PATCH" && url.pathname === intake) {
        const edit = req.postDataJSON();
        assert.equal(edit.revision, draft.revision);
        draft.answers = edit.answers;
        draft.progress = edit.progress;
        if (edit.submit) {
          assert.equal(Object.keys(draft.answers).length, 12);
          assert.equal(draft.progress.exceptions[0].programIds.length, 2);
          assert.equal(draft.progress.mediaLinks.length, 1);
          draft.submittedAt = new Date().toISOString();
        }
        body = { revision: ++draft.revision, submittedAt: draft.submittedAt };
      } else assert.equal(req.method(), "GET");
      await route.fulfill({ json: body, status: 200 });
    });
    await page.goto(origin + "/university-onboarding?mode=documents&lang=" + locale + "#" + token);
    await page.getByText("Synthetic University", { exact: false }).waitFor();
    if (tr) {
      await page.getByRole("button", { name: "English", exact: true }).click();
      await page.getByRole("button", { name: "Türkçe", exact: true }).click();
      assert.equal(new URL(page.url()).searchParams.get("lang"), "tr");
      await page.reload();
      await page.getByRole("heading", { name: "Başvuru bilgilerinizi paylaşın" }).waitFor();
    }
    assert.equal(await page.locator("#intake-ageLimit").count(), 0);
    assert.equal(await page.locator("aside").evaluate(element => getComputedStyle(element).position), "sticky");
    await page.getByLabel(tr ? "Başvuru belgeleri" : "Admissions documents", { exact: true }).setInputFiles(["pdf", "docx", "xlsx", "pptx", "jpeg"].map(extension =>
      ({ name: "Admission." + extension, mimeType: "application/octet-stream", buffer: Buffer.from("fixture") })));
    await page.getByText("Admission.jpeg", { exact: true }).waitFor();
    await page.getByLabel(tr ? "Program listesi" : "Programme list", { exact: true }).setInputFiles(
      { name: "Programmes.csv", mimeType: "text/csv", buffer: Buffer.from("fixture") });
    await page.getByText("Programmes.csv", { exact: true }).waitFor();
    assert.equal(reads, 0);

    const next = () => page.getByRole("button", { name: tr ? "Kaydet ve devam et" : "Save and continue", exact: true });
    const confirm = () => page.getByRole("button", { name: tr ? "Yanıtı tamamla" : "Confirm answer", exact: true });
    const headings = async (name) => page.locator("#partner-step-title").getByText(name, { exact: true }).or(page.getByRole("heading", { name, exact: true })).first().waitFor();
    const input = async (key, value) => {
      await page.locator("#intake-" + key).fill(value);
      await confirm().click();
    };
    await next().click();
    await headings(tr ? "Başvuru ve takvim" : "Application and calendar");
    await input("process", "Apply through the university portal");
    await input("requiredDocuments", "Passport and diploma");
    await input("calendar", "Fall 2029: 15 June 2029");
    await next().click();
    await headings(tr ? "Kabul koşulları" : "Admission requirements");
    await input("minimumGrade", "Diploma and 70/100");
    await input("ageLimit", "No age limit");
    await input("academicExams", "No academic exams required");
    await page.getByText("IELTS 6.5", { exact: true }).waitFor();
    assert.equal(await page.getByText("Admission.pdf", { exact: true }).count(), 1);
    assert.equal(await page.getByText("Page 1", { exact: true }).count(), 0);
    assert.equal(await page.getByText(/Allow AI to read|AI’ın bu dosyaları okumasına izin ver/).count(), 0);
    await page.getByRole("button", { name: tr ? "Öneriyi onayla" : "Confirm suggestion" }).click();
    await input("excludedNationalities", "No excluded nationalities");
    await next().click();
    await headings(tr ? "Ücretler ve iadeler" : "Fees and refunds");
    await input("applicationFee", "EUR 50");
    await input("enrollmentFee", "EUR 200");
    await page.getByText(tr ? "Farklı öneriler var" : "Different proposals", { exact: true }).waitFor();
    await input("deposit", "EUR 500");
    await input("refunds", "Full refund after refusal");
    await next().click();
    await headings(tr ? "Programlar ve istisnalar" : "Programmes and exceptions");
    await page.getByRole("checkbox", { name: "Engineering" }).check();
    await page.getByRole("checkbox", { name: "Business" }).check();
    await page.getByRole("textbox", { name: tr ? "Programa özel kural" : "Programme exception" }).fill("These programmes close in August");
    await page.getByRole("button", { name: tr ? "İstisnayı kaydet" : "Save exception" }).click();
    await next().click();
    await headings(tr ? "Üniversite medyası" : "University media");
    await page.getByRole("textbox", { name: tr ? "Bağlantı başlığı" : "Link title" }).fill("Tour");
    await page.getByRole("textbox", { name: tr ? "Medya bağlantısı" : "Media link" }).fill("https://example.invalid/tour");
    await page.getByRole("button", { name: tr ? "Ekle" : "Add", exact: true }).click();
    await next().click();
    await headings(tr ? "Kontrol ve gönder" : "Review and send");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
    await page.getByRole("button", { name: tr ? "Find & Study’ye gönder" : "Send to Find & Study", exact: true }).click();
    const thanks = page.getByRole("heading", { name: tr ? "Bilgilerinizi paylaştığınız için teşekkürler" : "Thank you for sharing your information" });
    await thanks.waitFor();
    await page.reload();
    await thanks.waitFor();
    assert.equal(reads, 6);
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ locale, width, files: draft.documents.length, finds: reads, steps: 7, receipt: true, exceptions: 2, externalRequests: 0 }));
    await page.close();
  }
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
