/** Portal preflight reads existing evidence. New extraction/profile changes require the student's shared preview and explicit approval. */
import { and, asc, desc, eq, ilike, isNull, ne, or, sql } from "drizzle-orm";
import { auditLogsTable, db, documentsTable, studentsTable, usersTable } from "@workspace/db";
import { evaluateSitIdentity, sitPassportIdentityProofFromDocument } from "@workspace/portal-adapters";
import { hasHighConfidencePassportIdentityExtraction, shouldRefreshPassportIdentityExtraction } from "./portalPassportExtractionPolicy.js";
import { buildPassportIdentitySyncDecision, PASSPORT_IDENTITY_FIELDS, type PassportIdentityField } from "./portalPassportIdentitySync.js";
import { requestDocumentProfileReview } from "./documentProfileReview.js";
import { logAudit } from "./auth.js";
type ReviewStatus = "review_required" | "no_passport_document" | "low_confidence" | "unreadable" | "ai_unavailable";
export interface PortalProfileAutoExtractResult {
    status: ReviewStatus | "updated" | "no_missing_fields";
    fields: string[];
}
export interface PortalPassportIdentityVerificationResult {
    status: ReviewStatus | "verified" | "mismatch";
    fields: string[];
    documentId?: number;
}
export interface PortalPassportIdentitySyncResult {
    status: ReviewStatus | "updated" | "already_matches" | "manual_override" | "passport_conflict";
    fields: string[];
    lockedFields: string[];
    documentId?: number;
}
export interface PortalProfileDateRepairResult {
    status: ReviewStatus | "updated" | "no_invalid_fields" | "identity_mismatch";
    fields: string[];
    documentId?: number;
}
const PROFILE_FIELDS = ["dateOfBirth", "cityOfBirth", "gender", "nationality", "passportNumber", "passportIssueDate", "passportExpiry", "motherName", "fatherName"] as const;
const present = (value: unknown) => value != null && String(value).trim() !== "";
async function currentStudent(studentId: number) {
    const [student] = await db.select({
        id: studentsTable.id, firstName: studentsTable.firstName, lastName: studentsTable.lastName,
        dateOfBirth: studentsTable.dateOfBirth, cityOfBirth: studentsTable.cityOfBirth, gender: studentsTable.gender,
        nationality: studentsTable.nationality, passportNumber: studentsTable.passportNumber,
        passportIssueDate: studentsTable.passportIssueDate, passportExpiry: studentsTable.passportExpiry,
        motherName: studentsTable.motherName, fatherName: studentsTable.fatherName,
    }).from(studentsTable).where(and(eq(studentsTable.id, studentId), isNull(studentsTable.deletedAt)));
    return student;
}
async function latestPassport(studentId: number) {
    // Never load fileData or private bytes during readiness checks.
    const [document] = await db.select({ id: documentsTable.id, extractedData: sql<string | null> `CASE WHEN octet_length(${documentsTable.extractedData}) <= 65536 THEN ${documentsTable.extractedData} ELSE NULL END`, confidenceScore: documentsTable.confidenceScore })
        .from(documentsTable).where(and(eq(documentsTable.studentId, studentId), isNull(documentsTable.deletedAt), or(ilike(documentsTable.type, "%passport%"), ilike(documentsTable.type, "%pasaport%"), ilike(documentsTable.name, "%passport%"), ilike(documentsTable.name, "%pasaport%")))).orderBy(desc(documentsTable.createdAt), desc(documentsTable.id)).limit(1);
    return document;
}
async function requestPassportReview(studentId: number, documentId: number, actorUserId: number | null) {
    await db.transaction(tx => requestDocumentProfileReview(tx, studentId, documentId, actorUserId));
}
async function storedPassport(studentId: number) {
    const document = await latestPassport(studentId);
    if (!document)
        return { status: "no_passport_document" as const };
    let extracted: Record<string, unknown> | null = null;
    if (document.extractedData && document.extractedData.length <= 65536) {
        try {
            const value: unknown = JSON.parse(document.extractedData);
            if (value && typeof value === "object" && !Array.isArray(value))
                extracted = value as Record<string, unknown>;
        }
        catch { /* A malformed legacy cache cannot establish proof. */ }
    }
    const confidenceScore = document.confidenceScore ?? 0;
    // A missing/stale cache is not a provider outage and must never inherit the
    // legacy ai_unavailable bypass. No model is called by this compatibility path.
    if (!extracted || shouldRefreshPassportIdentityExtraction(extracted, confidenceScore))
        return { status: "review_required" as const, document };
    return { status: "ok" as const, document, extracted, confidenceScore };
}
/** Preserve the existing field-specific human edit rule, with a hard history bound.
 * This is legacy consistency metadata, not a new verification/authorization receipt. */
