import { crmAction } from "../lib/auth";
import { validAgencyStaff } from "../lib/agencyStaff";
import { writeAuditInTransaction } from "../lib/transactionAudit";
import { recordApplicationNotice } from "../lib/notifications/applicationNotice";
import { maybeReconcileVisaApplication } from "../lib/visaPreparation/lifecycle";
import { Router, type IRouter, type Request, type RequestHandler } from "express";
import express from "express";
import { db, agencyAssignedStaffTable, applicationStageDocumentsTable, applicationsTable, studentsTable, usersTable, pipelineStagesTable, universitiesTable, programsTable, documentsTable, auditLogsTable } from "@workspace/db";
import { enqueueLegacyDocumentReconcile } from "../lib/legacyNotificationOutbox";
import { handleMissingDocFulfillment, releaseOpenDocumentResponses } from "../lib/missingDocsFulfillment";
import { checkMandatoryDocsForApplication } from "../lib/mandatoryDocs.js";
import { eq, and, sql, desc, isNull, getTableColumns, inArray, or } from "drizzle-orm";
import { requireAuth, requireAgentStaffPermission, requirePermission, logAudit } from "../lib/auth";
import { STAFF_ROLES, ADMIN_ROLES, isAgentRole, isStaffRole } from "../lib/roles";
import { canUploadStageDocument } from "../lib/stagePermissions";
import { getAgentVisibleIds } from "../lib/agentVisibility";
import { validateUploadedFile, validateUploadedFileBuffer, sanitizeFileName } from "../lib/fileUploadValidation";
import { processUpload, UploadTooLargeError } from "../lib/uploads/processUpload";
import { buildDocNameFromParts } from "../lib/docNaming";
import { getVisibleBranchIds, visibleRecordBranches } from "../lib/branchScope";
import { getEffectivePermissionSet } from "../lib/permissions";
import { handleWriteAuthorityError, WriteAuthorityChanged } from "../lib/writeAuthority";
import { lockDocumentActor, lockDocumentSubjects } from "../lib/documentWriteScope";
import { lockDocumentTypes } from "../lib/documentRequirementInput";
import { recordId } from "../lib/recordId";
import { isDeepStrictEqual } from "node:util";
import { assertCanAccessStudent } from "../lib/studentAccess";
import { ObjectNotFoundError, ObjectStorageService } from "../lib/objectStorage";

const router: IRouter = Router();

// Stage-document uploads carry base64-encoded files in the JSON body. The
// global parser caps requests at 1MB which fails even small PDFs; allow up
// to ~25MB (~18MB raw file) for the upload route specifically. The global
// parser is skipped for this path via app.ts LARGE_BODY_PATH_REGEXES.
const stageDocsJsonParser = express.json({ limit: "25mb" });

interface StageBehavior {
  uploadPermissionLevel: string;
  tracksOfferExpiry: boolean;
  requiresValidUntil: boolean;
}

async function getStageBehavior(stageKey: string, tx?: Tx): Promise<StageBehavior | null> {
  const query = (tx ?? db).select({
    uploadPermissionLevel: pipelineStagesTable.uploadPermissionLevel,
    tracksOfferExpiry: pipelineStagesTable.tracksOfferExpiry,
    requiresValidUntil: pipelineStagesTable.requiresValidUntil,
  }).from(pipelineStagesTable)
    .where(and(
      eq(pipelineStagesTable.entityType, "application"),
      eq(pipelineStagesTable.key, stageKey),
    ));
  const [row] = await (tx ? query.for("share") : query);
  if (!row) return null;
  return {
    uploadPermissionLevel: row.uploadPermissionLevel || "none",
    tracksOfferExpiry: !!row.tracksOfferExpiry,
    requiresValidUntil: !!row.requiresValidUntil,
  };
}

// A student's dossier and each application have independent scopes.
// Apply both in the document query, including when a student has several applications.
const privateStagePaths = ["/applications/:id/stage-documents", "/applications/:id/missing-doc-notes", "/students/:id/application-documents"];
router.use(privateStagePaths, (_req, res, next) => {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  next();
});

const editGrants = ["documents.view", "documents.upload"];
const deleteGrants = ["documents.view", "documents.delete"];

function staffStageGrant(...keys: string[]): RequestHandler {
  const check = requirePermission(...keys);
  return (req, res, next) => isStaffRole(req.user!.role) ? check(req, res, next) : next();
}

const { fileData: _data, fileUrl: _url, ...stageMetadata } = getTableColumns(applicationStageDocumentsTable);

async function linkColumn(req: Request) {
  const user = req.user!;
  return !isStaffRole(user.role) || (await getEffectivePermissionSet(user)).has("documents.download")
    ? applicationStageDocumentsTable.fileUrl : sql<null>`null`.as("file_url");
}

async function stageScope(req: Request, lockedGrants?: ReadonlySet<string>) {
  const user = req.user!;
  const active = and(isNull(applicationsTable.deletedAt), isNull(studentsTable.deletedAt),
    eq(applicationsTable.branchId, studentsTable.branchId));
  if (isStaffRole(user.role)) {
    const branches = await getVisibleBranchIds(user.id, user.role, user);
    const grants = lockedGrants ?? await getEffectivePermissionSet(user);
    const allAssignees = ADMIN_ROLES.includes(user.role) || grants.has("records.view_others");
    return and(
      active,
      visibleRecordBranches(applicationsTable.branchId, branches),
      visibleRecordBranches(studentsTable.branchId, branches),
      allAssignees ? undefined : or(
        isNull(applicationsTable.assignedToId), eq(applicationsTable.assignedToId, user.id),
      ),
      allAssignees ? undefined : or(
        eq(studentsTable.assignedToId, user.id),
        grants.has("records.view_unassigned") ? isNull(studentsTable.assignedToId) : undefined,
        inArray(studentsTable.agentId, db.select({ id: agencyAssignedStaffTable.agentId })
          .from(agencyAssignedStaffTable).where(and(eq(agencyAssignedStaffTable.userId, user.id),
            validAgencyStaff(agencyAssignedStaffTable.agentId, user.id, true)))),
      ),
    );
  }
  if (user.role === "student") return and(active, eq(studentsTable.userId, user.id));
  if (isAgentRole(user.role)) {
    const visible = await getAgentVisibleIds(user.id, user.role);
    const branches = await getVisibleBranchIds(user.id, user.role, user);
    return and(active, inArray(applicationsTable.agentId, visible), inArray(studentsTable.agentId, visible),
      visibleRecordBranches(applicationsTable.branchId, branches),
      visibleRecordBranches(studentsTable.branchId, branches));
  }
  return sql`false`;
}

