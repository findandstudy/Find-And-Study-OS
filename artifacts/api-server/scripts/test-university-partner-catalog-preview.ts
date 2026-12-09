import assert from "node:assert/strict";
import { test } from "node:test";
import { EXAM_DEFAULTS } from "@workspace/api-zod/exams";
import { GRADE_DEFAULTS } from "@workspace/api-zod/grades";
import { programmeCatalogueFee, type PartnerCatalogue, type PartnerIntakeView } from "@workspace/api-zod/university-partner-intake";
import { previewPartnerCatalog } from "../src/lib/universityPartnerCatalogPreview";
import { planProgrammeCatalogue, programmeCatalogueApprovalEntry, programmeCataloguePlanHash, readProgrammeCatalogueApproval, selectProgrammeCataloguePlan } from "../src/lib/universityPartnerProgrammeCatalogue";
import { programmeCatalogueApprovalKey } from "../src/lib/universityPartnerIntake";

const documentId = "33b09051-1b9b-4e4f-99fe-cf0c12345678";
const document = { documentId };
const school = { name: "TEST — University information", nationalityExclusions: null, defaultLanguageRequirements: [],
  admissionProcess: "Current process", initialDepositOptions: "Current deposit information" };
const programme = (id: number, name: string, degree: string, currency = "EUR") => ({
  id, name, degree, currency, language: "English", requiredEducationLevel: null, minGradeValue: null, gradeScale: null,
  requirements: null, satRequirement: null, applicationFee: null, enrollmentFee: null, depositFee: null, refundProcess: null,
});
const options = [
  ...EXAM_DEFAULTS.map((exam, id) => ({ ...exam, id, category: "exams" })),
  ...GRADE_DEFAULTS.map((grade, id) => ({ ...grade, id, category: "grading_systems" })),
];
const view: PartnerIntakeView = {
  answers: { deposit: "29 EUR", applicationFee: "17 EUR" },
  details: { nationalities: { codes: ["DZ"], notes: "staging test", none: false },
    fees: { deposit: { none: false, rows: [{ title: "Deposit", amount: "29", currency: "EUR", due: "" }] } } },
  submittedAt: "2026-12-08T00:00:00Z", reviewedAt: "2026-12-08T01:00:00Z",
  documents: [{ id: documentId, name: "University guide.docx", bytes: 12, state: "read" }],
  findings: { calendar: [{ ...document, value: "Fall, 1 August. Winter, 15 October. Applicants living outside Latvia." }],
    refunds: [{ ...document, value: "Tuition refunds may be requested before study starts." }] },
  suggestedDocuments: [
    { ...document, scope: "bachelor", stage: "application", code: "passport", name: "Passport copy" },
    { ...document, scope: "master", stage: "application", code: "cv", name: "CV" },
    { ...document, scope: "all", stage: "visa_and_arrival", name: "Insurance" },
  ],
  suggestedGrades: [
    { ...document, level: "bachelor", qualification: "General secondary education", minimum: "60", scale: "100%" },
    { ...document, level: "master", qualification: "Bachelor’s degree", minimum: "60%", scale: "%" },
  ],
  suggestedLanguageExams: [
    { ...document, exam: "TOEFL iBT", name: "TOEFL iBT", minimum: "72", sectionScores: "" },
    { ...document, exam: "IELTS", name: "IELTS", minimum: "5.5–6.0", sectionScores: "" },
  ],
  suggestedLanguageConditions: [{ ...document, value: "A letter confirming English as the medium of instruction may qualify." }],
  suggestedFees: [{ ...document, field: "enrollmentFee", title: "Registration", amount: "300", currency: "EUR", due: "After invoice" }],
};

