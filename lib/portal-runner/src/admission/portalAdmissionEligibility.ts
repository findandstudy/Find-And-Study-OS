import { and, eq, isNull, sql } from "drizzle-orm";
import { db, applicationsTable, portalSubmissionsTable } from "@workspace/db";
import type { SubmitProfile } from "@workspace/portal-adapters";
import { gradeScale } from "@workspace/api-zod/grades";
import { nationalityCodeFromCatalog } from "@workspace/api-zod/nationalities";
import { assessStudentApplicationEligibility, readEligibilityCatalogs } from "./applicationEligibilityRepository";
import { ApplicationEligibilityError } from "./applicationEligibilityErrors";
import { createPortalSubmissionIntentFromSnapshot, type PortalSubmissionTargetIdentityV1 } from "../submissionIntent.js";
type Executor = Pick<typeof db, "select">;
export type AdmissionGate = {
    ready: true;
} | {
    ready: false;
    code: string;
};
function targetIdentity(raw: unknown): PortalSubmissionTargetIdentityV1 | null {
    if (!raw || typeof raw !== "object" || Array.isArray(raw))
        return null;
    const row = raw as Record<string, unknown>;
    const id = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value > 0;
    if (row.schemaVersion !== 1 || !id(row.applicationId) || !(row.catalogProgramId === null || id(row.catalogProgramId)) || !(row.catalogUniversityId === null || id(row.catalogUniversityId))
        || typeof row.season !== "string" || row.season.length > 40 || !(row.intake === null || typeof row.intake === "string" && row.intake.length <= 160)
        || Object.keys(row).some(key => !["schemaVersion", "applicationId", "catalogProgramId", "catalogUniversityId", "season", "intake", "partner"].includes(key)))
        return null;
    if (!row.partner || typeof row.partner !== "object" || Array.isArray(row.partner))
        return null;
    const partner = row.partner as Record<string, unknown>;
    if (!id(partner.portalUniversityId) || typeof partner.verificationGeneration !== "number" || !Number.isSafeInteger(partner.verificationGeneration) || partner.verificationGeneration < 0
        || typeof partner.universityKey !== "string" || !/^[A-Za-z0-9_-]{1,160}$/.test(partner.universityKey)
        || typeof partner.adapterKey !== "string" || !/^[A-Za-z0-9_-]{1,160}$/.test(partner.adapterKey)
        || Object.keys(partner).some(key => !["portalUniversityId", "verificationGeneration", "universityKey", "adapterKey"].includes(key)))
        return null;
    return raw as PortalSubmissionTargetIdentityV1;
}
/** No write, queue, provider call or admission decision. Revalidate inside an
 * enqueue transaction and again before external execution, not just in the UI.
 */
export async function applicationSubmissionAdmissionGate(applicationId: number, targetUniversityId: number | null, executor: Executor = db, lock = false): Promise<AdmissionGate> {
    const query = executor.select({ studentId: applicationsTable.studentId, programId: applicationsTable.programId, universityId: applicationsTable.universityId,
        stage: applicationsTable.stage, intake: applicationsTable.intake, season: applicationsTable.season })
        .from(applicationsTable).where(and(eq(applicationsTable.id, applicationId), isNull(applicationsTable.deletedAt))).limit(1);
    const [app] = await (lock ? query.for("share") : query);
    if (!app)
        return { ready: false, code: "APPLICATION_UNAVAILABLE" };
    if (app.stage === "eligibility_review")
        return { ready: false, code: "ADMISSION_REVIEW_PENDING" };
    if (!app.programId || !targetUniversityId)
        return { ready: false, code: "ADMISSION_TARGET_REQUIRES_REVIEW" };
    try {
        const context = await assessStudentApplicationEligibility(app.studentId, app.programId, executor, lock, undefined,
            { academicYear: app.season, intake: app.intake });
        if (context.program?.universityId !== targetUniversityId || app.universityId !== targetUniversityId)
            return { ready: false, code: "ADMISSION_TARGET_REQUIRES_REVIEW" };
        return context.assessment.decision === "compatible" ? { ready: true } : { ready: false, code: context.assessment.decision === "nationality_blocked" ? "NATIONALITY_NOT_ACCEPTED" : "ADMISSION_REVIEW_REQUIRED" };
    }
    catch (error) {
        if (error instanceof ApplicationEligibilityError)
            return { ready: false, code: error.code };
        throw error;
    }
}
/** Server-owned persisted queue identity only. A cached/legacy queue row cannot
 * select another subject/target or replace current evidence with an old score.
 */
