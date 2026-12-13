import { Router, type Request, type Response, type NextFunction } from "express";
import { and, desc, eq, isNull } from "drizzle-orm";
import { z } from "zod/v4";
import { db, documentsTable, studentsTable, studentVerifiedSatScoresTable } from "@workspace/db";
import { readVerifiedStudentSat, satDocumentVersion, verifiedSatDocument } from "@workspace/portal-runner/admission/applicationEligibilityRepository";
import { requireAuth, requireRole, requirePermission } from "../lib/auth";
import { lockWriteActor, handleWriteAuthorityError, WriteAuthorityChanged } from "../lib/writeAuthority";
import { ADMIN_ROLES, STAFF_ROLES } from "../lib/roles";
import { assertCanAccessStudent } from "../lib/studentAccess";
import { getSessionId, getSession } from "../lib/replitAuth";
import { writeAuditInTransaction, type AuditTransaction } from "../lib/transactionAudit";
import { ObjectStorageService } from "../lib/objectStorage";

const router = Router();
const storage = new ObjectStorageService();
const path = "/students/:id/sat-score";
const score = studentVerifiedSatScoresTable;
const studentId = z.string().regex(/^[1-9]\d{0,9}$/).transform(Number).pipe(z.int().max(2_147_483_647));
const verifyInput = z.object({
  documentId: z.number().int().positive().max(2_147_483_647),
  documentVersion: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/),
  expectedVersion: z.iso.datetime().nullable(),
  total: z.number().int().min(400).max(1600).multipleOf(10),
  confirmed: z.literal(true),
}).strict();
const revokeInput = z.object({ expectedVersion: z.iso.datetime() }).strict();

class SatError extends Error {
  constructor(readonly status: number, readonly code: string) { super(code); }
}

function handle(fn: (req: Request, res: Response) => Promise<void>) {
  return async (req: Request, res: Response, next: NextFunction) => {
    res.set("Cache-Control", "private, no-store");
    try { await fn(req, res); } catch (error) {
      if (error instanceof SatError) res.status(error.status).json({ code: error.code });
      else if (error instanceof z.ZodError) res.status(422).json({ code: "SAT_INVALID" });
      else next(error);
    }
  };
}

async function access(req: Request) {
  const id = studentId.parse(req.params.id);
  const sid = getSessionId(req);
  const session = sid && !req.apiTokenAuth ? await getSession(sid) : null;
  if (!session || session.originalSid || session.user.id !== req.user?.id) throw new SatError(403, "SAT_FORBIDDEN");
  const result = await assertCanAccessStudent(req, id);
  if (!result.ok) throw new SatError(result.status, "SAT_FORBIDDEN");
  return result.student;
}

async function lockStudent(tx: AuditTransaction, req: Request, expected: typeof studentsTable.$inferSelect) {
  const grants = await lockWriteActor(tx, req, ["students.edit", "documents.view"]);
  // Grade changes require assignment or explicit access to other assignees.
  if (expected.assignedToId !== null && expected.assignedToId !== req.user!.id &&
      !(ADMIN_ROLES as readonly string[]).includes(req.user!.role) && !grants.has("records.view_others")) {
    throw new WriteAuthorityChanged();
  }
  const [student] = await tx.select({
    id: studentsTable.id, userId: studentsTable.userId, agentId: studentsTable.agentId, assignedToId: studentsTable.assignedToId, branchId: studentsTable.branchId,
  }).from(studentsTable).where(and(eq(studentsTable.id, expected.id), isNull(studentsTable.deletedAt))).for("update");
  if (!student || student.userId !== expected.userId || student.branchId !== expected.branchId || student.agentId !== expected.agentId || student.assignedToId !== expected.assignedToId)
    throw new SatError(409, "SAT_CHANGED");
}

async function currentScoreVersion(tx: AuditTransaction, id: number) {
  const [row] = await tx.select({ verifiedAt: score.verifiedAt, revokedAt: score.revokedAt }).from(score).where(eq(score.studentId, id)).for("update");
  return row && !row.revokedAt ? row.verifiedAt.toISOString() : null;
}

const staff = [requireAuth, requireRole(...STAFF_ROLES)];
const projection = { id: documentsTable.id, name: documentsTable.name, version: satDocumentVersion };

router.get(path, ...staff, requirePermission("students.view", "documents.view"), handle(async (req, res) => {
  const student = await access(req);
  const [active, candidates, [row]] = await Promise.all([
    readVerifiedStudentSat(db, student.id),
    db.select(projection).from(documentsTable).where(verifiedSatDocument(student.id)).orderBy(desc(documentsTable.id)).limit(50),
    db.select({ verifiedAt: score.verifiedAt, revokedAt: score.revokedAt }).from(score).where(eq(score.studentId, student.id)),
  ]);
  res.json({ score: active, documents: candidates, version: row && !row.revokedAt ? row.verifiedAt.toISOString() : null });
}));

router.put(path, ...staff, requirePermission("students.edit", "documents.view"), handle(async (req, res) => {
  const data = verifyInput.parse(req.body);
  const student = await access(req);
  const reportQuery = (executor: Pick<typeof db, "select">) => executor.select({ ...projection, fileKey: documentsTable.fileKey }).from(documentsTable)
    .where(and(eq(documentsTable.id, data.documentId), verifiedSatDocument(student.id)));
  const [candidate] = await reportQuery(db);
  if (!candidate?.fileKey || candidate.version !== data.documentVersion) throw new SatError(409, "SAT_REPORT_CHANGED");
  try {
    const uploaded = await storage.getObjectEntityFile(candidate.fileKey);
    const [metadata] = await uploaded.getMetadata();
    if (!(Number(metadata.size) > 0)) throw new Error("EMPTY_SAT_REPORT");
  } catch { throw new SatError(409, "SAT_REPORT_CHANGED"); }
  await db.transaction(async tx => {
    await lockStudent(tx, req, student);
    const [report] = await reportQuery(tx).for("share");
    if (!report || report.fileKey !== candidate.fileKey || report.version !== data.documentVersion) throw new SatError(409, "SAT_REPORT_CHANGED");
    if (await currentScoreVersion(tx, student.id) !== data.expectedVersion) throw new SatError(409, "SAT_CHANGED");
    const entry = { documentId: report.id, documentVersion: report.version, total: data.total, verifiedBy: req.user!.id, verifiedAt: new Date(), revokedAt: null };
    await tx.insert(score).values({ ...entry, studentId: student.id }).onConflictDoUpdate({ target: score.studentId, set: entry });
    await writeAuditInTransaction(tx, req.user!.id, "student_sat_verified", "student", student.id, { documentId: report.id });
  });
  res.status(204).end();
}));

router.post(`${path}/revoke`, ...staff, requirePermission("students.edit", "documents.view"), handle(async (req, res) => {
  const { expectedVersion } = revokeInput.parse(req.body);
  const student = await access(req);
  await db.transaction(async tx => {
    await lockStudent(tx, req, student);
    if (await currentScoreVersion(tx, student.id) !== expectedVersion) throw new SatError(409, "SAT_CHANGED");
    await tx.update(score).set({ revokedAt: new Date() }).where(eq(score.studentId, student.id));
    await writeAuditInTransaction(tx, req.user!.id, "student_sat_revoked", "student", student.id, {});
  });
  res.status(204).end();
}));

router.use(handleWriteAuthorityError);
export default router;
