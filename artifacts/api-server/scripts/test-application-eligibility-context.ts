import test from "node:test";
import assert from "node:assert/strict";
import { applicationEligibilityAnswers, effectiveAdmissionRequirements } from "../src/lib/applicationEligibilityContext";
import { evaluateProgramEligibility } from "../src/lib/programEligibility";
import { GRADE_DEFAULTS } from "@workspace/api-zod/grades";
import { EXAM_DEFAULTS } from "@workspace/api-zod/exams";
const countries = [{ code: "PK", name: "Pakistan" }, { code: "TR", name: "Türkiye" }];
const catalogs = { grades: GRADE_DEFAULTS.map((x, id) => ({ ...x, id, isActive: true })), exams: EXAM_DEFAULTS.map((x, id) => ({ ...x, id, isActive: true })), currencies: ["USD"] };
const person = { nationality: "Pakistani", gpa: "3.5 / 4", languageScore: "IELTS_ACADEMIC 7" };
const declaration = { completedEducationLevel: "high_school", languageTest: "IELTS_ACADEMIC", languageOverall: 7, languageTestDate: "2026-11-01T00:00:00Z", languageSubscores: { reading: 7 } };
const resolve = (p: Partial<typeof person> = {}, d: unknown = declaration, c = catalogs) => applicationEligibilityAnswers({ ...person, ...p }, d as typeof declaration, countries, c, "Bachelor");
test("current profile nationality and classified scores are reused without changing source", () => {
    const before = structuredClone({ person, declaration, countries, catalogs });
    assert.deepEqual(resolve(), { nationalityCode: "PK", targetEducationLevel: "Bachelor", completedEducationLevel: "high_school", gradeValue: 3.5, gradeScale: "4", languageTest: "IELTS_ACADEMIC", languageOverall: 7, languageTestDate: "2026-11-01T00:00:00.000Z", languageSubscores: { reading: 7 } });
    assert.deepEqual({ person, declaration, countries, catalogs }, before);
});
test("cleared or changed profile never resurrects registration scores", () => {
    const p = { nationality: null, gpa: null, languageScore: null };
    const result = applicationEligibilityAnswers(p, { ...declaration, nationalityCode: "TR", gradeValue: 99 } as typeof declaration, countries, catalogs, "Bachelor");
    assert.equal(result.nationalityCode, undefined);
    assert.equal(result.gradeValue, undefined);
    assert.equal(result.languageOverall, undefined);
    assert.equal(result.languageTestDate, undefined);
});
test("unknown nationality and ambiguous/bare legacy scores remain review inputs", () => {
    for (const gpa of ["3.5", "105 / 100", "4.01 / 4", "NaN / 4"])
        assert.equal(resolve({ gpa }).gradeValue, undefined);
    for (const languageScore of ["IELTS 7", "IELTS_ACADEMIC 19", "7", "TOEFL_IBT_120 121"])
        assert.equal(resolve({ languageScore }).languageOverall, undefined);
    assert.equal(resolve({ nationality: "unknown" }).nationalityCode, undefined);
});
test("current catalogue deactivation or duplicate definitions cannot select an arbitrary rule", () => {
    assert.equal(resolve({}, declaration, { ...catalogs, grades: [...catalogs.grades, ...catalogs.grades] }).gradeValue, undefined);
    assert.equal(resolve({}, declaration, { ...catalogs, exams: [...catalogs.exams, ...catalogs.exams] }).languageOverall, undefined);
    assert.equal(resolve({}, declaration, { ...catalogs, grades: catalogs.grades.map(x => ({ ...x, isActive: false })) }).gradeValue, undefined);
    assert.equal(resolve({}, declaration, { ...catalogs, exams: catalogs.exams.map(x => ({ ...x, isActive: false })) }).languageOverall, undefined);
});
test("older test dates/components cannot qualify a changed score or a different exam", () => {
    for (const d of [{ ...declaration, languageOverall: 6 }, { ...declaration, languageTest: "IELTS_GENERAL" }]) {
        const result = resolve({}, d);
        assert.equal(result.languageOverall, 7);
        assert.equal(result.languageTestDate, undefined);
        assert.equal(result.languageSubscores, undefined);
    }
});
test("education completion is explicit; target degree or school names cannot manufacture it", () => {
    const result = resolve({}, null);
    assert.equal(result.targetEducationLevel, "Bachelor");
    assert.equal(result.completedEducationLevel, undefined);
});
test("bounded dates/components and level exams do not become numeric qualification", () => {
    assert.equal(resolve({}, { ...declaration, languageTestDate: "not-a-date" }).languageTestDate, undefined);
    assert.equal(resolve({}, { ...declaration, languageSubscores: { reading: Infinity } }).languageSubscores, undefined);
    assert.equal(resolve({}, { ...declaration, languageSubscores: Object.fromEntries(Array.from({ length: 11 }, (_, i) => ["field_" + "x".repeat(i), 7])) }).languageSubscores, undefined);
});
const now = new Date("2026-12-05T12:00:00Z");
const evidence = { admissionSourceUrl: "https://example.org/admissions", admissionVerifiedAt: "2026-01-01T00:00:00Z", admissionValidUntil: "2027-01-01T00:00:00Z" };
const institution = { ...evidence, nationalityPolicy: "open", acceptedNationalityCodes: [], defaultRequiredEducationLevel: "high_school", defaultMinGradeValue: 3, defaultGradeScale: "4", defaultLanguageRequirements: [{ test: "IELTS_ACADEMIC", overall: 6.5 }], defaultConditionalAdmission: false };
const program = { admissionSourceUrl: null, admissionVerifiedAt: null, admissionValidUntil: null, requiredEducationLevel: null, minGradeValue: null, gradeScale: null, languageRequirements: null, conditionalAdmission: null, minGpa: null, minLanguageScore: null };
const assessRules = (p: typeof program | object = program, u = institution) => evaluateProgramEligibility(resolve(), { id: 1, degree: "Bachelor", ...effectiveAdmissionRequirements({ ...program, ...p }, u) }, catalogs, now);
test("absent programme overrides inherit the complete institution rule and its evidence", () => {
    assert.equal(assessRules().decision, "compatible");
});
test("unverified override cannot borrow valid institution evidence", () => {
    for (const override of [{ minGradeValue: 3, gradeScale: "4" }, { requiredEducationLevel: "high_school" }, { languageRequirements: [{ test: "IELTS_ACADEMIC", overall: 6 }] }]) {
        const result = assessRules(override);
        assert.equal(result.decision, "review_required");
    }
});
test("program evidence cannot revalidate stale inherited requirements or institution nationality", () => {
    const result = assessRules({ ...evidence, minGradeValue: 3, gradeScale: "4" }, { ...institution, admissionValidUntil: "2025-01-01T00:00:00Z" });
    assert.equal(result.decision, "review_required");
    assert(result.reasons.some(x => x.code === "nationality_policy_unverified"));
    assert(result.reasons.some(x => x.code === "grade_met"));
    assert(result.reasons.some(x => x.code === "education_requirement_unverified"));
});
test("partial grade overrides cannot mix a number and another rule's scale", () => {
    const rule = effectiveAdmissionRequirements({ ...program, ...evidence, minGradeValue: 70 }, institution);
    assert.equal(rule.gradeScale, null);
    assert.notEqual(assessRules({ ...program, ...evidence, minGradeValue: 70 }).decision, "compatible");
});
