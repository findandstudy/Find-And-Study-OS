import { inboxMediaSnapshot } from "../lib/inbox/documentIntakeScope";
import { crmAction } from "../lib/auth";
import { enqueueLegacyNotification, enqueueLegacyDocumentReconcile } from "../lib/legacyNotificationOutbox";
import { areEquivalentDocTypes } from "@workspace/doc-equivalence";
import { Router, type IRouter, type Request, type RequestHandler, type ErrorRequestHandler } from "express";
import { db, documentsTable, studentsTable, applicationsTable, applicationStageDocumentsTable, auditLogsTable } from "@workspace/db";
import { eq, and, inArray, asc, desc, isNull, isNotNull, or, sql, getTableColumns } from "drizzle-orm";
import { requireAuth, requireRole, requirePermission, requireAgentStaffPermission } from "../lib/auth";
import { handleWriteAuthorityError, lockWriteActor, WriteAuthorityChanged } from "../lib/writeAuthority";
import { lockDocumentActor, lockDocumentSubjects } from "../lib/documentWriteScope";
import { recordId } from "../lib/recordId";
import { getEffectivePermissionSet } from "../lib/permissions";
import { logOperationalError } from "../lib/operationalLog";
import { STAFF_ROLES, AGENT_ROLES, ADMIN_ROLES, isAgentRole } from "../lib/roles";
import { assertCanAccessStudent, documentApplicationScope } from "../lib/studentAccess";
import { getVisibleBranchIds, visibleRecordBranches } from "../lib/branchScope";
import { getAgentRecord, getAgentVisibleIds } from "../lib/agentVisibility";
import { resolveAgentFeatures } from "../lib/agentFeatures";
import { dispatchNotification } from "../lib/notificationDispatcher";
import { validateStudentDocumentFile, validateStudentDocumentBuffer, sanitizeFileName, isPdf } from "../lib/fileUploadValidation";
import { buildDocNameFromParts, normalizeDocumentTypeKey } from "../lib/docNaming";
import { streamDocumentToResponse, recompressStoredObjectIfNeeded } from "../lib/documentBytes";
import { UploadTooLargeError } from "../lib/uploads/processUpload";
import { verifyDocumentSignature } from "@workspace/portal-adapters";
import { ObjectStorageService, ObjectNotFoundError } from "../lib/objectStorage";
import { handleMissingDocFulfillment, releaseOpenDocumentResponses } from "../lib/missingDocsFulfillment";
import { maybeReconcileVisaApplication } from "../lib/visaPreparation/lifecycle";
import { recomputeStudentPhoto } from "../lib/studentPhoto";
import { requestDocumentProfileReview } from "../lib/documentProfileReview";
import { isEducationTriggerDocType } from "../lib/educationExtraction";
import { callerOwnsObject } from "../lib/objectAuthz";
import { hasStoredDocumentContent, shouldRetirePriorDocument } from "../lib/documentContentPolicy";
import { consumeFinalizedUploadGrantInDrizzle } from "../lib/uploadGrant";
import { DOCUMENT_EXPORT_COLUMNS, sendDocumentExport } from "../lib/documentExport";
import { DOCUMENT_OPERATION_LIMITS } from "../lib/documentOperationBudget";

const documentsObjectStorage = new ObjectStorageService();

async function fetchFileKeyBytes(fileKey: string): Promise<Buffer> {
  const file = await documentsObjectStorage.getObjectEntityFile(fileKey);
  const [buf] = await file.download();
  return buf;
}

const router: IRouter = Router();

// Student ownership and agency membership are independent of staff grants.
function staffDocumentAccess(...keys: string[]): RequestHandler {
  const check = requirePermission(...keys);
  return (req, res, next) => STAFF_ROLES.includes(req.user!.role) ? check(req, res, next) : next();
}
const readDocument = staffDocumentAccess("documents.view");
const downloadDocument = staffDocumentAccess("documents.view", "documents.download");
const deleteDocument = staffDocumentAccess("documents.view", "documents.delete");

// All reads, including merges, must resolve the same current student scope.
// Only a platform administrator can handle a file without a student owner.
async function documentOwnerAccess(req: Request, studentId: number | null) {
  if (studentId === null) {
    return req.user?.role === "super_admin"
      ? { ok: true, branchId: null } as const : { ok: false, status: 403, error: "Access denied" } as const;
  }
  const access = await assertCanAccessStudent(req, studentId, "document");
  return access.ok ? { ok: true, branchId: access.student.branchId } as const : access;
}

// Record the authorization before streaming. This is not proof of delivery.
// Never put file contents, storage references or names into the audit log.
async function auditDocumentAccess(req: Request, id: number, branchId: number | null, mode: "file" | "detail") {
  await db.insert(auditLogsTable).values({
    userId: req.user!.id, action: "authorize_document_access", resource: "document", resourceId: id,
    changes: JSON.stringify({ branchId, mode }), ipAddress: req.ip,
  });
}

function exportAudit(req: Request, format: "zip" | "pdf") {
  return async (branchByDocument: Record<string, number | null>) => {
    await db.insert(auditLogsTable).values({
      userId: req.user!.id, action: "authorize_document_export", resource: "document",
      changes: JSON.stringify({ format, branchByDocument }), ipAddress: req.ip,
    });
  };
}

// A list/detail response must not provide a second path to the file or its
// extracted contents. Select only metadata for view-only staff, including on
// write responses. New storage fields stay private until explicitly reviewed.
const metadata = {
  id: documentsTable.id, studentId: documentsTable.studentId, applicationId: documentsTable.applicationId,
  type: documentsTable.type, name: documentsTable.name, status: documentsTable.status,
  mimeType: documentsTable.mimeType, sizeBytes: documentsTable.sizeBytes,
  createdAt: documentsTable.createdAt, updatedAt: documentsTable.updatedAt,
};
const fullDocument = getTableColumns(documentsTable);
function documentFields(grants: ReadonlySet<string>) {
  return grants.has("documents.view") && grants.has("documents.download") ? fullDocument : metadata;
}
async function readableFields(req: Request) {
  return STAFF_ROLES.includes(req.user!.role) ? documentFields(await getEffectivePermissionSet(req.user!)) : fullDocument;
}

// A previously cached private response must not outlive an access revocation.
router.use(["/documents", "/students/:id/documents"], (_req, res, next) => { res.setHeader("Cache-Control", "private, no-store"); next(); });

const MAX_DOCUMENT_DELETE_IDS = 2000;
const documentDeleteId = recordId;

type DocumentBinding = Pick<typeof documentsTable.$inferSelect, "id" | "studentId" | "applicationId">;
type StudentBinding = Pick<typeof studentsTable.$inferSelect, "id" | "branchId" | "assignedToId" | "agentId" | "userId" | "deletedAt">;

function authorizedDocumentBinding(doc: DocumentBinding) {
  return and(
    eq(documentsTable.id, doc.id), isNull(documentsTable.deletedAt),
    doc.studentId === null ? isNull(documentsTable.studentId) : eq(documentsTable.studentId, doc.studentId),
    doc.applicationId === null ? isNull(documentsTable.applicationId) : eq(documentsTable.applicationId, doc.applicationId),
  );
}

class DocumentBindingChanged extends Error {}

function exportDocumentName(firstName: string | null, lastName: string | null, type: string, mimeType: string | null, id: number, seen: Set<string>) {
  let name = sanitizeFileName(buildDocNameFromParts(firstName, lastName, type, mimeType)).replace(/[\\/\x00-\x1f]/g, "_");
  const extension = name.match(/\.[A-Za-z0-9]{1,10}$/)?.[0] || "";
  if (name.length > 180) name = name.slice(0, 180 - extension.length) + extension;
  if (seen.has(name)) name = (extension ? name.slice(0, -extension.length) : name) + ` (${id})` + extension;
  seen.add(name); return name || `document-${id}`;
}

async function lockDocumentStudentBindings(tx: Pick<typeof db, "select">, expected: Map<number, StudentBinding>) {
  if (!expected.size) return;
  // A grant may also change without moving the document (student reassignment
  // or branch transfer). Hold these parent bindings through the delete/audit.
  const rows = await tx.select({ id: studentsTable.id, branchId: studentsTable.branchId, assignedToId: studentsTable.assignedToId, agentId: studentsTable.agentId, userId: studentsTable.userId, deletedAt: studentsTable.deletedAt })
    .from(studentsTable).where(inArray(studentsTable.id, [...expected.keys()])).orderBy(asc(studentsTable.id)).for("share");
  if (rows.length !== expected.size || rows.some(row => {
    const before = expected.get(row.id)!;
    return row.deletedAt !== null || row.branchId !== before.branchId || row.assignedToId !== before.assignedToId || row.agentId !== before.agentId || row.userId !== before.userId;
  })) throw new DocumentBindingChanged();
}