// Keep the precise subject through body parsing and file processing. A user
// can legitimately see two students but a pending file belongs to just one.
const stageBinding = {
  studentId: applicationsTable.studentId, stage: applicationsTable.stage, applicationBranchId: applicationsTable.branchId,
  applicationAgent: applicationsTable.agentId, applicationAssignee: applicationsTable.assignedToId,
  agentId: studentsTable.agentId, userId: studentsTable.userId,
  assignedToId: studentsTable.assignedToId, branchId: studentsTable.branchId,
};
export async function verifyApplicationAccess(req: Request, applicationId: number) {
  if (!Number.isSafeInteger(applicationId) || applicationId <= 0 || applicationId > 2147483647) return null;
  const [app] = await db.select(stageBinding).from(applicationsTable)
    .innerJoin(studentsTable, eq(studentsTable.id, applicationsTable.studentId))
    .where(and(eq(applicationsTable.id, applicationId), await stageScope(req)));
  return app ?? null;
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

type StageBinding = NonNullable<Awaited<ReturnType<typeof verifyApplicationAccess>>>;

// Access to two applications or students does not transfer a pending command
// between them. Check the original subject and its scope under the row locks.
async function lockStageWrite(tx: Tx, req: Request, id: number, expected: StageBinding, required: string[]) {
  const grants = await lockDocumentActor(tx, req, required);
  const [binding] = await tx.select(stageBinding).from(applicationsTable)
    .innerJoin(studentsTable, eq(studentsTable.id, applicationsTable.studentId))
    .where(and(eq(applicationsTable.id, id), await stageScope(req, grants))).for("update");
  if (!binding || !isDeepStrictEqual(binding, expected)) throw new WriteAuthorityChanged();
  await lockDocumentSubjects(tx, req, grants, [binding], false, binding.applicationAgent,
    binding.applicationBranchId === null ? [] : [binding.applicationBranchId]);
  return { ...binding, grants, audit: { branchId: binding.branchId, applicationBranchId: binding.applicationBranchId } };
}

async function scopedStageDocuments(req: Request) {
  return inArray(applicationStageDocumentsTable.applicationId,
    db.select({ id: applicationsTable.id }).from(applicationsTable)
      .innerJoin(studentsTable, eq(studentsTable.id, applicationsTable.studentId))
      .where(await stageScope(req)));
}

router.get("/applications/:id/stage-documents", crmAction("documents.view"), requireAuth, requireAgentStaffPermission("documents"), staffStageGrant("documents.view"), async (req, res): Promise<void> => {
  const applicationId = recordId(req.params.id);
  if (applicationId === null) { res.status(400).json({ error: "Invalid record ID" }); return; }
  const user = req.user!;

  const hasAccess = await verifyApplicationAccess(req, applicationId);
  if (!hasAccess) { res.status(403).json({ error: "Access denied" }); return; }

  const { stage, page = "1", limit = "100" } = req.query as Record<string, string>;
  const pageNum = Math.max(1, parseInt(page, 10));
  const limitNum = Math.min(200, Math.max(1, parseInt(limit, 10)));
  const offset = (pageNum - 1) * limitNum;
  const conditions = [eq(applicationStageDocumentsTable.applicationId, applicationId), await scopedStageDocuments(req)];
  if (stage) conditions.push(eq(applicationStageDocumentsTable.stage, stage));

  const docs = await db
    .select({
      id: applicationStageDocumentsTable.id,
      applicationId: applicationStageDocumentsTable.applicationId,
      stage: applicationStageDocumentsTable.stage,
      fileName: applicationStageDocumentsTable.fileName,
      fileUrl: await linkColumn(req),
      mimeType: applicationStageDocumentsTable.mimeType,
      sizeBytes: applicationStageDocumentsTable.sizeBytes,
      uploadedBy: applicationStageDocumentsTable.uploadedBy,
      uploadedByRole: applicationStageDocumentsTable.uploadedByRole,
      uploadedByName: applicationStageDocumentsTable.uploadedByName,
      sourceType: applicationStageDocumentsTable.sourceType,
      isMissingDocNote: applicationStageDocumentsTable.isMissingDocNote,
      validUntil: applicationStageDocumentsTable.validUntil,
      expiryNotifiedThresholds: applicationStageDocumentsTable.expiryNotifiedThresholds,
      hasFileData: sql<boolean>`${applicationStageDocumentsTable.fileData} IS NOT NULL`.as("has_file_data"),
      createdAt: applicationStageDocumentsTable.createdAt,
    })
    .from(applicationStageDocumentsTable)
    .where(and(...conditions))
    .orderBy(desc(applicationStageDocumentsTable.createdAt))
    .limit(limitNum)
    .offset(offset);

  res.json(docs);
});

router.post("/applications/:id/stage-documents", crmAction("documents.upload"), requireAuth, requireAgentStaffPermission("documents"), staffStageGrant(...editGrants), async (req, res, next): Promise<void> => {
  const id = String(req.params.id);
  const applicationId = Number(id);
  if (recordId(id) === null) {
    res.status(400).json({ error: "Invalid application ID" });
    return;
  }
  const target = await verifyApplicationAccess(req, applicationId);
  if (!target) {
    res.status(403).json({ error: "Access denied" });
    return;
  }
  res.locals.uploadTarget = target;
  next();
}, stageDocsJsonParser, async (req, res): Promise<void> => {
  const applicationId = Number(req.params.id);
  const user = req.user!;

  // An upload may take time. Recheck scope before processing its contents.
  const target = await verifyApplicationAccess(req, applicationId);
  if (!target?.branchId || !isDeepStrictEqual(target, res.locals.uploadTarget)) {
    res.status(403).json({ error: "Access denied" });
    return;
  }
  if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
    res.status(400).json({ error: "Invalid stage document body" });
    return;
  }
  const { stage, fileName, fileUrl, validUntil, documentNameOverride, respondingToNoteId } = req.body;
  let { fileData, mimeType } = req.body;
  let sizeBytes: number | null = null;
  if ((fileData != null && typeof fileData !== "string") || (fileUrl != null && typeof fileUrl !== "string") ||
      (mimeType != null && (typeof mimeType !== "string" || /[\r\n\0]/.test(mimeType))) ||
      (fileData && fileUrl) || (documentNameOverride != null && typeof documentNameOverride !== "string")) {
    res.status(400).json({ error: "Provide a single document source with valid metadata" });
    return;
  }

  if (typeof stage !== "string" || !stage.trim() || typeof fileName !== "string" || !fileName.trim()) {
    res.status(400).json({ error: "stage and fileName are required" });
    return;
  }
  const parsedRespondingToNoteId = respondingToNoteId == null ? undefined : recordId(respondingToNoteId);
  if (parsedRespondingToNoteId === null) {
    res.status(400).json({ error: "respondingToNoteId must be a positive integer" });
    return;
  }

  // Task #167 — when admin configured a Document Name on a stage-action
  // upload button, that name takes priority over the descriptive default.
  // Keep original extension from the uploaded file.
  let overrideBase: string | null = null;
  if (typeof documentNameOverride === "string" && documentNameOverride.trim()) {
    const trimmed = documentNameOverride.trim().slice(0, 64);
    const dot = String(fileName).lastIndexOf(".");
    const ext = dot > 0 ? String(fileName).slice(dot) : "";
    overrideBase = `${trimmed}${ext}`;
  }

  const behavior = await getStageBehavior(stage);
  if (!behavior || behavior.uploadPermissionLevel === "none") {
    res.status(400).json({ error: "Document upload not allowed for this stage" });
    return;
  }

  if (!canUploadStageDocument(behavior.uploadPermissionLevel, user.role)) {
    res.status(403).json({ error: "You do not have permission to upload documents for this stage" });
    return;
  }
  let validUntilDate: Date | null = null;
  if (validUntil) {
    const parsed = new Date(validUntil);
    if (isNaN(parsed.getTime())) {
      res.status(400).json({ error: "validUntil must be a valid date" });
      return;
    }
    validUntilDate = parsed;
  }
  if (behavior.requiresValidUntil && !validUntilDate) {
    res.status(400).json({ error: "validUntil is required for this stage" });
    return;
  }

  const [appStudent] = await db.select({ firstName: studentsTable.firstName, lastName: studentsTable.lastName })
    .from(studentsTable).where(and(eq(studentsTable.id, target.studentId), isNull(studentsTable.deletedAt),
      eq(studentsTable.branchId, target.branchId)));
  if (!appStudent) throw new WriteAuthorityChanged();
  const descriptiveName = buildDocNameFromParts(appStudent.firstName, appStudent.lastName, stage, mimeType);
  // Priority: admin-configured Document Name > descriptive student name > raw upload name.
  const safeName = overrideBase
    ? sanitizeFileName(overrideBase)
    : (descriptiveName ?? sanitizeFileName(fileName));

  if (fileData) {
    if (!mimeType) {
      res.status(400).json({ error: "mimeType is required for file uploads" });
      return;
    }
    const buffer = Buffer.from(fileData, "base64");
    if (!buffer.length || buffer.toString("base64") !== fileData) {
      res.status(400).json({ error: "Invalid base64 file data" });
      return;
    }
    sizeBytes = buffer.length;
    const validationError = await validateUploadedFileBuffer(safeName, mimeType, buffer);
    if (validationError) {
      const httpStatus = validationError.type === "size_exceeded" ? 413 : 400;
      res.status(httpStatus).json({ error: validationError.message });
      return;
    }

    // System-wide document size policy chokepoint: shrink anything over the
    // portal-ready target before it's persisted as base64 fileData.
    try {
      const processed = await processUpload(buffer, safeName, mimeType);
      if (processed.meta.compressed) {
        fileData = processed.buffer.toString("base64");
        mimeType = processed.mime;
        sizeBytes = processed.buffer.length;
      }
    } catch (err) {
      if (err instanceof UploadTooLargeError) {
        res.status(413).json({ error: err.message });
        return;
      }
      console.error("[STAGE-DOC] processUpload failed, keeping original");
    }
  }

  if (fileUrl) {
    try {
      const url = new URL(fileUrl);
      if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password || /[\r\n\0]/.test(fileUrl)) {
        res.status(400).json({ error: "fileUrl must use http or https protocol" });
        return;
      }
    } catch {
      res.status(400).json({ error: "fileUrl must be a valid URL" });
      return;
    }
  }

  if (!fileData && !fileUrl) {
    res.status(400).json({ error: "Either fileData or fileUrl is required" });
    return;
  }

  const uploaderName = `${user.firstName || ""} ${user.lastName || ""}`.trim() || user.email;

  const docType = (typeof documentNameOverride === "string" && documentNameOverride.trim())
    ? documentNameOverride.trim()
    : stage;
  const doc = await db.transaction(async (tx) => {
    const appRow = await lockStageWrite(tx, req, applicationId, target, editGrants);
    if (!isDeepStrictEqual(await getStageBehavior(stage, tx), behavior)) throw new WriteAuthorityChanged();
    if (parsedRespondingToNoteId !== undefined) {
      const [open] = await tx.select({ id: applicationStageDocumentsTable.id, fileName: applicationStageDocumentsTable.fileName }).from(applicationStageDocumentsTable)
        .where(and(eq(applicationStageDocumentsTable.id, parsedRespondingToNoteId),
          eq(applicationStageDocumentsTable.applicationId, applicationId), eq(applicationStageDocumentsTable.isMissingDocNote, true),
          isNull(applicationStageDocumentsTable.fulfilledAt), isNull(applicationStageDocumentsTable.respondedAt))).for("update");
      if (!open || open.fileName?.trim() !== docType) throw new WriteAuthorityChanged();
    }
    const [inserted] = await tx.insert(applicationStageDocumentsTable).values({
      applicationId,
      stage,
      fileName: safeName,
      fileData: fileData || null,
      fileUrl: fileUrl || null,
      mimeType: mimeType || null,
      sizeBytes,
      uploadedBy: user.id,
      uploadedByRole: user.role,
      uploadedByName: uploaderName,
      isMissingDocNote: false,
      validUntil: behavior.tracksOfferExpiry ? validUntilDate : null,
    }).returning(stageMetadata);

    const mirrorStatus = isStaffRole(user.role) && appRow.grants.has("documents.verify") ? "approved" : "pending";
    const [mirror] = await tx.insert(documentsTable).values({
      studentId: appRow.studentId, applicationId, name: safeName, type: docType, status: mirrorStatus,
      reviewedBy: mirrorStatus === "approved" ? user.id : null,
      fileData: fileData || null, fileUrl: fileUrl || null, mimeType: mimeType || null,
      sizeBytes, sourceStageDocumentId: inserted.id,
    }).returning({ id: documentsTable.id });
    if (parsedRespondingToNoteId !== undefined) {
      // Record receipt against the reviewable document. The request is
      // still open until a verifier approves this exact response.
      await tx.update(applicationStageDocumentsTable)
        .set({ respondedAt: new Date(), respondedDocumentId: mirror.id })
        .where(and(eq(applicationStageDocumentsTable.id, parsedRespondingToNoteId),
          eq(applicationStageDocumentsTable.applicationId, applicationId)));
    }
    if (mirrorStatus === "approved") {
      await handleMissingDocFulfillment(tx, applicationId, appRow.studentId, mirror.id, user.id);
      await enqueueLegacyDocumentReconcile(tx, mirror.id, appRow.studentId, applicationId, docType, user.id, parsedRespondingToNoteId ?? null);
    }
    await tx.insert(auditLogsTable).values({
      userId: user.id,
      action: "upload_stage_document",
      resource: "application",
      resourceId: applicationId,
      changes: JSON.stringify({ ...appRow.audit, stage, docId: inserted.id, mirrorStatus }),
      ipAddress: req.ip || null,
    });
    await recordApplicationNotice(tx,{applicationId,actorId:user.id,event:"document.received",key:"stage-document:"+inserted.id,title:"Document uploaded",body:"A document is available for this application.",data:{documentId:inserted.id,stage}});
    return { result: inserted, approved: mirrorStatus === "approved" };
  });

  // A receipt alone cannot trigger downstream application processing.
  if (doc.approved) await maybeReconcileVisaApplication(applicationId, user.id);
  res.status(201).json({
    ...doc.result,
    reviewStatus: doc.approved ? "approved" : "pending",
    // A note's configured completion target is decided by the server.
    allowUploadTransition: doc.approved && parsedRespondingToNoteId === undefined,
  });
});

