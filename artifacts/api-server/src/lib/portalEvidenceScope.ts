import type { Request } from "express";
import { db, documentsTable as docs, studentsTable as students } from "@workspace/db";
import { and, eq, isNull, ne, or } from "drizzle-orm";
import { lockDocumentSubjects } from "./documentWriteScope";
import { lockIntakeActor, lockWriteActor, WriteAuthorityChanged } from "./writeAuthority";
import { lockQueueTarget, portalQueueTarget } from "./portalQueueScope";

export type EvidenceTx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type QueueTarget = NonNullable<Awaited<ReturnType<typeof portalQueueTarget>>>;
export type DraftEvidence = { draft: "applications" | "course_finder"; request: Request };
export type ApplicationEvidence = { target: QueueTarget; request: Request | "automatic" };
export type EvidenceContext = DraftEvidence | ApplicationEvidence;

export async function applicationEvidence(applicationId: number, authority?: ApplicationEvidence | Request): Promise<ApplicationEvidence> {
  if (!authority) throw new WriteAuthorityChanged();
  if ("target" in authority) {
    if (authority.target.id !== applicationId) throw new WriteAuthorityChanged();
    return authority;
  }
  const target = await portalQueueTarget(applicationId, authority);
  if (!target) throw new WriteAuthorityChanged();
  return { target, request: authority };
}

// A caller's numeric ID is attribution only. Recheck the current enrollment,
// assignment and direct session in the transaction that records a review.
// An automatic event has no personal grants and must retain its original target.
export async function withPortalEvidence<T>(
  input: {studentId: number; actorUserId: number | null; authority?: EvidenceContext},
  run: (tx: EvidenceTx, applicationId: number | null, branchId: number) => Promise<T>,
): Promise<T> {
  const {authority, studentId, actorUserId} = input;
  if (!authority || !Number.isSafeInteger(studentId) || studentId <= 0) throw new WriteAuthorityChanged();
  const req = authority.request;
  if (req !== "automatic" && (!req.user || req.impersonatedSession || req.user.id !== actorUserId)) {
    throw new WriteAuthorityChanged();
  }
  return db.transaction(async tx => {
    if ("target" in authority) {
      const {target} = authority;
      if (target.studentId !== studentId || !target.branchId) throw new WriteAuthorityChanged();
      await lockQueueTarget(tx, target, authority.request);
      return run(tx, target.id, target.branchId);
    }
    const request = authority.request;
    await lockIntakeActor(tx, request, authority.draft);
    // Tokens can submit applications but cannot request a profile change.
    const grants = await lockWriteActor(tx, request, []);
    const [subject] = await tx.select({
      userId: students.userId, agentId: students.agentId, assignedToId: students.assignedToId, branchId: students.branchId,
    }).from(students).where(and(eq(students.id, studentId), isNull(students.deletedAt))).for("share");
    if (!subject?.branchId) throw new WriteAuthorityChanged();
    await lockDocumentSubjects(tx, request, grants, [subject]);
    return run(tx, null, subject.branchId);
  });
}

// Do not reuse another application's evidence, even for the same student.
export function portalEvidencePredicate(studentId: number, applicationId: number | null) {
  return and(eq(docs.studentId, studentId), isNull(docs.deletedAt), ne(docs.status, "rejected"),
    applicationId == null ? isNull(docs.applicationId) : or(isNull(docs.applicationId), eq(docs.applicationId, applicationId)));
}