const publicationOptions: PartnerCatalogue = {
  documents: [], exams: [], academicExams: [], grades: [], field: [], duration: [], fee_type: [], intake: [], periods: [], programs: [], levelDocuments: {},
  degree: [{ id: 1, label: "Bachelor", value: "Bachelor" }, { id: 2, label: "Master", value: "Master" }],
  language: [{ id: 3, label: "English", value: "English" }],
  currency: [{ id: 4, label: "EUR", value: "EUR" }],
  current: { grade: { qualification: null, minimum: null, scale: null }, language: [], conditionalLanguage: false,
    nationalityPolicy: "unknown", acceptedNationalities: [], excludedNationalities: [] },
};
const standardId = documentId + ":0:2";
const exceptionId = documentId + ":0:3";
const publicationView: PartnerIntakeView = { ...view, submittedAt: null, reviewedAt: undefined, programs: [
  { id: standardId, values: { name: "Management", degree: "Bachelor’s", language: "English", tuitionFee: "2900", currency: "EUR", feeType: "per year" }, issues: [] },
  { id: exceptionId, values: { name: "MBA Management", degree: "Master’s", tuitionFee: "3800", currency: "EUR", feeType: "per year" }, issues: ["identity"] },
] };
const management = {
  id: 27, name: "Management", degree: "Bachelor", language: "English", currency: "EUR", feeType: "per year",
  field: null, duration: null, intakes: null, applicationFee: null, enrollmentFee: null, depositFee: null,
  tuitionFee: 2800, discountedFee: null, isActive: true, hasFees: true, updatedAt: new Date("2026-12-01"),
};

test("approved proposals can create Catalogue rows with verified tuition and keep unknown teaching languages inactive", () => {
  const preview = planProgrammeCatalogue(publicationView, publicationOptions, [], {});
  assert.equal(preview.rows[standardId].status, "create");
  assert.equal(preview.rows[standardId].inactive, false);
  assert.equal(preview.rows[exceptionId].status, "create");
  assert.equal(preview.rows[exceptionId].inactive, true);
  assert.deepEqual(preview.planned.get(standardId)?.fields, { name: "Management", degree: "Bachelor", language: "English",
    tuitionFee: 2900, feeType: "per year", currency: "EUR" });
  assert.equal(preview.planned.get(exceptionId)?.fields.tuitionFee, 3800);
  assert.equal(preview.planned.get(exceptionId)?.fields.language, null);
  assert.equal(selectProgrammeCataloguePlan(preview.planned, [standardId, documentId + ":0:99"]), null);
  const records = [management];
  const update = planProgrammeCatalogue(publicationView, publicationOptions, records, {});
  assert.deepEqual(update.rows[standardId], { status: "update", programId: 27, inactive: false,
    changes: [{ field: "tuitionFee", current: 2800, proposed: 2900 }] });
  const hash = programmeCataloguePlanHash(selectProgrammeCataloguePlan(update.planned, [standardId])!);
  const changed = planProgrammeCatalogue(publicationView, publicationOptions, [{ ...records[0], updatedAt: new Date("2026-12-02") }], {});
  assert.notEqual(programmeCataloguePlanHash(selectProgrammeCataloguePlan(changed.planned, [standardId])!), hash);
  const saved = planProgrammeCatalogue(publicationView, publicationOptions, [{ ...management, tuitionFee: 2900 }], { [standardId]: 27 });
  assert.equal(saved.rows[standardId].status, "saved");
  assert.equal(selectProgrammeCataloguePlan(saved.planned, [standardId]), null);
});

test("Catalogue publication rejects duplicates and uses the reviewed fee override for the matching programme", () => {
  const draft = { ...publicationView, programmePolicies: { [standardId]: { inherit: [], overrides: {
    applicationFee: { none: false, rows: [{ title: "All applicants", amount: "75", currency: "EUR", due: "" }] },
    deposit: { none: true, rows: [] },
  } } } } satisfies PartnerIntakeView;
  const preview = planProgrammeCatalogue(draft, publicationOptions, [], {});
  assert.equal(preview.planned.get(standardId)?.fields.applicationFee, 75);
  assert.equal(preview.planned.get(standardId)?.fields.depositFee, 0);
  const duplicate = { ...draft, programs: [...draft.programs!, { ...draft.programs![0], id: documentId + ":1:3" }] };
  assert.deepEqual(planProgrammeCatalogue(duplicate, publicationOptions, [], {}).rows[standardId], { status: "blocked", reason: "duplicate" });
  const uncertain = { ...draft, programs: [{ ...draft.programs![0], values: { ...draft.programs![0].values, language: undefined } }] };
  const records = [{ ...management, currency: "USD" }];
  assert.deepEqual(planProgrammeCatalogue(uncertain, publicationOptions, records, {}).rows[standardId], { status: "blocked", reason: "duplicate" });
  assert.deepEqual(planProgrammeCatalogue(draft, publicationOptions, records, {}).rows[standardId], { status: "blocked", reason: "price" });
  assert.deepEqual(planProgrammeCatalogue({ ...draft, documents: [] }, publicationOptions, [], {}).rows[standardId], { status: "blocked", reason: "document" });
});