router.patch("/applications/:id/stage-documents/:docId", crmAction("documents.verify", "documents.upload"), requireAuth, requireAgentStaffPermission("documents"), staffStageGrant(...editGrants), async (req, res): Promise<void> => {
  const applicationId = recordId(req.params.id);
  if (applicationId === null) { res.status(400).json({ error: "Invalid record ID" }); return; }
  const docId = recordId(req.params.docId);
  if (docId === null) { res.status(400).json({ error: "Invalid record ID" }); return; }
  const user = req.user!;

  const hasAccess = await verifyApplicationAccess(req, applicationId);
  if (!hasAccess) {
    res.status(403).json({ error: "Access denied" }); return;
  }
  const isAdmin = ADMIN_ROLES.includes(user.role as any);
  if (!isAdmin) {
    res.status(403).json({ error: "Only administrators can edit document metadata" });
    return;
  }

  const [doc] = await db.select(stageMetadata).from(applicationStageDocumentsTable)
    .where(and(eq(applicationStageDocumentsTable.id, docId), eq(applicationStageDocumentsTable.applicationId, applicationId)));
  if (!doc) { res.status(404).json({ error: "Document not found" }); return; }

  const updates: Record<string, unknown> = {};
  if (req.body.validUntil !== undefined) {
    if (req.body.validUntil === null || req.body.validUntil === "") {
      updates.validUntil = null;
    } else {
      const parsed = new Date(req.body.validUntil);
      if (isNaN(parsed.getTime())) {
        res.status(400).json({ error: "validUntil must be a valid date" });
        return;
      }
      updates.validUntil = parsed;
    }
    updates.expiryNotifiedThresholds = null;
  }

  if (Object.keys(updates).length === 0) {
    res.status(400).json({ error: "No valid fields to update" });
    return;
  }

  const updated = await db.transaction(async (tx) => {
    const locked = await lockStageWrite(tx, req, applicationId, hasAccess, editGrants);
    const [saved] = await tx.update(applicationStageDocumentsTable)
      .set(updates)
      .where(and(eq(applicationStageDocumentsTable.id, docId),
        eq(applicationStageDocumentsTable.applicationId, applicationId),
        sql`${applicationStageDocumentsTable.sourceType} IS DISTINCT FROM 'portal_automation'`,
        eq(applicationStageDocumentsTable.isMissingDocNote, false)))
      .returning(stageMetadata);
    if (!saved) throw new WriteAuthorityChanged();
    await tx.insert(auditLogsTable).values({
      userId: user.id,
      action: "update_stage_document",
      resource: "application",
      resourceId: applicationId,
      changes: JSON.stringify({ ...locked.audit, docId, fields: Object.keys(updates).sort() }),
      ipAddress: req.ip || null,
    });
    return saved;
  });
  res.json(updated);
});