type DocTx = Parameters<Parameters<typeof db.transaction>[0]>[0];
async function lockDocumentTargets(tx: DocTx, req: Request, grants: ReadonlySet<string>,
  students: Map<number, StudentBinding>, targets: Pick<DocumentBinding, "applicationId" | "studentId">[], upload = false, review = false) {
  // Super admins can delete across branches. Resolve and lock those owners
  // as well so the audit always refers to the record's branch, not the actor's.
  const missing = [...new Set(targets.flatMap(d => d.studentId != null && !students.has(d.studentId) ? [d.studentId] : []))];
  if (missing.length) {
    const rows = await tx.select({ id: studentsTable.id, branchId: studentsTable.branchId,
      assignedToId: studentsTable.assignedToId, agentId: studentsTable.agentId, userId: studentsTable.userId,
      deletedAt: studentsTable.deletedAt }).from(studentsTable).where(inArray(studentsTable.id, missing));
    if (rows.length !== missing.length) throw new DocumentBindingChanged();
    for (const row of rows) students.set(row.id, row);
  }
  await lockDocumentStudentBindings(tx, students);
  const applicationBranches: number[] = [];
  const ids = [...new Set(targets.flatMap(d => d.applicationId == null ? [] : [d.applicationId]))];
  let applicationAgent: number | null | undefined;
  if (ids.length) {
    const apps = await tx.select({ id: applicationsTable.id, studentId: applicationsTable.studentId,
      agentId: applicationsTable.agentId, branchId: applicationsTable.branchId, assigned: applicationsTable.assignedToId })
      .from(applicationsTable).where(and(inArray(applicationsTable.id, ids), isNull(applicationsTable.deletedAt)))
      .orderBy(asc(applicationsTable.id)).for(review ? "update" : "share");
    const byId = new Map(apps.map(a => [a.id, a]));
    if (apps.length !== ids.length || targets.some(d => d.applicationId != null &&
        byId.get(d.applicationId)?.studentId !== d.studentId)) throw new DocumentBindingChanged();
    const user = req.user!;
    for (const app of apps) {
      if (!app.branchId || students.get(app.studentId)?.branchId !== app.branchId) throw new WriteAuthorityChanged();
      applicationBranches.push(app.branchId);
      if (isAgentRole(user.role)) applicationAgent = app.agentId;
      if (STAFF_ROLES.includes(user.role) && user.role !== "super_admin" &&
          ((app.branchId != null && app.branchId !== user.branchId) ||
          (app.assigned != null && app.assigned !== user.id && !ADMIN_ROLES.includes(user.role) && !grants.has("records.view_others"))))
        throw new WriteAuthorityChanged();
    }
  }
  await lockDocumentSubjects(tx, req, grants, [...students.values()], upload, applicationAgent, applicationBranches);
}

const DOC_PATCH_FIELDS = ["name", "type", "status", "studentId", "applicationId", "notes"];

/** A source record being visible does not authorize moving it to another owner. */
async function checkDocumentMutationBinding(
  req: Request,
  studentValue: unknown,
  applicationValue: unknown,
  resolveStudentFromApplication = false,
): Promise<
  | { ok: true; studentId: number | null; applicationId: number | null; student: StudentBinding | null }
  | { ok: false; status: number; error: string; code?: string }
> {
  const ownerId = (value: unknown): number | null | undefined => {
    if (value == null) return null;
    return recordId(value) ?? undefined;
  };
  let studentId = ownerId(studentValue);
  const applicationId = ownerId(applicationValue);
  if (studentId === undefined || applicationId === undefined) {
    return { ok: false, status: 400, error: "Invalid document owner" };
  }
  if (applicationId !== null) {
    const [application] = await db.select({ studentId: applicationsTable.studentId })
      .from(applicationsTable).where(and(eq(applicationsTable.id, applicationId), isNull(applicationsTable.deletedAt)));
    if (!application) return { ok: false, status: 404, error: "Application not found" };
    if (studentId === null && resolveStudentFromApplication) studentId = application.studentId;
    if (studentId !== application.studentId) {
      return { ok: false, status: 409, error: "Student and application do not match", code: "DOCUMENT_APPLICATION_MISMATCH" };
    }
  }
  if (studentId === null) return { ok: true, studentId, applicationId, student: null };
  const access = await assertCanAccessStudent(req, studentId, "document");
  if (!access.ok) return access;
  return { ok: true, studentId, applicationId, student: access.student };
}

function isValidHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") return false;
    // Strip IPv6 brackets: new URL('http://[::1]/').hostname === '[::1]'
    const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    // Block SSRF targets: loopback, link-local, private ranges
    if (
      host === "localhost" ||
      host.endsWith(".localhost") ||
      host === "0.0.0.0" ||
      host === "::1" ||
      /^127\./.test(host) ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
      /^169\.254\./.test(host) ||
      /^fc[0-9a-f]{2}:/i.test(host) ||
      /^fd[0-9a-f]{2}:/i.test(host)
    ) return false;
    return true;
  } catch {
    return false;
  }
}

router.get("/documents", crmAction("documents.view"), requireAuth, requireAgentStaffPermission("documents"), readDocument, async (req, res): Promise<void> => {
  const { studentId, applicationId, type, status } = req.query as Record<string, string>;

  const conditions = [isNull(documentsTable.deletedAt)];
  if (studentId) conditions.push(eq(documentsTable.studentId, parseInt(studentId, 10)));
  if (applicationId) conditions.push(eq(documentsTable.applicationId, parseInt(applicationId, 10)));
  if (type) conditions.push(eq(documentsTable.type, type));
  if (status) conditions.push(eq(documentsTable.status, status));

  const user = req.user!;
  const isStaff = STAFF_ROLES.includes(user.role as any);

  if (!isStaff) {
    if (user.role === "student") {
      const [studentRec] = await db.select({ id: studentsTable.id, branchId: studentsTable.branchId }).from(studentsTable).where(and(eq(studentsTable.userId, user.id), isNull(studentsTable.deletedAt)));
      if (!studentRec?.branchId) { res.json([]); return; }
      conditions.push(eq(documentsTable.studentId, studentRec.id));
    } else if (isAgentRole(user.role)) {
      const visibleIds = await getAgentVisibleIds(user.id, user.role);
      if (!visibleIds.length) { res.json([]); return; }
      const branches = await getVisibleBranchIds(user.id, user.role, user);
      conditions.push(inArray(documentsTable.studentId, db.select({ id: studentsTable.id }).from(studentsTable)
        .where(and(isNull(studentsTable.deletedAt), inArray(studentsTable.agentId, visibleIds),
          visibleRecordBranches(studentsTable.branchId, branches)))));
    } else {
      res.status(403).json({ error: "Access denied" });
      return;
    }
  } else {
    // Administrative roles may bypass assignment within their visible branches only.
    if (ADMIN_ROLES.includes(user.role)) {
      if (user.role !== "super_admin") conditions.push(isNotNull(documentsTable.studentId));
      const branches = await getVisibleBranchIds(user.id, user.role, user);
      if (branches !== null) {
        conditions.push(inArray(documentsTable.studentId, db.select({ id: studentsTable.id }).from(studentsTable)
          .where(and(isNull(studentsTable.deletedAt), visibleRecordBranches(studentsTable.branchId, branches)))));
      }
    } else {
      if (studentId) {
        // Per-student access gate — closes the IDOR for ?studentId=<victim>.
        const access = await assertCanAccessStudent(req, parseInt(studentId, 10), "document");
        if (!access.ok) { res.json([]); return; }
      } else {
        // No student filter: scope to directly-assigned students so the caller
        // cannot browse the entire document corpus.
        const branches = await getVisibleBranchIds(user.id, user.role, user);
        const myStudents = await db.select({ id: studentsTable.id }).from(studentsTable)
          .where(and(eq(studentsTable.assignedToId, user.id), isNull(studentsTable.deletedAt), visibleRecordBranches(studentsTable.branchId, branches)));
        const myStudentIds = myStudents.map(s => s.id);
        if (myStudentIds.length === 0) { res.json([]); return; }
        conditions.push(inArray(documentsTable.studentId, myStudentIds));
      }
    }
  }

  // Cap result size so unfiltered calls can't drag the whole documents table
  // through the shared pool. ?limit= is honored up to MAX; the default (500)
  // is far above any single student's realistic document count.
  const DEFAULT_DOC_LIMIT = 500;
  const MAX_DOC_LIMIT = 2000;
  const rawLimit = parseInt(String(req.query.limit ?? ""), 10);
  const limit = Number.isFinite(rawLimit) && rawLimit > 0
    ? Math.min(rawLimit, MAX_DOC_LIMIT)
    : DEFAULT_DOC_LIMIT;

  const whereClause = and(...conditions, await documentApplicationScope(req));
  const docs = await db.select(await readableFields(req)).from(documentsTable).where(whereClause)
    .orderBy(desc(documentsTable.createdAt), desc(documentsTable.id))
    .limit(limit);
  res.json(docs);
});

