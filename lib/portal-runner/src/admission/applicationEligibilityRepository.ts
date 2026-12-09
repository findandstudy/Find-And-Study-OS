import { ApplicationEligibilityError } from "./applicationEligibilityErrors";
import { and, eq, isNull, sql, or, gt, ne, type SQL } from "drizzle-orm";
import { db, studentsTable, studentRegistrationProfilesTable, programsTable, universitiesTable, countriesTable, catalogOptionsTable, documentsTable } from "@workspace/db";
import { applicationEligibilityAnswers, effectiveAdmissionRequirements } from "./applicationEligibilityContext";
import { evaluateProgramEligibility, type AlternativeProgram, type EligibilityCatalogs, type ProgramEligibility } from "./programEligibility";
import { readVerifiedStudentSat } from "./verifiedStudentSat";
import { loadPublishedProgrammeAdmission, type ProgrammeApplicationScope } from "./publishedProgrammeAdmission";
export { readVerifiedStudentSat, satDocumentVersion, verifiedSatDocument } from "./verifiedStudentSat";
type ReadExecutor = Pick<typeof db, "select">;
const boundedJson = (column: import("drizzle-orm/pg-core").AnyPgColumn, max = 8192) => sql<unknown> `CASE WHEN ${column} IS NULL THEN NULL WHEN octet_length(${column}::text) <= ${max} THEN ${column} ELSE '{"requiresReview":true}'::jsonb END`;
const boundedText = (column: import("drizzle-orm/pg-core").AnyPgColumn, max: number, overflow: string | null = null) => sql<string | null> `CASE WHEN ${column} IS NULL THEN NULL WHEN octet_length(${column}) <= ${max} THEN ${column} ELSE ${overflow} END`;
/** Used by public declaration previews as well as actual application reads.
 * Raw rule and provenance groups remain coupled until the pure resolver runs.
 */
