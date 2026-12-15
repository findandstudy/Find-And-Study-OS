import { and, eq, exists, isNull, sql } from "drizzle-orm";
import { applicationsTable as app, branchesTable as office, db, portalSubmissionsTable as job,
  studentsTable as student, portalUniversitiesTable as portal } from "@workspace/db";
import { claimApplicationTarget, type ClaimedSubmission } from "./queue.js";
import { getPortalExecutionVerification, samePortalPartnerVerificationBinding,
  type PortalPartnerVerificationBinding as Binding } from "./partnerVerification.js";
import { resolveAdapterKey } from "./resolveAdapter.js";
import { requireApprovedPortalDocuments } from "./mandatoryDocuments.js";

// A check belongs to a single target. It cannot be replaced with an
// empty callback or reused to promote a diagnostic run to a submission.
type ScopeCheck = () => Promise<void>;
interface BoundTarget {
  applicationId: number;
  submissionId?: number;
  universityKey: string;
  adapterKey: string;
  mode: "dry" | "real";
}
const verified = new WeakMap<ScopeCheck, BoundTarget>();

export async function verifyPortalOperation(check: ScopeCheck | undefined, expected: Partial<BoundTarget>) {
  const target = check && verified.get(check);
  if (!check || !target || !Object.keys(expected).length ||
      (Object.keys(expected) as (keyof BoundTarget)[]).some(key => expected[key] !== target[key]))
    throw new Error("PORTAL_EXECUTION_SCOPE_REQUIRED");
  await check();
}

// Every queue consumer, including a targeted retry, must own the same lease
// and use the same verified account through profile, login and submit.
export async function bindPortalExecution(
  claim: ClaimedSubmission, workerId: string, binding: Binding, mode: "dry" | "real" = claim.mode,
) {
  if (mode === "real" && claim.mode !== "real") throw new Error("PORTAL_MODE_CHANGED");
  const revision = await requirePortalWorkerScope(claim, workerId, binding);
  async function revalidateWorker() {
    const {adapterKey, routedVia} = await resolveAdapterKey(claim.universityKey);
    const universityKey = routedVia ?? claim.universityKey;
    if (universityKey !== binding.universityKey || adapterKey !== binding.adapterKey)
      throw new Error("PORTAL_TARGET_CHANGED");
    const current = await getPortalExecutionVerification({ universityKey, adapterKey });
    if (!current?.testLoginPassed || !samePortalPartnerVerificationBinding(binding, current.binding) ||
        (mode === "dry" ? !current.binding?.strictDryRunCapable : !current.strictDryRunPassed)) {
      throw new Error("PORTAL_VERIFICATION_CHANGED");
    }
    await requireApprovedPortalDocuments(claim.applicationId);
    await requirePortalWorkerScope(claim, workerId, binding, revision);
  }
  await revalidateWorker();
  verified.set(revalidateWorker, {applicationId:claim.applicationId, submissionId:claim.id,
    universityKey:claim.universityKey, adapterKey:binding.adapterKey, mode});
  return revalidateWorker;
}

// claimNextWithLaneLease returns the pre-UPDATE row. Attempts is incremented by the
// claim; locked_at is a heartbeat, so it cannot serve as a stable lease generation.
export async function requirePortalWorkerScope(
  claim: ClaimedSubmission, workerId: string, binding: Binding, prior?: string,
): Promise<string> {
  return validateProfileTarget(claim.applicationId, binding, prior, {claim, workerId});
}

// A local diagnostic has no queue lease and may only use a verified *dry*
// adapter. It still needs the same student, agency and catalogue checks.
export async function bindDiagnosticDryRun(applicationId: number, universityKey: string, binding: Binding) {
  const revision = await validateProfileTarget(applicationId, binding);
  async function revalidateWorker() {
    const {adapterKey, routedVia} = await resolveAdapterKey(universityKey);
    if (adapterKey !== binding.adapterKey || (routedVia ?? universityKey) !== binding.universityKey)
      throw new Error("PORTAL_TARGET_CHANGED");
    const state = await getPortalExecutionVerification({universityKey: binding.universityKey, adapterKey});
    if (!state?.testLoginPassed || !state.binding?.strictDryRunCapable ||
        !samePortalPartnerVerificationBinding(binding, state.binding)) throw new Error("PORTAL_VERIFICATION_CHANGED");
    await requireApprovedPortalDocuments(applicationId);
    await validateProfileTarget(applicationId, binding, revision);
  }
  await revalidateWorker();
  verified.set(revalidateWorker, {applicationId, universityKey, adapterKey:binding.adapterKey, mode:"dry"});
  return revalidateWorker;
}