router.post("/documents", crmAction("documents.upload"), requireAuth, requireAgentStaffPermission("documents"), staffDocumentAccess("documents.upload"), async (req, res): Promise<void> => {
  const user = req.user!;
  const isStaff = STAFF_ROLES.includes(user.role as any);
  const { name, type: requestedType, status = "pending", studentId, applicationId, fileUrl, fileKey, notes, originalFileName, respondingToNoteId } = req.body;
  if ((studentId != null && !recordId(studentId)) || (applicationId != null && !recordId(applicationId)) ||
      (respondingToNoteId != null && !recordId(respondingToNoteId))) {
    res.status(400).json({ error: "Invalid document reference" }); return;
  }
  const type = normalizeDocumentTypeKey(requestedType);
  let { mimeType, sizeBytes } = req.body;
  if (req.body.fileData) {
    res.status(400).json({ error: "fileData uploads are no longer accepted. Upload via /storage/uploads/request-url and pass fileKey." });
    return;
  }

  let uploadStudentId = studentId;
  if (!isStaff) {
    if (user.role === "student") {
      const [studentRec] = await db.select().from(studentsTable).where(eq(studentsTable.userId, user.id));
      if (!studentRec || (studentId && studentRec.id !== studentId)) {
        res.status(403).json({ error: "Students can only upload documents for themselves" });
        return;
      }
      uploadStudentId = studentRec.id;
      // Task #187 — IDOR guard. The fulfillment hook runs against the
      // request's applicationId even when stored doc.applicationId is
      // null for students. A malicious student could guess another
      // student's app id and trigger missing-doc fulfillment / stage
      // changes on it. Verify the app belongs to this student.
      if (applicationId && studentRec) {
        const [ownApp] = await db.select({ id: applicationsTable.id })
          .from(applicationsTable)
          .where(and(eq(applicationsTable.id, Number(applicationId)), eq(applicationsTable.studentId, studentRec.id), isNull(applicationsTable.deletedAt)));
        if (!ownApp) {
          res.status(403).json({ error: "You can only upload to your own applications" });
          return;
        }
      }
    } else if (isAgentRole(user.role)) {
      const agent = await getAgentRecord(user.id, user.role);
      if (!agent || !resolveAgentFeatures(agent.planTier, agent.featureOverrides).lead_document_upload) {
        res.status(403).json({ error: "Document uploads are not enabled for this agency", code: "AGENT_FEATURE_DISABLED" });
        return;
      }
      if (studentId) {
        const visibleIds = await getAgentVisibleIds(user.id, user.role);
        const [student] = await db.select().from(studentsTable).where(eq(studentsTable.id, studentId));
        if (!student || !student.agentId || !visibleIds.includes(student.agentId)) {
          res.status(403).json({ error: "You can only upload documents for your own students" });
          return;
        }
      }
      // Task #187 — IDOR guard for agents: applicationId must belong to
      // a student they can see.
      if (applicationId) {
        const visibleIds = await getAgentVisibleIds(user.id, user.role);
        const [appRow] = await db.select({ studentId: applicationsTable.studentId })
          .from(applicationsTable)
          .where(and(eq(applicationsTable.id, Number(applicationId)), isNull(applicationsTable.deletedAt)));
        if (!appRow) { res.status(404).json({ error: "Application not found" }); return; }
        const [appStudent] = await db.select({ agentId: studentsTable.agentId })
          .from(studentsTable).where(eq(studentsTable.id, appRow.studentId));
        if (!appStudent?.agentId || !visibleIds.includes(appStudent.agentId)) {
          res.status(403).json({ error: "Application is outside your scope" });
          return;
        }
      }
    } else {
      res.status(403).json({ error: "Access denied" });
      return;
    }
  }

  // Resolve the exact pair once, before reading storage. Never resolve an
  // application a second time to silently switch to a new owner.
  const binding = await checkDocumentMutationBinding(req, uploadStudentId, applicationId, true);
  if (!binding.ok) {
    res.status(binding.status).json({ error: binding.error, ...(binding.code ? { code: binding.code } : {}) });
    return;
  }
  if (!binding.student && user.role !== "super_admin") {
    res.status(403).json({ error: "Document ownership is required" });
    return;
  }
  const responseNoteId = respondingToNoteId == null ? null : Number(respondingToNoteId);
  if (responseNoteId !== null && (!Number.isSafeInteger(responseNoteId) || responseNoteId <= 0 || !Number.isSafeInteger(applicationId) || applicationId <= 0)) {
    res.status(400).json({error:"A document response requires a valid request and application"});return;
  }
  if (!name || !type) {
    res.status(400).json({ error: "name and type are required" });
    return;
  }
  if (fileUrl && !isValidHttpUrl(fileUrl)) {
    res.status(400).json({ error: "fileUrl must be a valid http/https URL" });
    return;
  }
  if (!hasStoredDocumentContent({ fileKey, fileUrl })) {
    res.status(400).json({
      error: "A stored file reference is required before a document can be registered",
      code: "DOCUMENT_CONTENT_REQUIRED",
    });
    return;
  }

  // Authorize the object before reading, validating, deleting or recompressing
  // its bytes. Rejecting a foreign key only after validation would let callers
  // alter another uploader's object through the rejected-upload cleanup path.
  // Registration consumes a finalized grant issued to this caller below. Apply
  // that same uploader boundary before any byte read or rejected-file cleanup,
  // including staff: rejecting the grant afterwards cannot undo storage writes.
  if (fileKey) {
    const owned = await callerOwnsObject(user.id, fileKey);
    if (!owned) {
      console.warn("[DOCUMENTS] upload object ownership denied");
      res.status(403).json({ error: "You can only attach files that you have uploaded" });
      return;
    }
  }

  let descriptiveName: string | null = null;
  const resolvedStudentId = binding.studentId;
  if (resolvedStudentId) {
    try {
      const [studentRec] = await db
        .select({ firstName: studentsTable.firstName, lastName: studentsTable.lastName })
        .from(studentsTable)
        .where(eq(studentsTable.id, resolvedStudentId));
      if (studentRec) {
        descriptiveName = buildDocNameFromParts(
          studentRec.firstName,
          studentRec.lastName,
          type,
          mimeType,
        );
      }
    } catch (e) {
      logOperationalError("documents.operation_failed", e);
    }
  }
  const safeName = descriptiveName
    ? descriptiveName
    : (name ? sanitizeFileName(name) : name);

  let verifiedUploadBytes: Buffer | null = null;
  let verifiedUploadMimeType: string | null = null;
  if (fileKey) {
    if (!mimeType) {
      res.status(400).json({ error: "mimeType is required for file uploads" });
      return;
    }
    const validationFileName = originalFileName
      ? sanitizeFileName(originalFileName)
      : (() => {
          const syntheticExt = isPdf(mimeType) ? ".pdf" : mimeType === "image/png" ? ".png" : ".jpg";
          return `document${syntheticExt}`;
        })();
    const declaredSize = sizeBytes ? Number(sizeBytes) : 0;
    const validationError = validateStudentDocumentFile(type, validationFileName, mimeType, declaredSize);
    if (validationError) {
      const httpStatus = validationError.type === "size_exceeded" ? 413 : 400;
      res.status(httpStatus).json({ error: validationError.message });
      return;
    }
    let head: Buffer;
    try {
      head = await fetchFileKeyBytes(fileKey);
    } catch (err) {
      if (err instanceof ObjectNotFoundError) {
        res.status(400).json({ error: "Uploaded file could not be located in object storage." });
        return;
      }
      logOperationalError("documents.operation_failed", err);
      res.status(502).json({ error: "Failed to verify uploaded file." });
      return;
    }
    verifiedUploadBytes = head;
    verifiedUploadMimeType = mimeType;
    const bufferError = await validateStudentDocumentBuffer(type, validationFileName, mimeType, head);
    if (bufferError) {
      try {
        const file = await documentsObjectStorage.getObjectEntityFile(fileKey);
        await file.delete({ ignoreNotFound: true });
      } catch (delErr) {
        logOperationalError("documents.operation_failed", delErr);
      }
      const httpStatus = bufferError.type === "size_exceeded" ? 413 : 400;
      res.status(httpStatus).json({ error: bufferError.message });
      return;
    }

    // System-wide document size policy: shrink anything over the
    // portal-ready target in place before it's ever registered, so every
    // stored document is already small enough for portal upload widgets.
    // No-op when the file is already <= target (e.g. local driver already
    // compressed it at PUT time).
    try {
      const recompressed = await recompressStoredObjectIfNeeded(fileKey, mimeType);
      if (recompressed?.recompressed) {
        mimeType = recompressed.mimeType;
        sizeBytes = recompressed.sizeBytes;
      }
    } catch (err) {
      if (err instanceof UploadTooLargeError) {
        res.status(413).json({ error: err.message });
        return;
      }
      logOperationalError("documents.operation_failed", err);
    }
  }

  const effectiveStatus = isStaff ? status : "pending";
  if (req.apiTokenAuth && effectiveStatus !== "pending") {
    res.status(403).json({ error: "An upload token cannot review documents" }); return;
  }

  // Preserve the authorized explicit application scope for every uploader.
  // Uploads without an application remain profile-level.
  const targetApplicationId = binding.applicationId;

  // Student uploads append evidence and preserve prior documents. Staff/agent
  // version replacement remains limited to the SAME scope only.
  // A profile-level upload (no application) replaces earlier profile-level docs;
  // an application-scoped upload replaces only the prior doc for that same
  // application. This keeps the student's own documents and each application's
  // documents independent — uploading a passport for one application no longer
  // wipes the student's profile passport or another application's copy.
  //
  // GUARD: only retire the old record when the NEW upload has verified content
  // (fileKey or fileUrl). Without this guard a request that omits both fields
  // (e.g. a metadata-only POST or an abandoned GCS upload) would soft-delete
  // the existing content-bearing record and leave an empty stub in its place —
  // the exact pattern that produced the 2026-06-02 data corruption.
  let requestClosed = false;
  const doc = await db.transaction(async (tx) => {
    const required = effectiveStatus === "pending" ? ["documents.upload"] : ["documents.upload", "documents.verify"];
    const permissions = await lockDocumentActor(tx, req, required, true);
    const fields: typeof metadata = isStaff ? documentFields(permissions) : fullDocument;
    const owners = new Map<number, StudentBinding>();
    if (binding.student) owners.set(binding.student.id, binding.student);
    await lockDocumentTargets(tx, req, permissions, owners, [binding], true, effectiveStatus === "approved");
    let responseIsCustom = false;
    if (responseNoteId !== null) {
      await tx.execute(sql`SELECT id FROM application_stage_documents WHERE id=${responseNoteId} AND application_id=${applicationId} FOR UPDATE`);
      const [request] = await tx.select().from(applicationStageDocumentsTable).where(and(eq(applicationStageDocumentsTable.id,responseNoteId),eq(applicationStageDocumentsTable.applicationId,applicationId),eq(applicationStageDocumentsTable.isMissingDocNote,true)));
      if (!request || request.fulfilledAt || request.respondedAt || (request.isCustom ? type !== "other" : !areEquivalentDocTypes(request.fileName,type))) throw new Error("DOCUMENT_REQUEST_NOT_OPEN");
      responseIsCustom = request.isCustom;
    }
    if (fileKey) {
      if (!verifiedUploadBytes || !verifiedUploadMimeType || !await consumeFinalizedUploadGrantInDrizzle(tx, {
        objectPath: fileKey,
        uploadedBy: user.id,
        bytes: verifiedUploadBytes,
        contentType: verifiedUploadMimeType,
      })) throw new Error("DOCUMENT_UPLOAD_GRANT_NOT_FINALIZED");
    }
    if (resolvedStudentId && type && (fileKey || fileUrl) && shouldRetirePriorDocument(user.role, responseIsCustom)) {
      const scopeCondition = targetApplicationId
        ? eq(documentsTable.applicationId, targetApplicationId)
        : isNull(documentsTable.applicationId);
      await tx.update(documentsTable).set({ deletedAt: new Date() }).where(and(
        eq(documentsTable.studentId, resolvedStudentId), eq(documentsTable.type, type),
        scopeCondition, isNull(documentsTable.deletedAt),
        // Keep a submitted response reviewable until the reviewer rejects
        // it or an authorized operator removes it explicitly.
        targetApplicationId ? sql`NOT EXISTS (SELECT 1 FROM application_stage_documents n
          WHERE n.application_id=${targetApplicationId} AND n.is_missing_doc_note
            AND n.fulfilled_at IS NULL AND n.responded_document_id=${documentsTable.id})` : undefined,
      ));
    }
    const [inserted] = await tx.insert(documentsTable).values({
      name: safeName, type, status: effectiveStatus, reviewedBy: effectiveStatus === "approved" ? user.id : null,
      studentId: resolvedStudentId, applicationId: targetApplicationId,
      fileUrl: fileUrl || null, fileKey: fileKey || null,
      mimeType: mimeType || null, sizeBytes: sizeBytes ? Number(sizeBytes) : null,
      notes: notes || null,
    }).returning(fields);

    if (responseNoteId !== null) await tx.update(applicationStageDocumentsTable).set({respondedAt:new Date(),respondedDocumentId:inserted.id}).where(eq(applicationStageDocumentsTable.id,responseNoteId));
    if (targetApplicationId && inserted.studentId && effectiveStatus === "approved") {
      await handleMissingDocFulfillment(tx, targetApplicationId, inserted.studentId, inserted.id, user.id);
    }
    if (targetApplicationId && inserted.studentId && type) {
      const existingProfile = await tx.select({ id: documentsTable.id }).from(documentsTable).where(and(
        eq(documentsTable.studentId, inserted.studentId), eq(documentsTable.type, type),
        isNull(documentsTable.applicationId), isNull(documentsTable.deletedAt),
      ));
      if (existingProfile.length === 0) await tx.insert(documentsTable).values({
        name: safeName, type, status: effectiveStatus, studentId: inserted.studentId,
        applicationId: null, fileUrl: fileUrl || null, fileKey: fileKey || null,
        mimeType: mimeType || null, sizeBytes: sizeBytes ? Number(sizeBytes) : null,
        notes: notes || null,
      });
    }
    await tx.insert(auditLogsTable).values({ userId: user.id, action: "create_document", resource: "document", resourceId: inserted.id,
      changes: JSON.stringify({ branchId: binding.student?.branchId ?? null, studentId: inserted.studentId, applicationId: inserted.applicationId }), ipAddress: req.ip });
    if (inserted.studentId) {
      if (type === "photo" || type === "photograph") await recomputeStudentPhoto(inserted.studentId,tx,true);
      const [studentRec] = await tx.select({assignedToId:studentsTable.assignedToId}).from(studentsTable).where(eq(studentsTable.id,inserted.studentId));
      const recipientIds=studentRec?.assignedToId ? [studentRec.assignedToId] : [];
      await enqueueLegacyNotification(tx, {
        actorUserId: req.user!.id,
        event: "student.document_uploaded",
        title: "Document Uploaded",
        body: `A new document "${inserted.name}" (${inserted.type}) has been uploaded.`,
        actionUrl: `/staff/students/${inserted.studentId}`,
        data: { studentId: inserted.studentId, documentId: inserted.id, applicationId: inserted.applicationId },
        icon: "Upload",
        recipientUserIds: recipientIds.length > 0 ? recipientIds : undefined,
        templateVars: { documentName: inserted.name, documentType: inserted.type },
      });
      await enqueueLegacyDocumentReconcile(tx,inserted.id,inserted.studentId,inserted.applicationId,type,user.id,responseNoteId);
      if (user.role !== "student" && isEducationTriggerDocType(type)) {
        await requestDocumentProfileReview(tx, inserted.studentId, inserted.id, user.id);
      }
    }
    return inserted;
  }).catch((error) => {
    if (error instanceof Error && error.message === "DOCUMENT_REQUEST_NOT_OPEN") {requestClosed=true;return null;}
    if (error instanceof Error && error.message === "DOCUMENT_UPLOAD_GRANT_NOT_FINALIZED") return null;
    throw error;
  });
  if (!doc) {
    res.status(409).json({ error: "Upload must be finalized and the document request must still be open", code: requestClosed ? "DOCUMENT_REQUEST_NOT_OPEN" : "UPLOAD_GRANT_NOT_FINALIZED" });
    return;
  }

  // When a document is uploaded for a specific application and the student does
  // not yet have this document type among their own (profile-level) documents,
  // also record a profile-level copy so it appears in the student's documents.
  // The copy reuses the same stored file (fileKey), so no bytes are duplicated.
  // If the student already has a profile-level document of this type, leave it
  // untouched — the new upload stays only in the application's documents.
  // The durable student-review request is committed above with the document.
  // No automatic provider call or profile/education mutation is permitted here.

  res.status(201).json(doc);
});

