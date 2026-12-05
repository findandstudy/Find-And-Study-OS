import { ApplicationEligibilityError } from "./applicationEligibilityErrors";
import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db, applicationEligibilityReceiptsTable, pipelineStagesTable, auditLogsTable } from "@workspace/db";
type ReceiptExecutor = Pick<typeof db, "select" | "insert">;
type AssessmentSnapshot = Awaited<ReturnType<typeof import("./applicationEligibilityRepository").assessStudentApplicationEligibility>>;
export type EligibilityReceiptSource = "course_finder" | "public_apply" | "embed" | "staff_application" | "portal_worker" | "manual_review";
function canonical(value: unknown, depth = 0): string {
    if (depth > 20)
        throw new Error("ELIGIBILITY_SNAPSHOT_DEPTH");
    if (value === null || typeof value === "string" || typeof value === "boolean")
        return JSON.stringify(value);
    if (typeof value === "number" && Number.isFinite(value))
        return JSON.stringify(value);
    if (Array.isArray(value)) {
        if (value.length > 1000)
            throw new Error("ELIGIBILITY_SNAPSHOT_ARRAY_LIMIT");
        return "[" + value.map(item => canonical(item, depth + 1)).join(",") + "]";
    }
    if (value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
        const keys = Object.keys(value).sort();
        if (keys.length > 200)
            throw new Error("ELIGIBILITY_SNAPSHOT_OBJECT_LIMIT");
        return "{" + keys.filter(key => (value as Record<string, unknown>)[key] !== undefined)
            .map(key => JSON.stringify(key) + ":" + canonical((value as Record<string, unknown>)[key], depth + 1)).join(",") + "}";
    }
    throw new Error("ELIGIBILITY_SNAPSHOT_INVALID_VALUE");
}
export function freezeApplicationEligibility(snapshot: AssessmentSnapshot) {
    // Date instances are explicitly normalized before canonical encoding; raw
    // implementation objects or undefined array entries are not accepted.
    const normalized = JSON.parse(JSON.stringify({ schemaVersion: 1, ...snapshot })) as Record<string, unknown>;
    const text = canonical(normalized);
    if (Buffer.byteLength(text, "utf8") > 120000)
        throw new Error("ELIGIBILITY_SNAPSHOT_SIZE_LIMIT");
    return { snapshot: normalized, contentHash: createHash("sha256").update(text).digest("hex") };
}
/** Must share the application command's transaction. Receipt/audit failure is
 * a business-command failure, never a background best-effort side effect.
 */
export async function recordApplicationEligibility(executor: ReceiptExecutor, input: {
    applicationId: number;
    studentId: number;
    actorUserId: number | null;
    source: EligibilityReceiptSource;
    purpose: "creation" | "pre_submit" | "alternative_offer";
    assessment: AssessmentSnapshot;
}) {
    const frozen = freezeApplicationEligibility(input.assessment);
    const [receipt] = await executor.insert(applicationEligibilityReceiptsTable).values({
        applicationId: input.applicationId, studentId: input.studentId, createdBy: input.actorUserId,
        purpose: input.purpose, source: input.source, decision: input.assessment.assessment.decision,
        ...frozen,
    }).returning({ id: applicationEligibilityReceiptsTable.id });
    await executor.insert(auditLogsTable).values({
        userId: input.actorUserId, action: "application_eligibility_assessed", resource: "application", resourceId: input.applicationId,
        changes: JSON.stringify({ receiptId: receipt.id, contentHash: frozen.contentHash, decision: input.assessment.assessment.decision, source: input.source, purpose: input.purpose, authorizationEffect: "NONE" }),
    });
    return { id: receipt.id, contentHash: frozen.contentHash, decision: input.assessment.assessment.decision };
}
/** Add only the missing review stage. Never rewrite existing stage settings,
 * recipients or templates, and never turn an existing won/lost stage into review.
 */
export async function applicationIntentStage(executor: ReceiptExecutor, decision: string) {
    if (decision === "compatible")
        return "inquiry";
    if (decision !== "review_required")
        throw new Error("ELIGIBILITY_INTENT_NOT_REVIEWABLE");
    const key = "eligibility_review";
    let [stage] = await executor.select().from(pipelineStagesTable).where(and(eq(pipelineStagesTable.entityType, "application"), eq(pipelineStagesTable.key, key))).limit(1);
    if (!stage) {
        const inserted = await executor.insert(pipelineStagesTable).values({
            entityType: "application", key, label: "Admission review", variant: "partial_won", color: "#EAB308",
            commissionFinanceStatus: "potential", serviceFeeFinanceStatus: "potential", sortOrder: 1,
            automaticMessage: null, automaticEmail: null,
        }).onConflictDoNothing().returning({ id: pipelineStagesTable.id });
        if (inserted.length)
            await executor.insert(auditLogsTable).values({
                userId: null, action: "create_eligibility_review_stage", resource: "pipeline_stage", resourceId: inserted[0].id,
                changes: JSON.stringify({ key, source: "application_eligibility", automaticMessage: false, automaticEmail: false }),
            });
        [stage] = await executor.select().from(pipelineStagesTable).where(and(eq(pipelineStagesTable.entityType, "application"), eq(pipelineStagesTable.key, key))).limit(1);
    }
    if (!stage || (stage.automaticMessage && stage.automaticMessage.enabled !== false) || (stage.automaticEmail && stage.automaticEmail.enabled !== false) || stage.isCaseClose || stage.autoCancelSiblingsOnWon || ["won", "lost", "none_finance"].includes(stage.variant ?? "")
        || stage.commissionFinanceStatus === "confirmed" || stage.serviceFeeFinanceStatus === "confirmed") {
        throw new ApplicationEligibilityError("ELIGIBILITY_REVIEW_STAGE_UNAVAILABLE");
    }
    return key;
}
