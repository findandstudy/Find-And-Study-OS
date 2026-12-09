import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const { chromium } = createRequire(new URL("../../api-server/package.json", import.meta.url))("playwright-core");
const dist = path.resolve(fileURLToPath(new URL("../dist/public/", import.meta.url)));
const types = { ".js": "text/javascript", ".css": "text/css", ".html": "text/html", ".svg": "image/svg+xml" };
const staffPath = "/staff/university-onboarding/1/2029";
const staffApi = "/api/universities/1/onboarding/2029";
const server = createServer(async (req, res) => {
  try {
    const pathname = new URL(req.url, "http://localhost").pathname;
    const file = path.resolve(dist, pathname === "/university-onboarding" || pathname === staffPath ? "index.html" : pathname.slice(1));
    if (!file.startsWith(dist + path.sep)) return res.writeHead(404).end();
    res.setHeader("Content-Type", types[path.extname(file)] || "application/octet-stream");
    res.setHeader("Content-Security-Policy", "img-src 'self' data:");
    res.end(await readFile(file));
  } catch { res.writeHead(404).end(); }
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const origin = "http://127.0.0.1:" + server.address().port;
const token = "a".repeat(43);
const intake = "/api/public/university-onboarding/partner-intake";
const option = (id, value, label = value) => ({ id, value, label });
const exam = (id, code, label, min, max, step, inputMode) => ({ ...option(id, code, label),
  rule: { schemaVersion: 1, code, kind: "numeric", min, max, step, inputMode, sourceUrl: "https://example.invalid/scale", checkedAt: "2026-12-08" } });
const catalogue = {
  documents: [option(20, "interview_consent_form", "Interview consent form"), option(21, "passport", "Passport")],
  exams: [exam(31, "IELTS_ACADEMIC", "IELTS Academic", 0, 9, 0.5, "select"), exam(32, "PTE_ACADEMIC", "PTE Academic", 10, 90, 1, "number")],
  academicExams: [exam(41, "SAT", "SAT · Total", 400, 1600, 10, "number")],
  grades: [{ ...option(51, "100", "100-point"), rule: { schemaVersion: 1, scale: 100, min: 0, max: 100, step: 0.01 } }],
  currency: [option(61, "EUR")], degree: [], language: [], field: [], duration: [], intake: [option(71, "Spring")], fee_type: [],
  programs: [], periods: [], levelDocuments: {}, current: { grade: { qualification: null, minimum: null, scale: null },
    language: [], conditionalLanguage: false, nationalityPolicy: "unknown", acceptedNationalities: [], excludedNationalities: [] },
};
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || "/usr/bin/chromium", headless: true });
  for (const [width, locale] of [[1440, "en"], [390, "tr"]]) {
    const dictionary = JSON.parse(await readFile(new URL("../src/lib/i18n/translations/" + locale + ".json", import.meta.url), "utf8"));
    const copy = key => key.split(".").reduce((entry, part) => entry[part], dictionary);
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    page.setDefaultTimeout(9000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    const tr = locale === "tr";
    await page.addInitScript(locale => localStorage.setItem("edcons_lang", locale), locale);
    const draft = { university: "Synthetic University", academicYear: 2029, aiEnabled: true, revision: 1, submittedAt: null,
      catalogue, answers: {}, findings: {}, documents: [], programs: [], countries: [
        { code: "AE", name: "United Arab Emirates" }, { code: "EG", name: "Egypt" }, { code: "KZ", name: "Kazakhstan" },
        { code: "US", name: "United States" },
      ] };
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
        if (!/\.pdf$/.test(name) || !name.startsWith("Flyer")) assert.notEqual(kind, "programs");
        draft.documents.push({ id: String(draft.documents.length + 1), name, state: "uploaded", kind, bytes: 12 });
        body = { revision: ++draft.revision };
      } else if (url.pathname === intake + "/ai/disclosure") {
        body = { hash: "b".repeat(64), provider: "openai", model: "synthetic" };
      } else if (url.pathname.startsWith(intake + "/media/")) {
        await route.fulfill({ contentType: "image/png", body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/r4sAAAAASUVORK5CYII=", "base64") });
        return;
      } else if (req.method() === "POST" && url.pathname.endsWith("/read")) {
        const id = url.pathname.split("/").at(-2);
        assert.deepEqual(req.postDataJSON(), { policyHash: "b".repeat(64) });
        const file = draft.documents.find(doc => doc.id === id);
        assert.ok(file.kind !== "logo" && file.kind !== "gallery");
        file.state = "read";
        if (id === "1") {
          draft.findings.process = [{ value: "Complete the online interview and test. Both are free.", documentId: id, missing: ["steps", "applicationLink"] }];
          draft.suggestedDocuments = [{ scope: "bachelor", code: "diploma", name: "School diploma", stage: "application", documentId: id },
            { scope: "master", code: "transcript", name: "University transcript", stage: "application", documentId: id },
            { scope: "associate", name: "Associate study records", stage: "application", documentId: id },
            { scope: "doctorate", name: "Research proposal", stage: "application", documentId: id },
            { scope: "all", name: "Signed study agreement", stage: "after_offer", documentId: id }];
          draft.suggestedDocumentNotes = [{ scope: "all", stage: "application", value: "Send notarised translations with originals.", documentId: id },
            { scope: "all", stage: "visa_and_arrival", value: "Bring originals to the visa appointment.", documentId: id }];
          draft.suggestedCalendar = [{ term: "Autumn 2029", opensOn: "2029-02-01", deadline: "2029-06-15", deadlineTime: "", timeZone: "Europe/Riga", notes: "For applicants abroad", documentId: id }];
          draft.suggestedLanguageExams = [
            { exam: "IELTS Academic", name: "", minimum: "6.5", sectionScores: "", documentId: id },
            { exam: "IELTS_ACADEMIC", name: "IELTS Academic", minimum: "6.5", sectionScores: "", documentId: id },
          ];
          draft.suggestedLanguageConditions = [{ value: "Accept a letter confirming previous education in English.", documentId: id }];
          draft.suggestedFees = [{ field: "applicationFee", title: "EU", amount: "0", currency: "", due: "", documentId: id }];
        }
        if (id === "2") draft.findings.deposit = [{ value: "EUR 500", documentId: id, location: "Admissions" }];
        if (id === "3") draft.findings.deposit.push({ value: "EUR 700", documentId: id, location: "Sheet 1" });
        if (file.name === "Programmes.csv") draft.programs = ["Engineering", "Business"].map((name, n) => ({
          id: "00000000-0000-4000-8000-000000000001:0:" + (n + 2), values: { name, degree: "Bachelor", language: "English", intakes: "Autumn" }, issues: [],
        }));
        reads++;
        body = { revision: draft.revision, state: "read" };
      } else if (req.method() === "PATCH" && url.pathname === intake) {
        const edit = req.postDataJSON();
        assert.equal(edit.revision, draft.revision);
        draft.answers = edit.answers;
        draft.progress = edit.progress;
        draft.details = edit.details;
        if (edit.submit) {
          assert.equal(Object.keys(draft.answers).length, 12);
          assert.equal(draft.progress.exceptions[0].programIds.length, 2);
          assert.equal(draft.progress.mediaLinks.length, 1);
          assert.equal(edit.details.checklist.bachelor.documents[0].name, "School diploma");
          assert.equal(edit.details.checklist.master.documents[0].name, "University transcript");
          assert.equal(edit.details.checklist.associate.documents[0].name, "Associate study records");
          assert.equal(edit.details.checklist.doctorate.documents[0].name, "Research proposal");
          const languageCourseDocs = edit.details.checklist.language_course.documents;
          assert.equal(languageCourseDocs.find(doc => doc.code === "interview_consent_form")?.optionId, 20);
          assert.ok(languageCourseDocs.some(doc => doc.name === "Language placement form"));
          assert.equal(edit.details.checklist.master.notes, "Send notarised translations with originals.");
          assert.equal(edit.details.calendar.length, 2);
          assert.equal(edit.details.calendar[0].notes, "For applicants abroad");
          assert.equal(edit.details.ages.bachelor.gap, "2");
          assert.equal(edit.details.gradeExceptions[0].programName, "Medicine");
          assert.deepEqual(edit.details.academicExams.exams.map(row => row.exam), ["SAT", "other"]);
          assert.deepEqual(edit.details.languageExams.exams.map(row => row.minimum), ["59", "6.5"]);
          assert.equal(edit.details.languageExams.conditional, "Accept a letter confirming previous education in English.");
          assert.deepEqual(edit.details.nationalities.codes, ["AE"]);
          assert.deepEqual(edit.details.fees.applicationFee.rows.map(row => row.amount), ["0", "100"]);
          assert.equal(edit.details.approvedProgramIds.length, 2);
          assert.equal(Object.values(edit.details.programEdits)[0].intakes, "Spring");
          assert.equal(draft.documents.filter(file => file.kind === "brochure").length, 1);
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
    assert.equal(await page.locator("input[type=file]").count(), 1);
    await page.getByLabel(copy("universityOnboarding.partnerAdmissionDocs"), { exact: true }).setInputFiles([
      ...["pdf", "docx", "xlsx", "pptx", "jpeg"].map(extension => ({ name: "Admission." + extension, mimeType: "application/octet-stream", buffer: Buffer.from("fixture") })),
      { name: "Programmes.csv", mimeType: "text/csv", buffer: Buffer.from("fixture") },
    ]);
    await page.getByText("Programmes.csv", { exact: true }).waitFor();
    assert.equal(reads, 0);

    const next = () => page.getByRole("button", { name: tr ? "Kaydet ve devam et" : "Save and continue", exact: true });
    const confirm = () => page.getByRole("button", { name: copy("partnerIntake.confirmAnswer"), exact: true });
    const button = (key) => page.getByRole("button", { name: copy(key), exact: true });
    const label = (key) => page.getByLabel(copy(key), { exact: true });
    const headings = async (name) => page.locator("#partner-step-title").getByText(name, { exact: true }).or(page.getByRole("heading", { name, exact: true })).first().waitFor();
    const input = async (key, value) => {
      await page.locator("#intake-" + key).fill(value);
      await confirm().click();
    };
    await next().click();
    await headings(tr ? "Başvuru ve takvim" : "Application and calendar");
    await page.getByText(copy("partnerIntake.missingSteps"), { exact: true }).waitFor();
    assert.equal(await page.locator("#intake-process").inputValue(), "Complete the online interview and test. Both are free.");
    assert.equal(await confirm().isEnabled(), false);
    await input("process", "Submit the official form at https://example.invalid/apply, then complete the online interview and test.");
    assert.equal(await page.getByRole("checkbox", { name: "School diploma" }).isChecked(), true);
    await page.getByRole("tab", { name: copy("universityOnboarding.master"), exact: true }).click();
    assert.equal(await page.getByRole("checkbox", { name: "University transcript" }).isChecked(), true);
    assert.equal(await page.locator("fieldset textarea").first().inputValue(), "Send notarised translations with originals.");
    assert.equal(await page.getByRole("checkbox", { name: "Signed study agreement" }).count(), 0);
    await page.getByText(tr ? "İleriki aşamalarda istenen belgeler" : "Documents required later", { exact: true }).click();
    await page.getByText("Signed study agreement", { exact: true }).waitFor();
    await page.getByText("Bring originals to the visa appointment.", { exact: true }).waitFor();
    await page.getByRole("tab", { name: copy("partnerIntake.associate"), exact: true }).click();
    assert.equal(await page.getByRole("checkbox", { name: "Associate study records" }).isChecked(), true);
    await page.getByRole("tab", { name: tr ? "Doktora" : "PhD", exact: true }).click();
    assert.equal(await page.getByRole("checkbox", { name: "Research proposal" }).isChecked(), true);
    const course = page.getByRole("tab", { name: tr ? "Dil kursu" : "Language course", exact: true });
    await course.click();
    assert.equal(await page.getByRole("tabpanel").getByRole("checkbox", { checked: true }).count(), 0);
    await page.getByRole("checkbox", { name: "Interview consent form", exact: true }).check();
    await label("partnerIntake.documentName").fill("Language placement form");
    await button("common.add").click();
    await page.getByRole("tab", { name: tr ? "Doktora" : "PhD", exact: true }).click();
    await course.click();
    assert.equal(await page.getByRole("checkbox", { name: "Language placement form" }).isChecked(), true);
    await confirm().click();
    await button("partnerIntake.addIntake").click();
    await label("partnerIntake.term").last().fill("Spring 2030");
    await label("universityOnboarding.deadline").last().fill("2030-01-20");
    await label("partnerIntake.timeZone").last().selectOption("Europe/Riga");
    await confirm().click();
    await next().click();
    await headings(tr ? "Kabul koşulları" : "Admission requirements");
    await label("universityOnboarding.diploma").selectOption("high_school");
    await label("universityOnboarding.minimumGrade").fill("70");
    await label("universityOnboarding.gradeScale").selectOption("51");
    const exception = page.locator("details").filter({ hasText: copy("partnerIntake.programExceptions") });
    assert.equal(await exception.evaluate(element => element.open), false);
    await exception.locator("summary").click();
    await exception.getByRole("button", { name: copy("common.add"), exact: true }).click();
    await exception.getByLabel(copy("partnerIntake.programName"), { exact: true }).fill("Medicine");
    await exception.getByLabel(copy("universityOnboarding.minimumGrade"), { exact: true }).fill("90");
    await exception.getByLabel(copy("universityOnboarding.gradeScale"), { exact: true }).selectOption("51");
    await confirm().click();
    await label("partnerIntake.gapYears").fill("2");
    await confirm().click();
    await button("universityOnboarding.addLanguage").click();
    await label("exams.select").selectOption("41");
    await label("partnerIntake.minimumScore").fill("1210");
    await button("universityOnboarding.addLanguage").click();
    await label("exams.select").last().selectOption("other");
    await label("exams.name").fill("University assessment");
    await label("partnerIntake.minimumScore").last().fill("Pass");
    await confirm().click();
    assert.equal(await label("exams.select").count(), 1);
    assert.equal(await label("exams.select").inputValue(), "31");
    assert.equal(await label("partnerIntake.minimumScore").inputValue(), "6.5");
    await label("exams.select").selectOption("32");
    await label("partnerIntake.minimumScore").fill("59");
    await page.getByRole("button", { name: tr ? "Belgedeki sınavları ekle" : "Add exams from documents", exact: true }).click();
    assert.equal(await label("exams.select").first().inputValue(), "32");
    assert.equal(await label("exams.select").last().inputValue(), "31");
    assert.equal(await page.getByText("Page 1", { exact: true }).count(), 0);
    assert.equal(await page.getByText(/Allow AI to read|AI’ın bu dosyaları okumasına izin ver/).count(), 0);
    await confirm().click();
    await button("partnerIntake.selectRegion").click();
    await page.getByRole("checkbox", { name: /EG/ }).uncheck();
    await label("partnerIntake.findCountry").fill("Kazakhstan");
    assert.equal(await page.getByRole("checkbox", { name: /KZ/ }).count(), 1);
    await confirm().click();
    await next().click();
    await headings(tr ? "Ücretler ve iadeler" : "Fees and refunds");
    await button("partnerIntake.addFee").click();
    await label("partnerIntake.feeTitle").last().fill("Non-EU");
    await label("financePage.amount").last().fill("100");
    await label("financePage.currency").last().selectOption("EUR");
    await confirm().click();
    await label("partnerIntake.noFee").check();
    await confirm().click();
    await page.getByText(tr ? "Farklı öneriler var" : "Different proposals", { exact: true }).waitFor();
    await button("partnerIntake.addFee").click();
    await label("partnerIntake.feeTitle").fill("All applicants");
    await label("financePage.amount").fill("500");
    await label("financePage.currency").selectOption("EUR");
    await confirm().click();
    await input("refunds", "Full refund after refusal");
    await next().click();
    await headings(tr ? "Programlar ve istisnalar" : "Programmes and exceptions");
    await button("common.edit").first().click();
    await label("partnerIntake.term").fill("Spring");
    await button("common.save").click();
    await page.getByRole("checkbox", { name: copy("common.selectAll") }).check();
    await button("partnerIntake.approveSelected").click();
    assert.equal(await page.getByText(copy("partnerIntake.programmeConfirmed"), { exact: true }).count(), 2);
    await page.getByRole("checkbox", { name: "Engineering" }).check();
    await page.getByRole("checkbox", { name: "Business" }).check();
    await page.getByRole("textbox", { name: tr ? "Programa özel kural" : "Programme exception" }).fill("These programmes close in August");
    await page.getByRole("button", { name: tr ? "İstisnayı kaydet" : "Save exception" }).click();
    await next().click();
    await headings(tr ? "Üniversite medyası" : "University media");
    await page.getByLabel("Logo", { exact: true }).setInputFiles({ name: "Logo.png", mimeType: "image/png", buffer: Buffer.from("fixture") });
    const preview = page.getByRole("img", { name: "Logo.png" });
    await preview.waitFor();
    assert.match(await preview.getAttribute("src"), /^data:image\/png;base64,/);
    assert.equal(await preview.evaluate(element => element.naturalWidth > 0), true);
    await label("partnerIntake.brochureFiles").setInputFiles({ name: "Flyer.pdf", mimeType: "application/pdf", buffer: Buffer.from("fixture") });
    await page.getByText("Flyer.pdf", { exact: true }).waitFor();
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
    draft.submittedAt = null;
    draft.answers = {};
    draft.progress.step = "application";
    const completeProcess = "1. Email the application.\n2. Submit the documents and attend the interview.";
    draft.findings.process.push({ value: completeProcess, documentId: "2" });
    await page.reload();
    await page.locator("#intake-process").waitFor();
    assert.equal(await page.locator("#intake-process").inputValue(), completeProcess);
    assert.equal(await confirm().isEnabled(), true);
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ locale, width, files: draft.documents.length, finds: reads, steps: 7, receipt: true, exceptions: 2, externalRequests: 0 }));
    await page.close();

    const admin = await browser.newPage({ viewport: { width, height: 900 } });
    const adminErrors = [];
    admin.on("pageerror", error => adminErrors.push(error.message));
    admin.on("console", message => { if (message.type() === "error") adminErrors.push(message.text()); });
    await admin.addInitScript(locale => localStorage.setItem("edcons_lang", locale), locale);
    const submittedAt = "2026-12-09T14:00:00Z";
    const university = { id: 1, name: "Synthetic University" };
    const catalogueExam = { id: 31, label: "IELTS Academic", value: "IELTS_ACADEMIC" };
    const catalogueOptions = [{
      ...catalogueExam, updatedAt: "2026-12-09T14:00:00.000Z", rule: { schemaVersion: 1, code: "IELTS_ACADEMIC", kind: "numeric",
        min: 0, max: 9, step: .5, inputMode: "select", sourceUrl: "https://example.org/ielts", checkedAt: "2026-12-09" },
    }];
    const medicalId = "33b09051-1b9b-4e4f-99fe-cf0c12345678:0:2";
    const nursingId = "33b09051-1b9b-4e4f-99fe-cf0c12345678:0:3";
    const staffIntake = {
      submittedAt, documents: [], answers: { process: "Submitted workflow" }, findings: {},
      programs: [
        { id: medicalId, issues: [], values: { name: "Medicine", degree: "Bachelor", language: "English", intakes: "Autumn",
          tuitionFee: "4500", discountedFee: "4100", currency: "EUR", applicationFee: "70" } },
        { id: nursingId, issues: [], values: { name: "Nursing", degree: "Bachelor", language: "English", intakes: "Spring" } },
      ],
      details: { fees: { applicationFee: { none: false, rows: [{ title: "All applicants", amount: "50", currency: "EUR", due: "" }] } } },
      programmePolicies: {},
    };
    const intakeOptions = ["Spring", "Autumn"].map((label, index) => ({
      id: 71 + index, label, value: label, updatedAt: "2026-12-09T14:00:00.000Z",
    }));
    const cataloguePreview = {
      university: university.name, academicYear: 2029, revision: 5, published: false, reviewed: false,
      documentEvidenceOnly: false, programs: [{ id: 100, name: "Medicine", degree: "Bachelor", language: "English" }],
      packagePrograms: { matched: 1, unresolved: 1 }, programmeMatches: { [medicalId]: 100 },
      selections: [
        { field: "languageScores", category: "exams", value: "IELTS Academic · 6.5", key: "exams:0", options: [catalogueExam] },
        { field: "languageScores", category: "exams", value: "External exam · 70", key: "exams:1", suppliedName: "External exam", options: [] },
        { field: "programme", category: "intake", value: "Spring, Autumn", key: "programme:intakes:demo",
          programme: "Örnek programme", options: intakeOptions },
      ],
      changes: [{ field: "process", target: "universityProcess", status: "proposed", current: [{ values: ["Current workflow"] }],
        proposed: ["Submitted workflow"], sources: ["Admissions policy.pdf"], reasons: [] },
      { field: "calendar", target: "universityCalendar", status: "missing", current: [], proposed: [], sources: [], reasons: ["calendarDetails"] },
      { field: "applicationFee", target: "programFees", programmeId: medicalId, label: "Medicine", status: "review",
        current: [{ values: ["70 EUR"], programIds: [100] }], proposed: ["70 EUR"], sources: [], reasons: ["programException"] }],
      review: { catalogue: { ...catalogue, exams: catalogueOptions, intake: intakeOptions, periods: [
        { id: 801, term: "Spring", campus: "Riga", opensOn: null, deadline: null, timeZone: "Europe/Riga" },
      ] }, countries: [], originalAnswers: { process: "Submitted workflow" } },
    };
    let previewReads = 0;
    let approvalWrites = 0;
    const reviewActions = [];
    const policyActions = [];
    await admin.route("**/*", async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== origin) return route.abort();
      if (!url.pathname.startsWith("/api/")) return route.continue();
      if (url.pathname === staffApi + "/partner-intake/catalog-review") {
        const input = request.postDataJSON();
        assert.equal(input.revision, cataloguePreview.revision);
        reviewActions.push(input.action);
        if (input.action === "create") {
          assert.equal(input.key, "exams:1");
          assert.deepEqual(input.definition.scale, { kind: "numeric", min: 0, max: 100, step: 1, inputMode: "number",
            sourceUrl: "https://example.org/external-exam", checkedAt: "2026-12-09" });
          const chosen = { id: 32, label: input.definition.name, value: input.definition.code };
          cataloguePreview.selections[1].options = [chosen];
          catalogueOptions.push({ ...chosen, updatedAt: "2026-12-09T14:01:00.000Z",
            rule: { ...input.definition.scale, schemaVersion: 1, code: input.definition.code } });
        } else if (input.action === "update") {
          assert.equal(input.optionId, 32);
          assert.equal(input.definition.code, "TEST_EXTERNAL");
          assert.equal(input.definition.scale.max, 110);
          catalogueOptions[1].rule.max = 110;
          catalogueOptions[1].label = input.definition.name;
          cataloguePreview.selections[1].options[0].label = input.definition.name;
        } else if (input.action === "link") {
          assert.deepEqual(input.optionIds, [32]);
          assert.equal(input.key, "exams:1");
        } else if (input.action === "answer") {
          assert.equal(input.field, "process");
          staffIntake.answers.process = input.value;
          cataloguePreview.changes[0].proposed = [input.value];
        } else if (input.action === "programme-catalogue-option") {
          assert.equal(input.id, medicalId);
          assert.equal(input.category, "academicExams");
          assert.equal(input.definition.code, "TEST_ADMISSIONS");
          const list = cataloguePreview.review.catalogue.academicExams;
          const saved = list.find(option => option.id === 91);
          if (input.existing) {
            assert.equal(input.existing.optionId, 91);
            assert.equal(input.existing.updatedAt, saved.updatedAt);
            assert.equal(input.definition.scale.max, 150);
          } else assert.equal(input.definition.scale.max, 100);
          cataloguePreview.review.catalogue.academicExams = [
            ...list.filter(option => option.id !== 91),
            { id: 91, value: "TEST_ADMISSIONS", label: input.definition.name, updatedAt: "2026-12-09T15:01:00.000Z",
              rule: { ...input.definition.scale, schemaVersion: 1, code: "TEST_ADMISSIONS" } },
          ];
          cataloguePreview.revision++;
          return route.fulfill({ json: { revision: cataloguePreview.revision } });
        } else if (input.action === "programme-policy") {
          assert.equal(input.id, medicalId);
          assert.equal(input.change.mode, "override");
          const policy = staffIntake.programmePolicies[input.id] ?? { overrides: {}, inherit: [] };
          staffIntake.programmePolicies[input.id] = policy;
          if (input.periodId) {
            assert.equal(input.periodId, 801);
            policy.periods ??= {};
            policy.periods[input.periodId] = { overrides: input.change.values, inherit: [] };
          } else Object.assign(policy.overrides, input.change.values);
          policyActions.push(input.field);
          if (input.field === "applicationFee") cataloguePreview.changes[2].proposed =
            input.change.values.applicationFee.rows.map(row => `${row.title} · ${row.amount} ${row.currency}`);
          cataloguePreview.revision++;
          return route.fulfill({ json: { revision: cataloguePreview.revision } });
        }
        cataloguePreview.revision++;
        return route.fulfill({ status: 204 });
      }
      if (url.pathname.startsWith(staffApi) && request.method() !== "GET") approvalWrites++;
      if (url.pathname === "/api/auth/me") return route.fulfill({ json: { id: 1, firstName: "Test", lastName: "Admin", role: "super_admin", language: locale, isActive: true, emailVerified: true } });
      if (url.pathname.endsWith("/onboarding-periods")) return route.fulfill({ json: [{ year: 2029, pending: true }] });
      if (url.pathname === staffApi) return route.fulfill({ json: { university, academicYear: 2029, revision: cataloguePreview.revision, canManage: true, canReviewPartnerIntake: true,
        canPreviewPartnerCatalogue: true, canPublish: false, fields: [], choices: {}, requested: [], activeLink: false, setupDocuments: null,
        partnerIntake: staffIntake } });
      if (url.pathname === staffApi + "/partner-intake/catalog-preview") {
        previewReads++;
        return route.fulfill({ json: cataloguePreview });
      }
      if (url.pathname === "/api/settings/available-years") return route.fulfill({ json: { years: [2029] } });
      if (url.pathname === "/api/notification-preferences") return route.fulfill({ json: { preferences: { popup: false, sound: false, browser: false } } });
      if (url.pathname.includes("popup") || url.pathname.includes("notifications")) return route.fulfill({ json: [] });
      return route.fulfill({ json: {} });
    });
    await admin.goto(origin + staffPath);
    await admin.getByRole("button", { name: tr ? "Paketi onayla" : "Approve package", exact: true }).waitFor({ timeout: 9000 }).catch(async error => {
      const details = admin.getByText(/Technical details|Teknik ayrıntılar/);
      if (await details.isVisible()) await details.click();
      throw new Error(`Admin fixture failed at ${admin.url()}: ${adminErrors.join("; ")} ${await admin.locator("body").textContent()}`, { cause: error });
    });
    await admin.getByRole("button", { name: tr ? "Katalog eşleşmeleri" : "Catalogue matches", exact: true }).click();
    const dialog = admin.getByRole("dialog", { name: tr ? "Katalog eşleşmeleri" : "Catalogue matches", exact: true });
    await dialog.getByText(tr ? "Eşleşme bekliyor" : "Awaiting a match", { exact: true }).waitFor();
    assert.equal(await dialog.getByText("IELTS_ACADEMIC", { exact: true }).count(), 0);
    const row = dialog.getByRole("listitem").filter({ hasText: "External exam · 70" });
    const matchStatus = dialog.getByRole("group", { name: tr ? "Eşleşme durumu" : "Match status", exact: true });
    assert.equal(await matchStatus.getByRole("button", { name: tr ? /Eşleşme gerekiyor/ : /Needs matching/ }).getAttribute("aria-pressed"), "true");
    const matchingTab = dialog.getByRole("tab", { name: tr ? "Eşleştirme" : "Option matches", exact: true });
    const previewTab = dialog.getByRole("tab", { name: tr ? "Değişiklik önizlemesi" : "Change preview", exact: true });
    const action = async (en, turkish) => {
      await row.getByRole("button", { name: copy("common.actions") + " · External exam · 70", exact: true }).click();
      await admin.getByRole("menuitem", { name: tr ? turkish : en, exact: true }).click();
    };
    const editor = heading => admin.getByRole("dialog", { name: heading, exact: true });
    await row.getByRole("button", { name: tr ? "Eşleştir · External exam · 70" : "Match · External exam · 70", exact: true }).click();
    const quickMatch = editor(tr ? "Katalog seçeneği eşleştir" : "Link catalogue option");
    await quickMatch.getByRole("textbox", { name: tr ? "Katalog seçeneklerini ara" : "Search catalogue options", exact: true }).waitFor();
    await quickMatch.getByRole("button", { name: tr ? "Düzenlemeyi kapat" : "Close editor", exact: true }).click();
    await quickMatch.waitFor({ state: "hidden" });
    const createTitle = tr ? "Yeni Katalog seçeneği" : "New catalogue option";
    await action("New catalogue option", "Yeni Katalog seçeneği");
    const create = editor(createTitle);
    for (const [en, turkish, value] of [
      ["Exam name", "Sınav adı", "External exam"], ["Exam code", "Sınav kodu", "TEST_EXTERNAL"],
      ["Minimum score", "En düşük puan", "0"], ["Maximum score", "En yüksek puan", "100"],
      ["Score step", "Puan artışı", "1"], ["Official source URL", "Resmî kaynak adresi", "https://example.org/external-exam"],
      ["Verified date", "Doğrulama tarihi", "2026-12-09"],
    ]) await create.getByLabel(tr ? turkish : en, { exact: true }).fill(value);
    await create.getByRole("button", { name: tr ? "Oluştur ve eşleştir" : "Create and link", exact: true }).click();
    await create.waitFor({ state: "hidden" });
    await dialog.getByText(tr ? "Pakette eşleşme bekleyen değer kalmadı." : "Every package value has a catalogue match.", { exact: true }).waitFor();
    await dialog.getByRole("button", { name: tr ? "Tüm satırları göster" : "Show all rows", exact: true }).click();
    await dialog.getByText("IELTS_ACADEMIC", { exact: true }).waitFor();
    await row.getByText("TEST_EXTERNAL", { exact: true }).waitFor();
    await action("Edit catalogue option", "Katalog seçeneğini düzenle");
    const updating = editor(tr ? "Katalog seçeneğini düzenle" : "Edit catalogue option");
    assert.equal(await updating.getByLabel(tr ? "En yüksek puan" : "Maximum score", { exact: true }).inputValue(), "100");
    await updating.getByLabel(tr ? "En yüksek puan" : "Maximum score", { exact: true }).fill("110");
    await updating.getByLabel(tr ? "Sınav adı" : "Exam name", { exact: true }).fill("External exam revised");
    await updating.getByRole("button", { name: tr ? "Katalog seçeneğini kaydet" : "Save catalogue option", exact: true }).click();
    await updating.waitFor({ state: "hidden" });
    await row.getByText("External exam revised", { exact: false }).waitFor();
    await action("Link existing option", "Mevcut seçeneği eşleştir");
    const linking = editor(tr ? "Katalog seçeneği eşleştir" : "Link catalogue option");
    await linking.getByRole("textbox", { name: tr ? "Katalog seçeneklerini ara" : "Search catalogue options", exact: true }).fill("TEST_EXTERNAL");
    assert.equal(await linking.getByRole("radio").count(), 1);
    await linking.getByRole("button", { name: tr ? "Eşleşmeyi kaydet" : "Save match", exact: true }).click();
    await linking.waitFor({ state: "hidden" });
    const search = dialog.getByRole("searchbox", { name: tr ? "Katalog eşleşmelerinde ara" : "Search catalogue matches", exact: true });
    await search.fill("ornek");
    const multiRow = dialog.getByRole("listitem").filter({ hasText: "Spring, Autumn" });
    await multiRow.waitFor();
    assert.equal(await row.count(), 0);
    await dialog.getByRole("combobox", { name: tr ? "Katalog grubu" : "Catalogue group", exact: true }).selectOption("intake");
    await previewTab.click();
    await dialog.getByRole("group", { name: tr ? "Değişiklik durumu" : "Change status", exact: true })
      .getByRole("button", { name: tr ? /Teyit gerekiyor/ : /Needs attention/ }).click();
    await dialog.getByText(tr ? "Eksik bilgi" : "Missing evidence", { exact: true }).waitFor();
    assert.equal(await dialog.getByText("Current workflow", { exact: true }).count(), 0);
    await matchingTab.click();
    assert.equal(await search.inputValue(), "ornek");
    for (const option of intakeOptions) {
      await multiRow.getByRole("button").click();
      await admin.getByRole("menuitem", { name: (tr ? "Düzenle · " : "Edit · ") + option.label, exact: true }).click();
      const scopeEditor = editor(tr ? "Katalog seçeneğini düzenle" : "Edit catalogue option");
      await scopeEditor.getByText(tr ? "Ortak Katalog" : "Shared catalogue", { exact: true }).waitFor();
      assert.equal(await scopeEditor.getByLabel(tr ? "Seçenek adı" : "Option name", { exact: true }).inputValue(), option.value);
      await scopeEditor.getByRole("button", { name: tr ? "Düzenlemeyi kapat" : "Close editor", exact: true }).click();
    }
    await previewTab.click();
    await dialog.getByRole("group", { name: tr ? "Değişiklik durumu" : "Change status", exact: true })
      .getByRole("button", { name: tr ? /^Tümü/ : /^All/ }).click();
    await dialog.getByText("Current workflow", { exact: true }).waitFor();
    await dialog.getByText("Submitted workflow", { exact: true }).waitFor();
    await dialog.getByText("Admissions policy.pdf", { exact: true }).waitFor();
    await dialog.locator("section").filter({ hasText: "Current workflow" })
      .getByRole("button", { name: tr ? "Paket değerini düzenle" : "Edit package value", exact: true }).click();
    const answer = editor(tr ? "Paket değerini düzenle" : "Edit package value");
    await answer.getByText(tr ? "Üniversitenin gönderdiği cevap" : "Original university answer", { exact: true }).click();
    await answer.locator("details").getByText("Submitted workflow", { exact: true }).waitFor();
    await answer.getByRole("textbox", { name: tr ? "Paket değeri" : "Package value", exact: true }).fill("Reviewed workflow");
    await answer.getByRole("button", { name: tr ? "Paket değerini kaydet" : "Save package value", exact: true }).click();
    await answer.waitFor({ state: "hidden" });
    await dialog.getByText("Reviewed workflow", { exact: true }).waitFor();
    const programmeTab = dialog.getByRole("tab", { name: tr ? "Program önerileri" : "Programme proposals", exact: true });
    await programmeTab.click();
    const programmeSearch = dialog.getByRole("searchbox", { name: tr ? "Program önerilerini ara" : "Search programme proposals" });
    await programmeSearch.fill("Medicine");
    assert.equal(await dialog.getByRole("heading", { name: "Nursing", exact: true }).count(), 0);
    await dialog.getByRole("button", { name: tr ? "Medicine programını düzenle" : "Edit programme Medicine", exact: true }).click();
    const programmeEditor = editor(tr ? "Program önerisini düzenle" : "Edit programme proposal");
    assert.equal(await programmeEditor.getByLabel(tr ? "İndirimli öğrenim ücreti" : "Discounted tuition", { exact: true }).inputValue(), "4100");
    await programmeEditor.getByRole("tab", { name: tr ? "Kabul ve takvim" : "Admissions and intake", exact: true }).click();
    const academicField = programmeEditor.getByRole("button", { name: tr ? "Kabul edilen akademik sınavlar" : "Accepted academic exams", exact: true });
    await academicField.click();
    await programmeEditor.getByRole("button", { name: tr ? /akademik sınavlar için Katalog seçenekleri/ : /Catalogue options for Accepted academic exams/, exact: false }).click();
    await programmeEditor.getByRole("button", { name: createTitle, exact: true }).click();
    for (const [en, turkish, value] of [
      ["Exam name", "Sınav adı", "Test admissions exam"], ["Exam code", "Sınav kodu", "TEST_ADMISSIONS"],
      ["Minimum score", "En düşük puan", "0"], ["Maximum score", "En yüksek puan", "100"], ["Score step", "Puan artışı", "1"],
      ["Official source URL", "Resmî kaynak adresi", "https://example.org/admissions-exam"], ["Verified date", "Doğrulama tarihi", "2026-12-09"],
    ]) await programmeEditor.getByLabel(tr ? turkish : en, { exact: true }).fill(value);
    await programmeEditor.getByRole("button", { name: tr ? "Katalog seçeneğini oluştur" : "Create catalogue option", exact: true }).click();
    const reviseOption = programmeEditor.getByRole("button", {
      name: tr ? "Test admissions exam Katalog seçeneğini düzenle" : "Edit catalogue option Test admissions exam", exact: true,
    });
    await reviseOption.click();
    assert.equal(await programmeEditor.getByLabel(tr ? "En yüksek puan" : "Maximum score", { exact: true }).inputValue(), "100");
    await programmeEditor.getByLabel(tr ? "En yüksek puan" : "Maximum score", { exact: true }).fill("150");
    await programmeEditor.getByRole("button", { name: tr ? "Katalog seçeneğini kaydet" : "Save catalogue option", exact: true }).click();
    await programmeEditor.getByRole("button", { name: tr ? "Program alanlarına dön" : "Back to programme fields", exact: true }).click();
    assert.equal(await academicField.getAttribute("aria-pressed"), "true");
    await programmeEditor.getByRole("tab", { name: tr ? "Ücretler ve iade" : "Fees and refunds", exact: true }).click();
    await programmeEditor.getByText("All applicants · 50 EUR", { exact: true }).waitFor();
    await programmeEditor.getByText("70 EUR", { exact: true }).waitFor();
    const addProgrammeValue = programmeEditor.getByRole("button", { name: tr ? "Programa özel değer gir" : "Set programme value", exact: true });
    const saveProgrammeValue = programmeEditor.getByRole("button", { name: tr ? "Program değerini kaydet" : "Save programme value", exact: true });
    await addProgrammeValue.click();
    await programmeEditor.getByLabel(copy("partnerIntake.feeTitle"), { exact: true }).fill("Non-EU applicants");
    await programmeEditor.getByLabel(copy("financePage.amount"), { exact: true }).fill("110");
    await saveProgrammeValue.click();
    await programmeEditor.getByText("Non-EU applicants · 110 EUR", { exact: true }).waitFor();
    await programmeEditor.getByRole("button", { name: tr ? /^Depozito/ : /^Deposit/ }).click();
    await addProgrammeValue.click();
    await programmeEditor.getByRole("checkbox", { name: copy("partnerIntake.noFee"), exact: true }).check();
    await saveProgrammeValue.click();
    await programmeEditor.getByText(tr ? "Ücret yok" : "No fee", { exact: true }).waitFor();
    await programmeEditor.getByRole("tab", { name: tr ? "Kabul ve takvim" : "Admissions and intake", exact: true }).click();
    await programmeEditor.getByRole("button", { name: tr ? "Gerekli belgeler" : "Required documents", exact: true }).click();
    await addProgrammeValue.click();
    await programmeEditor.getByRole("checkbox", { name: "Passport", exact: true }).check();
    await saveProgrammeValue.click();
    await programmeEditor.getByText("Passport", { exact: true }).first().waitFor();
    const intakeRule = programmeEditor.getByRole("combobox", { name: tr ? "Kabul koşulunun dönemi" : "Admission rule intake", exact: true });
    await intakeRule.selectOption("801");
    await programmeEditor.getByRole("button", { name: tr ? "Diploma ve minimum not" : "Diploma and minimum grade", exact: true }).click();
    await addProgrammeValue.click();
    await programmeEditor.getByRole("combobox", { name: copy("universityOnboarding.diploma"), exact: true }).selectOption("high_school");
    await programmeEditor.getByRole("combobox", { name: copy("universityOnboarding.gradeScale"), exact: true }).selectOption("51");
    await programmeEditor.getByRole("textbox", { name: copy("universityOnboarding.minimumGrade"), exact: true }).fill("85");
    await saveProgrammeValue.click();
    await programmeEditor.getByText(/85 \/ 100/).first().waitFor();
    assert.equal(staffIntake.programmePolicies[medicalId].periods[801].overrides.minimumGrade.minimum, "85");
    await programmeEditor.getByRole("button", { name: tr ? "Düzenlemeyi kapat" : "Close editor", exact: true }).click();
    await programmeEditor.waitFor({ state: "hidden" });
    await programmeSearch.fill("");
    const nursing = dialog.getByRole("listitem").filter({ has: admin.getByRole("heading", { name: "Nursing", exact: true }) });
    await nursing.getByText(tr ? "Üniversitenin genel kabul ve ücret kurallarını kullanır." : "Uses the university’s general admissions and fees.", { exact: true }).waitFor();
    assert.equal(staffIntake.programmePolicies[nursingId], undefined);
    await previewTab.click();
    const medicineChange = dialog.locator("section").filter({ has: admin.getByRole("heading", { name: /Medicine$/ }) });
    await medicineChange.getByText("Non-EU applicants · 110 EUR", { exact: true }).waitFor();
    await medicineChange.getByRole("button", { name: tr ? "Program değerini düzenle" : "Edit programme value", exact: true }).click();
    assert.equal(await programmeEditor.getByRole("tab", { name: tr ? "Ücretler ve iade" : "Fees and refunds", exact: true }).getAttribute("aria-selected"), "true");
    await programmeEditor.getByText("Medicine", { exact: true }).waitFor();
    await programmeEditor.getByRole("button", { name: tr ? "Düzenlemeyi kapat" : "Close editor", exact: true }).click();
    assert.equal(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth + 1), true);
    await dialog.getByRole("button", { name: tr ? "Onboarding’e dön" : "Back to Onboarding", exact: true }).click();
    const overview = admin.getByRole("list", { name: tr ? "Program önerileri" : "Programme proposals", exact: true });
    const overviewMedicine = overview.getByRole("listitem").filter({ has: admin.getByRole("heading", { name: "Medicine", exact: true }) });
    await overviewMedicine.locator("summary").click();
    await overviewMedicine.getByText("Non-EU applicants · 110 EUR", { exact: true }).waitFor();
    assert.equal(await overviewMedicine.getByText("70 EUR", { exact: true }).count(), 0);
    await overviewMedicine.getByRole("button", { name: tr ? "Medicine programını düzenle" : "Edit programme Medicine", exact: true }).click();
    await programmeEditor.getByText("Medicine", { exact: true }).waitFor({ timeout: 9000 }).catch(async error => {
      const dialogs = await admin.locator("[role=dialog]").evaluateAll(elements =>
        elements.map(dialog => [dialog.getAttribute("aria-hidden"), dialog.querySelector("h2")?.textContent]));
      throw new Error(`Programme overview editor failed in ${locale}: ${JSON.stringify(dialogs)} ${adminErrors.join("; ")}`, { cause: error });
    });
    await programmeEditor.getByRole("button", { name: tr ? "Düzenlemeyi kapat" : "Close editor", exact: true }).click();
    assert.equal(await programmeTab.getAttribute("aria-selected"), "true");
    assert.ok(previewReads >= 5);
    assert.equal(approvalWrites, 0);
    assert.deepEqual(policyActions, ["applicationFee", "deposit", "requiredDocuments", "minimumGrade"]);
    assert.deepEqual(reviewActions, ["create", "update", "link", "answer", "programme-catalogue-option", "programme-catalogue-option",
      ...policyActions.map(() => "programme-policy")]);
    console.log(JSON.stringify({ locale, width, adminPreviewBeforeApproval: true, matchingQueue: true, changeFilters: true,
      menuChoices: 2, previewReads, reviewActions, approvalWrites }));
    await admin.close();
  }
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