router.delete("/applications/:id/stage-documents/:docId", crmAction("documents.delete"), requireAuth, requireAgentStaffPermission("documents"), staffStageGrant(...deleteGrants), async (req, res): Promise<void> => {
  const applicationId = recordId(req.params.id);
  if (applicationId === null) { res.status(400).json({ error: "Invalid record ID" }); return; }
  const docId = recordId(req.params.docId);
  if (docId === null) { res.status(400).json({ error: "Invalid record ID" }); return; }
  const user = req.user!;

  const hasAccess = await verifyApplicationAccess(req, applicationId);
  if (!hasAccess) {
    res.status(403).json({ error: "Access denied" }); return;
  }
  const isAdmin = ADMIN_ROLES.includes(user.role as any);
  const [doc] = await db.select(stageMetadata).from(applicationStageDocumentsTable)
    .where(and(eq(applicationStageDocumentsTable.id, docId), eq(applicationStageDocumentsTable.applicationId, applicationId)));

  if (!doc) { res.status(404).json({ error: "Document not found" }); return; }

  if (doc.sourceType === "portal_automation") {
    res.status(409).json({ error: "Portal-collected evidence is immutable" });
    return;
  }

  if (!isAdmin && doc.uploadedBy !== user.id) {
    res.status(403).json({ error: "You can only delete your own uploads" });
    return;
  }

  await db.transaction(async (tx) => {
    const locked = await lockStageWrite(tx, req, applicationId, hasAccess, deleteGrants);
    const [removed] = await tx.delete(applicationStageDocumentsTable)
      .where(and(eq(applicationStageDocumentsTable.id, docId),
        eq(applicationStageDocumentsTable.applicationId, applicationId),
        eq(applicationStageDocumentsTable.isMissingDocNote, false),
        sql`${applicationStageDocumentsTable.sourceType} IS DISTINCT FROM 'portal_automation'`,
        isAdmin ? undefined : eq(applicationStageDocumentsTable.uploadedBy, user.id)))
      .returning({ id: applicationStageDocumentsTable.id });
    if (!removed) throw new WriteAuthorityChanged();
    const deletedMirrors = await tx.update(documentsTable)
      .set({ deletedAt: new Date() })
      .where(and(
        eq(documentsTable.sourceStageDocumentId, docId),
        eq(documentsTable.applicationId, applicationId),
        eq(documentsTable.studentId, locked.studentId),
        isNull(documentsTable.deletedAt),
      )).returning({ id: documentsTable.id });
    await releaseOpenDocumentResponses(tx, applicationId, deletedMirrors.map(d => d.id));
    await tx.insert(auditLogsTable).values({
      userId: user.id,
      action: "delete_stage_document",
      resource: "application",
      resourceId: applicationId,
      changes: JSON.stringify({ ...locked.audit, docId, stage: doc.stage }),
      ipAddress: req.ip || null,
    });
  });
  res.sendStatus(204);
});

