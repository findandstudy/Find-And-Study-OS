/**
 * stageWriteback.ts — applies the 4 writeback rules after a submission run.
 *
 * Rule 1: submitted=true       → portal_submissions.status='submitted'
 *                                 application.stage='awaiting_offer_letter'
 * Rule 2: programMissing=true  → portal_submissions.status='program_missing'
 *                                 application.stage='documents'
 * Rule 3: alreadyExists=true   → portal_submissions.status='already_exists'
 *                                 application.stage='already_registered'
 * Rule 4: programFull=true    → portal_submissions.status='program_full'
 *                                 portal_submissions.meta={requestedProgram,
 *                                 openPrograms, reason, detectedAt}
 *                                 Altınbaş only: application.stage='quota_full'
 *                                 Other adapters: application stage unchanged
 * Rule 5: error / none matched → portal_submissions.status='failed'
 *                                 application stage unchanged (stays in Inquiry)
 *
 * Stage changes are BEST-EFFORT: if the target pipeline stage key does not
 * exist in the pipeline_stages table the application is left untouched.
 */

import {
  db,
  portalSubmissionsTable,
  applicationsTable,
  pipelineStagesTable,
} from "@workspace/db";
import { claimApplicationTarget, type ClaimedSubmission } from "./queue.js";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { RunResult } from "./runner.js";
import type { PortalRunEvidence } from "./portalEvidence.js";
import {
  resolveWritebackError,
  resolveWritebackTarget,
} from "./stageWritebackTarget.js";
import { planUniversityApplicationIdSync } from "@workspace/portal-adapters";
import { syncApplicationFinance } from "./applicationFinanceSync.js";

// ---------------------------------------------------------------------------
// writebackResult
// ---------------------------------------------------------------------------

/**
 * Updates portal_submissions and (best-effort) the application stage.
 *
 * The queue returns the row BEFORE incrementing attempts. A worker id alone
 * does not distinguish two retries handled by the same process.
 */
