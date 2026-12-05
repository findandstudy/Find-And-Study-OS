/** Legacy education triggers now create durable student-review requests.
 * No document bytes or providers are accessed and no education/profile fact is written.
 * The student uses the shared intake preview/approval routes after explicit consent. */
import { db, studentsTable, applicationsTable, programsTable, documentsTable } from "@workspace/db";
import { and, eq, desc, isNull, or, ilike } from "drizzle-orm";
import { EDUCATION_FUZZY_KEYWORDS, type EducationRecordOutput } from "./educationExtraction";
import { requestStudentEducationReview } from "./documentProfileReview";
export function educationDocTypeCondition() {
  return or(
    ...EDUCATION_FUZZY_KEYWORDS.map((kw) => ilike(documentsTable.type, `%${kw}%`)),
    ilike(documentsTable.type, "other"),
  )!;
}

export async function resolveAppliedLevelKey(studentId: number): Promise<string | null> {
  const [stu] = await db.select({ interestedLevel: studentsTable.interestedLevel })
    .from(studentsTable)
    .where(and(eq(studentsTable.id, studentId), isNull(studentsTable.deletedAt)));
  if (stu?.interestedLevel && stu.interestedLevel.trim()) return stu.interestedLevel.trim();
  const [appRow] = await db.select({ degree: programsTable.degree })
    .from(applicationsTable)
    .innerJoin(programsTable, eq(applicationsTable.programId, programsTable.id))
    .where(eq(applicationsTable.studentId, studentId))
    .orderBy(desc(applicationsTable.id))
    .limit(1);
  return appRow?.degree && appRow.degree.trim() ? appRow.degree.trim() : null;
}

export type EducationExtractionRunResult =
  | { status: "not_found" }
  | { status: "skipped_filled"; upserted: 0 }
  | { status: "ai_unavailable"; error: string }
  | { status: "ai_failed"; error: string }
  | {
      status: "ok";
      records: EducationRecordOutput[];
      warnings: string[];
      levelKey: string | null;
      upserted: number;
    };

export interface RunEducationExtractionOptions {
  studentId: number;
  /** Actor recorded in the audit log (uploader for the auto trigger). */
  actorUserId: number | null;
  ip?: string;
  /** Deprecated compatibility hints; review requests never overwrite existing facts. */
  skipIfFilled?: boolean;
  mergeMissingOnly?: boolean;
  /** Retained for callers; the durable request uses a fixed audit action. */
  auditAction?: string;
}


export async function runEducationExtraction(opts: RunEducationExtractionOptions): Promise<EducationExtractionRunResult> {
  const [student] = await db.select({ id: studentsTable.id }).from(studentsTable)
    .where(and(eq(studentsTable.id, opts.studentId), isNull(studentsTable.deletedAt)));
  if (!student) return { status: "not_found" };
  await db.transaction(tx => requestStudentEducationReview(tx, student.id, opts.actorUserId));
  return { status: "ok", records: [], warnings: ["STUDENT_APPROVAL_REQUIRED"], levelKey: await resolveAppliedLevelKey(student.id), upserted: 0 };
}

export interface AutoEducationTriggerForStudentInput {
  studentId: number | null | undefined;
  actorUserId: number | null;
  ip?: string;
}

/** Compatibility adapter for remaining legacy producers; callers must await it.
 * Primary upload/conversion commands enqueue inside their existing transaction. */
export async function maybeTriggerAutoEducationExtractForStudent(input: AutoEducationTriggerForStudentInput): Promise<void> {
  if (!input.studentId) return;
  await db.transaction(tx => requestStudentEducationReview(tx, input.studentId!, input.actorUserId));
}
