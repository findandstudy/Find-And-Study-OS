import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import archiver from "archiver";
import XLSX from "xlsx";
import { applyPartnerProgramEdits, initialPartnerIntakeProgress, partnerDetailsComplete, partnerIntakeDetails, partnerProgrammeRevisionKey, type PartnerProgramRow } from "@workspace/api-zod/university-partner-intake";
import { buildPartnerIntakeBlocks, incompletePartnerProcess, invalidateChangedProgrammeApprovals, missingPartnerFeeFields, parsePartnerIntakeAnalysis, parsePartnerIntakeResult, partnerIntakeAnalysisRevision, partnerIntakeDocumentPrefix, partnerIntakeKey, partnerIntakeProgrammeDraftKey, partnerIntakeProgressKey, partnerIntakeReviewKey, partnerIntakeView, partnerProgrammeRevisionReviewKey, recoverPartnerWordLanguageDocument, sameIntakeFinding } from "../src/lib/universityPartnerIntake";
import { extractPartnerOfficeText } from "../src/lib/universityPartnerOffice";
import { parsePartnerAudienceDraft, partnerAudienceBlocks, partnerAudienceEvidence, storedPartnerAudienceDrafts } from "../src/lib/universityPartnerAudience";
import { projectPartnerPrograms, readPartnerProgramSheets } from "../src/lib/universityPartnerPrograms";
import { applyPartnerProgrammeTuition, fillMissingPartnerProgrammeDegrees } from "../src/lib/universityPartnerTuition";