export async function writebackResult(
  claim: ClaimedSubmission,
  workerId: string,
  runResult: RunResult | null,
  errorMessage?: string,
  failureEvidence?: PortalRunEvidence | null,
): Promise<void> {
  const submissionId = claim.id;
  if (!workerId || !Number.isSafeInteger(claim.attempts) || claim.attempts < 0) {
    throw new Error("PORTAL_SUBMISSION_LEASE_LOST");
  }
  const job = portalSubmissionsTable;
  const lease = and(
    eq(job.id, submissionId), eq(job.applicationId, claim.applicationId), eq(job.studentId, claim.studentId),
    eq(job.status, "running"), eq(job.lockedBy, workerId), eq(job.attempts, claim.attempts + 1),
    eq(job.mode, claim.mode), eq(job.universityKey, claim.universityKey),
    eq(job.submissionAction, "submit"), eq(job.submissionAction, claim.submissionAction),
    sql`${job.targetIdentitySha256} is not distinct from ${claim.targetIdentitySha256}`,
    sql`${job.adapterKey} is not distinct from ${claim.adapterKey}`,
    sql`${job.enqueuedBy} is not distinct from ${claim.enqueuedBy}`,
    isNull(job.organizationId), isNull(job.deletedAt), isNull(job.providerCommittedAt),
  );
  const result = runResult?.result ?? null;
  // ----- 1. Load submission to get applicationId --------------------------
  const [sub] = await db
    .select({
      id:                  portalSubmissionsTable.id,
      applicationId:       portalSubmissionsTable.applicationId,
      mode:                portalSubmissionsTable.mode,
      submissionAction:    portalSubmissionsTable.submissionAction,
      providerCommittedAt: portalSubmissionsTable.providerCommittedAt,
    })
    .from(portalSubmissionsTable)
    .where(lease);

  if (!sub) {
    throw new Error("PORTAL_SUBMISSION_LEASE_LOST");
  }
  const { submissionStatus, stageKey } = resolveWritebackTarget(
    result,
    { ...runResult?.meta, dryRun: sub.mode !== "real" || runResult?.meta.dryRun === true },
  );

  // A provider commitment is deliberately separate from the mutable local
  // status enum. Dry runs never set it. Once set, migration 0095 makes the
  // timestamp immutable and its partial unique index prevents another REAL
  // submit intent for the same canonical application target from also being
  // recorded as provider-committed.
  const providerCommitted =
    sub.mode === "real" &&
    sub.submissionAction === "submit" &&
    (submissionStatus === "submitted" || submissionStatus === "already_exists");

  // ----- 2. Update portal_submissions -------------------------------------
  // Compare again at the write. Only the winning attempt may project its result.
  const updated = await db
    .update(portalSubmissionsTable)
    .set({
      status:         submissionStatus,
      resultJson:     runResult
                        ? {
                            ...runResult.meta,
                            result: runResult.result,
                            ...(runResult.portalEvidence
                              ? { portalEvidence: runResult.portalEvidence }
                              : {}),
                          }
                        : {
                            error: errorMessage ?? "unknown error",
                            ...(failureEvidence
                              ? { portalEvidence: failureEvidence }
                              : {}),
                          },
      screenshotUrls: runResult?.screenshotUrls ?? [],
      // Persist the portal-assigned reference (e.g. Topkapı success-page uuid)
      // only when present so a later non-submitted run never clobbers it.
      ...(!result?.blockedReason && result?.externalRef ? { externalRef: result.externalRef } : {}),
      ...(providerCommitted && sub.providerCommittedAt === null
        ? { providerCommittedAt: new Date() }
        : {}),
      // Structured quota-full context (Phase 2) → meta jsonb. Only set on
      // programFull so other flows never clobber the meta column.
      ...(submissionStatus === "program_full"
        ? {
            meta: {
              requestedProgram: result?.requestedProgram,
              openPrograms:     result?.openPrograms,
              reason:           "Kontenjan dolu",
              detectedAt:       new Date().toISOString(),
            },
          }
        : {}),
      // Program-not-in-dropdown context → meta jsonb. Only set when the dropdown
      // was reached (availablePrograms non-empty) so the orchestrator can
      // supersede; other flows never clobber the meta column.
      ...(submissionStatus === "program_missing" && result?.programMissing &&
      result.resolution === "not_in_dropdown" &&
      (result.availablePrograms?.length ?? 0) > 0
        ? {
            meta: {
              requestedProgram:  result.requestedProgram,
              availablePrograms: result.availablePrograms,
              resolution:        "not_in_dropdown",
              reason:            "Program portalda bulunamadı",
              detectedAt:        new Date().toISOString(),
            },
          }
        : {}),
      // Exclusive-region context → meta jsonb. Only set on exclusiveRegion so
      // other flows never clobber the meta column.
      ...(result?.exclusiveRegion
        ? {
            meta: {
              reason:          "Exclusive bölge",
              exclusiveAgency: result.exclusiveAgency ?? null,
              detectedAt:      new Date().toISOString(),
            },
          }
        : {}),
      // Non-SIT-member skip context → meta jsonb. Reuses the exclusive_region
      // status (no migration) but records the true reason so it is not confused
      // with a nationality exclusion. Only set on skippedNotMember.
      ...(result?.skippedNotMember
        ? {
            meta: {
              reason:     "SIT üyesi değil",
              routeTo:    result.routeTo ?? "direct",
              detectedAt: new Date().toISOString(),
            },
          }
        : {}),
      error:          resolveWritebackError(
                        result,
                        submissionStatus,
                        errorMessage,
                      ),
      lockedAt:       null,
      lockedBy:       null,
      updatedAt:      new Date(),
    })
    .where(and(lease, eq(job.submissionAction, sub.submissionAction)))
    .returning({ revision: sql<string>`xmin::text` });

  if (!updated.length) throw new Error("PORTAL_SUBMISSION_LEASE_LOST");

  // Keep the provider receipt even when the local projection cannot proceed.
  // The application, student, branch and winning queue revision must still
  // agree. Never start a new provider request to recover a projection failure.
  if (sub.mode !== "real" || !sub.applicationId || (!stageKey && !result?.verifiedApplicationNumber)) return;
  const applicationId = sub.applicationId;
  try {
    await db.transaction(async tx => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(74021, ${applicationId})`);
      const linked = await tx.execute(sql`
        select a.id from applications a
        join students s on s.id=a.student_id and s.deleted_at is null
        join branches b on b.id=s.branch_id and b.id=a.branch_id and b.archived_at is null
        join portal_submissions p on p.application_id=a.id and p.student_id=s.id
        where p.id=${submissionId} and p.xmin::text=${updated[0].revision}
          and a.id=${applicationId} and s.id=${claim.studentId} and a.deleted_at is null
          and ${sql.raw(claimApplicationTarget)} = ${claim.applicationTarget}
          and a.agent_id is not distinct from s.agent_id
          and (a.agent_id is null or exists (
            select 1 from agents ag join agent_branches ab on ab.agent_id=ag.id and ab.branch_id=b.id
            where ag.id=a.agent_id and ag.deleted_at is null and ag.status='active' and ag.access_tier='full'
              and (ag.parent_agent_id is null or exists (
                select 1 from agents parent join agent_branches pb on pb.agent_id=parent.id and pb.branch_id=b.id
                where parent.id=ag.parent_agent_id and parent.parent_agent_id is null and parent.deleted_at is null
                  and parent.status='active' and parent.access_tier='full' for share of parent,pb))
            for share of ag,ab))
        for update of a for share of s,b,p`);
      if (linked.rows.length !== 1) throw new Error("PORTAL_TARGET_CHANGED");

      if ((submissionStatus === "submitted" || submissionStatus === "already_exists") &&
          result?.verifiedApplicationNumber) {
        const [application] = await tx.select({
          universityApplicationId: applicationsTable.universityApplicationId,
        }).from(applicationsTable).where(eq(applicationsTable.id, applicationId));
        const plan = planUniversityApplicationIdSync(
          application.universityApplicationId, result.verifiedApplicationNumber,
        );
        if (plan.action === "set") {
          await tx.update(applicationsTable)
            .set({ universityApplicationId: plan.value, updatedAt: new Date() })
            .where(and(eq(applicationsTable.id, applicationId),
              sql`nullif(btrim(${applicationsTable.universityApplicationId}), '') is null`));
        }
      }
      if (!stageKey) return;
      const [stage] = await tx.select({ key: pipelineStagesTable.key }).from(pipelineStagesTable)
        .where(and(eq(pipelineStagesTable.entityType, "application"), eq(pipelineStagesTable.key, stageKey)))
        .for("share");
      if (!stage) {
        console.warn(`[writeback] Submission #${submissionId}: target stage not configured`);
        return;
      }
      await tx.update(applicationsTable).set({ stage: stageKey, updatedAt: new Date() })
        .where(eq(applicationsTable.id, applicationId));
      await syncApplicationFinance(applicationId, tx);
    });
  } catch {
    console.error(`[writeback] Submission #${submissionId}: local reconciliation required`);
    throw new Error("PORTAL_PROJECTION_RECONCILIATION_REQUIRED");
  }
}