test("revising an already saved proposal updates the same programme and previews only changed fields", () => {
  const original = publicationView.programs![0];
  const revised = { ...publicationView, programs: [{ ...original, values: { ...original.values, name: "Business Management" } }] };
  const previouslyPublished = { ...management, tuitionFee: 2900 };
  const plan = planProgrammeCatalogue(revised, publicationOptions, [previouslyPublished], { [standardId]: 27 }, publicationView);
  assert.deepEqual(plan.rows[standardId], { status: "update", programId: 27, inactive: false,
    changes: [{ field: "name", current: "Management", proposed: "Business Management" }] });
  const conflict = { ...previouslyPublished, id: 28, name: "Business Management" };
  const blocked = planProgrammeCatalogue(revised, publicationOptions, [previouslyPublished, conflict], { [standardId]: 27 }, publicationView);
  assert.deepEqual(blocked.rows[standardId], { status: "blocked", reason: "duplicate" });
  const noPriorReceipt = planProgrammeCatalogue(revised, publicationOptions, [previouslyPublished], {}, publicationView);
  assert.equal(noPriorReceipt.planned.get(standardId)?.target?.id, 27);

  const approvedAt = "2026-12-09T10:00:00.000Z";
  const entry = programmeCatalogueApprovalEntry([standardId], selectProgrammeCataloguePlan(plan.planned, [standardId])!, 2, approvedAt);
  assert.deepEqual(readProgrammeCatalogueApproval({ [programmeCatalogueApprovalKey]: entry }, approvedAt)?.proposalIds, [standardId]);
  assert.equal(readProgrammeCatalogueApproval({ [programmeCatalogueApprovalKey]: entry }, undefined), undefined);
  assert.equal(readProgrammeCatalogueApproval({ [programmeCatalogueApprovalKey]: {
    ...entry, source: "partner-intake-programme-catalogue",
  } }, approvedAt), undefined);
});

test("programme preview compares the specific fees, admissions and inherited values with the intended programme only", () => {
  const medicine = documentId + ":0:2";
  const nursing = documentId + ":0:3";
  const unmatched = documentId + ":0:4";
  const preview = previewPartnerCatalog({ school, academicYear: 2032, revision: 2, published: false, options,
    programs: [{ ...programme(1, "Medicine", "Bachelor"), applicationFee: 75, depositFee: 500 }, programme(2, "Nursing", "Bachelor")],
    periods: [], documents: [], view: {
      ...view, staffReviewedFields: ["applicationFee"],
      details: { fees: { applicationFee: { none: false, rows: [{ title: "All applicants", amount: "50", currency: "EUR", due: "" }] } } },
      programs: [
        { id: medicine, values: { name: "Medicine", degree: "Bachelor", language: "English", applicationFee: "80", depositFee: "900", currency: "EUR" }, issues: [] },
        { id: nursing, values: { name: "Nursing", degree: "Bachelor", language: "English" }, issues: [] },
        { id: unmatched, values: { name: "Chemistry", degree: "Bachelor", language: "English" }, issues: [] },
      ],
      programmePolicies: {
        [medicine]: { inherit: ["deposit"], overrides: {
          applicationFee: { none: false, rows: [
            { title: "EU applicants", amount: "60", currency: "EUR", due: "" },
            { title: "Non-EU applicants", amount: "120", currency: "USD", due: "" },
          ] },
          minimumGrade: { qualification: "high_school", minimum: "85", scale: "100" },
        } },
        [unmatched]: { inherit: [], overrides: { deposit: { none: true, rows: [] } } },
      },
    },
  });
  assert.deepEqual(preview.programmeMatches, { [medicine]: 1, [nursing]: 2 });
  const fee = preview.changes.find(row => row.field === "applicationFee" && row.programmeId === medicine)!;
  assert.deepEqual(fee.current, [{ values: ["75 EUR"], programIds: [1] }]);
  assert.deepEqual(fee.proposed, ["EU applicants · 60 EUR", "Non-EU applicants · 120 USD"]);
  assert.ok(fee.reasons.includes("feeVariants") && fee.reasons.includes("feeCurrency"));
  assert.deepEqual(preview.changes.find(row => row.field === "applicationFee" && !row.programmeId)?.current[0].programIds, [2]);
  assert.ok(preview.changes.find(row => row.field === "minimumGrade" && row.programmeId === medicine)?.proposed[0].includes("85 / 100"));
  assert.equal(preview.changes.find(row => row.field === "deposit" && row.programmeId === medicine)?.proposed.includes("900 EUR"), false);
  const proposal = preview.changes.find(row => row.field === "deposit" && row.programmeId === unmatched)!;
  assert.deepEqual(proposal.proposed, ["No fee"]);
  assert.ok(proposal.reasons.includes("noProgram"));
});