router.get("/applications/:id/missing-doc-notes", crmAction("documents.view"), requireAuth, requireAgentStaffPermission("documents"), staffStageGrant("documents.view"), async (req, res): Promise<void> => {
  const applicationId = recordId(req.params.id);
  if (applicationId === null) { res.status(400).json({ error: "Invalid record ID" }); return; }
  const user = req.user!;

  const hasAccess = await verifyApplicationAccess(req, applicationId);
  if (!hasAccess) { res.status(403).json({ error: "Access denied" }); return; }

  const { page = "1", limit = "200", stage } = req.query as Record<string, string>;
  const pageNum = Math.max(1, parseInt(page, 10));
  const limitNum = Math.min(500, Math.max(1, parseInt(limit, 10)));
  const offset = (pageNum - 1) * limitNum;

  // Task #187 — notes are now created on whichever stage the
  // missing_docs action originates from (no longer hardcoded to
  // "missing_docs"). Default = all stages; optional ?stage= filter.
  const wheres = [
    await scopedStageDocuments(req),
    eq(applicationStageDocumentsTable.applicationId, applicationId),
    eq(applicationStageDocumentsTable.isMissingDocNote, true),
  ];
  if (stage && typeof stage === "string") {
    wheres.push(eq(applicationStageDocumentsTable.stage, stage));
  }

  const notes = await db
    .select(stageMetadata)
    .from(applicationStageDocumentsTable)
    .where(and(...wheres))
    .orderBy(desc(applicationStageDocumentsTable.createdAt))
    .limit(limitNum)
    .offset(offset);

  // Task #187 contract — expose explicit field names alongside the raw
  // schema row (BC kept so existing clients keep working):
  //   documentType  = catalog key (null when isCustom)
  //   customTitle   = free-text title (null when !isCustom)
  //   requestedAt   = createdAt
  //   requestedBy   = uploadedByName
  const shaped = notes.map((n: any) => ({
    ...n,
    documentType: n.isCustom ? null : n.fileName,
    customTitle: n.isCustom ? n.fileName : null,
    requestedAt: n.createdAt,
    requestedBy: n.uploadedByName,
  }));

  // Automatic readiness checks can park an application in missing_docs without
  // a staff actor. In that path we cannot create application_stage_documents
  // request rows because uploaded_by is a required user FK. Keep this endpoint
  // read-only and supplement persisted staff requests with the current canonical
  // mandatory-doc result and the latest portal preflight evidence.
  const [application] = await db
    .select({ stage: applicationsTable.stage })
    .from(applicationsTable)
    .where(eq(applicationsTable.id, applicationId))
    .limit(1);

  const shouldDerive = application?.stage === "missing_docs" && (!stage || stage === "missing_docs");
  if (!shouldDerive) {
    res.json(shaped);
    return;
  }

  const requestedKeys = new Set(
    shaped
      .filter((note: any) => !note.fulfilledAt)
      .map((note: any) => String(note.fileName || "").trim().toLowerCase())
      .filter(Boolean),
  );
  const derivedKeys = new Set<string>();

  const mandatoryCheck = await checkMandatoryDocsForApplication(applicationId);
  for (const type of mandatoryCheck?.missing || []) derivedKeys.add(String(type).trim().toLowerCase());

  const [latestPreflight] = await db
    .select({ changes: auditLogsTable.changes, createdAt: auditLogsTable.createdAt })
    .from(auditLogsTable)
    .where(and(
      eq(auditLogsTable.action, "portal_application_preflight"),
      eq(auditLogsTable.resource, "application"),
      eq(auditLogsTable.resourceId, applicationId),
    ))
    .orderBy(desc(auditLogsTable.createdAt), desc(auditLogsTable.id))
    .limit(1);

  let preflight: Record<string, unknown> = {};
  if (latestPreflight?.changes) {
    try {
      preflight = JSON.parse(latestPreflight.changes) as Record<string, unknown>;
    } catch {
      preflight = {};
    }
  }
  const failedPreflight = preflight.ready === false;
  const preflightMissing = failedPreflight && Array.isArray(preflight.missingDocuments) ? preflight.missingDocuments : [];
  for (const type of preflightMissing) {
    const key = String(type || "").trim().toLowerCase();
    if (key) derivedKeys.add(key);
  }

  const incompatibleFields = failedPreflight && Array.isArray(preflight.incompatibleFields) ? preflight.incompatibleFields : [];
  for (const issue of incompatibleFields) {
    const field = String((issue as { field?: unknown })?.field || "").trim().toLowerCase();
    if (field.startsWith("passport")) derivedKeys.add("passport");
  }

  const derived = [...derivedKeys]
    .filter((key) => key && !requestedKeys.has(key))
    .map((key, index) => ({
      id: -(index + 1),
      applicationId,
      stage: "missing_docs",
      fileName: key,
      isMissingDocNote: true,
      isCustom: false,
      fulfilledAt: null,
      respondedAt: null,
      note: null,
      createdAt: latestPreflight?.createdAt || null,
      uploadedByName: null,
      documentType: key,
      customTitle: null,
      requestedAt: latestPreflight?.createdAt || null,
      requestedBy: null,
      isDerived: true,
    }));

  res.json([...shaped, ...derived]);
});