export const admissionRuleSelection = {
    programAdmission: {
        requiredEducationLevel: boundedText(programsTable.requiredEducationLevel, 80, "__review_required__"),
        minGradeValue: programsTable.minGradeValue, gradeScale: boundedText(programsTable.gradeScale, 40, "__REVIEW_REQUIRED__"),
        languageRequirements: boundedJson(programsTable.languageRequirements),
        satRequirement: boundedJson(programsTable.satRequirement),
        conditionalAdmission: programsTable.conditionalAdmission,
        minGpa: programsTable.minGpa, minLanguageScore: programsTable.minLanguageScore,
        admissionSourceUrl: boundedText(programsTable.admissionSourceUrl, 2000, null),
        admissionVerifiedAt: programsTable.admissionVerifiedAt,
        admissionValidUntil: programsTable.admissionValidUntil,
    },
    institutionAdmission: {
        nationalityPolicy: sql<string>`CASE WHEN octet_length(${universitiesTable.nationalityPolicy}) <= 80 THEN ${universitiesTable.nationalityPolicy} ELSE 'unknown' END`,
        acceptedNationalityCodes: boundedJson(universitiesTable.acceptedNationalityCodes),
        nationalityExclusions: boundedJson(universitiesTable.nationalityExclusions),
        defaultRequiredEducationLevel: boundedText(universitiesTable.defaultRequiredEducationLevel, 80, "__review_required__"),
        defaultMinGradeValue: universitiesTable.defaultMinGradeValue,
        defaultGradeScale: boundedText(universitiesTable.defaultGradeScale, 40, "__REVIEW_REQUIRED__"),
        defaultLanguageRequirements: boundedJson(universitiesTable.defaultLanguageRequirements),
        defaultConditionalAdmission: universitiesTable.defaultConditionalAdmission,
        admissionSourceUrl: boundedText(universitiesTable.admissionSourceUrl, 2000, null),
        admissionVerifiedAt: universitiesTable.admissionVerifiedAt,
        admissionValidUntil: universitiesTable.admissionValidUntil,
    },
};
// Explicit projection: no student photos, credentials, contacts or notes.
const programSelection = {
    program: {
        id: programsTable.id, name: sql<string>`left(${programsTable.name},501)`, degree: sql<string | null>`left(${programsTable.degree},81)`,
        language: sql<string | null>`left(${programsTable.language},81)`, field: sql<string | null>`left(${programsTable.field},161)`,
        feeType: sql<string | null>`left(${programsTable.feeType},81)`, tuitionFee: programsTable.tuitionFee,
        discountedFee: programsTable.discountedFee, currency: sql<string | null>`left(${programsTable.currency},5)`,
        offeredIntakes: boundedText(programsTable.intakes, 190),
        linkedPeriodId: programsTable.universityApplicationPeriodId,
        requiredEducationLevel: boundedText(programsTable.requiredEducationLevel, 80, "__review_required__"),
        minGradeValue: programsTable.minGradeValue, gradeScale: boundedText(programsTable.gradeScale, 40, "__REVIEW_REQUIRED__"),
        languageRequirements: boundedJson(programsTable.languageRequirements),
        satRequirement: boundedJson(programsTable.satRequirement),
        conditionalAdmission: programsTable.conditionalAdmission,
        minGpa: programsTable.minGpa, minLanguageScore: programsTable.minLanguageScore,
        admissionSourceUrl: boundedText(programsTable.admissionSourceUrl, 2000, null),
        admissionVerifiedAt: programsTable.admissionVerifiedAt,
        admissionValidUntil: programsTable.admissionValidUntil,
    },
    institution: {
        id: universitiesTable.id, name: sql<string>`left(${universitiesTable.name},501)`,
        country: sql<string>`left(${universitiesTable.country},161)`, city: sql<string | null>`left(${universitiesTable.city},161)`,
        nationalityPolicy: sql<string>`CASE WHEN octet_length(${universitiesTable.nationalityPolicy}) <= 80 THEN ${universitiesTable.nationalityPolicy} ELSE 'unknown' END`,
        acceptedNationalityCodes: boundedJson(universitiesTable.acceptedNationalityCodes),
        nationalityExclusions: boundedJson(universitiesTable.nationalityExclusions),
        defaultRequiredEducationLevel: boundedText(universitiesTable.defaultRequiredEducationLevel, 80, "__review_required__"),
        defaultMinGradeValue: universitiesTable.defaultMinGradeValue,
        defaultGradeScale: boundedText(universitiesTable.defaultGradeScale, 40, "__REVIEW_REQUIRED__"),
        defaultLanguageRequirements: boundedJson(universitiesTable.defaultLanguageRequirements),
        defaultConditionalAdmission: universitiesTable.defaultConditionalAdmission,
        admissionSourceUrl: boundedText(universitiesTable.admissionSourceUrl, 2000, null),
        admissionVerifiedAt: universitiesTable.admissionVerifiedAt,
        admissionValidUntil: universitiesTable.admissionValidUntil,
    },
};
export async function readEligibilityCatalogs(executor: ReadExecutor = db, lock = false) {
    const countryQuery = executor.select({ name: sql<string> `left(${countriesTable.name},161)`, code: sql<string> `left(${countriesTable.code},3)` }).from(countriesTable).limit(501);
    const countries = await (lock ? countryQuery.for("share") : countryQuery);
    // Read categories separately so unrelated options cannot silently truncate
    // a score catalogue. Neither overflow nor duplicate rules mean "allowed".
    if (countries.length > 500)
        throw new ApplicationEligibilityError("ELIGIBILITY_CATALOG_REVIEW_REQUIRED");
    const scoreProjection = { id: catalogOptionsTable.id, value: sql<string>`CASE WHEN octet_length(${catalogOptionsTable.value}) <= 160 THEN ${catalogOptionsTable.value} ELSE '__REVIEW_REQUIRED__' END`, isActive: catalogOptionsTable.isActive, metadata: boundedJson(catalogOptionsTable.metadata) };
    const gradeQuery = executor.select(scoreProjection).from(catalogOptionsTable).where(eq(catalogOptionsTable.category, "grading_systems")).limit(501);
    const examQuery = executor.select(scoreProjection).from(catalogOptionsTable).where(eq(catalogOptionsTable.category, "exams")).limit(501);
    const academicExamQuery = executor.select(scoreProjection).from(catalogOptionsTable).where(eq(catalogOptionsTable.category, "academic_exams")).limit(501);
    const currencyQuery = executor.select({ value: catalogOptionsTable.value }).from(catalogOptionsTable)
        .where(and(eq(catalogOptionsTable.category, "currency"), eq(catalogOptionsTable.isActive, true))).limit(501);
    const grades = await (lock ? gradeQuery.for("share") : gradeQuery);
    const exams = await (lock ? examQuery.for("share") : examQuery);
    const academicExams = await (lock ? academicExamQuery.for("share") : academicExamQuery);
    const currencies = await (lock ? currencyQuery.for("share") : currencyQuery);
    if (grades.length > 500 || exams.length > 500 || academicExams.length > 500 || currencies.length > 500)
        throw new ApplicationEligibilityError("ELIGIBILITY_CATALOG_REVIEW_REQUIRED");
    return { countries, catalogs: { grades, exams, academicExams, currencies: currencies.map(x => x.value) } satisfies EligibilityCatalogs };
}
/** Mutation callers use their transaction with lock=true after current auth
 * and historical idempotency replay. This read is not an authorization check.
 */
