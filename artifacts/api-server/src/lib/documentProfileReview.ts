import { db, studentsTable, documentsTable, documentProfileReviewsTable, auditLogsTable } from "@workspace/db";
import { and, eq, isNull, sql } from "drizzle-orm";
import { isEducationTriggerDocType } from "./educationExtraction";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Called only after the containing command authorizes the document/student.
 * Records work for the current student owner; does not read bytes, call AI or write profile facts. */
export async function requestDocumentProfileReview(tx: Tx, studentId: number, documentId: number, actorUserId: number | null): Promise<number | null> {
  const [binding] = await tx.select({ id: documentsTable.id,
    hasContent: sql<boolean>`(NULLIF(${documentsTable.fileKey},'') IS NOT NULL OR NULLIF(${documentsTable.fileUrl},'') IS NOT NULL OR length(${documentsTable.fileData})>0)`,
  }).from(documentsTable)
    .innerJoin(studentsTable, and(eq(studentsTable.id, documentsTable.studentId), isNull(studentsTable.deletedAt)))
    .where(and(eq(documentsTable.id, documentId), eq(documentsTable.studentId, studentId), isNull(documentsTable.deletedAt))).for("share");
  if (!binding?.hasContent) return null;
  const [created] = await tx.insert(documentProfileReviewsTable).values({ studentId, documentId, requestedBy: actorUserId })
    .onConflictDoNothing().returning();
  if (!created) {
    const [existing] = await tx.select({ id: documentProfileReviewsTable.id }).from(documentProfileReviewsTable)
      .where(and(eq(documentProfileReviewsTable.studentId, studentId), eq(documentProfileReviewsTable.documentId, documentId)));
    return existing?.id ?? null;
  }
  await tx.insert(auditLogsTable).values({ userId: actorUserId, action: "document_profile_review_requested", resource: "student",
    resourceId: studentId, changes: JSON.stringify({ requestId: created.id, documentId, consent: false, profileUpdated: false }) });
  return created.id;
}

export async function requestStudentEducationReview(tx: Tx, studentId: number, actorUserId: number | null,
  expectedBindings?:{agentId:number|null;assignedToId:number|null;branchId:number|null;userId:number|null}): Promise<number> {
  if(expectedBindings){
    const [current]=await tx.select({agentId:studentsTable.agentId,assignedToId:studentsTable.assignedToId,branchId:studentsTable.branchId,userId:studentsTable.userId})
      .from(studentsTable).where(and(eq(studentsTable.id,studentId),isNull(studentsTable.deletedAt))).for("share");
    if(!current||(["agentId","assignedToId","branchId","userId"] as const).some(key=>current[key]!==expectedBindings[key]))throw new Error("INTAKE_REFRESH_REQUIRED");
  }
  const docs = await tx.select({ id: documentsTable.id, type: documentsTable.type }).from(documentsTable)
    .where(and(eq(documentsTable.studentId, studentId), isNull(documentsTable.deletedAt)));
  let count = 0;
  for (const doc of docs) {
    if (isEducationTriggerDocType(doc.type) && await requestDocumentProfileReview(tx, studentId, doc.id, actorUserId)) count++;
  }
  return count;
}
