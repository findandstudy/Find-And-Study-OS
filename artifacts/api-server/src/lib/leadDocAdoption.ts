import { db, documentsTable, leadsTable, studentsTable } from "@workspace/db";
import { and, eq, isNull, sql } from "drizzle-orm";
import { eligibleIntakeDocument } from "./inbox/inboundDocumentPersistence";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

// This projection cannot assign ownership. An email or phone match is never
// authority to move a document, even within one branch.
export async function studentIntakeTypes(studentId: number) {
  const rows = await db.select({ type: documentsTable.type }).from(documentsTable)
    .where(and(eq(documentsTable.studentId, studentId), eligibleIntakeDocument()));
  return rows.map(row => row.type).filter(Boolean);
}

// Only the explicit conversion command owns this write. Both records and
// the branch must still match at the time of conversion.
export async function adoptConvertedLeadDocuments(tx: Tx, leadId: number, studentId: number) {
  const [pair] = await tx.select({id: leadsTable.id}).from(leadsTable)
    .innerJoin(studentsTable, and(eq(studentsTable.id, studentId),
      eq(studentsTable.branchId, leadsTable.branchId),
      sql`${studentsTable.agentId} is not distinct from ${leadsTable.agentId}`,
      isNull(studentsTable.deletedAt)))
    .where(and(eq(leadsTable.id,leadId),isNull(leadsTable.deletedAt),
      sql`(${leadsTable.convertedStudentId} is null or ${leadsTable.convertedStudentId}=${studentId})`,
      sql`exists (select 1 from branches b where b.id=${leadsTable.branchId} and b.archived_at is null for share)`))
    .for("update");
  if (!pair) throw new Error("Lead conversion scope changed");
  await tx.update(documentsTable).set({ studentId })
    .where(and(eq(documentsTable.leadId,leadId), isNull(documentsTable.studentId),
      isNull(documentsTable.applicationId),eligibleIntakeDocument()));
}