test("only programme-wide fee overrides with a compatible catalogue destination can be published", () => {
  const currencies = [{ value: "EUR", label: "Euro", id: 1 }, { value: "USD", label: "US Dollar", id: 2 }];
  const fee = { title: "All applicants", amount: "125,50", currency: "EUR", currencyOptionId: 1, due: "" };
  assert.deepEqual(programmeCatalogueFee({ rows: [fee], none: false }, "EUR", currencies), { amount: 125.5 });
  assert.deepEqual(programmeCatalogueFee({ rows: [], none: true }, "EUR", currencies), { amount: 0 });
  assert.deepEqual(programmeCatalogueFee({ rows: [fee], none: false }, "USD", currencies), { reason: "feeCurrency" });
  assert.deepEqual(programmeCatalogueFee({ rows: [{ ...fee, currencyOptionId: 2 }], none: false }, "EUR", currencies), { reason: "feeCurrency" });
  assert.deepEqual(programmeCatalogueFee({ rows: [{ ...fee, title: "EU applicants" }], none: false }, "EUR", currencies), { reason: "feeVariants" });
  assert.deepEqual(programmeCatalogueFee({ rows: [{ ...fee, due: "Only for self-funded applicants" }], none: false }, "EUR", currencies), { reason: "policyScope" });
  assert.deepEqual(programmeCatalogueFee({ rows: [{ ...fee, amount: "999999999.99" }], none: false }, "EUR", currencies), { reason: "policyScope" });

  const medicine = documentId + ":0:2";
  const programmes = [{ ...programme(1, "Medicine", "Bachelor"), applicationFee: 75, depositFee: 500 }, programme(2, "Nursing", "Bachelor")];
  const catalogue: PartnerCatalogue = {
    documents: [], exams: [], academicExams: [], grades: [], degree: [], language: [], field: [], duration: [],
    currency: currencies, fee_type: [], intake: [], periods: [], programs: [], levelDocuments: {},
    current: { grade: { qualification: null, minimum: null, scale: null }, language: [], conditionalLanguage: false,
      nationalityPolicy: "unknown", acceptedNationalities: [], excludedNationalities: [] },
  };
  const draft = { ...view, programs: [{ id: medicine, issues: [], values: { name: "Medicine", degree: "Bachelor", language: "English" } }],
    programmePolicies: { [medicine]: { inherit: [], overrides: {
      applicationFee: { none: false, rows: [fee] }, deposit: { none: true, rows: [] },
      enrollmentFee: { none: false, rows: [fee] },
    } } } } satisfies PartnerIntakeView;
  const preview = previewPartnerCatalog({ school, academicYear: 2026, revision: 3, catalogue, published: false,
    options, programs: programmes, periods: [], documents: [], view: draft });
  const publishedFees = preview.changes.filter(row => row.publishesToCatalogue).sort((left, right) => left.field.localeCompare(right.field));
  assert.deepEqual(publishedFees.map(row => [row.field, row.current[0].programIds, row.proposed, row.status]), [
    ["applicationFee", [1], ["125.5 EUR"], "proposed"], ["deposit", [1], ["0 EUR"], "proposed"],
  ]);
});

