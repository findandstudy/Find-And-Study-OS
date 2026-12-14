import { and, eq, isNull, sql } from "drizzle-orm";
import { applicationsTable as app, branchesTable as office, db, portalSubmissionsTable as job,
  studentsTable as student, portalUniversitiesTable as portal } from "@workspace/db";
import type { ClaimedSubmission } from "./queue.js";
import type { PortalPartnerVerificationBinding as Binding } from "./partnerVerification.js";

// claimNextWithLaneLease returns the pre-UPDATE row. Attempts is incremented by the
// claim; locked_at is a heartbeat, so it cannot serve as a stable lease generation.
export async function requirePortalWorkerScope(
  claim: ClaimedSubmission, workerId: string, binding: Binding, prior?: string,
): Promise<string> {
  const [row] = await db.select({
    studentRevision: sql<string>`students.xmin::text`,
    applicationRevision: sql<string>`applications.xmin::text`,
    generation: portal.verificationGeneration,
    documentRevisions: sql<string>`(select coalesce(string_agg(d.id::text || '/' || d.xmin::text, ',' order by d.id),'')
      from documents d where d.student_id = students.id and d.deleted_at is null
      and (d.application_id is null or d.application_id = applications.id))`,
  }).from(job)
    .innerJoin(app, eq(app.id, job.applicationId))
    .innerJoin(student, and(eq(student.id, job.studentId), eq(student.id, app.studentId)))
    .innerJoin(office, and(eq(office.id, student.branchId), eq(office.id, app.branchId)))
    .innerJoin(portal, eq(portal.id, binding.portalUniversityId))
    .where(and(
      eq(job.id, claim.id), eq(job.applicationId, claim.applicationId), eq(job.studentId, claim.studentId),
      eq(job.status, "running"), eq(job.lockedBy, workerId), eq(job.attempts, claim.attempts + 1),
      eq(job.mode, claim.mode), eq(job.universityKey, claim.universityKey),
      isNull(job.deletedAt), isNull(job.organizationId), isNull(job.providerCommittedAt),
      isNull(student.deletedAt), isNull(app.deletedAt), isNull(office.archivedAt),
      eq(portal.isActive, true), isNull(portal.deletedAt), eq(portal.adapterKey, binding.adapterKey),
      eq(portal.universityKey, binding.universityKey), eq(portal.verificationGeneration, binding.verificationGeneration),
      sql`${job.adapterKey} is not distinct from ${claim.adapterKey}`,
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