// Deliberately separate from provider media and from the generic URL fallback.
router.get("/documents/:id/inbox-copy/:conversation/:message/:index",
  crmAction("documents.download"), requireAuth, requireRole(...STAFF_ROLES,...ADMIN_ROLES),
  requireAgentStaffPermission("documents"), downloadDocument, async (req,res):Promise<void>=>{
    res.setHeader("Cache-Control","private, no-store");
    const miss=()=>{res.sendStatus(404)};
    const id=recordId(req.params.id), conversation=recordId(req.params.conversation), message=recordId(req.params.message);
    const index=String(req.params.index);
    if(!id || !conversation || !message || !/^(?:[0-9]|[1-4][0-9]|50)$/.test(index))return miss();
    const ctx=await inboxMediaSnapshot(req,message);
    if(!ctx?.savedCopyStudentId || ctx.conversationId!==conversation)return miss();
    const rows=await db.select({id:documentsTable.id,name:documentsTable.name,fileKey:documentsTable.fileKey,
      mimeType:documentsTable.mimeType}).from(documentsTable).where(and(
      eq(documentsTable.source,"inbox"),eq(documentsTable.studentId,ctx.savedCopyStudentId),
      eq(documentsTable.sourceConversationId,conversation),eq(documentsTable.sourceMessageId,message),
      eq(documentsTable.sourceAttachmentId,message+":"+index),isNull(documentsTable.applicationId),
      isNull(documentsTable.leadId),isNull(documentsTable.deletedAt),await documentApplicationScope(req))).limit(2);
    const doc=rows[0];
    if(rows.length!==1 || doc.id!==id || !doc.fileKey)return miss();
    const access=await documentOwnerAccess(req,ctx.savedCopyStudentId);
    if(!access.ok)return miss();
    const current=await inboxMediaSnapshot(req,message);
    if(current?.revision!==ctx.revision || current?.savedCopyStudentId!==ctx.savedCopyStudentId)return miss();
    await auditDocumentAccess(req,id,access.branchId,"file");
    res.setHeader("X-Content-Type-Options","nosniff");
    res.setHeader("Content-Disposition",'attachment; filename="'+encodeURIComponent(doc.name)+'"');
    if(!await streamDocumentToResponse({fileKey:doc.fileKey,mimeType:doc.mimeType,fileData:null},res))return miss();
  });

