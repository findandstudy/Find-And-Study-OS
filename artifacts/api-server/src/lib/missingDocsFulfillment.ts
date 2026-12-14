import {
  db, applicationStageDocumentsTable, applicationsTable, pipelineStagesTable, auditLogsTable,
  documentsTable, applicationPassportRenewalsTable,
} from "@workspace/db";
import { and, eq, isNull, sql, inArray } from "drizzle-orm";
import { areEquivalentDocTypes } from "@workspace/doc-equivalence";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

// A response always points to a documents.id, never to the stage table's
// independent id sequence. Removing or rejecting an unapproved response
// must allow a replacement without reopening completed requests.
export async function releaseOpenDocumentResponses(tx: Tx, applicationId: number, documentIds: number[]) {
  if (!documentIds.length) return;
  await tx.update(applicationStageDocumentsTable).set({ respondedAt: null, respondedDocumentId: null })
    .where(and(eq(applicationStageDocumentsTable.applicationId, applicationId),
      eq(applicationStageDocumentsTable.isMissingDocNote, true), isNull(applicationStageDocumentsTable.fulfilledAt),
      inArray(applicationStageDocumentsTable.respondedDocumentId, documentIds)));
}

// Both single and bulk transitions recheck the locked application's current
// source and its configured waiting stage. A generic stage upload can also
// target a future stage directly, without an explicit request.
export async function waitingForDocumentApproval(tx: Tx, applicationId: number, targetStage: string) {
  const check = await tx.execute(sql`
    SELECT 1 FROM applications a
    WHERE a.id=${applicationId} AND a.deleted_at IS NULL AND a.stage<>${targetStage}
      AND (
        EXISTS (SELECT 1 FROM application_stage_documents n
          WHERE n.application_id=a.id AND n.is_missing_doc_note AND n.fulfilled_at IS NULL
            AND n.responded_at IS NOT NULL
            AND (n.stage=a.stage OR n.action_target_stage_key=a.stage OR n.stage=${targetStage}))
        OR EXISTS (SELECT 1 FROM application_stage_documents f
          JOIN documents d ON d.source_stage_document_id=f.id AND d.application_id=a.id AND d.student_id=a.student_id
          WHERE f.application_id=a.id AND f.stage=${targetStage} AND NOT f.is_missing_doc_note
            AND d.deleted_at IS NULL AND d.status='pending')
      ) LIMIT 1`);
  return check.rows.length > 0;
}