test("shared PDF tuition rates fill the right programme rows and named rates take precedence across files", () => {
  const programmeDoc = "00000000-0000-4000-8000-000000000011";
  const tariffDoc = "00000000-0000-4000-8000-000000000012";
  const providerRows = [
    { scope: "level", levels: ["bachelor", "master"], amount: 2900, currency: "eur", period: "per year", location: "Page 1" },
    { scope: "level", levels: ["bachelor", "master"], amount: 1650, currency: "EUR", period: "per semester", location: "Page 1" },
    { scope: "programme", name: "MBA Management", level: "master", amount: "3800.00", currency: "EUR", period: "per year", location: "Page 1" },
    { scope: "programme", name: "MBA Management", level: "master", amount: 2100, currency: "EUR", period: "per semester", location: "Page 1" },
    { scope: "level", levels: ["language_course"], amount: "2900", currency: "EUR", period: "total", location: "Page 1" },
    { scope: "level", levels: ["doctorate"], amount: "4200", currency: "EUR", period: "per year", location: "Page 2" },
  ];
  const analysis = parsePartnerIntakeAnalysis(JSON.stringify({ findings: [], tuitionRules: providerRows,
    fees: [{ field: "enrollmentFee", title: "Entry", amount: "100", currency: "EUR", location: "Page 1" }],
  }), 1);
  assert.equal(analysis.tuitionRules.length, 5);
  const programme = (number: number, name: string, degree: string, rates: PartnerProgramRow["values"] = {}): PartnerProgramRow => ({
    id: programmeDoc + ":0:" + number, values: { name, degree, language: "English", ...rates }, issues: ["tuition"],
  });
  const programs = [
    programme(1, "Management", "Bachelor’s"), programme(2, "Management", "Master’s"),
    programme(3, "MBA Management", "Master"), programme(4, "English preparatory course", ""),
    programme(5, "Computing", "Doctorate"), programme(6, "Design", "Bachelor", { tuitionFee: "3300", currency: "USD" }),
    programme(7, "Accounting", "Bachelor", { feeType: "Per Semester" }),
  ];
  const enriched = fillMissingPartnerProgrammeDegrees(programs, [{ name: "English preparatory course", degree: "Language Course" }]);
  assert.equal(enriched[3].id, programs[3].id);
  const entry = { value: "digest", source: "partner-intake:admissions", actor: "partner" as const, actorId: null };
  const entries: Parameters<typeof partnerIntakeView>[0] = {
    [partnerIntakeDocumentPrefix + programmeDoc]: { ...entry, baseline: JSON.stringify({ findings: [], state: "read", programs: enriched }),
      document: { name: "programmes.xlsx", bytes: 8, key: "/private/programmes", type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" } },
    [partnerIntakeProgressKey]: { ...entry, baseline: null, value: JSON.stringify({ ...initialPartnerIntakeProgress, programsReviewed: true }) },
    [partnerIntakeKey]: { ...entry, baseline: null, value: "{}", partnerDetails: { approvedProgramIds: [programs[0].id, programs[5].id] } },
  };
  const before = partnerIntakeView(entries, null);
  assert.equal(before.documents[0].needsRefresh, true);
  entries[partnerIntakeDocumentPrefix + tariffDoc] = { ...entry,
    baseline: JSON.stringify({ findings: [], state: "read" }),
    document: { name: "tuition.pdf", bytes: 8, key: "/private/tariff", type: "application/pdf" },
    partnerAnalysis: { ...analysis, revision: partnerIntakeAnalysisRevision },
  };
  invalidateChangedProgrammeApprovals(entries, before);
  const view = partnerIntakeView(entries, null);
  assert.deepEqual(view.programs?.map(row => [row.values.tuitionFee, row.values.currency, row.values.feeType, row.issues.includes("tuition")]), [
    ["2900", "EUR", "per year", false], ["2900", "EUR", "per year", false], ["3800", "EUR", "per year", false],
    ["2900", "EUR", "total", false], [undefined, undefined, undefined, true], ["3300", "USD", undefined, false],
    ["1650", "EUR", "Per Semester", false],
  ]);
  assert.equal(view.suggestedFees?.[0].amount, "100");
  assert.equal(view.progress?.programsReviewed, false);
  assert.deepEqual(view.details?.approvedProgramIds, [programs[5].id]);
  assert.equal(view.submittedAt, null);
});

test("ambiguous or conflicting tuition does not fall back to a plausible price or override a manual edit", () => {
  const rows: PartnerProgramRow[] = [
    { id: "1", values: { name: "Management", degree: "Bachelor" }, issues: [] },
    { id: "2", values: { name: "Management", degree: "Master" }, issues: [] },
    { id: "3", values: { name: "Computing", degree: "Bachelor" }, issues: [] },
    { id: "4", values: { name: "Design", degree: "Bachelor", applicationFee: "100", currency: "GBP" }, issues: [] },
    { id: "5", values: { name: "Accounting", degree: "Bachelor", tuitionFee: "3150", currency: "EUR" }, issues: [] },
    { id: "6", values: { name: "History", degree: "Bachelor" }, issues: [] },
    { id: "7", values: { name: "Science", degree: "Bachelor" }, issues: [] },
    { id: "8", values: { name: "Pharmacy", degree: "Bachelor" }, issues: [] },
  ];
  const rate = (amount: string) => ({ amount, currency: "EUR", period: "per year", location: "Page 1" });
  const { tuitionRules } = parsePartnerIntakeAnalysis(JSON.stringify({ findings: [], tuitionRules: [
    { scope: "level", levels: ["bachelor", "master"], ...rate("2900") },
    { scope: "programme", name: "Management", ...rate("3900") },
    { scope: "programme", name: "Computing", ...rate("4100") },
    { scope: "programme", name: "Computing", ...rate("4200") },
    { scope: "programme", name: "Science", ...rate("0") },
    { scope: "programme", name: "Pharmacy", location: "Page 1" },
  ] }), 1);
  const edits = { "6": { name: "History", degree: "Bachelor", language: "English", intakes: "", tuitionFee: "" } };
  assert.deepEqual(applyPartnerProgrammeTuition(rows, tuitionRules, edits).map(row => row.values.tuitionFee),
    [undefined, undefined, undefined, undefined, "3150", undefined, "0", undefined]);
});

test("a programme revision is visible in staff review while the approved workbook and invitation retain their own data", () => {
  const submitted = new Date("2026-12-01T10:00:00Z");
  const approved = "2026-12-02T11:30:00.000Z";
  const programme = "33b09051-1b9b-4e4f-99fe-cf0c12345678:0:2";
  const original = { process: "Original application process" };
  const programEdit = (name: string) => ({ name, degree: "Bachelor", language: "English", intakes: "Spring" });
  const staff = { actor: "staff" as const, actorId: 2, baseline: null, source: "staff-test", draft: true };
  const entries = {
    [partnerIntakeKey]: { ...staff, actor: "partner" as const, actorId: null, value: JSON.stringify(original) },
    [partnerIntakeProgressKey]: { ...staff, value: JSON.stringify(initialPartnerIntakeProgress), baseline: approved, decision: "approve" as const, reviewerId: 2 },
    [partnerIntakeReviewKey]: { ...staff, value: JSON.stringify({ answers: original, fields: [], details: { programEdits: { [programme]: programEdit("Approved") } } }) },
    [partnerProgrammeRevisionKey]: { ...staff, value: approved },
    [partnerProgrammeRevisionReviewKey]: { ...staff, value: JSON.stringify({ answers: original, fields: [], details: { programEdits: { [programme]: programEdit("Revised") } } }) },
  };
  const partner = partnerIntakeView(entries, submitted);
  assert.equal(partner.programmeRevision, undefined);
  assert.equal(partner.details?.programEdits?.[programme], undefined);
  assert.deepEqual(partner.answers, original);
  const archive = partnerIntakeView(entries, submitted, true, false);
  assert.equal(archive.reviewedAt, approved);
  assert.equal(archive.details?.programEdits?.[programme].name, "Approved");
  const draft = partnerIntakeView(entries, submitted, true);
  assert.deepEqual(draft.programmeRevision, { approved: false });
  assert.equal(draft.reviewedAt, undefined);
  assert.equal(draft.details?.programEdits?.[programme].name, "Revised");
  const revisionApprovedAt = "2026-12-03T10:00:00.000Z";
  const candidate = partnerIntakeView({ ...entries, [partnerProgrammeRevisionKey]: {
    ...staff, value: approved, baseline: revisionApprovedAt, decision: "approve", reviewerId: 2, draft: false,
  } }, submitted, true);
  assert.deepEqual(candidate.programmeRevision, { approved: true });
  assert.equal(candidate.reviewedAt, revisionApprovedAt);
  assert.equal(candidate.details?.programEdits?.[programme].name, "Revised");
});

test("staff programme edits in a draft do not hide the partner's current answers or appear in the partner invitation", () => {
  const id = "33b09051-1b9b-4e4f-99fe-cf0c12345678:0:2";
  const entries: Parameters<typeof partnerIntakeView>[0] = {
    [partnerIntakeKey]: { value: JSON.stringify({ process: "Latest partner answer" }), source: "partner-intake", actor: "partner", actorId: null, baseline: null },
    [partnerIntakeProgrammeDraftKey]: { value: JSON.stringify({ answers: { process: "Old answer" }, fields: [], details: {
      programEdits: { [id]: { name: "MBA Management", degree: "Master", language: "", intakes: "" } },
    } }), source: "staff-test", actor: "staff", actorId: 2, baseline: null, draft: true },
  };
  const staff = partnerIntakeView(entries, null, true);
  assert.equal(staff.details?.programEdits?.[id]?.name, "MBA Management");
  assert.deepEqual(staff.answers, { process: "Latest partner answer" });
  assert.equal(partnerIntakeView(entries, null).details?.programEdits?.[id], undefined);
  assert.equal(partnerIntakeView(entries, new Date("2026-12-09"), true).details?.programEdits?.[id]?.name, "MBA Management");
});

test("audience drafts for a test invitation use sourced facts and omit synthetic answers and routing details", () => {
  const view = {
    answers: { process: "Test form input", applicationFee: "17 EUR", deposit: "29 EUR", ageLimit: "2 years" },
    documents: [{ id: "read", name: "Admissions.docx", bytes: 500, state: "read" as const }],
    findings: {
      process: [{ value: "Send documents to intake@example.invalid, then attend an interview.", documentId: "read" }],
      enrollmentFee: [{ value: "Pay the 300 EUR registration fee after eligibility screening.", documentId: "read" }],
      academicExams: [{ value: "Eligibility test required for Bachelor applicants.", documentId: "removed" }],
    },
    submittedAt: "2030-01-02", reviewedAt: "2030-01-03",
  };
  const evidence = partnerAudienceEvidence(view, "TEST — invitation");
  assert.deepEqual(Object.keys(evidence), ["process", "enrollmentFee"]);
  const blocks = partnerAudienceBlocks(evidence, "tr");
  assert.doesNotMatch(blocks[1].text, /example\.invalid|Test form input|17 EUR|29 EUR/);
  assert.match(blocks[1].text, /300 EUR registration fee/);
  assert.equal(partnerAudienceEvidence(view, "Example University").applicationFee?.[0], "17 EUR");

  const student = { process: ["Share your documents with your Find & Study adviser."], enrollmentFee: ["Pay the 300 EUR registration fee after the university checks your eligibility."] };
  const agent = { process: ["Check the document set and prepare the candidate for the interview."], enrollmentFee: ["Follow up on the 300 EUR registration invoice after screening."] };
  const draft = parsePartnerAudienceDraft(JSON.stringify({ student, agent }), evidence);
  assert.deepEqual(draft.needsConfirmation.filter(field => ["ageLimit", "deposit", "applicationFee"].includes(field)), ["ageLimit", "deposit", "applicationFee"]);
  assert.deepEqual(storedPartnerAudienceDrafts(JSON.stringify({ en: draft })), { en: draft });
  assert.throws(() => parsePartnerAudienceDraft(JSON.stringify({ student, agent: { process: agent.process } }), evidence));
  assert.throws(() => parsePartnerAudienceDraft(JSON.stringify({ student: { ...student, deposit: ["No deposit"] }, agent }), evidence));
  assert.throws(() => parsePartnerAudienceDraft(JSON.stringify({ student: { ...student, process: ["Email intake@example.invalid"] }, agent }), evidence));
});

async function archive(parts: Record<string, string>) {
  const zip = archiver("zip");
  const buffers: Buffer[] = [];
  zip.on("data", bytes => buffers.push(bytes));
  const end = once(zip, "end");
  zip.append("<Types/>", { name: "[Content_Types].xml" });
  for (const [name, text] of Object.entries(parts)) zip.append(text, { name });
  await zip.finalize();
  await end;
  return Buffer.concat(buffers);
}

test("Word and PowerPoint text carry explicit paragraph and slide boundaries", async () => {
  const word = await archive({ "word/document.xml": '<w:document><w:p><w:t>Minimum 70 &amp; IELTS 6.5</w:t></w:p></w:document>' });
  assert.match(extractPartnerOfficeText(word, "docx"), /Minimum 70 & IELTS 6\.5/);
  const slides = await archive({ "ppt/presentation.xml": "<p:presentation/>",
    "ppt/slides/slide10.xml": "<a:p><a:t>Spring deadline</a:t></a:p>",
    "ppt/slides/slide2.xml": "<a:p><a:t>Refund policy</a:t></a:p>" });
  assert.match(extractPartnerOfficeText(slides, "pptx"), /Slide 2\nRefund policy[\s\S]+Slide 10\nSpring deadline/);
  assert.throws(() => extractPartnerOfficeText(word, "pptx"));
  const withEntity = await archive({ "word/document.xml": "<!DOCTYPE x [<!ENTITY probe 'bad'>]><w:t>&probe;</w:t>" });
  assert.throws(() => extractPartnerOfficeText(withEntity, "docx"));
});

test("Excel reads visible values and keeps sheet and row provenance", () => {
  const sheet = XLSX.utils.aoa_to_sheet([["Fee", "EUR"], ["Deposit", 500]]);
  sheet.C2 = { t: "n", f: "2+2", v: 4 };
  sheet["!ref"] = "A1:C2";
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, "Charges");
  const bytes = XLSX.write(workbook, { type: "buffer", bookType: "xlsx", compression: true });
  const text = extractPartnerOfficeText(bytes, "xlsx");
  assert.match(text, /Sheet: Charges\n1: Fee \| EUR\n2: Deposit \| 500 \| 4/);
  assert.doesNotMatch(text, /2\+2/);
});

test("a document response cannot introduce unsupported admission fields or nonexistent PDF evidence", () => {
  const field = { field: "refunds", value: "Full refund after visa refusal", location: "Page 2" };
  assert.deepEqual(parsePartnerIntakeResult(JSON.stringify({ findings: [field] }), 2), [field]);
  assert.throws(() => parsePartnerIntakeResult(JSON.stringify({ findings: [field] }), 1));
  assert.throws(() => parsePartnerIntakeResult(JSON.stringify({ findings: [{ ...field, field: "programs" }] }), 2));
  assert.equal(sameIntakeFinding("EUR  500", "eur 500"), true);
  assert.equal(sameIntakeFinding("EUR 500", "USD 500"), false);
  assert.equal(buildPartnerIntakeBlocks("image/jpeg", Buffer.from("image"))[1].type, "image");
  assert.equal(buildPartnerIntakeBlocks("application/pdf", Buffer.from("pdf"))[1].type, "document");
});

test("a Word checklist recovers application-stage language evidence without moving an arrival-only requirement", () => {
  const location = "Word section: Required Documents";
  const arrival = { scope: "all", stage: "visa_and_arrival", code: "language_certificate", name: "Original English certificate", location };
  const analysis = parsePartnerIntakeAnalysis(JSON.stringify({
    findings: [{ field: "requiredDocuments", value: "Submit the passport and an English certificate or qualifying medium-of-instruction letter.", location }],
    requiredDocuments: [{ scope: "all", stage: "application", code: "passport", name: "Passport copy", location }, arrival],
  }));
  const checklist = [
    "Required Documents",
    "Include the following documents in your application:",
    "Copy of international English language certificate (original must be shown upon arrival)",
    "If your education was fully in English, provide a copy of a letter (MOI) from your institution.",
    "Step 2",
    "Original English certificate must be presented on arrival.",
  ].join("\n");
  const recovered = recoverPartnerWordLanguageDocument(analysis, checklist);
  assert.deepEqual(recovered, {
    scope: "all", stage: "application", code: "language_certificate",
    name: "English language certificate copy or qualifying medium-of-instruction letter (MOI)", location,
  });
  assert.equal(recoverPartnerWordLanguageDocument(analysis, "Required Documents\nPassport copy\nStep 2\nCopy of English language certificate"), undefined);
  assert.equal(recoverPartnerWordLanguageDocument({ ...analysis, findings: [] }, checklist), undefined);
  assert.equal(recoverPartnerWordLanguageDocument({ ...analysis, requiredDocuments: [...analysis.requiredDocuments, recovered!] }, checklist), undefined);
  assert.deepEqual(analysis.requiredDocuments[1], arrival);
});

test("a partial admissions draft exposes missing steps and projects actionable suggestions without publishing", () => {
  const id = "00000000-0000-4000-8000-000000000001";
  const process = "Complete the online interview and test. Both are free.";
  const { findings, ...analysis } = parsePartnerIntakeAnalysis(JSON.stringify({
    findings: [{ field: "process", value: process, location: "Page 1" }], processMissing: ["steps", "applicationLink"],
    requiredDocuments: [{ scope: "master", code: "diploma", name: "Bachelor’s degree certificate", location: "Page 1" }],
    calendar: [{ term: "Autumn 2030", opensOn: "2030-02-01", deadline: "2030-05-24", deadlineTime: "16:00", timeZone: "Europe/Riga", location: "Page 1" }],
    fees: [{ field: "deposit", title: "Non-EU applicants", amount: 220, currency: "eur", location: "Page 1" }],
    programmes: [{ name: "Computing", degree: "Bachelor", language: "English", intakes: "Autumn", location: "Page 1" }],
  }), 1);
  const view = partnerIntakeView({ [partnerIntakeDocumentPrefix + id]: {
    value: "digest", source: "partner-intake:admissions", actor: "partner", actorId: null,
    document: { name: "programme-guide.pdf", bytes: 8, key: "/private/file", type: "application/pdf" },
    baseline: JSON.stringify({ findings, state: "read" }), partnerAnalysis: analysis,
  } }, null);
  assert.equal(incompletePartnerProcess(view, process), true);
  assert.equal(incompletePartnerProcess(view, process + " Apply through the official form."), false);
  assert.deepEqual(view.suggestedDocuments?.[0], { scope: "master", code: "diploma", name: "Bachelor’s degree certificate", documentId: id });
  assert.equal(view.suggestedCalendar?.[0].timeZone, "Europe/Riga");
  assert.deepEqual(view.suggestedFees?.[0], { field: "deposit", title: "Non-EU applicants", amount: "220", currency: "EUR", due: "", documentId: id });
  assert.deepEqual(view.answers, {});
  assert.equal(view.submittedAt, null);
});

test("one upload path distinguishes programme rows from policy spreadsheets", () => {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([["Programme Name", "Degree", "Language", "Intakes"],
    ["Computing", "Bachelor", "English", "Autumn"]]), "Courses");
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([["Policy", "Amount"], ["Deposit", "EUR 200"]]), "Charges");
  const bytes = XLSX.write(workbook, { type: "buffer", bookType: "xlsx", compression: true });
  const id = "00000000-0000-4000-8000-000000000001";
  const programmes = projectPartnerPrograms(id, readPartnerProgramSheets(bytes, false), [], true);
  assert.equal(programmes.length, 1);
  assert.equal(programmes[0].values.name, "Computing");
  const policies = extractPartnerOfficeText(bytes, "xlsx", new Set([0]));
  assert.match(policies, /EUR 200/);
  assert.doesNotMatch(policies, /Computing/);
  const csv = Buffer.from("Programme Name,Degree,Language,Intakes\nDesign,Bachelor,English,Autumn\n");
  assert.equal(projectPartnerPrograms(id, readPartnerProgramSheets(csv, true), [], true)[0].values.name, "Design");
  const edited = applyPartnerProgramEdits(programmes, { [programmes[0].id]: { name: "Computing", degree: "Bachelor", language: "English", intakes: "Spring" } });
  assert.equal(edited[0].values.intakes, "Spring");
  assert.equal(programmes[0].values.intakes, "Autumn");
});

