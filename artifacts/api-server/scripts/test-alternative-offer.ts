import assert from "node:assert/strict";
import test from "node:test";
import { prepareAlternativeOffer, assertAlternativeOfferPublishable } from "@workspace/portal-runner/admission/alternativeOffer";
import { evaluateProgramEligibility, type AlternativeProgram } from "@workspace/portal-runner/admission/programEligibility";
import { GRADE_DEFAULTS } from "@workspace/api-zod/grades";
import { EXAM_DEFAULTS } from "@workspace/api-zod/exams";
const now = new Date("2026-12-05T12:00:00.000Z");
const catalogs = { grades: GRADE_DEFAULTS.map((row, id) => ({ ...row, id, isActive: true })), exams: EXAM_DEFAULTS.map((row, id) => ({ ...row, id, isActive: true })), currencies: ["USD", "EUR"] };
const answers = { nationalityCode: "TR", completedEducationLevel: "high_school", targetEducationLevel: "bachelor", gradeValue: 64, gradeScale: "100", languageTest: "IELTS_ACADEMIC", languageOverall: 7 };
const selected: AlternativeProgram = { id: 1, universityId: 1, universityName: "TEST University", name: "Business", degree: "Bachelor", language: "English", country: "Türkiye", city: "Istanbul", fee: 10000, feeType: "Per Year", currency: "USD", nationalityPolicy: "restricted", acceptedNationalityCodes: ["TR"], nationalitySourceUrl: "https://example.org/admissions", nationalityVerifiedAt: "2026-01-01T00:00:00Z", nationalityValidUntil: "2027-01-01T00:00:00Z", requiredEducationLevel: "high_school", minGradeValue: 65, gradeScale: "100", languageRequirements: [{ test: "IELTS_ACADEMIC", overall: 6.5 }], requirementSourceUrl: "https://example.org/admissions", requirementVerifiedAt: "2026-01-01T00:00:00Z", requirementValidUntil: "2027-01-01T00:00:00Z" };
const option = (id: number, extra: Partial<AlternativeProgram> = {}): AlternativeProgram => ({ ...selected, id, universityId: id, minGradeValue: 63, ...extra });
function prepare(candidates = [option(2)], extra: Partial<Parameters<typeof prepareAlternativeOffer>[0]> = {}) {
  return prepareAlternativeOffer({ applicationId: 101, studentId: 102, assessment: { program: selected, answers, assessment: evaluateProgramEligibility(answers, selected, catalogs, now), assessedAt: now.toISOString(), authorizationEffect: "NONE" }, candidates, catalogs, limited: false, now, ...extra });
}
test("64/65 intent remains reviewable while supported alternatives are detached and ordered", () => {
  const source = [option(3, { city: "Ankara", fee: 10000 }), option(2, { fee: 11000 })];
  const x = prepare(source);
  assert.equal(x.assessment.academicStatus, "not_met");
  assert.deepEqual(x.alternativeOffer.alternatives.map(x => x.program.id), [2, 3]);
  assert.equal(x.publishable, true); assertAlternativeOfferPublishable(x);
  assert.equal(x.alternativeOffer.admissionDecision, false);
  assert.equal(x.alternativeOffer.communicationAuthorized, false);
  source[1].fee = 999999;
  assert.equal(x.alternativeOffer.alternatives[0].program.fee, 11000);
  assert.equal((x.snapshot.alternativeOffer as typeof x.alternativeOffer).alternatives[0].program.fee, 11000);
});
test("preview hash reuses original preview time but current profile and criteria", () => {
  const a = prepare(), later = new Date(now.getTime() + 60000);
  assert.equal(prepare(undefined, { now: later, previewAt: a.previewAt }).contentHash, a.contentHash);
  assert.notEqual(prepare([option(2, { fee: 12000 })], { now: later, previewAt: a.previewAt }).contentHash, a.contentHash);
  assert.notEqual(prepare(undefined, { assessment: { ...prepare().snapshot as any, program: selected, answers: { ...answers, gradeValue: 62 } } }).contentHash, a.contentHash);
});
test("fuzzy names, other language/degree/country and unverifiable policies are not offered", () => {
  for (const patch of [{ name: "Related Business" }, { language: "Turkish" }, { degree: "Master" }, { country: "Germany" }, { nationalityPolicy: "unknown" }, { requirementValidUntil: "2025-01-01T00:00:00Z" }]) {
    const x = prepare([option(2, patch)]); assert.equal(x.publishable, false);
    assert.throws(() => assertAlternativeOfferPublishable(x), (error: any) => error.code === "ALTERNATIVE_OFFER_EMPTY");
  }
});
test("cross-currency and fee-period prices remain separate without conversion", () => {
  const x = prepare([option(2, { currency: "EUR", fee: 10001 }), option(3, { feeType: "Per Semester", fee: 10001 }), option(4, { fee: 11000 })]);
  assert.deepEqual(x.alternativeOffer.alternatives.map(x => [x.program.id, x.priceComparison, x.priceDistance]), [[4, "comparable", 100000], [2, "separate", null], [3, "separate", null]]);
});
test("future, expired or noncanonical preview times cannot be published", () => {
  for (const previewAt of ["2026-12-05T12:00:00Z", "2026-12-05T12:01:00.000Z", "2026-12-05T11:54:59.999Z", "invalid"]) assert.throws(() => prepare(undefined, { previewAt }), (error: any) => error.code === "ALTERNATIVE_PREVIEW_EXPIRED");
});
test("partial search cannot masquerade as a complete closest-price offer", () => {
  const x = prepare(undefined, { limited: true }); assert.equal(x.publishable, false);
  assert.throws(() => assertAlternativeOfferPublishable(x), (error: any) => error.code === "ALTERNATIVE_OFFER_LIMIT");
});
test("offer expires with the earliest supported evidence rather than retaining stale criteria", () => {
  const expiry = new Date(now.getTime() + 60000).toISOString();
  const x = prepare([option(2, { nationalityValidUntil: expiry })]);
  assert.equal(x.expiresAt, expiry);
  assert.equal(prepare([option(2, { nationalityValidUntil: expiry })], { now: new Date(now.getTime() + 61000), previewAt: x.previewAt }).publishable, false);
});
test("oversized snapshots fail visibly instead of truncating requirements or alternatives", () => {
  const sourceUrl = "https://example.org/" + "x".repeat(1900);
  const evidence = { sourceUrl, verifiedAt: "2026-01-01T00:00:00Z", validUntil: "2027-01-01T00:00:00Z" };
  const candidates = Array.from({ length: 30 }, (_, i) => option(i + 2, { nationalitySourceUrl: sourceUrl, requirementSourceUrl: sourceUrl, educationRequirementEvidence: evidence, gradeRequirementEvidence: evidence, languageRequirementEvidence: evidence }));
  assert.throws(() => prepare(candidates), (error: any) => error.code === "ALTERNATIVE_OFFER_LIMIT");
});
test("a client cannot match an internal overflow marker to obtain a passing education rule", () => {
  const program = option(2, { requiredEducationLevel: "__review_required__" });
  const x = evaluateProgramEligibility({ ...answers, completedEducationLevel: "__review_required__" }, program, catalogs, now);
  assert.equal(x.decision, "review_required");
  assert.ok(x.reasons.some(x => x.code === "education_requirement_requires_review"));
  assert.ok(x.reasons.some(x => x.code === "education_value_requires_review"));
  assert.equal(prepare([program], { assessment: { program: selected, answers: { ...answers, completedEducationLevel: "__review_required__" }, assessment: x, assessedAt: now.toISOString(), authorizationEffect: "NONE" } }).publishable, false);
});