router.get("/documents/:id/download", crmAction("documents.download"), requireAuth, requireAgentStaffPermission("documents"), downloadDocument, async (req, res): Promise<void> => {
  const id = recordId(req.params.id) ?? NaN;
  if (isNaN(id)) { res.status(400).json({ error: "Invalid id" }); return; }
  const [doc] = await db.select().from(documentsTable).where(and(eq(documentsTable.id, id), isNull(documentsTable.deletedAt), await documentApplicationScope(req)));
  if (!doc) { res.status(404).json({ error: "Document not found" }); return; }

  const access = await documentOwnerAccess(req, doc.studentId);
  if (!access.ok) { res.status(access.status).json({ error: access.error }); return; }
  await auditDocumentAccess(req, doc.id, access.branchId, "file");
  const wantsAttachment = req.query.disposition !== "inline";
  const downloadName = (req.query.filename as string | undefined) || doc.name;
  res.setHeader("Cache-Control", "private, no-store");
  if (wantsAttachment) {
    res.setHeader("Content-Disposition", `attachment; filename="${encodeURIComponent(downloadName)}"`);
  } else {
    res.setHeader("Content-Disposition", `inline; filename="${encodeURIComponent(downloadName)}"`);
  }
  try {
    const sent = await streamDocumentToResponse(doc, res);
    if (!sent) {
      if (doc.fileUrl) { res.redirect(doc.fileUrl); return; }
      res.status(404).json({ error: "No file content available" });
    }
  } catch (err) {
    logOperationalError("documents.operation_failed", err);
    if (!res.headersSent) res.status(500).json({ error: "Failed to download document" });
  }
});

// GET /documents/:id/file — signed, AUTH-FREE document fetch for external create
// webhooks (e.g. SIT n8n). Most CRM documents live as base64 in `file_data` with
// no public object-storage key, so an external system with no session cookie
// cannot fetch them. A short-lived HMAC signature (?exp=&sig=), issued by the
// portal profile builders via buildSignedDocumentPath, authorises the fetch.
// Invalid/expired/missing signatures → 403. Never logs the signature.
router.get("/documents/:id/file", async (req, res): Promise<void> => {
  const id = recordId(req.params.id) ?? NaN;
  if (isNaN(id) || id <= 0) { res.status(400).json({ error: "Invalid id" }); return; }
  const exp = Number(req.query.exp);
  const sig = typeof req.query.sig === "string" ? req.query.sig : "";
  if (!verifyDocumentSignature(id, exp, sig)) {
    res.status(403).json({ error: "Forbidden" }); return;
  }
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  const [doc] = await db
    .select({
      fileKey: documentsTable.fileKey,
      fileData: documentsTable.fileData,
      fileUrl: documentsTable.fileUrl,
      mimeType: documentsTable.mimeType,
      name: documentsTable.name,
    })
    .from(documentsTable)
    .where(and(eq(documentsTable.id, id), isNull(documentsTable.deletedAt), eq(documentsTable.status, "approved")));
  if (!doc) {
    res.status(404).json({ error: "Document unavailable" }); return;
  }
  if (!doc.fileKey && !doc.fileData && !doc.fileUrl) {
    console.warn(`[DOCUMENTS] signed file #${id} 404 — row exists but has no content (empty stub)`);
    res.status(404).json({ error: `Document #${id} has no file content (empty stub)` }); return;
  }
  // fileUrl-only rows (no object key / base64): redirect, but only to http(s)
  // to prevent SSRF via data:/file: URIs.
  if (!doc.fileKey && !doc.fileData) {
    const url = doc.fileUrl!;
    if (!isValidHttpUrl(url)) { res.status(422).json({ error: "Invalid document URL" }); return; }
    res.redirect(302, url);
    return;
  }
  res.setHeader("Cache-Control", "private, no-store");
  try {
    const sent = await streamDocumentToResponse(doc, res);
    if (!sent && !res.headersSent) {
      // Row exists but the storage object behind fileKey is gone and there is
      // no base64 fallback. Keep private storage keys out of the response.
      logOperationalError("documents.operation_failed", undefined, 404);
      res.status(404).json({
        error: "Document file missing in storage",
      });
    }
  } catch (err) {
    logOperationalError("documents.operation_failed", err);
    if (!res.headersSent) res.status(500).json({ error: "Failed to load document" });
  }
});

// Build a fully-qualified URL for an /api path, honouring the reverse proxy's
// X-Forwarded-* headers (production serves the api-server behind the edge proxy)
// and falling back to a relative path when no host can be determined.
function buildPublicApiUrl(req: import("express").Request, path: string): string {
  const fwdProto = req.headers["x-forwarded-proto"];
  const fwdHost = req.headers["x-forwarded-host"];
  const proto =
    (Array.isArray(fwdProto) ? fwdProto[0] : fwdProto)?.split(",")[0]?.trim() ||
    req.protocol;
  const host =
    (Array.isArray(fwdHost) ? fwdHost[0] : fwdHost)?.split(",")[0]?.trim() ||
    req.get("host") ||
    "";
  return host ? `${proto}://${host}${path}` : path;
}

// GET /students/:id/documents — student-scoped document listing. Reachable with
// an API token (documents:read scope) as well as cookie sessions. Access is
// gated by assertCanAccessStudent, which for an agent (API-token owner) enforces
// that the student belongs to the token's agency — closing the IDOR. Only
// content-bearing documents are returned so every downloadUrl is downloadable.
router.get("/students/:id/documents", crmAction("documents.view"), requireAuth, requireAgentStaffPermission("documents"), readDocument, async (req, res): Promise<void> => {
  const studentId = recordId(req.params.id) ?? NaN;
  if (isNaN(studentId)) { res.status(400).json({ error: "Invalid id" }); return; }

  const access = await assertCanAccessStudent(req, studentId, "document");
  if (!access.ok) { res.status(access.status).json({ error: access.error }); return; }

  const docs = await db
    .select({
      id: documentsTable.id,
      type: documentsTable.type,
      fileName: documentsTable.name,
      mimeType: documentsTable.mimeType,
      sizeBytes: documentsTable.sizeBytes,
      sourceAttachmentId: documentsTable.sourceAttachmentId,
    })
    .from(documentsTable)
    .where(and(
      eq(documentsTable.studentId, studentId),
      isNull(documentsTable.deletedAt), await documentApplicationScope(req),
      or(
        isNotNull(documentsTable.fileKey),
        isNotNull(documentsTable.fileUrl),
        isNotNull(documentsTable.fileData),
      ),
    ))
    .orderBy(desc(documentsTable.createdAt));

  res.json(docs.map((d) => ({
    id: d.id,
    type: d.type,
    fileName: d.fileName,
    mimeType: d.mimeType,
    sizeBytes: d.sizeBytes,
    sourceAttachmentId: d.sourceAttachmentId ?? null,
    downloadUrl: buildPublicApiUrl(req, `/api/students/${studentId}/documents/${d.id}/download`),
  })));
});