test("separate admissions facts remain usable without inventing dates or losing their scope", () => {
  const documentId = "00000000-0000-4000-8000-000000000001";
  const location = "Word section";
  const { findings, ...analysis } = parsePartnerIntakeAnalysis(JSON.stringify({
    findings: [...["The registration fee is non-refundable after refusal.", "Tuition is refundable on written request before classes begin."]
      .map(value => ({ field: "refunds", value, location })), { field: "enrollmentFee", value: "Pay the EUR 300 registration fee after invoice.", location }],
    requiredDocuments: [
      { scope: "master", stage: "application", code: "diploma", name: "Bachelor’s diploma", location },
      { scope: "master", stage: "after_offer", name: "Signed study agreement", location },
    ],
    documentNotes: [{ scope: "all", stage: "application", value: "Send notarised translations with originals.", location }],
    languageConditions: [{ value: "Use a medium-of-instruction letter if prior education was in English.", location }],
    calendar: [{ term: "Autumn", opensOn: "", deadline: "", deadlineTime: "", timeZone: "", notes: "15 August deadline for applicants abroad.", location }],
  }));
  const view = partnerIntakeView({ [partnerIntakeDocumentPrefix + documentId]: {
    value: "digest", source: "partner-intake:admissions", actor: "partner", actorId: null,
    document: { name: "admissions.docx", bytes: 10, key: "private/fixture", type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
    baseline: JSON.stringify({ findings, state: "read" }), partnerAnalysis: analysis,
  } }, null);
  assert.deepEqual(view.findings.refunds?.map(row => row.value), [findings.filter(row => row.field === "refunds").map(row => row.value).join("\n")]);
  assert.deepEqual(view.suggestedDocuments?.map(row => row.stage), ["application", "after_offer"]);
  assert.deepEqual(view.suggestedDocumentNotes?.[0], { scope: "all", stage: "application", value: "Send notarised translations with originals.", documentId });
  assert.equal(view.suggestedLanguageConditions?.[0].documentId, documentId);
  assert.equal(view.suggestedCalendar?.[0].notes, "15 August deadline for applicants abroad.");
  assert.equal(view.suggestedCalendar?.[0].deadline, "");
  assert.deepEqual(missingPartnerFeeFields({ findings, ...analysis }), ["enrollmentFee"]);
  assert.deepEqual(missingPartnerFeeFields({ findings, ...analysis, fees: [{ field: "enrollmentFee", title: "Registration fee", amount: "300", currency: "EUR", due: "After invoice", location }] }), []);
});

test("incomplete intake dates, out-of-scale grades and invalid age ranges cannot complete the structured fields", () => {
  assert.equal(partnerDetailsComplete({ calendar: [{ term: "Autumn 2030", opensOn: "2030-05-01", deadline: "2030-04-30", deadlineTime: "", timeZone: "Europe/Riga" }] }, "calendar"), false);
  assert.equal(partnerDetailsComplete({ grades: { bachelor: { qualification: "Diploma", minimum: "101", scale: "100" } } }, "minimumGrade"), false);
  assert.equal(partnerDetailsComplete({ ages: { master: { minimum: "40", maximum: "29", gap: "2", unrestricted: false } } }, "ageLimit"), false);
  assert.equal(partnerDetailsComplete({ ages: { master: { minimum: "", maximum: "", gap: "0", unrestricted: false } } }, "ageLimit"), true);
  assert.equal(partnerDetailsComplete({ fees: { applicationFee: { none: false, rows: [{ title: "EU", amount: "0", currency: "", due: "" }] } } }, "applicationFee"), true);
});

test("the checklist accepts new study levels and preserves Bachelor and Master drafts", () => {
  const confirmed = { documents: [{ name: "Prior diploma" }], notes: "", notOffered: false };
  const legacy = { checklist: { bachelor: confirmed, master: confirmed } };
  assert.deepEqual(partnerIntakeDetails.parse(legacy), legacy);
  assert.equal(partnerDetailsComplete(legacy, "requiredDocuments"), true);
  const additional = partnerIntakeDetails.parse({ checklist: { ...legacy.checklist, associate: confirmed,
    doctorate: { ...confirmed, documents: [{ name: "Research proposal" }] }, language_course: { ...confirmed, documents: [] } } });
  assert.equal(partnerDetailsComplete(additional, "requiredDocuments"), false);
  additional.checklist!.language_course!.documents.push({ name: "Placement form" });
  assert.equal(partnerDetailsComplete(additional, "requiredDocuments"), true);
  const locations = parsePartnerIntakeAnalysis(JSON.stringify({ findings: [], requiredDocuments: ["associate", "doctorate", "language_course"]
    .map(scope => ({ scope, stage: "application", name: "Programme checklist", location: "Page 1" })) }), 1);
  assert.deepEqual(locations.requiredDocuments.map(row => row.scope), ["associate", "doctorate", "language_course"]);
});

test("PDF page prefixes and repeated calendar entries do not discard other document findings", () => {
  const autumn = { field: "calendar", value: "Autumn 2029: 12 July 2029", location: "PDF page 1" };
  const spring = { field: "calendar", value: "Spring 2030: 5 January 2030", location: "Page 1" };
  const fee = { field: "applicationFee", value: "EUR 50", location: "PDF page 2" };
  const findings = [autumn, { ...autumn, location: "Page 1" }, spring, fee];
  assert.deepEqual(parsePartnerIntakeResult(JSON.stringify({ findings }), 2), [
    { ...autumn, location: "Page 1" }, spring, { ...fee, location: "Page 2" },
  ]);
  assert.deepEqual(parsePartnerIntakeResult(JSON.stringify({ unsupported: "ignored", findings }), 1), [
    { ...autumn, location: "Page 1" }, spring,
  ]);
});