router.post("/applications/:id/missing-doc-notes", crmAction("applications.edit"), requireAuth, (req, res, next) => {
  // Task #187 — block students from creating missing-doc requests on
  // their own application. The pre-existing handler only protected via
  // verifyApplicationAccess, which returns true for the student owner.
  if (req.user && req.user.role === "student") { res.status(403).json({ error: "Forbidden" }); return; }
  next();
}, requireAgentStaffPermission("documents"), staffStageGrant(...editGrants), async (req, res): Promise<void> => {
  const applicationId = recordId(req.params.id);
  if (applicationId === null) { res.status(400).json({ error: "Invalid record ID" }); return; }
  const user = req.user!;

  // Task #167 — row-level authz before any read/write.
  const hasAccess = await verifyApplicationAccess(req, applicationId);
  if (!hasAccess) { res.status(403).json({ error: "Access denied" }); return; }

  const { notes, items, stage: stageParam } = req.body ?? {};
  const rawItems = items === undefined ? notes : items;
  if (!Array.isArray(rawItems) || rawItems.length > 500 || (notes !== undefined && items !== undefined) ||
      (stageParam !== undefined && typeof stageParam !== "string")) {
    res.status(400).json({ error: "Provide a list of up to 500 document requests" }); return;
  }
  const normalizedItems: { fileName: string; isCustom: boolean; note: string | null }[] = [];
  for (const raw of rawItems) {
    const item = items === undefined ? { customTitle: raw } : raw;
    const type = typeof item?.documentType === "string" ? item.documentType.trim() : "";
    const custom = typeof item?.customTitle === "string" ? item.customTitle.trim() : "";
    const note = typeof item?.note === "string" ? item.note.trim() : "";
    if (!!type === !!custom || (type || custom).length > 128 || note.length > 500 ||
        (item?.note != null && typeof item.note !== "string") ||
        (item?.documentType != null && typeof item.documentType !== "string") ||
        (item?.customTitle != null && typeof item.customTitle !== "string")) {
      res.status(400).json({ error: "Invalid document request" }); return;
    }
    normalizedItems.push({ fileName: type || custom, isCustom: !type, note: note || null });
  }
  const types = normalizedItems.filter(row => !row.isCustom).map(row => ({ documentType: row.fileName }));


  // Determine the action's source stage from the request, falling back to
  // the application's current stage. Notes are tied to that stage so custom
  // pipeline workflows (not just a hardcoded "missing_docs" key) work.
  let stageKey = typeof stageParam === "string" && stageParam.trim() ? stageParam.trim() : "";
  if (!stageKey) {
    const [appRow] = await db.select({ stage: applicationsTable.stage })
      .from(applicationsTable)
      .where(and(eq(applicationsTable.id, applicationId), isNull(applicationsTable.deletedAt)));
    if (!appRow) { res.status(404).json({ error: "Application not found" }); return; }
    stageKey = appRow.stage;
  }

  // Authorize against THAT stage's uploadPermissionLevel (not a hardcoded key).
  // Also pull `actions` so we can snapshot the missing_docs action's
  // targetStageKey (the "waiting" stage staff moved the app to) onto
  // every created row — fulfillment uses it to gate auto-advance.
  const policy = (client: Pick<typeof db, "select">) => client.select({
    uploadPermissionLevel: pipelineStagesTable.uploadPermissionLevel,
    actions: pipelineStagesTable.actions,
  })
    .from(pipelineStagesTable)
    .where(and(eq(pipelineStagesTable.entityType, "application"), eq(pipelineStagesTable.key, stageKey)));
  const [stageRow] = await policy(db);
  const permLevel = stageRow?.uploadPermissionLevel ?? "none";
  const missingDocsAction = Array.isArray(stageRow?.actions)
    ? (stageRow!.actions as any[]).find(a => a && a.type === "missing_docs")
    : null;
  const actionTargetStageKey: string | null = missingDocsAction && typeof missingDocsAction.targetStageKey === "string" && missingDocsAction.targetStageKey
    ? missingDocsAction.targetStageKey
    : null;
  if (!canUploadStageDocument(permLevel, user.role)) {
    res.status(403).json({ error: "Bu aşamada eksik belge notu eklemeye yetkiniz yok" });
    return;
  }

  const result = await db.transaction(async tx => {
    const locked = await lockStageWrite(tx, req, applicationId, hasAccess, editGrants);
    const [currentPolicy] = await policy(tx).for("share");
    if (!currentPolicy || !isDeepStrictEqual(currentPolicy, stageRow) ||
        (!stageParam?.trim() && locked.stage !== stageKey)) throw new WriteAuthorityChanged();
    if (!await lockDocumentTypes(tx, types)) return null;
    const target = and(eq(applicationStageDocumentsTable.applicationId, applicationId),
      eq(applicationStageDocumentsTable.stage, stageKey), eq(applicationStageDocumentsTable.isMissingDocNote, true));
    const prior = await tx.select({ id: applicationStageDocumentsTable.id }).from(applicationStageDocumentsTable)
      .where(target).orderBy(applicationStageDocumentsTable.id).for("update");
    if (prior.length && isStaffRole(user.role) && !locked.grants.has("documents.delete")) throw new WriteAuthorityChanged();
    if (prior.length) await tx.delete(applicationStageDocumentsTable).where(target);
    const uploaderName = `${user.firstName || ""} ${user.lastName || ""}`.trim() || user.email;
    const insertValues = normalizedItems.map(it => ({
      applicationId, stage: stageKey, fileName: it.fileName, uploadedBy: user.id, uploadedByRole: user.role,
      uploadedByName: uploaderName, isMissingDocNote: true, isCustom: it.isCustom, note: it.note, actionTargetStageKey,
    }));
    if (insertValues.length) await tx.insert(applicationStageDocumentsTable).values(insertValues);
    const saved = await tx.select(stageMetadata).from(applicationStageDocumentsTable).where(target)
      .orderBy(desc(applicationStageDocumentsTable.createdAt));
    if (saved.length) await recordApplicationNotice(tx, { applicationId, actorId: user.id, event: "document.requested",
      key: "requests:" + saved.map(row => row.id).sort((a, b) => a - b).join(":"), title: "Documents requested",
      body: "Review and upload the requested application documents.", data: { requestCount: saved.length, stage: stageKey } });
    await writeAuditInTransaction(tx, user.id, "update_missing_doc_notes", "application", applicationId,
      { ...locked.audit, count: saved.length, replaced: prior.length, stage: stageKey }, req.ip);
    return saved;
  });
  if (result === null) { res.status(400).json({ error: "Invalid or inactive document type" }); return; }


  res.json(result);
});