test("the approved test projection preserves source, scope, and eligibility uncertainty", () => {
  const preview = previewPartnerCatalog({ school, academicYear: 2032, revision: 2, published: false, view, options,
    programs: [programme(1, "Business", "Bachelor"), programme(2, "Business", "Master", "USD")], periods: [],
    documents: [{ programId: 1, documentType: "transcript", mandatory: true }] });
  const bachelor = preview.changes.find(row => row.field === "requiredDocuments" && row.level === "bachelor")!;
  assert.deepEqual(bachelor.current, [{ values: ["transcript (*)"], programIds: [1] }]);
  assert.deepEqual(bachelor.proposed, ["Passport copy"]);
  assert.deepEqual(bachelor.sources, ["University guide.docx"]);
  assert.ok(preview.changes.some(row => row.target === "programNotes" && row.proposed.includes("Insurance")));
  const grade = preview.changes.find(row => row.field === "minimumGrade" && row.level === "master")!;
  assert.deepEqual(grade.current[0].programIds, [2]);
  assert.deepEqual(grade.reasons, ["officialSource"]);
  assert.deepEqual(preview.changes.find(row => row.field === "minimumGrade" && row.level === "bachelor")?.reasons, ["officialSource"]);
  assert.ok(preview.changes.find(row => row.field === "calendar")?.reasons.includes("calendarDetails"));
  const language = preview.changes.find(row => row.field === "languageScores")!;
  assert.ok(language.proposed.some(value => value.includes("72 / 120")));
  assert.ok(language.reasons.includes("examScale") && language.reasons.includes("languageAlternative"));
  const registration = preview.changes.find(row => row.field === "enrollmentFee")!;
  assert.ok(registration.proposed.some(value => value.includes("300 EUR")));
  assert.ok(registration.reasons.includes("feeCurrency"));
  for (const field of ["applicationFee", "deposit", "excludedNationalities"]) {
    assert.equal(preview.changes.find(row => row.field === field)?.status, "missing");
  }
});

test("a submitted package can be compared before approval without proposing synthetic answers", () => {
  const preview = previewPartnerCatalog({ school, academicYear: 2026, revision: 5, published: false, options, documents: [], programs: [], periods: [],
    view: { ...view, reviewedAt: undefined, answers: { process: "Synthetic process", ageLimit: "Synthetic age rule" }, findings: {
      ...view.findings, process: [{ ...document, value: "Send the application form and required documents to the university." }],
    } } });
  assert.equal(preview.reviewed, false);
  assert.equal(preview.published, false);
  assert.deepEqual(preview.changes.find(row => row.target === "universityProcess")?.current, [{ values: [school.admissionProcess] }]);
  assert.deepEqual(preview.changes.find(row => row.target === "universityProcess")?.proposed,
    ["Send the application form and required documents to the university."]);
  assert.ok(preview.changes.find(row => row.field === "ageLimit")?.reasons.includes("packageOnly"));
  assert.equal(preview.changes.find(row => row.field === "ageLimit")?.proposed.length, 0);
});

test("programme matching requires a readable, unique and complete identity", () => {
  const preview = previewPartnerCatalog({ school, academicYear: 2032, revision: 2, published: false, options,
    programs: [programme(1, "Business", "Bachelor"), programme(2, "C++", "Master")], periods: [], documents: [],
    view: { ...view, programs: [
      { id: documentId + ":1:1", values: { name: "Business", degree: "Bachelor", language: "English" }, issues: [] },
      { id: documentId + ":1:2", values: { name: "Business", degree: "Bachelor’s degree", language: "English" }, issues: [] },
      { id: documentId + ":1:3", values: { name: "C", degree: "Master", language: "English" }, issues: [] },
      { id: documentId + ":1:4", values: { name: "C++", degree: "Master", language: "English" }, issues: [] },
    ] } });
  assert.deepEqual(preview.packagePrograms, { matched: 1, unresolved: 3 });
  assert.deepEqual(preview.changes.find(row => row.field === "enrollmentFee")?.current[0].programIds, [2]);
});

test("unmatched package rows cannot target a test programme or imply that other study levels are offered", () => {
  const preview = previewPartnerCatalog({ school, academicYear: 2032, revision: 2, published: false, options,
    programs: [programme(100, "Unrelated test programme", "Language Course")], periods: [], documents: [],
    view: { ...view,
      suggestedDocuments: [...view.suggestedDocuments!, { ...document, scope: "all", stage: "application", name: "Application form" }],
      programs: [{ id: documentId + ":1:1", values: { name: "Business", degree: "Bachelor", language: "English" }, issues: [] }],
    } });
  assert.deepEqual(preview.packagePrograms, { matched: 0, unresolved: 1 });
  for (const field of ["enrollmentFee", "refunds"]) {
    const change = preview.changes.find(row => row.field === field)!;
    assert.deepEqual(change.current, []);
    assert.equal(change.status, "review");
    assert.ok(change.reasons.includes("noProgram"));
  }
  assert.equal(preview.changes.find(row => row.field === "requiredDocuments" && row.level === "language_course")?.status, "missing");
  assert.ok(preview.changes.find(row => row.field === "requiredDocuments" && row.level === "bachelor")?.proposed.includes("Application form"));
});