// GET /students/:id/documents/:docId/download — stream a single document's
// binary content. Same agency IDOR gate as the listing; the document is also
// re-bound to :id so a doc from another student cannot be fetched via this path.
router.get("/students/:id/documents/:docId/download", crmAction("documents.download"), requireAuth, requireAgentStaffPermission("documents"), downloadDocument, async (req, res): Promise<void> => {
  const studentId = recordId(req.params.id) ?? NaN;
  const docId = recordId(req.params.docId) ?? NaN;
  if (isNaN(studentId) || isNaN(docId)) { res.status(400).json({ error: "Invalid id" }); return; }

  const access = await assertCanAccessStudent(req, studentId, "document");
  if (!access.ok) { res.status(access.status).json({ error: access.error }); return; }

  const [doc] = await db
    .select()
    .from(documentsTable)
    .where(and(
      eq(documentsTable.id, docId),
      eq(documentsTable.studentId, studentId),
      isNull(documentsTable.deletedAt), await documentApplicationScope(req),
    ));
  if (!doc) { res.status(404).json({ error: "Document not found" }); return; }
  await auditDocumentAccess(req, doc.id, access.student.branchId, "file");
  const wantsAttachment = req.query.disposition !== "inline";
  const downloadName = (req.query.filename as string | undefined) || doc.name;
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader(
    "Content-Disposition",
    `${wantsAttachment ? "attachment" : "inline"}; filename="${encodeURIComponent(downloadName)}"`,
  );
  try {
    const sent = await streamDocumentToResponse(doc, res);
    if (!sent) {
      if (doc.fileUrl) { res.redirect(doc.fileUrl); return; }
      res.status(404).json({ error: "No file content available" });
    }
  } catch (err) {
    logOperationalError("documents.operation_failed", err);
    if (!res.headersSent) res.status(500).json({ error: "Failed to download document" });
  }
});

router.get("/documents/:id", crmAction("documents.view"), requireAuth, requireAgentStaffPermission("documents"), readDocument, async (req, res): Promise<void> => {
  const id = recordId(req.params.id) ?? NaN;
  if (isNaN(id)) { res.status(400).json({ error: "Invalid id" }); return; }
  const [doc] = await db.select(await readableFields(req)).from(documentsTable).where(and(eq(documentsTable.id, id), isNull(documentsTable.deletedAt), await documentApplicationScope(req)));
  if (!doc) { res.status(404).json({ error: "Document not found" }); return; }

  const access = await documentOwnerAccess(req, doc.studentId);
  if (!access.ok) { res.status(access.status).json({ error: access.error }); return; }
  await auditDocumentAccess(req, doc.id, access.branchId, "detail");
  res.json(doc);
});

router.get("/documents/:id/versions", crmAction("documents.view"), requireAuth, requireAgentStaffPermission("documents"), readDocument, async (req, res): Promise<void> => {
  const id = recordId(req.params.id) ?? NaN;
  if (!Number.isFinite(id) || id <= 0) { res.status(400).json({ error: "Invalid id" }); return; }

  const [current] = await db.select().from(documentsTable).where(
    and(eq(documentsTable.id, id), isNull(documentsTable.deletedAt), await documentApplicationScope(req)),
  );
  if (!current) { res.status(404).json({ error: "Document not found" }); return; }
  if (!current.studentId) { res.status(400).json({ error: "Document has no versionable owner" }); return; }

  const access = await assertCanAccessStudent(req, current.studentId, "document");
  if (!access.ok) { res.status(access.status).json({ error: access.error }); return; }

  const scope = current.applicationId
    ? eq(documentsTable.applicationId, current.applicationId)
    : isNull(documentsTable.applicationId);
  const versions = await db.select({
    id: documentsTable.id,
    name: documentsTable.name,
    type: documentsTable.type,
    status: documentsTable.status,
    mimeType: documentsTable.mimeType,
    sizeBytes: documentsTable.sizeBytes,
    createdAt: documentsTable.createdAt,
    updatedAt: documentsTable.updatedAt,
    deletedAt: documentsTable.deletedAt,
  }).from(documentsTable).where(and(
    eq(documentsTable.studentId, current.studentId),
    eq(documentsTable.type, current.type),
    scope,
  )).orderBy(desc(documentsTable.createdAt), desc(documentsTable.id));

  const total = versions.length;
  res.json({
    documentId: current.id,
    versions: versions.map((version, index) => ({
      ...version,
      version: total - index,
      isCurrent: version.id === current.id && version.deletedAt === null,
    })),
  });
});