// Only a verifier may close a request manually. An uploaded response
// must be reviewed in Documents, not bypassed via the note checkbox.
const STAFF_AGENT_ROLES = new Set([...STAFF_ROLES, ...ADMIN_ROLES, "agent", "agent_staff"]);
function requireStaffOrAdmin(req: any, res: any, next: any) {
  if (!req.user) { res.status(401).json({ error: "Authentication required" }); return; }
  if (!STAFF_AGENT_ROLES.has(req.user.role)) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }
  next();
}
router.patch("/applications/:id/missing-doc-notes/:noteId", crmAction("applications.edit"), requireAuth, requireStaffOrAdmin, requireAgentStaffPermission("documents"), staffStageGrant(...editGrants), async (req, res): Promise<void> => {
  const applicationId = recordId(req.params.id);
  if (applicationId === null) { res.status(400).json({ error: "Invalid record ID" }); return; }
  const noteId = recordId(req.params.noteId);
  if (noteId === null) { res.status(400).json({ error: "Invalid record ID" }); return; }
  const user = req.user!;

  const hasAccess = await verifyApplicationAccess(req, applicationId);
  if (!hasAccess) { res.status(403).json({ error: "Access denied" }); return; }

  const [row] = await db.select(stageMetadata).from(applicationStageDocumentsTable).where(and(
    eq(applicationStageDocumentsTable.id, noteId),
    eq(applicationStageDocumentsTable.applicationId, applicationId),
    eq(applicationStageDocumentsTable.isMissingDocNote, true),
  ));
  if (!row) { res.status(404).json({ error: "Request not found" }); return; }

  const fulfilled = req.body?.fulfilled;
  if (typeof fulfilled !== "boolean") { res.status(400).json({ error: "fulfilled must be boolean" }); return; }
  if (fulfilled && !isStaffRole(user.role)) {
    res.status(403).json({ error: "A document reviewer is required" }); return;
  }
  const [updated] = await db.transaction(async (tx) => {
    const locked = await lockStageWrite(tx, req, applicationId, hasAccess, fulfilled ? [...editGrants, "documents.verify"] : editGrants);
    const [current] = await tx.select(stageMetadata).from(applicationStageDocumentsTable)
      .where(and(eq(applicationStageDocumentsTable.id, noteId),
        eq(applicationStageDocumentsTable.applicationId, applicationId),
        eq(applicationStageDocumentsTable.isMissingDocNote, true))).for("update");
    if (!current) throw new WriteAuthorityChanged();
    if (fulfilled && !current.fulfilledAt && current.respondedAt) return [];
    if (!fulfilled && !current.fulfilledAt) return [current];
    const [updated] = await tx.update(applicationStageDocumentsTable)
    .set(fulfilled ? { fulfilledAt: new Date() } : { fulfilledAt: null, respondedAt: null, respondedDocumentId: null })
    .where(and(eq(applicationStageDocumentsTable.id, noteId),
      eq(applicationStageDocumentsTable.applicationId, applicationId),
      eq(applicationStageDocumentsTable.isMissingDocNote, true)))
    .returning(stageMetadata);
    if (!updated) throw new WriteAuthorityChanged();
    await writeAuditInTransaction(tx, user.id, "update_missing_doc_note_fulfilled", "application", applicationId, { ...locked.audit, noteId, fulfilled }, req.ip);
    return [updated];
  });
  if (!updated) { res.status(409).json({ error: "Review the submitted document before closing this request", code: "DOCUMENT_REVIEW_REQUIRED" }); return; }
  res.json(updated);
});

// Task #187 — delete a single missing-doc request row (admin / staff).
router.delete("/applications/:id/missing-doc-notes/:noteId", crmAction("applications.edit"), requireAuth, requireStaffOrAdmin, requireAgentStaffPermission("documents"), staffStageGrant(...deleteGrants), async (req, res): Promise<void> => {
  const applicationId = recordId(req.params.id);
  if (applicationId === null) { res.status(400).json({ error: "Invalid record ID" }); return; }
  const noteId = recordId(req.params.noteId);
  if (noteId === null) { res.status(400).json({ error: "Invalid record ID" }); return; }
  const user = req.user!;

  const hasAccess = await verifyApplicationAccess(req, applicationId);
  if (!hasAccess) { res.status(403).json({ error: "Access denied" }); return; }

  const [row] = await db.select(stageMetadata).from(applicationStageDocumentsTable).where(and(
    eq(applicationStageDocumentsTable.id, noteId),
    eq(applicationStageDocumentsTable.applicationId, applicationId),
    eq(applicationStageDocumentsTable.isMissingDocNote, true),
  ));
  if (!row) { res.status(404).json({ error: "Request not found" }); return; }

  await db.transaction(async (tx) => {
    const locked = await lockStageWrite(tx, req, applicationId, hasAccess, deleteGrants);
    const [removed] = await tx.delete(applicationStageDocumentsTable)
      .where(and(eq(applicationStageDocumentsTable.id, noteId),
        eq(applicationStageDocumentsTable.applicationId, applicationId),
        eq(applicationStageDocumentsTable.isMissingDocNote, true)))
      .returning({ id: applicationStageDocumentsTable.id });
    if (!removed) throw new WriteAuthorityChanged();
    await writeAuditInTransaction(tx, user.id, "delete_missing_doc_note", "application", applicationId, { ...locked.audit, noteId }, req.ip);

  });
  res.sendStatus(204);
});