export async function readProgramEligibilityCandidate(programId: number, executor: ReadExecutor = db, lock = false,
    scope?: ProgrammeApplicationScope, now = new Date()): Promise<AlternativeProgram | null> {
    if (!Number.isSafeInteger(programId) || programId <= 0)
        return null;
    const query = executor.select(programSelection).from(programsTable)
        .innerJoin(universitiesTable, eq(programsTable.universityId, universitiesTable.id))
        .where(and(eq(programsTable.id, programId), eq(programsTable.isActive, true), eq(universitiesTable.isActive, true), eq(universitiesTable.status, "open"))).limit(1);
    const [row] = await (lock ? query.for("share", { of: [programsTable, universitiesTable] }) : query);
    if (!row || row.program.name.length > 500 || row.institution.name.length > 500 || row.institution.country.length > 160
        || (row.program.degree?.length ?? 0) > 80 || (row.program.language?.length ?? 0) > 80
        || (row.program.feeType?.length ?? 0) > 80 || (row.institution.city?.length ?? 0) > 160)
        return null;
    const publishedAdmission = await loadPublishedProgrammeAdmission(executor, lock, row.program.id, row.institution.id,
        { linkedPeriodId: row.program.linkedPeriodId, offeredIntakes: row.program.offeredIntakes, scope }, now);
    return {
        id: row.program.id, name: row.program.name, degree: row.program.degree,
        language: row.program.language, field: row.program.field,
        feeType: row.program.feeType, fee: row.program.discountedFee ?? row.program.tuitionFee,
        currency: row.program.currency, universityId: row.institution.id,
        universityName: row.institution.name, country: row.institution.country, city: row.institution.city,
        publishedAdmission,
        ...effectiveAdmissionRequirements(row.program, row.institution),
    };
}
/** Bounded same-course/language/country candidates. The pure matcher still
 * checks exact degree, every criterion, provenance and comparable fee period.
 * Overflow is explicit: callers must not claim an exhaustive closest offer.
 */