async function humanLockedFields(studentId: number): Promise<{
    fields: Set<PassportIdentityField>;
    complete: boolean;
}> {
    const rows = await db.select({ action: auditLogsTable.action, changes: sql<string | null> `CASE WHEN octet_length(${auditLogsTable.changes}) <= 8192 THEN ${auditLogsTable.changes} ELSE NULL END`, changesBytes: sql<number> `coalesce(octet_length(${auditLogsTable.changes}),0)`, role: usersTable.role }).from(auditLogsTable)
        .leftJoin(usersTable, eq(auditLogsTable.userId, usersTable.id)).where(and(eq(auditLogsTable.resource, "student"), eq(auditLogsTable.resourceId, studentId), or(eq(auditLogsTable.action, "update_student"), eq(auditLogsTable.action, "portal_preflight_identity_sync_updated"), eq(auditLogsTable.action, "portal_preflight_auto_fill_identity")))).orderBy(asc(auditLogsTable.createdAt), asc(auditLogsTable.id)).limit(2001);
    const fields = new Set<PassportIdentityField>(), synced = new Set<PassportIdentityField>();
    if (rows.length > 2000 || rows.some(row => row.changesBytes > 8192))
        return { fields, complete: false };
    for (const row of rows) {
        if (!row.changes || row.changes.length > 65536)
            continue;
        try {
            const changes = JSON.parse(row.changes) as Record<string, unknown>;
            if (!changes || typeof changes !== "object" || Array.isArray(changes))
                continue;
            if (row.action === "portal_preflight_identity_sync_updated" || row.action === "portal_preflight_auto_fill_identity") {
                for (const field of PASSPORT_IDENTITY_FIELDS)
                    if (Array.isArray(changes.fields) && changes.fields.includes(field))
                        synced.add(field);
            }
            else if (row.role && row.role !== "student") {
                for (const field of PASSPORT_IDENTITY_FIELDS)
                    if (synced.has(field) && Object.hasOwn(changes, field))
                        fields.add(field);
            }
        }
        catch { /* Malformed audit cannot prove a human override. */ }
    }
    return { fields, complete: true };
}
/** Compatibility name retained. Returns a review request instead of applying a patch. */
export async function autoSyncProfileIdentityFromPassport(opts: {
    studentId: number;
    actorUserId: number | null;
    ip?: string;
}): Promise<PortalPassportIdentitySyncResult> {
    const student = await currentStudent(opts.studentId);
    if (!student)
        return { status: "unreadable", fields: [], lockedFields: [] };
    const loaded = await storedPassport(student.id);
    if (loaded.status !== "ok") {
        if (loaded.document)
            await requestPassportReview(student.id, loaded.document.id, opts.actorUserId);
        return { status: loaded.status, fields: [], lockedFields: [], ...(loaded.document ? { documentId: loaded.document.id } : {}) };
    }
    const proof = sitPassportIdentityProofFromDocument({ extractedData: loaded.extracted, confidenceScore: loaded.confidenceScore, documentId: loaded.document.id });
    if (!proof) {
        await requestPassportReview(student.id, loaded.document.id, opts.actorUserId);
        return { status: hasHighConfidencePassportIdentityExtraction(loaded.extracted, loaded.confidenceScore) ? "unreadable" : "low_confidence", fields: [], lockedFields: [], documentId: loaded.document.id };
    }
    const normalizedPassport = proof.passportNumber.toUpperCase().replace(/[^A-Z0-9]/g, "");
    const [duplicate] = await db.select({ id: studentsTable.id }).from(studentsTable).where(and(ne(studentsTable.id, student.id), isNull(studentsTable.deletedAt), sql `upper(regexp_replace(coalesce(${studentsTable.passportNumber}, ''), '[^A-Z0-9]', '', 'g')) = ${normalizedPassport}`)).limit(1);
    const locked = await humanLockedFields(student.id);
    const decision = buildPassportIdentitySyncDecision({ student, proof, lockedFields: locked.fields, passportConflict: !!duplicate });
    if (!locked.complete && decision.status !== "already_matches" && decision.status !== "passport_conflict") {
        await requestPassportReview(student.id, loaded.document.id, opts.actorUserId);
        return { status: "review_required", fields: [], lockedFields: [], documentId: loaded.document.id };
    }
    if (decision.status === "updated") {
        await requestPassportReview(student.id, loaded.document.id, opts.actorUserId);
        return { status: "review_required", fields: [], lockedFields: decision.lockedFields, documentId: loaded.document.id };
    }
    return { status: decision.status, fields: [], lockedFields: decision.lockedFields, documentId: loaded.document.id };
}
/** Cached passport consistency check only. It neither proves authenticity nor sends a new document to AI. */
export async function verifyStudentIdentityAgainstPassport(opts: {
    studentId: number;
    actorUserId: number | null;
    ip?: string;
}): Promise<PortalPassportIdentityVerificationResult> {
    const student = await currentStudent(opts.studentId);
    if (!student)
        return { status: "unreadable", fields: [] };
    const loaded = await storedPassport(student.id);
    if (loaded.status !== "ok") {
        if (loaded.document)
            await requestPassportReview(student.id, loaded.document.id, opts.actorUserId);
        return { status: loaded.status, fields: [], ...(loaded.document ? { documentId: loaded.document.id } : {}) };
    }
    const proof = sitPassportIdentityProofFromDocument({ extractedData: loaded.extracted, confidenceScore: loaded.confidenceScore, documentId: loaded.document.id });
    if (!proof) {
        await requestPassportReview(student.id, loaded.document.id, opts.actorUserId);
        return { status: "low_confidence", fields: [], documentId: loaded.document.id };
    }
    const evaluation = evaluateSitIdentity({ firstName: student.firstName ?? "", lastName: student.lastName ?? "", passportNumber: student.passportNumber ?? "" }, proof);
    const fields = [...new Set([...evaluation.missingFields, ...evaluation.mismatchedFields])], status = evaluation.matched ? "verified" as const : "mismatch" as const;
    await logAudit(opts.actorUserId, `portal_preflight_identity_${status}`, "student", student.id, { documentId: loaded.document.id, fields, confidence: "high", source: "existing_cache", profileUpdated: false, authenticityVerified: false }, opts.ip);
    return { status, fields, documentId: loaded.document.id };
}
export async function autoFillMissingProfileFromPassport(opts: {
    studentId: number;
    actorUserId: number | null;
    ip?: string;
    requiredFields?: readonly string[];
}): Promise<PortalProfileAutoExtractResult> {
    const student = await currentStudent(opts.studentId);
    if (!student)
        return { status: "unreadable", fields: [] };
    const requested = opts.requiredFields ? new Set(opts.requiredFields) : null;
    const missing = PROFILE_FIELDS.filter(field => (!requested || requested.has(field) || (field === "passportExpiry" && requested.has("passportExpiryDate"))) && !present(student[field]));
    if (!missing.length)
        return { status: "no_missing_fields", fields: [] };
    const document = await latestPassport(student.id);
    if (!document)
        return { status: "no_passport_document", fields: [] };
    await requestPassportReview(student.id, document.id, opts.actorUserId);
    return { status: "review_required", fields: [] };
}
export async function autoRepairInvalidProfileDatesFromPassport(opts: {
    studentId: number;
    actorUserId: number | null;
    ip?: string;
    invalidFields: readonly string[];
}): Promise<PortalProfileDateRepairResult> {
    if (!opts.invalidFields.some(field => ["dateOfBirth", "passportIssueDate", "passportExpiryDate"].includes(field)))
        return { status: "no_invalid_fields", fields: [] };
    const student = await currentStudent(opts.studentId);
    if (!student)
        return { status: "unreadable", fields: [] };
    const document = await latestPassport(student.id);
    if (!document)
        return { status: "no_passport_document", fields: [] };
    await requestPassportReview(student.id, document.id, opts.actorUserId);
    return { status: "review_required", fields: [], documentId: document.id };
}
