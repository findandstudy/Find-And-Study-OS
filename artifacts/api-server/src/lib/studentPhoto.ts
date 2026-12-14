import { db, studentsTable, documentsTable } from "@workspace/db";
import { and, eq, isNull, sql } from "drizzle-orm";

export function studentThumbnailPath(studentId: number) {
  return Number.isSafeInteger(studentId) && studentId > 0
    ? `/api/students/${studentId}/photo/thumbnail` : null;
}

/** Legacy query parsing only. These values do not authorize any file access. */
export function studentPhotoSignatureInput({ query }: { query: Record<string, unknown> }) {
  const exp = typeof query.exp === "string" && /^[1-9]\d{0,10}$/.test(query.exp)
    ? Number(query.exp) : NaN;
  const sig = typeof query.sig === "string" && query.sig.length <= 128 ? query.sig : "";
  return { exp, sig };
}

/**
 * Read-side source of truth for whether the latest photo document is servable.
 *
 * `students.has_photo` is maintained as a cache for new writes, but historical
 * rows can predate that synchronization. List endpoints use this expression so
 * their avatars agree with GET /api/students/:id/photo without mutating data.
 */
export function studentHasServablePhotoSql() {
  return sql<boolean>`COALESCE((
    SELECT (
      (NULLIF(${documentsTable.fileKey}, '') IS NOT NULL)
      OR (NULLIF(${documentsTable.fileData}, '') IS NOT NULL)
      OR (${documentsTable.fileUrl} ~* '^https?://')
    )
    FROM ${documentsTable}
    WHERE ${documentsTable.studentId} = ${studentsTable.id}
      AND ${documentsTable.type} IN ('photo', 'photograph')
      AND ${documentsTable.deletedAt} IS NULL
      AND ${studentsTable.branchId} IS NOT NULL
      AND (${documentsTable.applicationId} IS NULL OR EXISTS (
        SELECT 1 FROM applications a
        WHERE a.id = ${documentsTable.applicationId} AND a.student_id = ${studentsTable.id}
          AND a.branch_id = ${studentsTable.branchId} AND a.deleted_at IS NULL
      ))
    ORDER BY ${documentsTable.createdAt} DESC, ${documentsTable.id} DESC
    LIMIT 1
  ), false)`;
}

/**
 * Single source of truth for the denormalized students.has_photo + photo_url
 * columns. Recomputes them to mirror EXACTLY what GET /api/students/:id/photo
 * would do — that endpoint is what every avatar surface ultimately fetches.
 *
 * The endpoint takes the LATEST non-deleted photo/photograph document and serves
 * it only when it has a fileKey (object storage), fileData (base64 in DB), or an
 * http(s) fileUrl (302 redirect; a data:/file: fileUrl is rejected with 422 by
 * the SSRF guard). So has_photo must be true iff that same latest doc is
 * servable — otherwise the flag drifts and the avatar either hides a real photo
 * (the bug this fixes) or shows a broken image for an unservable doc.
 *
 * Call after ANY insert or soft-delete of a photo/photograph document. Idempotent
 * and error-safe — failures are logged but never thrown so they can't break the
 * surrounding upload/delete flow.
 */
export async function recomputeStudentPhoto(studentId: number | null | undefined, executor: typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0] = db, strict = false): Promise<void> {
  if (!studentId || !Number.isSafeInteger(studentId) || studentId <= 0) return;
  try {
    // Compute the flags inside the authorized write transaction. No file bytes
    // or private storage references need to be materialized in this process.
    const refresh = async (tx: Parameters<Parameters<typeof db.transaction>[0]>[0]) => {
      const [live] = await tx.select({ id: studentsTable.id }).from(studentsTable)
        .where(and(eq(studentsTable.id, studentId), isNull(studentsTable.deletedAt),
          sql`EXISTS (SELECT 1 FROM branches b WHERE b.id = ${studentsTable.branchId} AND b.archived_at IS NULL)`))
        .for("update");
      if (!live) throw new Error("PHOTO_OWNER_UNAVAILABLE");
      const hasPhoto = studentHasServablePhotoSql();
      await tx.update(studentsTable).set({
        hasPhoto,
        photoUrl: sql`CASE WHEN ${hasPhoto} THEN ${`/api/students/${studentId}/photo`}::text ELSE NULL END`,
      }).where(eq(studentsTable.id, live.id));
    };
    if (executor === db) await db.transaction(refresh);
    else await refresh(executor as Parameters<typeof refresh>[0]);
  } catch (err) {
    if (strict) throw err;
    console.error("[studentPhoto] Photo metadata refresh failed");
  }
}
