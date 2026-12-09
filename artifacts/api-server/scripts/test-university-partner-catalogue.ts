import assert from "node:assert/strict";
import { test } from "node:test";
import XLSX from "xlsx";
import { ACADEMIC_EXAM_DEFAULTS, EXAM_DEFAULTS, academicExamRule, examRule } from "@workspace/api-zod/exams";
import type { PartnerCatalogue, PartnerIntakeDetails, PartnerIntakeView } from "@workspace/api-zod/university-partner-intake";
import { linkPartnerCatalogueOption, normalizePartnerCatalogueDetails, partnerCatalogueMappingRows, partnerCatalogueProgramRows, partnerCatalogueSelections,
  validPartnerCatalogueDetails, viewWithPartnerCatalogue } from "../src/lib/universityPartnerCatalogue";
import { partnerCatalogueWorksheet, projectPartnerPrograms, readPartnerCatalogueWorksheet, readPartnerProgramSheets } from "../src/lib/universityPartnerPrograms";

const doc = { id: 801, value: "placement_checklist_example", label: "Placement checklist" };
const exams = EXAM_DEFAULTS.map(({ value: label, metadata: rule }, index) => ({ id: 200 + index, value: rule.code, label,
  rule, aliases: rule.code.startsWith("TOEFL_IBT") ? ["TOEFL iBT"] : rule.code.startsWith("IELTS") ? ["IELTS"] : [] }));
const catalogue: PartnerCatalogue = {
  documents: [doc], exams, academicExams: ACADEMIC_EXAM_DEFAULTS.map(({ value: label, metadata: rule }, index) => ({
    id: 300 + index, value: rule.code, label, rule,
  })), grades: [], degree: [{ id: 1, value: "Bachelor", label: "Bachelor", aliases: ["BSc"] }],
  language: [{ id: 2, value: "English", label: "English", aliases: ["EN"] }],
  currency: [{ id: 3, value: "EUR", label: "EUR" }], fee_type: [], duration: [], field: [], intake: [], periods: [],
  programs: [], levelDocuments: {}, current: { grade: { qualification: null, minimum: null, scale: null }, language: [],
    conditionalLanguage: false, nationalityPolicy: "unknown", acceptedNationalities: [], excludedNationalities: [] },
};
const id = "33b09051-1b9b-4e4f-99fe-cf0c12345678";
const source = { documentId: id };
const view: PartnerIntakeView = { answers: {}, findings: {}, submittedAt: null,
  documents: [{ id, name: "EKA source.xlsx", state: "read", bytes: 10 }] };
const toefl = exams.find(row => row.value === "TOEFL_IBT_120")!;
const selections: PartnerIntakeDetails = {
  checklist: { bachelor: { documents: [{ name: doc.label, optionId: doc.id }], notes: "", notOffered: false },
    master: { documents: [], notes: "", notOffered: true } },
  languageExams: { exams: [{ exam: toefl.value, name: toefl.label, optionId: toefl.id, minimum: "72", sectionScores: "" }],
    notRequired: false, conditional: "" },
};

test("AI, workbook and selected inputs resolve identical live catalogue references while ambiguous exams stay open", () => {
  const ai = viewWithPartnerCatalogue({ ...view, suggestedDocuments: [{ ...source, scope: "bachelor", name: doc.label }],
    suggestedLanguageExams: [{ ...source, exam: "TOEFL iBT", name: "TOEFL iBT", minimum: "72/120", sectionScores: "" },
      { ...source, exam: "IELTS", name: "IELTS", minimum: "5.5–6.0", sectionScores: "" },
      { ...source, exam: "TOEFL iBT", name: "TOEFL iBT", minimum: "5", sectionScores: "" }] }, catalogue);
  assert.equal(ai.suggestedDocuments?.[0].optionId, doc.id);
  assert.equal(ai.suggestedLanguageExams?.[0].exam, toefl.value);
  assert.equal(ai.suggestedLanguageExams?.[0].minimum, "72");
  assert.equal(ai.suggestedLanguageExams?.[1].optionId, undefined);
  assert.equal(ai.suggestedLanguageExams?.[2].optionId, undefined);
  assert.equal(ai.suggestedLanguageExams?.[1].minimum, "5.5–6.0");

  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
    ["field", "scope", "name", "score", "code"],
    ["requiredDocuments", "bachelor", doc.label, "", ""],
    ["languageScores", "", "TOEFL iBT", "72/120", ""],
  ]), partnerCatalogueWorksheet);
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
    ["Programme", "Degree", "Language", "Tuition fee", "Currency"],
    ["Management", "BSc", "EN", 2000, "EUR"],
  ]), "Programmes");
  const sheets = readPartnerProgramSheets(XLSX.write(book, { type: "buffer", bookType: "xlsx" }), false);
  const structured = readPartnerCatalogueWorksheet(sheets)!;
  const candidates = viewWithPartnerCatalogue({ ...view,
    suggestedDocuments: structured.result.requiredDocuments.map(({ location: _location, ...row }) => ({ ...row, ...source })),
    suggestedLanguageExams: structured.result.languageExams.map(({ location: _location, ...row }) => ({ ...row, ...source })),
  }, catalogue);
  const spreadsheet = partnerCatalogueProgramRows(projectPartnerPrograms(id, sheets.filter(sheet => sheet.sheetIndex !== structured.sheetIndex), [], true), catalogue);
  assert.equal(spreadsheet[0].values.degree, "Bachelor");
  assert.deepEqual(spreadsheet[0].catalogueMatches, { degree: [1], language: [2], currency: [3] });
  assert.equal(candidates.suggestedDocuments?.[0].optionId, doc.id);
  assert.equal(candidates.suggestedLanguageExams?.[0].optionId, toefl.id);
  const manual = normalizePartnerCatalogueDetails(selections, catalogue);
  assert.equal(manual.checklist?.bachelor.documents[0].code, doc.value);
  assert.equal(manual.languageExams?.exams[0].optionId, toefl.id);
  assert.ok(partnerCatalogueMappingRows({ ...candidates, details: manual }, catalogue)
    .some(row => row.optionId === toefl.id && row.source === "EKA source.xlsx"));
});