export async function portalExecutionAdmissionGate(submissionId: number, universityKey: string, profile: SubmitProfile): Promise<AdmissionGate> {
    if (!Number.isSafeInteger(submissionId) || submissionId <= 0)
        return { ready: false, code: "ADMISSION_QUEUE_IDENTITY_REQUIRED" };
    return db.transaction(async (tx) => {
        const [sub] = await tx.select({ applicationId: portalSubmissionsTable.applicationId, studentId: portalSubmissionsTable.studentId,
            universityKey: portalSubmissionsTable.universityKey, mode: portalSubmissionsTable.mode,
            status: portalSubmissionsTable.status, targetIdentity: sql<unknown> `CASE WHEN octet_length(${portalSubmissionsTable.targetIdentity}::text) <= 8192 THEN ${portalSubmissionsTable.targetIdentity} ELSE NULL END`, targetHash: portalSubmissionsTable.targetIdentitySha256 })
            .from(portalSubmissionsTable).where(and(eq(portalSubmissionsTable.id, submissionId), isNull(portalSubmissionsTable.deletedAt))).limit(1).for("share");
        if (!sub || sub.universityKey !== universityKey || sub.mode !== "real" || sub.status !== "running")
            return { ready: false, code: "ADMISSION_QUEUE_IDENTITY_REQUIRED" };
        const [app] = await tx.select({ id: applicationsTable.id, studentId: applicationsTable.studentId, programId: applicationsTable.programId,
            universityId: applicationsTable.universityId, intake: applicationsTable.intake, season: applicationsTable.season })
            .from(applicationsTable).where(and(eq(applicationsTable.id, sub.applicationId), isNull(applicationsTable.deletedAt))).limit(1).for("share");
        const target = targetIdentity(sub.targetIdentity);
        if (!app || app.studentId !== sub.studentId || profile.applicationDbId !== app.id || !target || target.schemaVersion !== 1
            || target.applicationId !== app.id || target.catalogProgramId !== app.programId || target.catalogUniversityId !== app.universityId)
            return { ready: false, code: "ADMISSION_TARGET_REQUIRES_REVIEW" };
        if (!/^[0-9a-f]{64}$/.test(sub.targetHash ?? ""))
            return { ready: false, code: "ADMISSION_QUEUE_IDENTITY_REQUIRED" };
        const rebuilt = createPortalSubmissionIntentFromSnapshot({ application: app, portalUniversity: {
                id: target.partner.portalUniversityId, universityKey: target.partner.universityKey,
                adapterKey: target.partner.adapterKey, verificationGeneration: target.partner.verificationGeneration,
            }, targetCatalogUniversityId: target.catalogUniversityId, source: "manual", requestKey: "admission-integrity-read" });
        if (rebuilt.targetIdentitySha256 !== sub.targetHash)
            return { ready: false, code: "ADMISSION_QUEUE_IDENTITY_CHANGED" };
        const gate = await applicationSubmissionAdmissionGate(app.id, target.catalogUniversityId, tx, true);
        if (!gate.ready)
            return gate;
        try {
            const context = await assessStudentApplicationEligibility(app.studentId, app.programId, tx, true, undefined,
                { academicYear: app.season, intake: app.intake });
            const { countries } = await readEligibilityCatalogs(tx, true);
            if (nationalityCodeFromCatalog(profile.nationality, countries) !== context.answers.nationalityCode)
                return { ready: false, code: "ADMISSION_PROFILE_CHANGED" };
            // Legacy payload builders may convert a 4-point GPA to a percentage or
            // take the first number in an exam label. Such a payload needs an explicit
            // adapter mapping, even when the student's declared score is compatible.
            if (profile.gpa !== context.answers.gradeValue || gradeScale(profile.eduGpaType) !== gradeScale(context.answers.gradeScale))
                return { ready: false, code: "ADMISSION_GRADE_MAPPING_REVIEW_REQUIRED" };
            if (profile.languageScore !== context.answers.languageOverall || profile.languageTestCode !== context.answers.languageTest)
                return { ready: false, code: "ADMISSION_EXAM_MAPPING_REVIEW_REQUIRED" };
            return { ready: true };
        }
        catch (error) {
            if (error instanceof ApplicationEligibilityError)
                return { ready: false, code: error.code };
            throw error;
        }
    });
}
