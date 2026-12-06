import { and, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { db, documentsTable, studentVerifiedSatScoresTable } from "@workspace/db";
import { validSatTotal } from "./onboardingAdmissionRules";

type ReadExecutor = Pick<typeof db, "select">;
const score = studentVerifiedSatScoresTable;
const document = documentsTable;

// Keep the full database precision. Parsing the timestamp into a JS Date
// before comparing it could let two document revisions in one millisecond match.
export const satDocumentVersion = sql<string>`to_char(${document.updatedAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

export function verifiedSatDocument(studentId: number) {
  return and(eq(document.studentId, studentId), eq(document.type, "sat_score_report"), isNull(document.deletedAt),
    inArray(document.status, ["pending", "approved"]), isNull(document.sourceStageDocumentId),
    sql`${document.fileKey} like '/objects/%'`);
}

/** Only staff-reviewed, still-current private score-report evidence qualifies. */
export async function readVerifiedStudentSat(executor: ReadExecutor, studentId: number, lock = false) {
  const query = executor.select({ total: score.total, documentId: document.id, verifiedAt: score.verifiedAt }).from(score)
    .innerJoin(document, and(eq(document.id, score.documentId), verifiedSatDocument(studentId), eq(score.documentVersion, satDocumentVersion)))
    .where(and(eq(score.studentId, studentId), isNull(score.revokedAt), isNotNull(score.verifiedBy))).limit(1);
  const [row] = await (lock ? query.for("share", { of: [score, document] }) : query);
  return row && validSatTotal(row.total) ? row : null;
}