// Task #167 — aggregate every stage-document across all of a student's
// applications, with university/program/stage context. Powers the
// "Başvuru Belgeleri" section on the student detail page.
router.get("/students/:id/application-documents", crmAction("documents.view"), requireAuth, requireAgentStaffPermission("students", "documents"), staffStageGrant("documents.view"), async (req, res): Promise<void> => {
  const studentId = recordId(req.params.id);
  if (studentId === null) { res.status(400).json({ error: "Invalid record ID" }); return; }
  const access = await assertCanAccessStudent(req, studentId, "document");
  if (!access.ok) { res.status(access.status).json({ error: access.error }); return; }

  const rows = await db
    .select({
      id: applicationStageDocumentsTable.id,
      applicationId: applicationStageDocumentsTable.applicationId,
      stage: applicationStageDocumentsTable.stage,
      fileName: applicationStageDocumentsTable.fileName,
      mimeType: applicationStageDocumentsTable.mimeType,
      sizeBytes: applicationStageDocumentsTable.sizeBytes,
      uploadedBy: applicationStageDocumentsTable.uploadedBy,
      uploadedByRole: applicationStageDocumentsTable.uploadedByRole,
      uploadedByName: applicationStageDocumentsTable.uploadedByName,
      sourceType: applicationStageDocumentsTable.sourceType,
      validUntil: applicationStageDocumentsTable.validUntil,
      hasFileData: sql<boolean>`${applicationStageDocumentsTable.fileData} IS NOT NULL`.as("has_file_data"),
      fileUrl: await linkColumn(req),
      isMissingDocNote: applicationStageDocumentsTable.isMissingDocNote,
      createdAt: applicationStageDocumentsTable.createdAt,
      universityName: universitiesTable.name,
      programName: programsTable.name,
      stageLabel: pipelineStagesTable.label,
    })
    .from(applicationStageDocumentsTable)
    .innerJoin(applicationsTable, eq(applicationsTable.id, applicationStageDocumentsTable.applicationId))
    .innerJoin(studentsTable, eq(studentsTable.id, applicationsTable.studentId))
    .leftJoin(universitiesTable, eq(universitiesTable.id, applicationsTable.universityId))
    .leftJoin(programsTable, eq(programsTable.id, applicationsTable.programId))
    .leftJoin(pipelineStagesTable, and(
      eq(pipelineStagesTable.entityType, "application"),
      eq(pipelineStagesTable.key, applicationStageDocumentsTable.stage),
    ))
    .where(and(
      eq(applicationsTable.studentId, studentId),
      await stageScope(req),
      eq(applicationStageDocumentsTable.isMissingDocNote, false),
    ))
    .orderBy(desc(applicationStageDocumentsTable.createdAt));

  res.json(rows);
});

router.get("/applications/:id/stage-documents/:docId/download", crmAction("documents.download"), requireAuth, requireAgentStaffPermission("documents"), staffStageGrant("documents.view", "documents.download"), async (req, res): Promise<void> => {
  const applicationId = recordId(req.params.id);
  if (applicationId === null) { res.status(400).json({ error: "Invalid record ID" }); return; }
  const docId = recordId(req.params.docId);
  if (docId === null) { res.status(400).json({ error: "Invalid record ID" }); return; }
  const user = req.user!;

  const expected = await verifyApplicationAccess(req, applicationId);
  if (!expected) { res.status(403).json({ error: "Access denied" }); return; }
  const entry = await db.transaction(async tx => {
    const locked = await lockStageWrite(tx, req, applicationId, expected, ["documents.view", "documents.download"]);
    const [row] = await tx.select({
      doc: applicationStageDocumentsTable, firstName: studentsTable.firstName, lastName: studentsTable.lastName,
    }).from(applicationStageDocumentsTable)
      .innerJoin(applicationsTable, eq(applicationsTable.id, applicationStageDocumentsTable.applicationId))
      .innerJoin(studentsTable, eq(studentsTable.id, applicationsTable.studentId))
      .where(and(eq(applicationStageDocumentsTable.id, docId), eq(applicationStageDocumentsTable.applicationId, applicationId),
        eq(studentsTable.id, locked.studentId), eq(applicationStageDocumentsTable.isMissingDocNote, false))).for("share");
    if (!row) return null;
    await writeAuditInTransaction(tx, user.id, "authorize_stage_document_access", "application", applicationId,
      { ...locked.audit, docId }, req.ip);
    return row;
  });
  if (!entry) { res.status(404).json({ error: "Document not found" }); return; }
  const { doc } = entry;
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  const downloadName = buildDocNameFromParts(entry.firstName, entry.lastName, doc.stage, doc.mimeType);

  if (doc.fileData) {
    const buffer = Buffer.from(doc.fileData, "base64");
    res.setHeader("Content-Type", doc.mimeType || "application/octet-stream");
    res.setHeader("Content-Disposition", `attachment; filename="${encodeURIComponent(downloadName)}"`);
    res.setHeader("Content-Length", buffer.length);
    res.send(buffer);
  } else if (doc.fileUrl) {
    if (doc.fileUrl.startsWith("/objects/")) {
      try {
        const storage = new ObjectStorageService();
        const objectFile = await storage.getObjectEntityFile(doc.fileUrl);
        res.setHeader("Content-Disposition", `attachment; filename="${encodeURIComponent(downloadName)}"`);
        await storage.streamObjectToResponse(req, res, objectFile, {
          contentType: doc.mimeType || "application/octet-stream",
          cacheControl: "private, no-store",
        });
      } catch (error) {
        if (error instanceof ObjectNotFoundError) {
          res.status(404).json({ error: "File not found" });
          return;
        }
        throw error;
      }
    } else {
      // Older imports did not necessarily pass the upload URL checks.
      const url = URL.canParse(doc.fileUrl) ? new URL(doc.fileUrl) : null;
      if (!url || !["https:", "http:"].includes(url.protocol) || url.username || url.password || /[\r\n\0]/.test(doc.fileUrl)) {
        res.status(404).json({ error: "File not found" });
        return;
      }
      res.redirect(url.href);
    }
  } else {
    res.status(404).json({ error: "No file data available" });
  }
});

router.use(handleWriteAuthorityError);
export default router;
