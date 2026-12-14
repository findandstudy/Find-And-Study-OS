import { and, eq, sql } from "drizzle-orm";
import { db, portalLifecycleObservationsTable } from "@workspace/db";
import type { NormalizedPortalLifecycleObservation } from "./portalLifecycleObservation";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Target = {
  id: number; applicationId: number; studentId: number | null;
  adapterKey: string; universityKey: string; externalRef: string; workerId: string;
};
export type PortalStatusLease = Readonly<Target & {
  branchId: number; agencyId: number | null; universityId: number | null; targetHash: string | null;
}>;

// The provider call runs outside a transaction. Capture its exact subject
// beforehand and lock the same live relationship at every durable write.
async function portalTarget(executor: Tx | typeof db, target: Target, lock: boolean) {
  const result = await executor.execute<{ branch_id: number; agent_id: number | null; university_id: number | null; target_hash: string | null }>(sql`
    select a.branch_id, a.agent_id, a.university_id, ps.target_identity_sha256 as target_hash
    from portal_submissions ps
    join applications a on a.id = ps.application_id and a.deleted_at is null
    join students s on s.id = a.student_id and s.deleted_at is null and s.branch_id = a.branch_id
    join branches b on b.id = a.branch_id and b.archived_at is null
    where ps.id = ${target.id} and ps.application_id = ${target.applicationId}
      and ps.organization_id is null and ps.deleted_at is null and ps.status = 'submitted'
      and ps.status_check_suspended_at is null and s.agent_id is not distinct from a.agent_id
      and ps.student_id = s.id and s.id = ${target.studentId}
      and ps.adapter_key = ${target.adapterKey} and ps.university_key = ${target.universityKey}
      and ps.external_ref = ${target.externalRef} and btrim(ps.external_ref) <> ''
      and ps.status_check_locked_by = ${target.workerId}
      and ps.status_check_locked_at >= clock_timestamp() - interval '10 minutes'
      and ps.status_check_locked_at <= clock_timestamp()
      and (a.agent_id is null or exists (
        select 1 from agents ag join agent_branches ab on ab.agent_id = ag.id
        where ag.id = a.agent_id and ag.status = 'active' and ag.access_tier='full' and ag.deleted_at is null
        and ab.branch_id = a.branch_id
        and (ag.parent_agent_id is null or exists (
          select 1 from agents parent join agent_branches pb on pb.agent_id=parent.id
          where parent.id=ag.parent_agent_id and parent.status='active' and parent.access_tier='full' and parent.deleted_at is null
            and parent.parent_agent_id is null and pb.branch_id=a.branch_id
          ${lock ? sql`for share of parent, pb` : sql``}))
        ${lock ? sql`for share of ag, ab` : sql``}))
    ${lock ? sql`for update of ps, a for share of s, b` : sql``}`);
  const row = result.rows[0];
  if (!row) throw new Error("PORTAL_STATUS_CHECK_LEASE_LOST");
  return { branchId: row.branch_id, agencyId: row.agent_id, universityId: row.university_id, targetHash: row.target_hash };
}

export async function capturePortalStatusLease(target: Target): Promise<PortalStatusLease> {
  const { id, applicationId, studentId, adapterKey, universityKey, externalRef, workerId } = target;
  const key = { id, applicationId, studentId, adapterKey, universityKey, externalRef, workerId };
  return Object.freeze({ ...key, ...await portalTarget(db, key, false) });
}

export async function lockPortalStatusLease(tx: Tx, lease: PortalStatusLease,
  input: { submissionId: number; applicationId: number; adapterKey?: string }) {
  if (!lease || lease.id !== input.submissionId || lease.applicationId !== input.applicationId ||
      (input.adapterKey !== undefined && input.adapterKey !== lease.adapterKey)) {
    throw new Error("portal_observation_mismatch");
  }
  const current = await portalTarget(tx, lease, true);
  if (current.branchId !== lease.branchId || current.agencyId !== lease.agencyId ||
      current.universityId !== lease.universityId || current.targetHash !== lease.targetHash) throw new Error("PORTAL_STATUS_CHECK_LEASE_LOST");
}

export type RecordedPortalLifecycleObservation = {
  id: number;
  created: boolean;
};

/**
 * Appends one normalized portal observation. The database unique key makes
 * retries and overlapping pollers idempotent; the composite foreign key makes
 * cross-application attachment impossible.
 */
export async function recordPortalLifecycleObservation(
  observation: NormalizedPortalLifecycleObservation,
  lease: PortalStatusLease,
): Promise<RecordedPortalLifecycleObservation> {
  return db.transaction(async tx => {
    await lockPortalStatusLease(tx, lease, observation);
    return appendObservation(tx, observation);
  });
}

async function appendObservation(tx: Tx, observation: NormalizedPortalLifecycleObservation) {
  const [inserted] = await tx
    .insert(portalLifecycleObservationsTable)
    .values({
      submissionId: observation.submissionId,
      applicationId: observation.applicationId,
      adapterKey: observation.adapterKey,
      observationHash: observation.observationHash,
      rawStatus: observation.rawStatus,
      signal: observation.signal,
      disposition: observation.disposition,
      identityVerified: observation.identityVerified,
      identitySource: observation.identitySource,
      missingDocuments: observation.missingDocuments,
      evidence: observation.evidence,
      observedAt: observation.observedAt,
    })
    .onConflictDoNothing({
      target: [
        portalLifecycleObservationsTable.submissionId,
        portalLifecycleObservationsTable.observationHash,
      ],
    })
    .returning({ id: portalLifecycleObservationsTable.id });
  if (inserted) return { id: inserted.id, created: true };

  const [existing] = await tx
    .select({ id: portalLifecycleObservationsTable.id })
    .from(portalLifecycleObservationsTable)
    .where(
      and(
        eq(portalLifecycleObservationsTable.applicationId, observation.applicationId),
        eq(portalLifecycleObservationsTable.adapterKey, observation.adapterKey),
        eq(portalLifecycleObservationsTable.identityVerified, observation.identityVerified),
        eq(
          portalLifecycleObservationsTable.submissionId,
          observation.submissionId,
        ),
        eq(
          portalLifecycleObservationsTable.observationHash,
          observation.observationHash,
        ),
      ),
    )
    .limit(1);
  if (!existing) throw new Error("portal_lifecycle_observation_dedup_failed");
  return { id: existing.id, created: false };
}