router.patch("/documents/:id", crmAction("documents.verify", "documents.upload"), requireAuth, requireRole(...STAFF_ROLES), readDocument, async (req, res): Promise<void> => {
  const id = documentDeleteId(req.params.id);
  if (id === null) { res.status(400).json({ error: "Invalid id" }); return; }

  if (req.body.fileUrl !== undefined) {
    if (!isValidHttpUrl(req.body.fileUrl)) {
      res.status(400).json({ error: "fileUrl must be a valid http/https URL" });
      return;
    }
  }

  const updates: Record<string, unknown> = {};
  for (const key of DOC_PATCH_FIELDS) {
    if (req.body[key] !== undefined) {
      updates[key] = key === "type"
        ? normalizeDocumentTypeKey(req.body[key])
        : req.body[key];
    }
  }
  if (req.body.fileUrl !== undefined) updates.fileUrl = req.body.fileUrl;

  if (Object.keys(updates).length === 0) {
    res.status(400).json({ error: "No valid fields to update" });
    return;
  }
  const [existingDoc] = await db.select({ ...metadata, sourceStageDocumentId: documentsTable.sourceStageDocumentId, rev: sql<string>`xmin::text` }).from(documentsTable).where(and(eq(documentsTable.id, id), isNull(documentsTable.deletedAt)));
  if (!existingDoc) { res.status(404).json({ error: "Document not found" }); return; }
  const studentBindings = new Map<number, StudentBinding>();
  const isAdmin = req.user!.role === "super_admin";
  if (!existingDoc.studentId && !isAdmin) { res.status(403).json({ error: "Access denied" }); return; }
  if (existingDoc.studentId) {
    const access = await assertCanAccessStudent(req, existingDoc.studentId, "document");
    if (!access.ok) { res.status(access.status).json({ error: access.error }); return; }
    studentBindings.set(access.student.id, access.student);
  }
  const targetStudentId = updates.studentId !== undefined ? updates.studentId : existingDoc.studentId;
  const targetApplicationId = updates.applicationId !== undefined ? updates.applicationId : existingDoc.applicationId;
  // An ownerless document is a different visibility scope. Non-admin staff may
  // not detach a private student document into that shared legacy scope.
  if (!isAdmin && existingDoc.studentId && targetStudentId === null) {
    res.status(403).json({ error: "Removing document ownership requires an administrator" });
    return;
  }
  const binding = await checkDocumentMutationBinding(req, targetStudentId, targetApplicationId);
  if (!binding.ok) {
    res.status(binding.status).json({ error: binding.error, ...(binding.code ? { code: binding.code } : {}) });
    return;
  }
  // Never combine approval with changing the evidence it is based on.
  const changesOwner = binding.studentId !== existingDoc.studentId || binding.applicationId !== existingDoc.applicationId;
  const changesEvidence = changesOwner || updates.fileUrl !== undefined || (updates.type !== undefined && updates.type !== existingDoc.type);
  if (changesEvidence && (existingDoc.sourceStageDocumentId != null || updates.status === "approved")) {
    res.status(409).json({ error: "Submit replacement evidence for a separate review", code: "DOCUMENT_REVIEW_CONFLICT" }); return;
  }
  const expected = req.body.reviewTarget;
  if (expected !== undefined && (!expected || existingDoc.status !== "pending" ||
      expected.studentId !== existingDoc.studentId || expected.applicationId !== existingDoc.applicationId ||
      expected.type !== existingDoc.type || expected.updatedAt !== existingDoc.updatedAt.toISOString())) {
    res.status(409).json({ error: "This document changed. Review the current version.", code: "DOCUMENT_REVIEW_CONFLICT" });
    return;
  }
  if (updates.studentId !== undefined) updates.studentId = binding.studentId;
  if (updates.applicationId !== undefined) updates.applicationId = binding.applicationId;
  // Recheck the exact authorized source binding in the write predicate. An
  // administrator can move the document while this request waits on its row;
  // a stale authorization must not mutate that new owner's document.
  const doc = await db.transaction(async tx => {
    const required = ["documents.view"];
    if (updates.status !== undefined) required.push("documents.verify");
    if (Object.keys(updates).some(key => key !== "status")) required.push("documents.upload");
    const permissions = await lockWriteActor(tx, req, required);
    if (binding.student && !studentBindings.has(binding.student.id)) studentBindings.set(binding.student.id, binding.student);
    await lockDocumentTargets(tx, req, permissions, studentBindings, [existingDoc, binding], false, updates.status === "approved");
    // A permitted rebind or replacement never carries a previous approval.
    const review = changesEvidence && existingDoc.status === "approved" && updates.status === undefined
      ? { status: "pending", reviewedBy: null }
      : updates.status !== undefined && updates.status !== existingDoc.status
        ? { reviewedBy: updates.status === "pending" ? null : req.user!.id } : {};
    const [changed] = await tx.update(documentsTable).set({ ...updates, ...review })
      .where(and(authorizedDocumentBinding(existingDoc), sql`xmin::text = ${existingDoc.rev}`)).returning(documentFields(permissions));
    if (!changed) throw new DocumentBindingChanged();
    if (existingDoc.applicationId && (changesEvidence || updates.status === "rejected")) {
      await releaseOpenDocumentResponses(tx, existingDoc.applicationId, [changed.id]);
    }
    if (updates.status === "approved" && existingDoc.status !== "approved" && changed.studentId) {
      if (changed.applicationId) {
        await handleMissingDocFulfillment(tx, changed.applicationId, changed.studentId, changed.id, req.user!.id);
      }
      await enqueueLegacyDocumentReconcile(tx, changed.id, changed.studentId, changed.applicationId, changed.type, req.user!.id, null);
    }
    await tx.insert(auditLogsTable).values({ userId: req.user!.id, action: "update_document", resource: "document", resourceId: id,
      changes: JSON.stringify({ changedFields: Object.keys({ ...updates, ...review }).sort(), studentId: changed.studentId,
        applicationId: changed.applicationId, branchId: binding.student?.branchId ?? null,
        previousBranchId: existingDoc.studentId ? studentBindings.get(existingDoc.studentId)?.branchId ?? null : null }), ipAddress: req.ip });
  if (updates.status && existingDoc && updates.status !== existingDoc.status) {
    const recipientIds: number[] = [];
    if (changed.studentId) {
      const [student] = await tx.select({ userId: studentsTable.userId, assignedToId: studentsTable.assignedToId }).from(studentsTable).where(eq(studentsTable.id, changed.studentId));
      if (student?.userId) recipientIds.push(student.userId);
      if (student?.assignedToId) recipientIds.push(student.assignedToId);
    }
      await enqueueLegacyNotification(tx, {
        actorUserId: req.user!.id,
        event: "document.status_changed",
        title: "Document Status Updated",
        body: `Document "${changed.name}" status changed to "${updates.status}".`,
        actionUrl: changed.studentId ? `/staff/students/${changed.studentId}` : `/staff/documents`,
        icon: "FileCheck",
        data: { documentId:changed.id, studentId:changed.studentId, applicationId:changed.applicationId },
        recipientUserIds: recipientIds.length > 0 ? recipientIds : undefined,
        templateVars: { documentName: changed.name, documentType: changed.type || "", newStatus: String(updates.status) },
      });

  }



    return changed;
  }).catch(error => { if (error instanceof DocumentBindingChanged) return null; throw error; });
  if (!doc) { res.status(409).json({ error: "Document ownership changed; reload before editing", code: "DOCUMENT_BINDING_CHANGED" }); return; }


  if (updates.status === "approved" && existingDoc.status !== "approved" && existingDoc.sourceStageDocumentId && doc.applicationId) {
    await maybeReconcileVisaApplication(doc.applicationId, req.user!.id);
  }
  res.json(doc);
});

router.post("/documents/bulk-delete", crmAction("documents.delete"), requireAuth, requireRole(...STAFF_ROLES), deleteDocument, async (req, res): Promise<void> => {
  const { ids } = req.body;
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > MAX_DOCUMENT_DELETE_IDS) {
    res.status(400).json({ error: "ids array is required" });
    return;
  }
  const parsedIds = ids.map(documentDeleteId);
  if (parsedIds.some(id => id === null)) {
    res.status(400).json({ error: "No valid ids provided" });
    return;
  }
  const numericIds = [...new Set(parsedIds as number[])];
  const docs = await db.select({ id: documentsTable.id, studentId: documentsTable.studentId, applicationId: documentsTable.applicationId, type: documentsTable.type })
    .from(documentsTable).where(and(inArray(documentsTable.id, numericIds), isNull(documentsTable.deletedAt)));
  if (docs.length !== numericIds.length) {
    res.status(404).json({ error: "No documents found" });
    return;
  }
  // Verify each targeted document's student is accessible.
  const isAdmin = req.user!.role === "super_admin";
  const studentBindings = new Map<number, StudentBinding>();
  if (!isAdmin) {
    for (const doc of docs) {
      if (!doc.studentId) { res.status(403).json({ error: "Access denied" }); return; }
      if (studentBindings.has(doc.studentId)) continue;
      const access = await assertCanAccessStudent(req, doc.studentId, "document");
      if (!access.ok) { res.status(403).json({ error: "Access denied: one or more documents are outside your scope" }); return; }
      studentBindings.set(doc.studentId, access.student);
    }
  }
  try {
    await db.transaction(async tx => {
      const permissions = await lockWriteActor(tx, req, ["documents.view", "documents.delete"]);
      await lockDocumentTargets(tx, req, permissions, studentBindings, docs);
      // Deterministic order avoids opposing bulk commands taking row locks in
      // opposite orders. Recheck every binding after acquiring those locks;
      // only metadata is loaded, never the potentially large file_data column.
      const ids = docs.map(d => d.id);
      const locked = await tx.select({ id: documentsTable.id, studentId: documentsTable.studentId, applicationId: documentsTable.applicationId, deletedAt: documentsTable.deletedAt })
        .from(documentsTable).where(inArray(documentsTable.id, ids)).orderBy(asc(documentsTable.id)).for("update");
      const expected = new Map(docs.map(d => [d.id, d]));
      if (locked.length !== docs.length || locked.some(d => d.deletedAt !== null || d.studentId !== expected.get(d.id)?.studentId || d.applicationId !== expected.get(d.id)?.applicationId)) throw new DocumentBindingChanged();
      await tx.update(documentsTable).set({ deletedAt: new Date() }).where(inArray(documentsTable.id, ids));
      const releases = new Map<number, number[]>();
      for (const d of locked) if (d.applicationId) {
        if (!releases.has(d.applicationId)) releases.set(d.applicationId, []);
        releases.get(d.applicationId)!.push(d.id);
      }
      for (const [appId, responses] of releases) await releaseOpenDocumentResponses(tx, appId, responses);
      await tx.insert(auditLogsTable).values({ userId: req.user!.id, action: "bulk_delete_documents", resource: "document",
        changes: JSON.stringify({ count: docs.length, ids, branchByDocument: Object.fromEntries(docs.map(d =>
          [d.id, d.studentId ? studentBindings.get(d.studentId)?.branchId ?? null : null])) }), ipAddress: req.ip });
      for (const sid of new Set(docs.filter(d=>d.studentId && (d.type==="photo" || d.type==="photograph")).map(d=>d.studentId!))) await recomputeStudentPhoto(sid,tx,true);
    });
  } catch (error) {
    if (!(error instanceof DocumentBindingChanged)) throw error;
    res.status(409).json({ error: "Document ownership changed; reload before editing", code: "DOCUMENT_BINDING_CHANGED" }); return;
  }


  res.json({ deleted: docs.length });
});