export async function readAlternativeEligibilityCandidates(selected: AlternativeProgram, executor: ReadExecutor = db, lock = false, studentVisibility?: SQL) {
    const query = executor.select(programSelection).from(programsTable)
        .innerJoin(universitiesTable, eq(programsTable.universityId, universitiesTable.id))
        .where(and(eq(programsTable.isActive, true), eq(universitiesTable.isActive, true), eq(universitiesTable.status, "open"),
            or(isNull(programsTable.quota), gt(programsTable.quota, 0)),
            sql`lower(trim(${programsTable.name})) = lower(trim(${selected.name}))`,
            sql`lower(trim(${programsTable.language})) = lower(trim(${selected.language}))`,
            sql`lower(trim(${universitiesTable.country})) = lower(trim(${selected.country}))`, studentVisibility))
        .orderBy(programsTable.id).limit(1001);
    const rows = await (lock ? query.for("share", { of: [programsTable, universitiesTable] }) : query);
    const candidates = rows.slice(0, 1000).flatMap(row => {
        if (row.program.name.length > 500 || row.institution.name.length > 500 || row.institution.country.length > 160
            || (row.program.degree?.length ?? 0) > 80 || (row.program.language?.length ?? 0) > 80
            || (row.program.feeType?.length ?? 0) > 80 || (row.institution.city?.length ?? 0) > 160) return [];
        return [{ id: row.program.id, name: row.program.name, degree: row.program.degree,
            language: row.program.language, field: row.program.field, feeType: row.program.feeType,
            fee: row.program.discountedFee ?? row.program.tuitionFee, currency: row.program.currency,
            universityId: row.institution.id, universityName: row.institution.name,
            country: row.institution.country, city: row.institution.city,
            ...effectiveAdmissionRequirements(row.program, row.institution) } satisfies AlternativeProgram];
    });
    return { candidates, limited: rows.length > 1000 };
}
export async function assessStudentApplicationEligibility(studentId: number, programId: number | null, executor: ReadExecutor = db, lock = false,
    now = new Date(), scope?: ProgrammeApplicationScope) {
    const query = executor.select({ userId: studentsTable.userId, nationality: boundedText(studentsTable.nationality, 160), gpa: boundedText(studentsTable.gpa, 160),
        languageScore: boundedText(studentsTable.languageScore, 160), dateOfBirth: boundedText(studentsTable.dateOfBirth, 20), graduationYear: studentsTable.graduationYear })
        .from(studentsTable).where(and(eq(studentsTable.id, studentId), isNull(studentsTable.deletedAt))).limit(1);
    const [person] = await (lock ? query.for("share") : query);
    if (!person)
        throw new ApplicationEligibilityError("ELIGIBILITY_STUDENT_UNAVAILABLE");
    const program = programId == null ? null : await readProgramEligibilityCandidate(programId, executor, lock, scope, now);
    if (programId != null && !program)
        throw new ApplicationEligibilityError("ELIGIBILITY_PROGRAM_UNAVAILABLE");
    const declarationQuery = person.userId == null ? null : executor.select({
        completedEducationLevel: boundedText(studentRegistrationProfilesTable.completedEducationLevel, 80),
        languageTest: boundedText(studentRegistrationProfilesTable.languageTest, 40),
        languageOverall: studentRegistrationProfilesTable.languageOverall,
        languageTestDate: studentRegistrationProfilesTable.languageTestDate,
        languageSubscores: boundedJson(studentRegistrationProfilesTable.languageSubscores),
    }).from(studentRegistrationProfilesTable).where(eq(studentRegistrationProfilesTable.userId, person.userId)).limit(1);
    const [declaration] = declarationQuery ? await (lock ? declarationQuery.for("share") : declarationQuery) : [];
    const { countries, catalogs } = await readEligibilityCatalogs(executor, lock);
    const answers = applicationEligibilityAnswers(person, declaration ?? null, countries, catalogs, program?.degree);
    // Alternatives can require SAT even if the selected programme has no SAT threshold.
    const sat = program ? await readVerifiedStudentSat(executor, studentId, lock) : null;
    if (sat) answers.satTotal = sat.total;
    const published = program?.publishedAdmission?.rules?.values;
    if (published?.ageLimit) {
        answers.dateOfBirth = person.dateOfBirth ?? undefined;
        answers.graduationYear = person.graduationYear ?? undefined;
    }
    if (published?.requiredDocuments?.documents.length) {
        const documents = executor.select({ type: documentsTable.type }).from(documentsTable)
            .where(and(eq(documentsTable.studentId, studentId), isNull(documentsTable.deletedAt),
                or(isNull(documentsTable.status), ne(documentsTable.status, "rejected")))).limit(501);
        const rows = await (lock ? documents.for("share") : documents);
        if (rows.length <= 500) answers.documentTypes = rows.map(row => row.type.trim().toLowerCase());
    }
    const assessment: ProgramEligibility = program ? evaluateProgramEligibility(answers, program, catalogs, now)
        : { schemaVersion: 1, decision: answers.nationalityCode ? "review_required" : "nationality_required", academicStatus: "review_required", reasons: [{ code: "manual_program_requires_review", outcome: "review" }, ...(!answers.nationalityCode ? [{ code: "nationality_missing", outcome: "review" as const }] : [])] };
    const { dateOfBirth: _birth, graduationYear: _graduationYear, documentTypes: _documentTypes, ...recordedAnswers } = answers;
    return { program, answers: recordedAnswers, assessment, assessedAt: now.toISOString(), authorizationEffect: "NONE" as const };
}
export function assertReviewableApplicationIntent(assessment: {
    decision: string;
}) {
    if (assessment.decision === "nationality_required")
        throw new ApplicationEligibilityError("NATIONALITY_REQUIRED");
    if (assessment.decision === "nationality_blocked")
        throw new ApplicationEligibilityError("NATIONALITY_NOT_ACCEPTED");
    if (assessment.decision !== "compatible" && assessment.decision !== "review_required")
        throw new ApplicationEligibilityError("ELIGIBILITY_ASSESSMENT_INVALID");
}