// Called only in the same transaction as the verified insert or review.
// The caller holds the current documents.verify grant and the subject locks.
// Do not accept a queued upload or a caller-provided type as approval.
export async function handleMissingDocFulfillment(
  tx: Tx, applicationId: number, studentId: number, documentId: number, triggerUserId: number,
): Promise<void> {
  const [app] = await tx.select({ stage: applicationsTable.stage, branchId: applicationsTable.branchId })
    .from(applicationsTable).where(and(eq(applicationsTable.id, applicationId),
      eq(applicationsTable.studentId, studentId), isNull(applicationsTable.deletedAt))).for("update");
  if (!app?.branchId) return;
  const [evidence] = await tx.select({ type: documentsTable.type }).from(documentsTable)
    .where(and(eq(documentsTable.id, documentId), eq(documentsTable.applicationId, applicationId),
      eq(documentsTable.studentId, studentId), eq(documentsTable.status, "approved"),
      eq(documentsTable.reviewedBy, triggerUserId), isNull(documentsTable.deletedAt),
      sql`coalesce(nullif(${documentsTable.fileKey}, ''), nullif(${documentsTable.fileUrl}, ''), nullif(${documentsTable.fileData}, '')) IS NOT NULL`
    )).for("share");
  if (!evidence) return;

  const openRequests = await tx.select({
    id: applicationStageDocumentsTable.id, stage: applicationStageDocumentsTable.stage,
    fileName: applicationStageDocumentsTable.fileName, isCustom: applicationStageDocumentsTable.isCustom,
    response: applicationStageDocumentsTable.respondedDocumentId,
    actionTargetStageKey: applicationStageDocumentsTable.actionTargetStageKey,
  }).from(applicationStageDocumentsTable).where(and(
    eq(applicationStageDocumentsTable.applicationId, applicationId),
    eq(applicationStageDocumentsTable.isMissingDocNote, true),
    isNull(applicationStageDocumentsTable.fulfilledAt),
  )).orderBy(applicationStageDocumentsTable.id).for("update");

  const matchedIds: number[] = [];
  const affectedStages = new Set<string>();
  const waitingStageBySource = new Map<string, string | null>();
  for (const r of openRequests) {
    // An approval must never consume another pending response. Free text
    // requests are resolved only by the exact file linked to that note.
    if (r.response != null && r.response !== documentId) continue;
    if (r.isCustom ? r.response !== documentId : !areEquivalentDocTypes(r.fileName, evidence.type)) continue;
    matchedIds.push(r.id);
    affectedStages.add(r.stage);
    waitingStageBySource.set(r.stage, r.actionTargetStageKey || null);
  }
  if (!matchedIds.length) return;
  const now = new Date();
  await tx.update(applicationStageDocumentsTable).set({
    fulfilledAt: now, respondedDocumentId: documentId,
    respondedAt: sql`coalesce(${applicationStageDocumentsTable.respondedAt}, now())`,
  }).where(and(eq(applicationStageDocumentsTable.applicationId, applicationId),
    isNull(applicationStageDocumentsTable.fulfilledAt), inArray(applicationStageDocumentsTable.id, matchedIds)));
  await tx.insert(auditLogsTable).values({
    userId: triggerUserId, action: "approved_missing_document_response", resource: "application", resourceId: applicationId,
    changes: JSON.stringify({ branchId: app.branchId, studentId, documentId, requestIds: matchedIds }),
  });
  const [renewal] = await tx.select({ id: applicationPassportRenewalsTable.applicationId })
    .from(applicationPassportRenewalsTable).where(and(eq(applicationPassportRenewalsTable.applicationId, applicationId),
      isNull(applicationPassportRenewalsTable.resolvedAt))).limit(1);
  if (renewal) return;

  for (const sourceStageKey of affectedStages) {
    const stillOpen = await tx
      .select({ id: applicationStageDocumentsTable.id })
      .from(applicationStageDocumentsTable)
      .where(and(
        eq(applicationStageDocumentsTable.applicationId, applicationId),
        eq(applicationStageDocumentsTable.stage, sourceStageKey),
        eq(applicationStageDocumentsTable.isMissingDocNote, true),
        isNull(applicationStageDocumentsTable.fulfilledAt),
      ))
      .limit(1);
    if (stillOpen.length > 0) continue;

    const [sourceStageRow] = await tx
      .select({
        id: pipelineStagesTable.id,
        sortOrder: pipelineStagesTable.sortOrder,
        // The physical column keeps its legacy name, but now represents
        // the generic completion target of the source stage.
        targetId: pipelineStagesTable.missingDocsFulfilledTargetStageId,
      })
      .from(pipelineStagesTable)
      .where(and(
        eq(pipelineStagesTable.entityType, "application"),
        eq(pipelineStagesTable.key, sourceStageKey),
      )).for("share");
    if (!sourceStageRow?.targetId) continue;

    const [targetStageRow] = await tx
      .select({ key: pipelineStagesTable.key })
      .from(pipelineStagesTable)
      .where(and(eq(pipelineStagesTable.id, sourceStageRow.targetId), eq(pipelineStagesTable.entityType, "application"))).for("share");
    if (!targetStageRow) continue;

    // Already at target? Nothing to advance.
    if (app.stage === targetStageRow.key) continue;

    // Strict gate: auto-advance only fires when the application is
    // CURRENTLY at the source stage (no waiting stage configured on
    // the missing-docs action) OR at the exact "waiting" stage the
    // action moved the app to when the request was created (snapshot
    // stored on each row as `actionTargetStageKey`). Never advances
    // from unrelated stages.
    const waitingStageKey = waitingStageBySource.get(sourceStageKey) ?? null;
    const isAtSource = app.stage === sourceStageKey;
    const isAtWaiting = !!waitingStageKey && app.stage === waitingStageKey;
    if (!isAtSource && !isAtWaiting) continue;

    await tx.update(applicationsTable)
      .set({ stage: targetStageRow.key, updatedAt: new Date() })
      .where(eq(applicationsTable.id, applicationId));

    await tx.insert(auditLogsTable).values({
      userId: triggerUserId,
      action: "auto_stage_advance_missing_docs_fulfilled",
      resource: "application",
      resourceId: applicationId,
      changes: JSON.stringify({
        branchId: app.branchId, documentId, studentId,
        fromStage: app.stage,
        sourceStage: sourceStageKey,
        toStage: targetStageRow.key,
        fulfilledCount: matchedIds.length,
      }),
      ipAddress: null,
    });
    break;
  }
}