router.delete("/documents/:id", crmAction("documents.delete"), requireAuth, requireRole(...STAFF_ROLES, ...AGENT_ROLES), requireAgentStaffPermission("documents"), deleteDocument, async (req, res): Promise<void> => {
  const id = documentDeleteId(req.params.id);
  if (id === null) { res.status(400).json({ error: "Invalid id" }); return; }
  const [doc] = await db.select({ id: documentsTable.id, studentId: documentsTable.studentId, applicationId: documentsTable.applicationId, type: documentsTable.type })
    .from(documentsTable).where(and(eq(documentsTable.id, id), isNull(documentsTable.deletedAt)));
  if (!doc) { res.status(404).json({ error: "Document not found" }); return; }

  const user = req.user!;
  const studentBindings = new Map<number, StudentBinding>();
  if (user.role !== "super_admin") {
    if (!doc.studentId) { res.status(403).json({ error: "Access denied" }); return; }
    const access = await assertCanAccessStudent(req, doc.studentId, "document");
    if (!access.ok) { res.status(access.status).json({ error: access.error }); return; }
    studentBindings.set(doc.studentId, access.student);
  }

  try {
    await db.transaction(async tx => {
      const permissions = await lockDocumentActor(tx, req, ["documents.view", "documents.delete"]);
      await lockDocumentTargets(tx, req, permissions, studentBindings, [doc]);
      const changed = await tx.update(documentsTable).set({ deletedAt: new Date() })
        .where(authorizedDocumentBinding(doc)).returning({ id: documentsTable.id });
      if (changed.length !== 1) throw new DocumentBindingChanged();
      if (doc.applicationId) await releaseOpenDocumentResponses(tx, doc.applicationId, [id]);
      await tx.insert(auditLogsTable).values({ userId: user.id, action: "delete_document", resource: "document", resourceId: id, changes: JSON.stringify({ branchId: doc.studentId ? studentBindings.get(doc.studentId)?.branchId ?? null : null, studentId: doc.studentId, applicationId: doc.applicationId }), ipAddress: req.ip });
      if (doc.studentId && (doc.type==="photo" || doc.type==="photograph")) await recomputeStudentPhoto(doc.studentId,tx,true);
    });
  } catch (error) {
    if (!(error instanceof DocumentBindingChanged)) throw error;
    res.status(409).json({ error: "Document ownership changed; reload before editing", code: "DOCUMENT_BINDING_CHANGED" }); return;
  }


  res.sendStatus(204);
});

router.get("/documents/download-zip/:studentId", crmAction("documents.download"), requireAuth, requireRole(...STAFF_ROLES, ...AGENT_ROLES), requireAgentStaffPermission("documents"), downloadDocument, async (req, res): Promise<void> => {
  const studentId = recordId(req.params.studentId) ?? NaN;
  if (isNaN(studentId)) { res.status(400).json({ error: "Invalid studentId" }); return; }

  const access = await assertCanAccessStudent(req, studentId, "document");
  if (!access.ok) { res.status(access.status).json({ error: access.error }); return; }
  const student = access.student;

  // When profileOnly is requested, exclude application-scoped documents so the
  // ZIP matches the student's profile-documents list shown in the UI.
  const profileOnly = req.query.profileOnly === "true" || req.query.profileOnly === "1";

  // When applicationId is provided, scope the ZIP to a single application's
  // documents so the "download all" button on each application group only
  // bundles that application's files.
  const applicationIdRaw = req.query.applicationId;
  let applicationId: number | null = null;
  if (applicationIdRaw !== undefined) {
    applicationId = parseInt(String(applicationIdRaw), 10);
    if (isNaN(applicationId)) { res.status(400).json({ error: "Invalid applicationId" }); return; }
  }

  const docs = await db.select(DOCUMENT_EXPORT_COLUMNS).from(documentsTable).where(
    and(
      eq(documentsTable.studentId, studentId),
      isNull(documentsTable.deletedAt), await documentApplicationScope(req),
      or(sql`NULLIF(${documentsTable.fileKey}, '') IS NOT NULL`, sql`NULLIF(${documentsTable.fileData}, '') IS NOT NULL`),
      ...(profileOnly ? [isNull(documentsTable.applicationId)] : []),
      ...(applicationId !== null ? [eq(documentsTable.applicationId, applicationId)] : []),
    )
  ).orderBy(asc(documentsTable.id)).limit(DOCUMENT_OPERATION_LIMITS.zip.maxFiles + 1);

  if (docs.length === 0) {
    res.status(404).json({ error: "No documents found for this student" });
    return;
  }

  const studentName = sanitizeFileName(`${student.firstName}_${student.lastName}`).slice(0, 180);
  const seenNames = new Set<string>();
  await sendDocumentExport(req, res, "zip", docs.map(doc => ({ ...doc, exportName: exportDocumentName(student.firstName, student.lastName, doc.type, doc.mimeType, doc.id, seenNames) })), `${studentName}_documents.zip`, exportAudit(req, "zip"));
});

router.post("/documents/merge-pdf", crmAction("documents.upload"), requireAuth, requireRole(...STAFF_ROLES, ...AGENT_ROLES), requireAgentStaffPermission("documents"), downloadDocument, async (req, res): Promise<void> => {
  const { documentIds } = req.body;

  if (!Array.isArray(documentIds) || documentIds.length < 2) {
    res.status(400).json({ error: "At least 2 document IDs are required" });
    return;
  }

  if (documentIds.length > DOCUMENT_OPERATION_LIMITS.pdf.maxFiles) {
    res.status(413).json({ error: "Failed to merge PDFs", code: "DOCUMENT_OPERATION_LIMIT" }); return;
  }
  const ids = documentIds.map(documentDeleteId);
  if (ids.some(id => id === null)) { res.status(400).json({ error: "Invalid id" }); return; }
  const numericIds = [...new Set(ids as number[])];
  const docs = await db.select(DOCUMENT_EXPORT_COLUMNS).from(documentsTable).where(
    and(inArray(documentsTable.id, numericIds), isNull(documentsTable.deletedAt), await documentApplicationScope(req))
  );

  const pdfDocs = docs.filter(d => (d.hasInline || d.fileKey) && d.mimeType === "application/pdf");
  if (pdfDocs.length < 2) {
    res.status(400).json({ error: "At least 2 PDF documents are required for merge" });
    return;
  }

  for (const studentId of new Set(docs.map(doc => doc.studentId))) {
    const access = await documentOwnerAccess(req, studentId);
    if (!access.ok) { res.status(access.status).json({ error: access.error }); return; }
  }

  if (docs.length !== numericIds.length) { res.status(404).json({ error: "Document not found" }); return; }
  const byId = new Map(pdfDocs.map(doc => [doc.id, doc]));
  const ordered = numericIds.flatMap(id => byId.has(id) ? [{ ...byId.get(id)!, exportName: `document-${id}.pdf` }] : []);
  await sendDocumentExport(req, res, "pdf", ordered, "merged_documents.pdf", exportAudit(req, "pdf"));
});

router.post("/documents/:id/extract", crmAction("documents.upload"), requireAuth, requireRole(...STAFF_ROLES, ...AGENT_ROLES), requireAgentStaffPermission("documents"), downloadDocument, async (req, res): Promise<void> => {
  const id = documentDeleteId(req.params.id);
  if (id === null) { res.status(400).json({ error: "Invalid id" }); return; }
  const [doc] = await db.select({ id:documentsTable.id, studentId:documentsTable.studentId, applicationId:documentsTable.applicationId,
    updatedAt:documentsTable.updatedAt, fileKey:documentsTable.fileKey, fileUrl:documentsTable.fileUrl,
    hasInline:sql<boolean>`length(${documentsTable.fileData})>0` }).from(documentsTable).where(and(eq(documentsTable.id, id), isNull(documentsTable.deletedAt)));
  if (!doc) { res.status(404).json({ error: "Document not found" }); return; }

  const user = req.user!;
  if (!doc.studentId) { res.status(422).json({ error: "INTAKE_PROFILE_REQUIRED" }); return; }
  const access = await assertCanAccessStudent(req, doc.studentId, "document");
  if (!access.ok) { res.status(access.status).json({ error: access.error }); return; }

  if (!hasStoredDocumentContent(doc) && !doc.hasInline) {
    res.status(422).json({ error: "Document has no file attached. Upload a file before extracting." });
    return;
  }

  const requestId = await db.transaction(async tx => {
    const permissions = await lockDocumentActor(tx, req, ["documents.view", "documents.download"]);
    await lockDocumentTargets(tx, req, permissions, new Map([[access.student.id, access.student]]), [doc]);
    const [locked] = await tx.select({ updatedAt: documentsTable.updatedAt }).from(documentsTable)
      .where(authorizedDocumentBinding(doc)).for("share");
    if (!locked || locked.updatedAt.getTime() !== doc.updatedAt.getTime()) throw new DocumentBindingChanged();
    return requestDocumentProfileReview(tx, doc.studentId!, doc.id, user.id);
  });
  if (!requestId) { res.status(409).json({ error: "INTAKE_REFRESH_REQUIRED" }); return; }
  res.status(202).json({ requestId, documentId: id, requiresStudentApproval: true, profileUpdated: false,
    actionUrl: `/student/documents?reviewDoc=${id}` });
});

const handleDocumentBindingError: ErrorRequestHandler = (error, _req, res, next) => {
  if (!(error instanceof DocumentBindingChanged)) return next(error);
  res.status(409).json({ error: "Document ownership changed; reload before editing", code: "DOCUMENT_BINDING_CHANGED" });
};
router.use(handleDocumentBindingError, handleWriteAuthorityError);
export default router;