async function validateProfileTarget(
  applicationId: number, binding: Binding, prior?: string,
  lease?: {claim: ClaimedSubmission; workerId: string},
): Promise<string> {
  const leaseCondition = lease && (() => {
    const {claim, workerId} = lease;
    return exists(db.select({id:job.id}).from(job).where(and(
      eq(job.studentId, app.studentId), eq(job.applicationId, app.id),
      eq(job.id, claim.id), eq(job.applicationId, claim.applicationId), eq(job.studentId, claim.studentId),
      eq(job.status, "running"), eq(job.lockedBy, workerId), eq(job.attempts, claim.attempts + 1),
      eq(job.mode, claim.mode), eq(job.universityKey, claim.universityKey),
      eq(job.submissionAction, "submit"), eq(job.submissionAction, claim.submissionAction),
      sql`${job.targetIdentitySha256} is not distinct from ${claim.targetIdentitySha256}`,
      sql`${job.enqueuedBy} is not distinct from ${claim.enqueuedBy}`,
      sql`(select ${sql.raw(claimApplicationTarget)} from applications a where a.id=${claim.applicationId}) = ${claim.applicationTarget}`,
      isNull(job.deletedAt), isNull(job.organizationId), isNull(job.providerCommittedAt),
      sql`${job.adapterKey} is not distinct from ${claim.adapterKey}`,
    )));
  })();
  const [row] = await db.select({
    studentRevision: sql<string>`students.xmin::text`,
    applicationRevision: sql<string>`applications.xmin::text`,
    generation: portal.verificationGeneration,
    documentRevisions: sql<string>`(select coalesce(string_agg(d.id::text || '/' || d.xmin::text, ',' order by d.id),'')
      from documents d where d.student_id = students.id and d.deleted_at is null
      and (d.application_id is null or d.application_id = applications.id))`,
  }).from(app)
    .innerJoin(student, eq(student.id, app.studentId))
    .innerJoin(office, and(eq(office.id, student.branchId), eq(office.id, app.branchId)))
    .innerJoin(portal, eq(portal.id, binding.portalUniversityId))
    .where(and(
      eq(app.id, applicationId), leaseCondition,
      isNull(student.deletedAt), isNull(app.deletedAt), isNull(office.archivedAt),
      eq(portal.isActive, true), isNull(portal.deletedAt), eq(portal.adapterKey, binding.adapterKey),
      eq(portal.universityKey, binding.universityKey), eq(portal.verificationGeneration, binding.verificationGeneration),
      sql`${student.agentId} is not distinct from ${app.agentId}`,
      sql`(${student.agentId} is null or exists (
        select 1 from agents a join agent_branches ab on ab.agent_id=a.id and ab.branch_id=${office.id}
        where a.id=${student.agentId} and a.deleted_at is null and a.status='active' and a.access_tier='full'
          and (a.parent_agent_id is null or exists (
            select 1 from agents parent join agent_branches pb on pb.agent_id=parent.id and pb.branch_id=ab.branch_id
            where parent.id=a.parent_agent_id and parent.parent_agent_id is null and parent.deleted_at is null
              and parent.status='active' and parent.access_tier='full'))))`,
      sql`((${portal.isMultiPortal} is false and ${portal.crmUniversityId}=${app.universityId})
        or (${portal.isMultiPortal} is true and exists (
          select 1 from portal_account_universities m where m.portal_key=${portal.universityKey}
            and m.catalog_university_id=${app.universityId} and m.enabled is true)))`,
    ));
  if (!row || (prior !== undefined && JSON.stringify(row) !== prior)) throw new Error("PORTAL_TARGET_CHANGED");
  return JSON.stringify(row);
}