test("unsupported programme IDs, stale exam modifications and mismatched scales fail at the boundary", () => {
  const retired = { ...catalogue, exams: [] };
  assert.equal(validPartnerCatalogueDetails(selections, catalogue, {}, true), true);
  assert.equal(validPartnerCatalogueDetails(selections, retired, {}, false), false);
  assert.equal(validPartnerCatalogueDetails(selections, retired, selections, true), true);
  const invalid = structuredClone(selections);
  invalid.languageExams!.exams[0].minimum = "125";
  assert.equal(validPartnerCatalogueDetails(invalid, catalogue, selections, true), false);
  assert.equal(validPartnerCatalogueDetails(invalid, retired, selections, true), false);
  const foreign = { gradeExceptions: [{ programIds: [], catalogProgramIds: [9999], programName: "", qualification: "bachelor", minimum: "", scale: "" }] };
  assert.equal(validPartnerCatalogueDetails(foreign, catalogue, {}, false), false);
  assert.ok(academicExamRule(ACADEMIC_EXAM_DEFAULTS[0].metadata));
  assert.equal(examRule(ACADEMIC_EXAM_DEFAULTS[0].metadata), null);
  const manual = structuredClone(selections);
  manual.languageExams!.exams[0] = { exam: "other", name: "English admissions test", minimum: "72", sectionScores: "" };
  assert.equal(linkPartnerCatalogueOption(manual, catalogue, "language:0", toefl.id)?.languageExams?.exams[0].exam, toefl.value);
  manual.languageExams!.exams[0].minimum = "5.5–6.0";
  assert.equal(linkPartnerCatalogueOption(manual, catalogue, "language:0", toefl.id), null);
});

test("a stated prior diploma selects its own catalogue document without inheriting the applied-for study level", () => {
  const options = [...catalogue.documents, { id: 5, value: "diploma_certificate", label: "Diploma Certificate" },
    { id: 7, value: "bachelors_certificate", label: "Bachelor’s Certificate" }];
  const resolved = viewWithPartnerCatalogue({ ...view, suggestedDocuments: [
    { ...source, scope: "master", code: "diploma", name: "Notarized general secondary education diploma copy" },
    { ...source, scope: "master", code: "diploma", name: "Notarized bachelor’s degree diploma copy" },
    { ...source, scope: "master", code: "diploma", name: "Diploma" },
  ] }, { ...catalogue, documents: options });
  assert.deepEqual(resolved.suggestedDocuments?.map(row => row.optionId), [5, 7, undefined]);
});

test("review exposes active option labels, selection scope, and unresolved source values", () => {
  const dates = { term: "Spring", opensOn: "2027-01-12", deadline: "2027-02-20", deadlineTime: "", timeZone: "Europe/Riga", notes: "" };
  const liveCatalogue: PartnerCatalogue = { ...catalogue, intake: [{ id: 81, value: "Spring", label: "Spring intake" }] };
  const programmeId = id + ":0:2";
  const rows = partnerCatalogueSelections({ ...view,
    details: { ...selections, approvedProgramIds: [programmeId], calendar: [dates],
      languageExams: { notRequired: false, conditional: "", exams: [
        { exam: "other", name: "TOEFL iBT", minimum: "72+", sectionScores: "" },
        { exam: "other", name: "IELTS", minimum: "5.5–6.0", sectionScores: "" },
        { exam: "other", name: "TOEFL iBT", minimum: "5+", sectionScores: "" },
      ] }, fees: { enrollmentFee: { none: false, rows: [{ title: "Registration", amount: "300", currency: "EUR", due: "" }] } },
    }, programs: [{ id: programmeId, values: { name: "Business", degree: "BSc", language: "English" }, issues: [] },
      { id: id + ":0:3", values: { name: "Unconfirmed duplicate", degree: "BSc" }, issues: [] }],
  }, liveCatalogue);
  const document = rows.find(row => row.field === "requiredDocuments")!;
  assert.equal(document.level, "bachelor");
  assert.deepEqual(document.options, [doc]);
  const language = rows.filter(row => row.field === "languageScores");
  assert.deepEqual(language.map(row => row.options.map(option => option.id)), [[toefl.id], [], []]);
  assert.equal(language[0].value, "TOEFL iBT · 72+");
  assert.equal(language[0].options[0].label, toefl.label);
  assert.equal(rows.find(row => row.field === "enrollmentFee")?.options[0].value, "EUR");
  assert.equal(rows.find(row => row.field === "calendar")?.options[0].label, "Spring intake");
  assert.equal(rows.find(row => row.programme === "Business" && row.category === "degree")?.options[0].label, "Bachelor");
  assert.ok(!rows.some(row => row.programme === "Unconfirmed duplicate"));
});
