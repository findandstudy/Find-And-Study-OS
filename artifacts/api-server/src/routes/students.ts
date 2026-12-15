import { crmAction } from "../lib/auth";
import { intakeBranch, requireActiveBranch, requireBranchLinks } from "../lib/branchAssignment";
import { lockWriteActor, handleWriteAuthorityError, WriteAuthorityChanged } from "../lib/writeAuthority";
import { enqueueLegacyNotification, enqueueLegacyStudentReconcile } from "../lib/legacyNotificationOutbox";
import { writeAuditInTransaction } from "../lib/transactionAudit";
import { rejectInvalidExamScores } from "../lib/examCatalog";
import { maybeReconcileVisaSubject } from "../lib/visaPreparation/lifecycle";
import { ledgerScope } from "../lib/financeBranchScope";
import { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import { db, agencyAssignedStaffTable, agentBranchesTable, branchesTable, auditLogsTable, studentsTable, documentsTable, usersTable, agentsTable, applicationsTable, applicationStageDocumentsTable, pipelineStagesTable, notesTable, followUpsTable, leadsTable, invoicesTable, commissionsTable, serviceFeesTable, settingsTable, softDelete, studentEducationRecordsTable, educationRecordsTable, lifecycleCascadeStateTable } from "@workspace/db";
import { eq, ilike, or, sql, and, lt, lte, gte, desc, asc, inArray, isNotNull, isNull, ne, getTableColumns } from "drizzle-orm";
import { requireAuth, requireRole, requireAgentStaffPermission, logAudit } from "../lib/auth";
import { STAFF_ROLES, ADMIN_ROLES, AGENT_ROLES, isAgentRole, isStaffRole } from "../lib/roles";
import { getAgentVisibleIds, getAgentRecord } from "../lib/agentVisibility";
import { currentMemberSwitches, applyPermissionOverrides, getAssignmentVisibility, getEffectivePermissionSet, canAccessAssignedRecord, userHasPermission, type AssignmentVisibility } from "../lib/permissions";
import { cascadeStudentAssignment } from "../lib/leadAssignment";
import { detachOpenStudentApplications } from "../lib/studentAgencyUnlink";
import { resolveAgentCommission } from "../lib/agentCommission";
import { getAgencyMemberAgentIds, resolveAgencyPlatformAssignee } from "../lib/agencyStaff";
import { getVisibleBranchIds, isInBranchScope, resolveCreateBranchId, visibleRecordBranches } from "../lib/branchScope";
import { staffStudentReadScope } from "../lib/recordReadScope";
import { assertCanAccessStudent, documentApplicationScope } from "../lib/studentAccess";
import { readVerifiedStudentSat } from "@workspace/portal-runner/admission/applicationEligibilityRepository";
import { exportStudents } from "../lib/crmExcelExport";
import { streamDocumentToResponse } from "../lib/documentBytes";
import { normalizeAndValidateNames, normalizePhoneField, EXTENDED_NAME_FIELDS, toLatinUpper } from "../lib/textNormalize";
import { dispatchNotification } from "../lib/notificationDispatcher";
import { inferOriginFromUser, inferOriginFromAgentId, type OriginMeta } from "../lib/originHelper";
import { toE164 } from "../lib/inbox/phone";
import { rejectInvalidPhone } from "../lib/phoneValidation";
import { parsePaginationParams, buildPageMeta } from "@workspace/pagination";
import bcrypt from "bcryptjs";
import { validatePassword } from "../lib/passwordPolicy";
import { recordId } from "../lib/recordId";
import { revokeAccountAccess } from "../lib/replitAuth";
import { getCurrentSeason } from "../lib/season";
import { enqueueOnStageChange, resolvePortalRouting } from "../lib/portalAutoTrigger.js";
import { computeReadiness } from "../lib/portalReadiness";
import {
  cleanStudentEducationRecords,
  toLegacyEducationRecord,
} from "../lib/studentEducationInput";
import { resolveResidenceAddress } from "../lib/studentAddressDefaults";
import { canTransitionToPipelineStage } from "../lib/pipelineAudience";
import {
  buildStudentEducationRecordsFromLegacy,
  hydrateStudentEducationRecords,
} from "../lib/studentEducationHydration";
import {
  resolveAppliedLevelKey,
} from "../lib/educationAutoExtract";
import { requestStudentEducationReview } from "../lib/documentProfileReview";
import { authorizeStudentCreationSourceLead } from "../lib/studentCreationSource";
import { validatePassportNumber } from "@workspace/portal-adapters/identity-validation";
import { validateStudentCreateFields } from "../lib/studentCreateValidation";
import { recordRequestSpan } from "../lib/requestTelemetry";
import { buildFacetFilterInput, loadFacetValue } from "../lib/facetCache";
import { readRecordListFilters, recordAssignmentOptions } from "../lib/recordListMultiFilters";
import { getStudentPhotoThumbnail, studentPhotoThumbnailResponsePolicy } from "../lib/studentPhotoThumbnail";
import { studentHasServablePhotoSql, studentThumbnailPath } from "../lib/studentPhoto";
import { buildStudentJourneyProjection } from "../lib/studentJourneyProjection";
import { isStudentJourneyEnabled } from "../lib/studentJourneyFeature";
import { crmActionAllowed, crmRequired, crmStudentTarget, revalidateCrmCeiling } from "../lib/crmCeiling";
import { STUDENT_JOURNEY_READ_CAPABILITY } from "../lib/studentJourneyAuthorization";

const router: IRouter = Router();

const STUDENT_PATCH_FIELDS = [
  "firstName", "lastName", "email", "phone", "nationality",
  "dateOfBirth", "passportNumber", "passportIssueDate", "passportExpiry",
  "motherName", "fatherName", "address", "cityOfBirth", "addressCity", "postalCode", "needsVisaSupport", "gender",
  "status", "agentId", "assignedToId", "notes",
  "highSchool", "graduationYear", "gpa", "languageScore",
  "universityBachelor", "universityMaster",
  "photoUrl", "nextFollowup", "interestedLevel",
  "transferStudent", "hasTcId", "hasBlueCard",
];

function studentForViewer<T extends { assignedToId?: number | null; agencyAssignedToId?: number | null }>(student: T, role: string): T {
  if (!isAgentRole(role)) return student;
  return {
    ...student,
    assignedToId: student.agencyAssignedToId ?? null,
  };
}

function addDateRangeCondition(conditions: any[], column: any, range?: string): void {
  if (!range || range === "all") return;
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const tomorrow = new Date(today);
  tomorrow.setDate(tomorrow.getDate() + 1);
  if (range === "today") conditions.push(and(gte(column, today), lt(column, tomorrow))!);
  else if (range === "yesterday") {
    const yesterday = new Date(today);
    yesterday.setDate(yesterday.getDate() - 1);
    conditions.push(and(gte(column, yesterday), lt(column, today))!);
  } else if (range === "last7") {
    const start = new Date(today);
    start.setDate(start.getDate() - 7);
    conditions.push(gte(column, start));
  } else if (range === "thisMonth") {
    const start = new Date(now.getFullYear(), now.getMonth(), 1);
    const end = new Date(now.getFullYear(), now.getMonth() + 1, 1);
    conditions.push(and(gte(column, start), lt(column, end))!);
  } else if (range === "thisYear") {
    const start = new Date(now.getFullYear(), 0, 1);
    const end = new Date(now.getFullYear() + 1, 0, 1);
    conditions.push(and(gte(column, start), lt(column, end))!);
  }
}

const selfProfileVersion = sql<string>`to_char(${studentsTable.updatedAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

router.get("/students/me", crmAction("student.self"), requireAuth, async (req, res): Promise<void> => {
  const userId = req.user!.id;
  const target = crmStudentTarget(req.user!);
  res.setHeader("Cache-Control", "private, no-store");
  if (req.query.view === "avatar") {
    // The sidebar needs neither the profile nor document metadata. Resolve the
    // owner from this request only. The thumbnail rechecks access on every read.
    if (!target || !crmActionAllowed(req.user!, ["documents.view"]) ||
        !crmActionAllowed(req.user!, ["documents.download"])) {
      res.json({ userId, thumbnail: null });
      return;
    }
    // Join the active branch explicitly. Drizzle strips column qualifiers in
    // single-table projections, breaking the photo subquery's outer student ID.
    const [owner] = await db.select({ id: studentsTable.id, hasPhoto: studentHasServablePhotoSql() })
      .from(studentsTable)
      .innerJoin(branchesTable, and(eq(branchesTable.id, studentsTable.branchId), isNull(branchesTable.archivedAt)))
      .where(and(eq(studentsTable.userId, userId), eq(studentsTable.id, target.id),
        eq(studentsTable.branchId, target.branch), isNull(studentsTable.deletedAt)));
    res.json({ userId, thumbnail: owner?.hasPhoto ? studentThumbnailPath(owner.id) : null });
    return;
  }
  const [student] = await db.select({ ...getTableColumns(studentsTable), profileVersion: selfProfileVersion })
    .from(studentsTable).where(and(eq(studentsTable.userId, userId), isNull(studentsTable.deletedAt),
      target ? eq(studentsTable.id, target.id) : undefined, target ? eq(studentsTable.branchId, target.branch) : undefined));
  if (!student) { res.status(404).json({ error: "Student profile not found" }); return; }
  const sat = req.user!.role === "student" ? await readVerifiedStudentSat(db, student.id) : null;
  res.json({ ...student, verifiedSat: sat && { total: sat.total, verifiedAt: sat.verifiedAt } });
});

// Student Journey v1: a deterministic, server-owned projection for the one
// most important application action. It deliberately derives only from the
// signed-in student's records and never accepts a student/application id from
// the client. Unknown/custom pipeline stages remain visible through an
// explicit legacy fallback instead of manufacturing progress certainty.
router.get("/students/me/journey", crmAction("session.self"), requireAuth, async (req, res): Promise<void> => {
  const user = req.user!;
  res.setHeader("Cache-Control", "private, no-store");
  if (user.role !== "student") {
    res.status(403).json({ error: "Only students can call this endpoint" });
    return;
  }
  // A self-profile grant is insufficient for Journey. CRM packages cannot
  // issue this capability until the dedicated Journey context is wired.
  if (!isStudentJourneyEnabled(user.id) ||
      (crmRequired() && !crmActionAllowed(user, [STUDENT_JOURNEY_READ_CAPABILITY]))) {
    res.json({ schemaVersion: 1, enabled: false });
    return;
  }

  const [student] = await db
    .select({ id: studentsTable.id })
    .from(studentsTable)
    .where(and(eq(studentsTable.userId, user.id), isNull(studentsTable.deletedAt)));
  if (!student) {
    res.status(404).json({ error: "Student profile not found" });
    return;
  }

  const [applications, pipelineStages, documents, missingRequests] = await Promise.all([
    db
      .select({
        id: applicationsTable.id,
        stage: applicationsTable.stage,
        deadline: applicationsTable.deadline,
        universityName: applicationsTable.universityName,
        programName: applicationsTable.programName,
        assignedToId: applicationsTable.assignedToId,
        createdAt: applicationsTable.createdAt,
        updatedAt: applicationsTable.updatedAt,
      })
      .from(applicationsTable)
      .where(and(
        eq(applicationsTable.studentId, student.id),
        isNull(applicationsTable.deletedAt),
      ))
      .orderBy(desc(applicationsTable.updatedAt), desc(applicationsTable.id)),
    db
      .select({
        key: pipelineStagesTable.key,
        label: pipelineStagesTable.label,
        sortOrder: pipelineStagesTable.sortOrder,
        variant: pipelineStagesTable.variant,
        isCaseClose: pipelineStagesTable.isCaseClose,
      })
      .from(pipelineStagesTable)
      .where(eq(pipelineStagesTable.entityType, "application"))
      .orderBy(asc(pipelineStagesTable.sortOrder), asc(pipelineStagesTable.id)),
    db
      .select({
        applicationId: documentsTable.applicationId,
        status: documentsTable.status,
      })
      .from(documentsTable)
      .where(and(
        eq(documentsTable.studentId, student.id),
        isNull(documentsTable.deletedAt),
      )),
    db
      .select({
        applicationId: applicationStageDocumentsTable.applicationId,
        respondedAt: applicationStageDocumentsTable.respondedAt,
      })
      .from(applicationStageDocumentsTable)
      .innerJoin(
        applicationsTable,
        eq(applicationsTable.id, applicationStageDocumentsTable.applicationId),
      )
      .where(and(
        eq(applicationsTable.studentId, student.id),
        isNull(applicationsTable.deletedAt),
        eq(applicationStageDocumentsTable.isMissingDocNote, true),
        isNull(applicationStageDocumentsTable.fulfilledAt),
      )),
  ]);

  res.json({
    enabled: true,
    ...buildStudentJourneyProjection({
      applications,
      pipelineStages,
      documents,
      missingRequests,
    }),
  });
});

// Task #187 — list every open missing-doc request across all of the
// signed-in student's applications, with stage/university/program context
// for the student portal "Bekleyen Talepler" section.
router.get("/students/me/missing-docs", crmAction("session.self"), requireAuth, async (req, res): Promise<void> => {
  const user = req.user!;
  if (user.role !== "student") {
    res.status(403).json({ error: "Only students can call this endpoint" });
    return;
  }
  const { db, applicationStageDocumentsTable, applicationsTable, studentsTable: stdT, universitiesTable, programsTable, pipelineStagesTable } = await import("@workspace/db");
  const { eq, and, isNull, desc, sql } = await import("drizzle-orm");

  const [studentRec] = await db.select({ id: stdT.id }).from(stdT).where(eq(stdT.userId, user.id));
  if (!studentRec) { res.json([]); return; }

  const rows = await db
    .select({
      id: applicationStageDocumentsTable.id,
      applicationId: applicationStageDocumentsTable.applicationId,
      stage: applicationStageDocumentsTable.stage,
      stageLabel: pipelineStagesTable.label,
      fileName: applicationStageDocumentsTable.fileName,
      isCustom: applicationStageDocumentsTable.isCustom,
      note: applicationStageDocumentsTable.note,
      fulfilledAt: applicationStageDocumentsTable.fulfilledAt,
      respondedAt: applicationStageDocumentsTable.respondedAt,
      createdAt: applicationStageDocumentsTable.createdAt,
      uploadedByName: applicationStageDocumentsTable.uploadedByName,
      universityName: universitiesTable.name,
      programName: programsTable.name,
    })
    .from(applicationStageDocumentsTable)
    .innerJoin(applicationsTable, eq(applicationsTable.id, applicationStageDocumentsTable.applicationId))
    .leftJoin(universitiesTable, eq(universitiesTable.id, applicationsTable.universityId))
    .leftJoin(programsTable, eq(programsTable.id, applicationsTable.programId))
    .leftJoin(pipelineStagesTable, and(
      eq(pipelineStagesTable.entityType, "application"),
      eq(pipelineStagesTable.key, applicationStageDocumentsTable.stage),
    ))
    .where(and(
      eq(applicationsTable.studentId, studentRec.id),
      isNull(applicationsTable.deletedAt),
      eq(applicationStageDocumentsTable.isMissingDocNote, true),
      isNull(applicationStageDocumentsTable.fulfilledAt),
    ))
    .orderBy(desc(applicationStageDocumentsTable.createdAt));

  // Task #187 contract — explicit names (documentType / customTitle /
  // requestedAt / requestedBy) alongside raw fields for BC.
  const shaped = rows.map((r: any) => ({
    ...r,
    documentType: r.isCustom ? null : r.fileName,
    customTitle: r.isCustom ? r.fileName : null,
    requestedAt: r.createdAt,
    requestedBy: r.uploadedByName,
  }));
  res.json(shaped);
});

router.get("/students/my-advisor", crmAction("session.self"), requireAuth, async (req, res): Promise<void> => {
  const userId = req.user!.id;
  const [student] = await db.select().from(studentsTable).where(and(eq(studentsTable.userId, userId), isNull(studentsTable.deletedAt)));
  if (!student) { res.status(404).json({ error: "Student profile not found" }); return; }
  if (!student.assignedToId) { res.json(null); return; }
  const [advisor] = await db
    .select({
      id: usersTable.id,
      firstName: usersTable.firstName,
      lastName: usersTable.lastName,
      email: usersTable.email,
      phone: usersTable.phone,
      role: usersTable.role,
      avatarUrl: usersTable.avatarUrl,
    })
    .from(usersTable)
    .where(eq(usersTable.id, student.assignedToId));
  if (!advisor) { res.json(null); return; }
  res.json(advisor);
});

router.put("/students/me", crmAction("session.self"), requireAuth, async (req, res): Promise<void> => {
  if (req.user!.role !== "student") { res.status(403).json({ error: "Students only" }); return; }
  const userId = req.user!.id;
  const SELF_FIELDS = [
    "firstName", "lastName", "phone", "nationality",
    "dateOfBirth", "passportNumber", "passportIssueDate", "passportExpiry",
    "motherName", "fatherName", "address", "cityOfBirth", "addressCity", "postalCode", "needsVisaSupport", "gender",
    "highSchool", "universityBachelor", "universityMaster",
    "graduationYear", "gpa", "languageScore",
  ];
  const data: Record<string, unknown> = {};
  for (const k of SELF_FIELDS) {
    if (req.body[k] !== undefined) data[k] = req.body[k];
  }
  const { error: meNameErr, normalized: normData } = normalizeAndValidateNames(data, EXTENDED_NAME_FIELDS);
  if (meNameErr) { res.status(400).json({ error: meNameErr }); return; }
  if (Object.prototype.hasOwnProperty.call(normData, "phone")) {
    const rawPhone = (normData as any).phone;
    if (rejectInvalidPhone(res, rawPhone)) return;
    (normData as any).phone = rawPhone ? normalizePhoneField(rawPhone) : rawPhone;
    (normData as any).phoneE164 = toE164((normData as any).phone);
  }
  Object.assign(data, normData);

  const expected = req.body.expectedProfileVersion;
  if (expected === undefined) {
    res.status(428).json({ error: "Reload the student profile before saving", code: "PROFILE_VERSION_REQUIRED" }); return;
  }
  if (expected !== null && (typeof expected !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(expected))) {
    res.status(400).json({ error: "Invalid profile version", code: "PROFILE_VERSION_INVALID" }); return;
  }
  const result = await db.transaction(async (tx) => {
    // Lock the stable user row too: students.user_id has no uniqueness constraint
    // in this legacy schema, and two first saves must not create two profiles.
    // NO KEY UPDATE stays compatible with FK KEY SHARE checks in other commands.
    const [user] = await tx.select().from(usersTable).where(eq(usersTable.id, userId)).for("no key update");
    if (!user) return { status: 404, body: { error: "User not found" } };
    if (crmRequired() && (!user.isActive || user.deletedAt || !await revalidateCrmCeiling(tx, req.user!, user))) {
      return { status: 403, body: { error: "Permission denied" } };
    }
    const existingRows = await tx.select({ ...getTableColumns(studentsTable), profileVersion: selfProfileVersion })
      .from(studentsTable).where(eq(studentsTable.userId, userId)).for("no key update");
    if (existingRows.length > 1 || existingRows[0]?.deletedAt) {
      return { status: 409, body: { error: "Student profile requires support review", code: "PROFILE_STATE_CONFLICT" } };
    }
    const existing = existingRows[0];
    if (existing) await requireActiveBranch(tx, existing.branchId);
    if ((existing?.profileVersion ?? null) !== expected) {
      return { status: 409, body: { error: "The profile changed in another session. Reload the latest profile before saving; your edits have not been saved.", code: "PROFILE_VERSION_CONFLICT" } };
    }
    if (await rejectInvalidExamScores(res, data, existing, tx)) return null;
    const residence = resolveResidenceAddress({
      address: data.address ?? existing?.address,
      addressCity: data.addressCity ?? existing?.addressCity,
      postalCode: data.postalCode ?? existing?.postalCode,
      nationality: data.nationality ?? existing?.nationality,
    });
    data.addressCity = residence.addressCity;
    data.postalCode = residence.postalCode;
    const returning = { ...getTableColumns(studentsTable), profileVersion: selfProfileVersion };
    const [saved] = existing
      ? await tx.update(studentsTable).set({ ...data,
          updatedAt: sql`greatest(clock_timestamp(), ${studentsTable.updatedAt} + interval '1 microsecond')`,
        }).where(and(eq(studentsTable.id, existing.id), eq(studentsTable.userId, userId), isNull(studentsTable.deletedAt))).returning(returning)
      : await tx.insert(studentsTable).values({
          branchId: await intakeBranch(tx), season: await getCurrentSeason(tx),
          userId, firstName: (data.firstName as string) || user.firstName || "",
          lastName: (data.lastName as string) || user.lastName || "", email: user.email || "", ...data,
        }).returning(returning);
    await tx.insert(auditLogsTable).values({ userId, action: existing ? "update_self_student_profile" : "create_self_student_profile",
      resource: "student", resourceId: saved.id, changes: JSON.stringify({ fields: Object.keys(data) }), ipAddress: req.ip || null });
    return { status: 200, body: saved };
  });
  if (result) res.status(result.status).json(result.body);
});

// A list URL is a locator, never a grant. Even a thumbnail may contain
// identity data and its fallback can be a PDF, so use file permissions too.
const photoAccessGuard = [
  (req: Request, res: Response, next: NextFunction) => {
    res.set("Cache-Control", "private, no-store");
    res.set("Referrer-Policy", "no-referrer");
    if (!/^[1-9]\d{0,9}$/.test(String(req.params.id)) || Number(req.params.id) > 2147483647) {
      res.status(404).json({ error: "No photo" });
      return;
    }
    next();
  },
  requireAuth, requireAgentStaffPermission("students"), requireAgentStaffPermission("documents"),
  async (req: Request, res: Response, next: NextFunction) => {
    const access = await assertCanAccessStudent(req, Number(req.params.id));
    if (!access.ok) { res.status(access.status).json({ error: access.error }); return; }
    if (isStaffRole(req.user!.role)) {
      const grants = await getEffectivePermissionSet(req.user!);
      if (!grants.has("documents.view") || !grants.has("documents.download")) {
        res.status(403).json({ error: "Access denied" });
        return;
      }
    }
    if (crmStudentTarget(req.user!) &&
        (!crmActionAllowed(req.user!, ["documents.view"]) || !crmActionAllowed(req.user!, ["documents.download"]))) {
      res.status(403).json({ error: "Access denied" }); return;
    }
    res.locals.photoBranchId = access.student.branchId;
    next();
  },
];

async function photoScope(req: Request, res: Response, studentId: number) {
  return and(eq(documentsTable.studentId, studentId), isNull(documentsTable.deletedAt),
    or(eq(documentsTable.type, "photo"), eq(documentsTable.type, "photograph")),
    sql`exists (select 1 from students p join branches b on b.id=p.branch_id
      where p.id=${studentId} and p.branch_id=${res.locals.photoBranchId}
        and p.deleted_at is null and b.archived_at is null)`,
    await documentApplicationScope(req));
}

router.get("/students/:id/photo", crmAction("students.view", "student.self"), photoAccessGuard, async (req: Request, res: Response): Promise<void> => {
  const studentId = parseInt(String(req.params.id), 10);
  const [photoDoc] = await db.select({
      id: documentsTable.id,
      fileKey: documentsTable.fileKey,
      fileData: documentsTable.fileData,
      fileUrl: documentsTable.fileUrl,
      mimeType: documentsTable.mimeType,
    })
    .from(documentsTable)
    .where(await photoScope(req, res, studentId))
    .orderBy(desc(documentsTable.createdAt), desc(documentsTable.id))
    .limit(1);
  if (!photoDoc || (!photoDoc.fileKey && !photoDoc.fileData && !photoDoc.fileUrl)) {
    res.status(404).json({ error: "No photo" }); return;
  }
  await db.insert(auditLogsTable).values({
    userId: req.user!.id, action: "authorize_document_access", resource: "document", resourceId: photoDoc.id,
    changes: JSON.stringify({branchId: res.locals.photoBranchId, mode:"file"}), ipAddress:req.ip,
  });
  // fileUrl-only documents (no object-storage key): redirect the browser so it
  // fetches the file directly.  Only allow http/https to prevent SSRF via
  // data: or file: URIs.
  if (!photoDoc.fileKey && !photoDoc.fileData) {
    const url = photoDoc.fileUrl!;
    if (!/^https?:\/\//i.test(url)) {
      res.status(422).json({ error: "Invalid photo URL" }); return;
    }
    res.set("Cache-Control", "private, no-store");
    res.redirect(302, url);
    return;
  }
  // This can be an original PDF/identity document, including the thumbnail's
  // protected fallback. Recheck access rather than caching the source bytes.
  res.set("Cache-Control", "private, no-store");
  try {
    const sent = await streamDocumentToResponse(photoDoc, res);
    if (!sent && !res.headersSent) res.status(404).json({ error: "No photo" });
  } catch (err) {
    console.error("[STUDENTS] photo delivery failed");
    if (!res.headersSent) res.status(500).json({ error: "Failed to load photo" });
  }
});

function redirectToStudentPhotoSource(req: Request, res: Response, studentId: number): void {
  const query = new URLSearchParams();
  if (typeof req.query.v === "string" && /^\d{1,12}$/.test(req.query.v)) {
    query.set("v", req.query.v);
  }
  res.setHeader("Cache-Control", "private, no-store");
  res.removeHeader("ETag");
  res.redirect(302, req.baseUrl + "/students/" + studentId + "/photo" + (query.size ? "?" + query.toString() : ""));
}

router.get("/students/:id/photo/thumbnail", crmAction("students.view", "student.self"), photoAccessGuard, async (req: Request, res: Response): Promise<void> => {
  const studentId = parseInt(String(req.params.id), 10);
  const [photoDoc] = await db.select({
      id: documentsTable.id,
      fileKey: documentsTable.fileKey,
      fileData: documentsTable.fileData,
      fileUrl: documentsTable.fileUrl,
      mimeType: documentsTable.mimeType,
      revision: sql<string>`documents.xmin::text`,
      firstName: studentsTable.firstName,
      lastName: studentsTable.lastName,
    })
    .from(documentsTable)
    .innerJoin(studentsTable, eq(documentsTable.studentId, studentsTable.id))
    .where(await photoScope(req, res, studentId))
    .orderBy(desc(documentsTable.createdAt), desc(documentsTable.id))
    .limit(1);
  if (!photoDoc || (!photoDoc.fileKey && !photoDoc.fileData && !photoDoc.fileUrl)) {
    res.status(404).json({ error: "No photo" }); return;
  }

  try {
    const thumbnail = await getStudentPhotoThumbnail(
      `${res.locals.photoBranchId}:${studentId}:${photoDoc.id}:${photoDoc.revision}`,
      photoDoc,
      `${photoDoc.firstName} ${photoDoc.lastName}`,
    );
    const [stillVisible] = await db.select({ id: documentsTable.id }).from(documentsTable)
      .where(and(eq(documentsTable.id, photoDoc.id), sql`documents.xmin::text=${photoDoc.revision}`,
        await photoScope(req, res, studentId)));
    if (!stillVisible) { res.status(404).json({ error: "No photo" }); return; }
    // The legacy endpoint keeps its JPEG contract. Avatar clients can request
    // the protected source when the result is a transient initials image.
    if (!thumbnail.cacheable && req.query.fallback === "source") {
      redirectToStudentPhotoSource(req, res, studentId);
      return;
    }
    const policy = studentPhotoThumbnailResponsePolicy(thumbnail, req.headers["if-none-match"]);
    res.setHeader("Cache-Control", policy.cacheControl);
    if (policy.etag) res.setHeader("ETag", policy.etag);
    else res.removeHeader("ETag");
    if (policy.notModified) {
      res.status(304).end();
      return;
    }
    res.setHeader("Content-Type", "image/jpeg");
    res.setHeader("Content-Length", String(thumbnail.buffer.length));
    res.setHeader("X-Thumbnail-Cache", thumbnail.cacheStatus);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.end(thumbnail.buffer);
  } catch (err) {
    console.error("[STUDENTS] photo delivery failed");
    if (!res.headersSent && req.query.fallback === "source") {
      redirectToStudentPhotoSource(req, res, studentId);
      return;
    }
    if (!res.headersSent) res.status(500).json({ error: "Failed to create photo thumbnail" });
  }
});

router.get("/students", crmAction("students.view", "student.self"), requireAuth, requireRole(...STAFF_ROLES, "student", ...AGENT_ROLES), requireAgentStaffPermission("students"), (req, res) => listStudents(req, res));

export async function listStudents(req: Request, res: Response, exportIds?: number[]): Promise<void> {
  const user = req.user!;
  if (user.role !== "student" && !await userHasPermission(user, "students.view")) {
    res.status(403).json({ error: "Access denied" }); return;
  }
  const query = req.query as Record<string, string>;
  const multi = readRecordListFilters(query.filterValues, ["status", "nationality", "assignment"]);
  if (!multi) { res.status(400).json({ error: "Invalid filter values" }); return; }
  const includeFacets = query.includeFacets !== "0";
  const {
    agentId, status, search, season, originType: originFilter,
    appSource, assignment, nationality, name, email, passport,
    dateRange, followupRange, sortKey = "date", sortDir = "desc",
  } = query;
  const pageParams = parsePaginationParams(req, { defaultLimit: 20, maxLimit: 5000 });
  const pageNum = pageParams.page;
  const limitNum = pageParams.limit;
  const offset = pageParams.offset;

  const conditions = [isNull(studentsTable.deletedAt)];
  if (exportIds?.length) conditions.push(inArray(studentsTable.id, exportIds));
  const scopeResolveStartedAt = process.hrtime.bigint();
  let agentVisibleIds: number[] | null = null;
  let permissionKeys: string[] | null = null;
  let assignmentVisibility: AssignmentVisibility | null = null;
  let agencyAgentIds: number[] = [];
  let visibleBranchIds: number[] | null = null;

  if (season) conditions.push(eq(studentsTable.season, season));
  if (isAgentRole(user.role)) {
    agentVisibleIds = await getAgentVisibleIds(user.id, user.role);
    if (agentVisibleIds.length === 0) {
      res.json({ data: [], meta: { total: 0, page: pageNum, limit: limitNum, totalPages: 0 } });
      return;
    }
    conditions.push(inArray(studentsTable.agentId, agentVisibleIds));
  } else if (user.role === "student") {
    conditions.push(eq(studentsTable.userId, user.id));
    const target = crmStudentTarget(user);
    if (target) conditions.push(eq(studentsTable.id, target.id), eq(studentsTable.branchId, target.branch));
  } else if (!(ADMIN_ROLES as readonly string[]).includes(user.role)) {
    // Non-admin staff: visibility driven by records.* keys. Always see own
    // records; view_unassigned adds the unassigned pool; view_others adds
    // teammates' records. Plus (Task #128) students of an agency where the
    // user is listed as assigned staff are always visible.
    const perms = await getEffectivePermissionSet(user);
    permissionKeys = [...perms].sort();
    assignmentVisibility = getAssignmentVisibility(perms);
    if (assignmentVisibility !== "all") {
      agencyAgentIds = await getAgencyMemberAgentIds(user.id);
      const staffScope = staffStudentReadScope(user.id, assignmentVisibility, agencyAgentIds);
      if (staffScope) conditions.push(staffScope);
    }
  }
  // Branch scoping (super_admin: null = all). Applies to staff AND agents.
  if (user.role !== "student") {
    visibleBranchIds = await getVisibleBranchIds(user.id, user.role, user);
    const branchFilter = visibleRecordBranches(studentsTable.branchId, visibleBranchIds);
    if (branchFilter) conditions.push(branchFilter);
  }
  recordRequestSpan("scopeResolve", Number(process.hrtime.bigint() - scopeResolveStartedAt) / 1_000_000);
  const facetScope = {
    userId: user.id,
    role: user.role,
    permissions: permissionKeys,
    assignmentVisibility,
    visibleBranchIds: visibleBranchIds ? [...visibleBranchIds].sort((a, b) => a - b) : visibleBranchIds,
    agentVisibleIds: agentVisibleIds ? [...agentVisibleIds].sort((a, b) => a - b) : null,
    agencyAgentIds: [...agencyAgentIds].sort((a, b) => a - b),
  };
  const filterScopeWhere = and(...conditions);

  if (search) {
    const rawTerm = search.trim();
    const translitTerm = toLatinUpper(rawTerm);
    const terms = Array.from(new Set([rawTerm, translitTerm].filter(Boolean)));
    const tokens = translitTerm.split(/\s+/).filter(Boolean);
    const orParts: any[] = [];
    for (const t of terms) {
      orParts.push(
        ilike(studentsTable.firstName, `%${t}%`),
        ilike(studentsTable.lastName, `%${t}%`),
        ilike(studentsTable.email, `%${t}%`),
        ilike(studentsTable.phone, `%${t}%`),
        ilike(studentsTable.passportNumber, `%${t}%`),
        sql`(coalesce(${studentsTable.firstName},'') || ' ' || coalesce(${studentsTable.lastName},'')) ILIKE ${'%' + t + '%'}`,
        sql`(coalesce(${studentsTable.lastName},'') || ' ' || coalesce(${studentsTable.firstName},'')) ILIKE ${'%' + t + '%'}`,
      );
    }
    if (tokens.length > 1) {
      // Çok-kelimeli aramada her token'ı KELİME SINIRINDA eşleştir.
      // Aksi halde "murat vural" araması "MURATL VURAL"ı da getirir.
      const esc = (s: string) => s.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
      orParts.push(and(
        ...tokens.map((tok: string) => {
          const pat = `\\m${esc(tok)}\\M`;
          return or(
            sql`${studentsTable.firstName} ~* ${pat}`,
            sql`${studentsTable.lastName} ~* ${pat}`,
          )!;
        })
      )!);
    }
    conditions.push(or(...orParts)!);
  }

  if (multi.status) conditions.push(inArray(studentsTable.status, multi.status));
  if (status && status !== "all") conditions.push(eq(studentsTable.status, status));
  if (agentId && agentId !== "all" && user.role !== "student") {
    if (agentId === "none") conditions.push(isNull(studentsTable.agentId));
    else {
      const parsed = parseInt(agentId, 10);
      if (Number.isFinite(parsed)) conditions.push(eq(studentsTable.agentId, parsed));
    }
  }
  if (originFilter && originFilter !== "all" && ["direct", "agent", "sub_agent"].includes(originFilter)) {
    conditions.push(eq(studentsTable.originType, originFilter));
  }
  if (appSource === "agent") conditions.push(isNotNull(studentsTable.agentId));
  else if (appSource === "staff") conditions.push(isNull(studentsTable.agentId));
  const viewerAssignmentColumn = isAgentRole(user.role) ? studentsTable.agencyAssignedToId : studentsTable.assignedToId;
  if (multi.assignment) conditions.push(or(...recordAssignmentOptions(multi.assignment, user.id,
    id => eq(viewerAssignmentColumn, id), () => isNull(viewerAssignmentColumn)))!);
  if (assignment === "mine") conditions.push(eq(viewerAssignmentColumn, user.id));
  else if (assignment === "unassigned") conditions.push(isNull(viewerAssignmentColumn));
  else if (assignment === "mine_unassigned") {
    conditions.push(or(eq(viewerAssignmentColumn, user.id), isNull(viewerAssignmentColumn))!);
  } else if (assignment && assignment !== "all") {
    const parsed = parseInt(assignment, 10);
    if (Number.isFinite(parsed)) conditions.push(eq(viewerAssignmentColumn, parsed));
  }
  if (multi.nationality) conditions.push(inArray(studentsTable.nationality, multi.nationality));
  if (nationality && nationality !== "all") conditions.push(eq(studentsTable.nationality, nationality));
  if (name) {
    const term = `%${name.trim()}%`;
    conditions.push(or(
      ilike(studentsTable.firstName, term),
      ilike(studentsTable.lastName, term),
      sql`(coalesce(${studentsTable.firstName},'') || ' ' || coalesce(${studentsTable.lastName},'')) ILIKE ${term}`,
    )!);
  }
  if (email) conditions.push(ilike(studentsTable.email, `%${email.trim()}%`));
  if (passport) conditions.push(ilike(studentsTable.passportNumber, `%${passport.trim()}%`));
  addDateRangeCondition(conditions, studentsTable.createdAt, dateRange);
  if (followupRange && followupRange !== "all") {
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const tomorrow = new Date(today);
    tomorrow.setDate(tomorrow.getDate() + 1);
    const nextWeek = new Date(today);
    nextWeek.setDate(nextWeek.getDate() + 7);
    if (followupRange === "none") conditions.push(isNull(studentsTable.nextFollowup));
    else if (followupRange === "today") conditions.push(and(gte(studentsTable.nextFollowup, today), lt(studentsTable.nextFollowup, tomorrow))!);
    else if (followupRange === "upcoming7") conditions.push(and(gte(studentsTable.nextFollowup, today), lte(studentsTable.nextFollowup, nextWeek))!);
    else if (followupRange === "overdue") conditions.push(lt(studentsTable.nextFollowup, today));
  }

  const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

  const sortColumns: Record<string, any> = {
    name: sql`lower(coalesce(${studentsTable.firstName}, '') || ' ' || coalesce(${studentsTable.lastName}, ''))`,
    email: studentsTable.email,
    nationality: studentsTable.nationality,
    status: studentsTable.status,
    passport: studentsTable.passportNumber,
    date: studentsTable.createdAt,
  };
  const orderColumn = sortColumns[sortKey] || studentsTable.createdAt;
  const order = sortDir === "asc" ? asc(orderColumn) : desc(orderColumn);

  if (exportIds) return exportStudents(req, res, whereClause, [order, desc(studentsTable.id)]);

  const facetRowsPromise = includeFacets
    ? loadFacetValue({
        namespace: "students-list",
        scope: facetScope,
        filters: buildFacetFilterInput(query),
        load: async () => {
          const [statusRows, nationalityRows, agentRows] = await Promise.all([
            db.select({ status: studentsTable.status, count: sql<number>`count(*)` })
              .from(studentsTable).where(whereClause).groupBy(studentsTable.status),
            db.selectDistinct({ value: studentsTable.nationality })
              .from(studentsTable).where(and(filterScopeWhere, isNotNull(studentsTable.nationality))).orderBy(studentsTable.nationality),
            db.selectDistinct({ id: agentsTable.id, name: agentsTable.companyName })
              .from(studentsTable).innerJoin(agentsTable, eq(studentsTable.agentId, agentsTable.id))
              .where(whereClause).orderBy(agentsTable.companyName),
          ]);
          return { statusRows, nationalityRows, agentRows };
        },
      })
    : Promise.resolve({
        statusRows: [] as Array<{ status: string; count: number }>,
        nationalityRows: [] as Array<{ value: string | null }>,
        agentRows: [] as Array<{ id: number | null; name: string | null }>,
      });

  const [countRows, rows, facetRows] = await Promise.all([
    db.select({ count: sql<number>`count(*)` }).from(studentsTable).where(whereClause),
    db
    .select({
      student: studentsTable,
      agentName: agentsTable.companyName,
      studentHasPhoto: studentHasServablePhotoSql(),
    })
    .from(studentsTable)
    .leftJoin(agentsTable, eq(studentsTable.agentId, agentsTable.id))
    .where(whereClause)
    .limit(limitNum)
    .offset(offset)
    .orderBy(order, desc(studentsTable.id)),
    facetRowsPromise,
  ]);
  const { statusRows, nationalityRows, agentRows } = facetRows;
  const count = countRows[0]?.count ?? 0;

  const data = rows.map(r => studentForViewer({
    ...r.student,
    agentName: r.agentName || null,
    hasPhoto: !!r.studentHasPhoto,
    photoUrl: r.studentHasPhoto ? studentThumbnailPath(r.student.id) : null,
  }, user.role));

  res.json({
    data,
    meta: {
      total: Number(count),
      page: pageNum,
      limit: limitNum,
      totalPages: Math.ceil(Number(count) / limitNum),
      ...(includeFacets ? {
        statusCounts: Object.fromEntries(statusRows.map((row) => [row.status, Number(row.count)])),
        facets: {
          nationalities: nationalityRows.map((row) => row.value).filter(Boolean),
          agents: agentRows.filter((row) => row.id != null && row.name).map((row) => ({ id: row.id, name: row.name })),
        },
      } : {}),
    },
  });
}

const validCreationId = (id: unknown) => typeof id === "number" && Number.isSafeInteger(id) && id > 0 && id <= 2147483647;
type CreationTx = Parameters<Parameters<typeof db.transaction>[0]>[0];
class DuplicateStudent extends Error {}

// The initial check is for a useful response. Recheck the actual locked rows
// before writing so transfers, branch changes and revocations cannot race it.
async function lockStudentWrite(tx: CreationTx, req: Request, expected: typeof studentsTable.$inferSelect,
  permissions: string[] = ["students.edit"]) {
  const user = req.user!;
  const grants = await lockWriteActor(tx, req, user.role === "student" ? [] : ["students.view", ...permissions]);
  const [row] = await tx.select().from(studentsTable)
    .where(and(eq(studentsTable.id, expected.id), isNull(studentsTable.deletedAt))).for("update");
  if (!row || row.agentId !== expected.agentId || row.branchId !== expected.branchId ||
      row.assignedToId !== expected.assignedToId || row.agencyAssignedToId !== expected.agencyAssignedToId ||
      row.userId !== expected.userId) throw new WriteAuthorityChanged();
  await requireActiveBranch(tx, row.branchId);
  if (user.role === "student") {
    if (row.userId !== user.id) throw new WriteAuthorityChanged();
  } else if (isAgentRole(user.role)) {
    const member = user.role === "agent_staff";
    if (member) {
      const [actor] = await tx.select().from(usersTable).where(eq(usersTable.id, user.id));
      const switches = Array.isArray(actor.agentStaffPermissions) ? actor.agentStaffPermissions : [];
      if (!switches.includes("students") ||
          !applyPermissionOverrides(switches, actor.permissionOverrides as Record<string, boolean> | null).has("students")) {
        throw new WriteAuthorityChanged();
      }
    }
    if (!row.agentId) throw new WriteAuthorityChanged();
    const [agency] = await tx.select().from(agentsTable).where(and(eq(agentsTable.id, row.agentId),
      eq(agentsTable.status, "active"), eq(agentsTable.accessTier, "full"), isNull(agentsTable.deletedAt))).for("share");
    if (!agency) throw new WriteAuthorityChanged();
    const [parent] = agency.parentAgentId == null ? [] : await tx.select().from(agentsTable)
      .where(and(eq(agentsTable.id, agency.parentAgentId), isNull(agentsTable.parentAgentId),
        eq(agentsTable.status, "active"), eq(agentsTable.accessTier, "full"), isNull(agentsTable.deletedAt))).for("share");
    if (agency.parentAgentId != null && !parent) throw new WriteAuthorityChanged();
    const owner = [agency, parent].find(a => a && (member ? a.id === user.managingAgentId :
      a.userId === user.id && (user.role === "sub_agent") === (a.parentAgentId != null)));
    if (!owner) throw new WriteAuthorityChanged();
    await requireBranchLinks(tx, [row.branchId!], agency.id);
    if (owner.id !== agency.id) await requireBranchLinks(tx, [row.branchId!], owner.id);
  } else {
    if (!STAFF_ROLES.includes(user.role) || (user.role !== "super_admin" &&
        row.branchId != null && row.branchId !== user.branchId)) throw new WriteAuthorityChanged();
    if (!ADMIN_ROLES.includes(user.role) && !canAccessAssignedRecord(grants, row.assignedToId, user.id)) {
      if (row.agentId == null || !row.branchId || user.branchId !== row.branchId) throw new WriteAuthorityChanged();
      const [agency] = await tx.select({ id: agentsTable.id }).from(agentsTable).where(and(
        eq(agentsTable.id, row.agentId), isNull(agentsTable.deletedAt), eq(agentsTable.status, "active"),
        eq(agentsTable.accessTier, "full"))).for("share");
      if (!agency) throw new WriteAuthorityChanged();
      await requireBranchLinks(tx, [row.branchId], row.agentId);
      const [member] = await tx.select().from(agencyAssignedStaffTable).where(and(
        eq(agencyAssignedStaffTable.agentId, row.agentId), eq(agencyAssignedStaffTable.userId, user.id))).for("share");
      if (!member) throw new WriteAuthorityChanged();
    }
  }
  return grants;
}

async function lockStaffAssignee(tx: CreationTx, req: Request, assignedToId: unknown) {
  if (assignedToId === null) return;
  if (typeof assignedToId !== "number" || !Number.isSafeInteger(assignedToId) || assignedToId <= 0) throw new WriteAuthorityChanged();
  const [target] = await tx.select({ id: usersTable.id }).from(usersTable)
    .where(and(eq(usersTable.id, assignedToId), eq(usersTable.isActive, true), isNull(usersTable.deletedAt),
      inArray(usersTable.role, STAFF_ROLES), req.user!.role === "super_admin" ? undefined :
        req.user!.branchId ? eq(usersTable.branchId, req.user!.branchId) : isNull(usersTable.branchId))).for("share");
  if (!target) throw new WriteAuthorityChanged();
}

async function lockCreationScope(tx: CreationTx, req: Request, agencyId: number | null, branchId: number | null,
  fromLead: boolean, ownAgencyId: number | null, status: string) {
  const grants = await lockWriteActor(tx, req, ["students.create"]);
  const actor = req.user!;
  const agencyActor = isAgentRole(actor.role);
  if (status !== "active" && !grants.has(agencyActor ? "applications.change_student_app_stage" : "students.change_stage")) {
    throw new WriteAuthorityChanged();
  }
  if (actor.role === "agent_staff") {
    const [member] = await tx.select({ switches: usersTable.agentStaffPermissions, overrides: usersTable.permissionOverrides })
      .from(usersTable).where(eq(usersTable.id, actor.id));
    const switches = Array.isArray(member?.switches) ? member.switches : [];
    const allowed = applyPermissionOverrides(switches, member.overrides as Record<string, boolean> | null);
    if (!["students", ...(fromLead ? ["leads"] : [])].every(p => switches.includes(p) && allowed.has(p))) {
      throw new WriteAuthorityChanged();
    }
  }
  if (!branchId || (!agencyActor && actor.role !== "super_admin" && actor.branchId !== branchId)) throw new WriteAuthorityChanged();
  await requireActiveBranch(tx, branchId);
  if (!agencyId) {
    if (agencyActor) throw new WriteAuthorityChanged();
    return grants;
  }
  const activeAgency = async (id: number) => {
    const [agency] = await tx.select().from(agentsTable).where(and(eq(agentsTable.id, id), isNull(agentsTable.deletedAt),
      eq(agentsTable.status, "active"), eq(agentsTable.accessTier, "full"))).for("share");
    if (!agency) throw new WriteAuthorityChanged();
    return agency;
  };
  const agency = await activeAgency(agencyId);
  const parent = agency.parentAgentId ? await activeAgency(agency.parentAgentId) : null;
  if (parent?.parentAgentId || parent?.id === agency.id) throw new WriteAuthorityChanged();
  if (agencyActor) {
    // Only the lead's actual owner or its direct parent can carry a child agency forward.
    const owner = agency.id === ownAgencyId ? agency : fromLead && parent?.id === ownAgencyId ? parent : null;
    if (!owner || (actor.role === "agent_staff" ? actor.managingAgentId !== owner.id :
        owner.userId !== actor.id || (actor.role === "sub_agent") !== Boolean(owner.parentAgentId))) {
      throw new WriteAuthorityChanged();
    }
  }
  await requireBranchLinks(tx, [branchId], agency.id);
  if (parent) await requireBranchLinks(tx, [branchId], parent.id);
  return grants;
}

// Serialize single and spreadsheet creates on the same normalized identity, including first insert.
async function reserveStudentIdentity(tx: CreationTx, email: string, passport: string) {
  for (const key of [email && "student:email:" + email, passport && "student:passport:" + passport]) {
    if (key) await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
  }
  if (!email && !passport) return;
  const [existing] = await tx.select({ id: studentsTable.id }).from(studentsTable)
    .where(and(isNull(studentsTable.deletedAt), or(email ? eq(studentsTable.email, email) : undefined,
      passport ? eq(studentsTable.passportNumber, passport) : undefined))).limit(1);
  if (existing) throw new DuplicateStudent();
  if (email) {
    const [account] = await tx.select({ id: usersTable.id }).from(usersTable)
      .where(and(eq(usersTable.email, email), ne(usersTable.role, "student"))).limit(1);
    if (account) throw new DuplicateStudent();
  }
}

router.post("/students", crmAction("students.create"), requireAuth, requireRole(...STAFF_ROLES, ...AGENT_ROLES), requireAgentStaffPermission("students"), async (req, res): Promise<void> => {
  if (!req.body || typeof req.body !== "object" || req.body.userId != null ||
      (req.body.agentId != null && !validCreationId(req.body.agentId)) ||
      (req.body.branchId != null && !validCreationId(req.body.branchId)) ||
      (req.body.email != null && typeof req.body.email !== "string")) {
    res.status(400).json({ error: "Invalid student account or organization" });
    return;
  }
  if (await rejectInvalidExamScores(res, req.body)) return;
  const {
    firstName, lastName, status = "active",
    email, phone, nationality,
    dateOfBirth, gender, passportNumber, passportIssueDate, passportExpiry,
    motherName, fatherName, address, cityOfBirth, addressCity, postalCode, needsVisaSupport,
    agentId, notes,
    highSchool, graduationYear, gpa, languageScore, season,
    interestedLevel,
    educationRecords: rawEducationRecords,
    sourceLeadId: rawSourceLeadId,
  } = req.body;
  const user = req.user!;
  const normalizedPassportNumber = passportNumber == null
    ? ""
    : String(passportNumber).trim();

  if (!firstName || !lastName) {
    res.status(400).json({ error: "firstName and lastName are required" });
    return;
  }
  const createValidationIssues = validateStudentCreateFields(req.body);
  if (createValidationIssues.length > 0) {
    res.status(422).json({
      error: createValidationIssues[0].message,
      code: "STUDENT_CREATE_VALIDATION_FAILED",
      fields: createValidationIssues,
    });
    return;
  }
  if (
    normalizedPassportNumber &&
    validatePassportNumber(normalizedPassportNumber)
  ) {
    res.status(422).json({
      error: "Passport number is not valid. Enter only the number printed on the passport; quotation marks are not allowed.",
      code: "PASSPORT_NUMBER_INVALID",
    });
    return;
  }
  if (
    needsVisaSupport !== undefined &&
    needsVisaSupport !== null &&
    typeof needsVisaSupport !== "boolean"
  ) {
    res.status(400).json({ error: "needsVisaSupport must be boolean or null" });
    return;
  }
  const { error: nameErr, normalized: normBody } = normalizeAndValidateNames(
    { firstName, lastName, motherName, fatherName, highSchool, address,
      universityBachelor: req.body.universityBachelor, universityMaster: req.body.universityMaster },
    EXTENDED_NAME_FIELDS,
  );
  if (nameErr) { res.status(400).json({ error: nameErr }); return; }

  const educationInput = rawEducationRecords === undefined
    ? { ok: true as const, records: [] }
    : cleanStudentEducationRecords(rawEducationRecords);
  if (!educationInput.ok) {
    res.status(400).json({ error: educationInput.error });
    return;
  }
  const resolvedEducationRecords = buildStudentEducationRecordsFromLegacy(
    interestedLevel || "Bachelor",
    {
      highSchool: normBody.highSchool,
      universityBachelor: normBody.universityBachelor,
      universityMaster: normBody.universityMaster,
      graduationYear,
      gpa,
      languageScore,
    },
    educationInput.records,
  );
  const residence = resolveResidenceAddress({
    address: normBody.address,
    addressCity,
    postalCode,
    nationality,
  });

  let sourceLead: {
    revision: string;
    id: number;
    branchId: number | null;
    assignedToId: number | null;
    agencyAssignedToId: number | null;
    agentId: number | null;
    season: string;
    convertedStudentId: number | null;
    originType: string;
    originEntityType: string | null;
    originEntityId: number | null;
    originDisplayName: string | null;
  } | null = null;
  if (rawSourceLeadId !== undefined && rawSourceLeadId !== null) {
    const sourceLeadId = Number(rawSourceLeadId);
    if (!Number.isInteger(sourceLeadId) || sourceLeadId < 1) {
      res.status(400).json({ error: "sourceLeadId must be a positive integer" });
      return;
    }

    [sourceLead] = await db
      .select({
        revision: sql<string>`xmin::text`,
        id: leadsTable.id,
        branchId: leadsTable.branchId,
        assignedToId: leadsTable.assignedToId,
        agencyAssignedToId: leadsTable.agencyAssignedToId,
        agentId: leadsTable.agentId,
        season: leadsTable.season,
        convertedStudentId: leadsTable.convertedStudentId,
        originType: leadsTable.originType,
        originEntityType: leadsTable.originEntityType,
        originEntityId: leadsTable.originEntityId,
        originDisplayName: leadsTable.originDisplayName,
      })
      .from(leadsTable)
      .where(and(eq(leadsTable.id, sourceLeadId), isNull(leadsTable.deletedAt)));

    if (!sourceLead) {
      res.status(404).json({ error: "Lead not found" });
      return;
    }

    const actorIsAgent = isAgentRole(user.role);
    const actorIsAdmin = (ADMIN_ROLES as readonly string[]).includes(user.role);
    const visibleAgentIds = actorIsAgent
      ? await getAgentVisibleIds(user.id, user.role)
      : [];
    const permissionSet = !actorIsAgent && !actorIsAdmin
      ? await getEffectivePermissionSet(user)
      : new Set<string>();
    const access = authorizeStudentCreationSourceLead({
      actorUserId: user.id,
      actorIsAdmin,
      actorIsAgent,
      actorIsAgentStaff: user.role === "agent_staff",
      agentStaffCanAccessLeads:
        user.role !== "agent_staff" ||
        (await currentMemberSwitches(user)).has("leads"),
      visibleAgentIds,
      canViewOthers: permissionSet.has("records.view_others"),
      sourceLeadAgentId: sourceLead.agentId,
      sourceLeadAssignedToId: sourceLead.assignedToId,
      sourceLeadWithinBranchScope: await isInBranchScope(
        user.id,
        user.role,
        sourceLead.branchId,
        user,
      ),
    });
    if (!access.allowed) {
      res.status(access.status).json({ error: access.error });
      return;
    }
    if (sourceLead.convertedStudentId != null) {
      res.status(409).json({ error: "This lead has already been converted to a student" });
      return;
    }
  }

  if (normalizedPassportNumber) {
    const [dupPassport] = await db.select({ id: studentsTable.id }).from(studentsTable)
      .where(and(eq(studentsTable.passportNumber, normalizedPassportNumber), isNull(studentsTable.deletedAt)));
    if (dupPassport) {
      res.status(409).json({ error: "A student with this passport number already exists" });
      return;
    }
  }

  let resolvedAgentId = sourceLead ? sourceLead.agentId : agentId ?? null;
  let ownAgencyId: number | null = null;
  if (isAgentRole(req.user!.role)) {
    const agentRec = await getAgentRecord(req.user!.id, req.user!.role);
    if (!agentRec) {
      res.status(403).json({ error: "No agent record found" });
      return;
    }
    ownAgencyId = agentRec.id;
    if (!sourceLead) resolvedAgentId = ownAgencyId;
  }
  if (agentId != null && agentId !== resolvedAgentId) {
    res.status(403).json({ error: "Agency does not match the student source" });
    return;
  }

  if (email) {
    const normalizedEmail = email.toLowerCase().trim();
    const [existingUser] = await db.select().from(usersTable).where(eq(usersTable.email, normalizedEmail));
    if (existingUser && existingUser.role !== "student") {
      res.status(409).json({ error: "This email is already in use by a staff/admin account. Same email cannot be used across different roles." });
      return;
    }
    const [existingStudent] = await db.select().from(studentsTable).where(and(eq(studentsTable.email, normalizedEmail), isNull(studentsTable.deletedAt)));
    if (existingStudent) {
      res.status(409).json({ error: "A student with this email already exists" });
      return;
    }
  }

  if (rejectInvalidPhone(res, phone)) return;
  const origin = sourceLead
    ? {
        originType: sourceLead.originType || "direct",
        originEntityType: sourceLead.originEntityType,
        originEntityId: sourceLead.originEntityId,
        originDisplayName: sourceLead.originDisplayName || "Find And Study",
        originLocked: true,
        originLeadId: sourceLead.id,
      }
    : resolvedAgentId
      ? await inferOriginFromAgentId(resolvedAgentId)
      : await inferOriginFromUser(user);
  if (user.role === "super_admin" && !sourceLead && req.body.branchId == null) {
    res.status(422).json({ error: "Select an active branch.", code: "BRANCH_REQUIRED" });
    return;
  }
  const inheritedBranchId = sourceLead
    ? sourceLead.branchId
    : await resolveCreateBranchId(user.id, user.role, req.body.branchId ?? null, user);
  if (req.body.branchId != null && req.body.branchId !== inheritedBranchId) throw new WriteAuthorityChanged();
  if (inheritedBranchId == null) {
    res.status(403).json({ error: "No accessible branch — cannot create student" });
    return;
  }
  const resolvedSeason = season || sourceLead?.season || (await getCurrentSeason());
  const platformAssignedToId = sourceLead?.assignedToId
    ?? (resolvedAgentId ? await resolveAgencyPlatformAssignee(resolvedAgentId) : null);
  const student = await db.transaction(async (tx) => {
    const grants = await lockCreationScope(tx, req, resolvedAgentId, inheritedBranchId, !!sourceLead, ownAgencyId, status);
    if (sourceLead) {
      const [source] = await tx.select({ id: leadsTable.id }).from(leadsTable).where(and(
        eq(leadsTable.id, sourceLead.id), isNull(leadsTable.deletedAt), isNull(leadsTable.convertedStudentId),
        sql`xmin::text = ${sourceLead.revision}`,
      )).for("update");
      if (!source) return null;
      if (!isAgentRole(user.role) && !(ADMIN_ROLES as readonly string[]).includes(user.role) &&
          !grants.has("records.view_others") && (sourceLead.agentId ||
          (sourceLead.assignedToId != null && sourceLead.assignedToId !== user.id))) throw new WriteAuthorityChanged();
    }
    await reserveStudentIdentity(tx, email?.trim().toLowerCase() || "", normalizedPassportNumber);
    const [insertedStudent] = await tx.insert(studentsTable).values({
      branchId: inheritedBranchId,
      firstName: normBody.firstName as string, lastName: normBody.lastName as string, status,
      email: email ? email.toLowerCase().trim() : null,
      phone: phone ? normalizePhoneField(phone) : null,
      phoneE164: toE164(phone ? normalizePhoneField(phone) : null),
      nationality: nationality || null,
      dateOfBirth: dateOfBirth || null,
      gender: gender || null,
      passportNumber: normalizedPassportNumber || null,
      passportIssueDate: passportIssueDate || null,
      passportExpiry: passportExpiry || null,
      motherName: normBody.motherName ? (normBody.motherName as string) : null,
      fatherName: normBody.fatherName ? (normBody.fatherName as string) : null,
      address: normBody.address ? (normBody.address as string) : null,
      cityOfBirth: typeof cityOfBirth === "string" && cityOfBirth.trim() ? cityOfBirth.trim() : null,
      addressCity: residence.addressCity,
      postalCode: residence.postalCode,
      needsVisaSupport: typeof needsVisaSupport === "boolean" ? needsVisaSupport : null,
      agentId: resolvedAgentId,
      assignedToId: platformAssignedToId,
      agencyAssignedToId: sourceLead?.agencyAssignedToId ?? null,
      userId: null,
      notes: notes || null,
      highSchool: normBody.highSchool ? (normBody.highSchool as string) : null,
      universityBachelor: normBody.universityBachelor ? (normBody.universityBachelor as string) : null,
      universityMaster: normBody.universityMaster ? (normBody.universityMaster as string) : null,
      graduationYear: graduationYear ? parseInt(String(graduationYear), 10) : null,
      gpa: gpa || null,
      languageScore: languageScore || null,
      interestedLevel: interestedLevel || null,
      season: resolvedSeason,
      ...origin,
    }).returning();

    if (resolvedEducationRecords.length > 0) {
      await tx.insert(studentEducationRecordsTable).values(
        resolvedEducationRecords.map((record) => ({
          ...record,
          studentId: insertedStudent.id,
        })),
      );
      await tx.insert(educationRecordsTable).values(
        resolvedEducationRecords.map((record) =>
          toLegacyEducationRecord(insertedStudent.id, record),
        ),
      );
    }
    if (sourceLead) {
      await tx.update(leadsTable).set({ convertedStudentId: insertedStudent.id, status: "converted" })
        .where(eq(leadsTable.id, sourceLead.id));
      await writeAuditInTransaction(tx, user.id, "convert_lead", "lead", sourceLead.id, { studentId: insertedStudent.id }, req.ip);
    }
    await writeAuditInTransaction(tx, req.user!.id, "create_student", "student", insertedStudent.id, { created: true }, req.ip);
  await enqueueLegacyNotification(tx, {
    actorUserId: req.user!.id,
    event: "student.created",
    title: "New Student Registered",
    body: `${insertedStudent.firstName} ${insertedStudent.lastName} has been registered as a new student.`,
    actionUrl: `/staff/students/${insertedStudent.id}`,
    icon: "GraduationCap",
    templateVars: { firstName: insertedStudent.firstName, lastName: insertedStudent.lastName, email: insertedStudent.email || "", nationality: insertedStudent.nationality || "" },
  });
    return insertedStudent;
  }).catch(error => {
    if (error instanceof DuplicateStudent) return null;
    throw error;
  });
  if (!student) {
    res.status(409).json({ error: "Student already exists or source lead changed. Refresh and try again." });
    return;
  }
  res.status(201).json(studentForViewer(student, user.role));
});

router.post("/students/bulk", crmAction("students.import"), requireAuth, requireRole(...STAFF_ROLES, "agent" as any), async (req, res): Promise<void> => {
  const { students } = req.body as { students: any[] };
  if (!Array.isArray(students) || students.length === 0) {
    res.status(400).json({ error: "students array is required" });
    return;
  }
  if (students.length > 200) {
    res.status(413).json({ error: "A maximum of 200 students can be created per request" });
    return;
  }

  if (await rejectInvalidExamScores(res, req.body)) return;
  const bulkUser = req.user!;
  const bulkAgency = isAgentRole(bulkUser.role) ? await getAgentRecord(bulkUser.id, bulkUser.role) : null;
  if (isAgentRole(bulkUser.role) && !bulkAgency) throw new WriteAuthorityChanged();
  const bulkBranch = await resolveCreateBranchId(bulkUser.id, bulkUser.role, req.body.branchId ?? null, bulkUser);
  if (bulkBranch == null) throw new WriteAuthorityChanged();
  const bulkAssignee = bulkAgency ? await resolveAgencyPlatformAssignee(bulkAgency.id) : null;
  const importSeason = await getCurrentSeason();
  const bulkOrigin = await inferOriginFromUser({ role: bulkUser.role, id: bulkUser.id, managingAgentId: (bulkUser as any).managingAgentId });
  const inserted: any[] = [];
  const errors: any[] = [];

  for (let i = 0; i < students.length; i++) {
    const s = students[i];
    if (!s || typeof s !== "object" || s.userId != null || s.sourceLeadId != null ||
        (s.agentId != null && s.agentId !== bulkAgency?.id) || (s.branchId != null && s.branchId !== bulkBranch) ||
        (s.email != null && typeof s.email !== "string") || (s.passportNumber != null && typeof s.passportNumber !== "string")) {
      errors.push({ index: i, error: "Invalid student account or organization" });
      continue;
    }
    const rowIssues = validateStudentCreateFields(s);
    if (rowIssues.length || (s.passportNumber && validatePassportNumber(s.passportNumber.trim()))) {
      errors.push({ index: i, error: rowIssues[0]?.message || "Invalid passport number" });
      continue;
    }
    if (!s.firstName || !s.lastName) {
      errors.push({ index: i, error: "firstName and lastName are required", row: s });
      continue;
    }
    const { error: bNameErr, normalized: ns } = normalizeAndValidateNames(s, EXTENDED_NAME_FIELDS);
    if (bNameErr) {
      errors.push({ index: i, error: bNameErr, row: s });
      continue;
    }
    const normBulkPhone = s.phone ? normalizePhoneField(s.phone) : null;
    const residence = resolveResidenceAddress({
      address: (ns.address as string) || s.address,
      addressCity: s.addressCity,
      postalCode: s.postalCode,
      nationality: s.nationality,
    });
    try {
      const student = await db.transaction(async tx => {
        await lockCreationScope(tx, req, bulkAgency?.id ?? null, bulkBranch, false, bulkAgency?.id ?? null, s.status || "active");
        const normalizedEmail = s.email?.trim().toLowerCase() || "";
        await reserveStudentIdentity(tx, normalizedEmail, s.passportNumber?.trim() || "");
        const [student] = await tx.insert(studentsTable).values({
        branchId: bulkBranch, agentId: bulkAgency?.id ?? null, assignedToId: bulkAssignee,
        season: typeof s.season === "string" && /^[1-9]\d{3}$/.test(s.season) ? s.season : importSeason,
        firstName: ns.firstName as string,
        lastName: ns.lastName as string,
        status: s.status || "active",
        email: normalizedEmail || null,
        phone: normBulkPhone,
        phoneE164: toE164(normBulkPhone),
        nationality: s.nationality || null,
        dateOfBirth: s.dateOfBirth || null,
        gender: s.gender || null,
        passportNumber: s.passportNumber?.trim() || null,
        passportIssueDate: s.passportIssueDate || null,
        passportExpiry: s.passportExpiry || null,
        motherName: ns.motherName ? (ns.motherName as string) : null,
        fatherName: ns.fatherName ? (ns.fatherName as string) : null,
        address: (ns.address as string) || s.address || null,
        addressCity: residence.addressCity,
        postalCode: residence.postalCode,
        notes: s.notes || null,
        highSchool: (ns.highSchool as string) || s.highSchool || null,
        graduationYear: s.graduationYear ? parseInt(String(s.graduationYear), 10) : null,
        gpa: s.gpa || null,
        languageScore: s.languageScore || null,
        ...bulkOrigin,
      }).returning();
        await writeAuditInTransaction(tx,req.user!.id,"bulk_create_student","student",student.id,{bulk:true},req.ip);
        return student;
      });
      inserted.push(studentForViewer(student, bulkUser.role));
    } catch (err: unknown) {
      if (err instanceof WriteAuthorityChanged) throw err;
      errors.push({ index: i, error: err instanceof DuplicateStudent ? "Student already exists" : "Student could not be created" });
    }
  }

  await logAudit(req.user!.id, "bulk_create_students", "student", undefined, { count: inserted.length }, req.ip);
  res.status(201).json({ inserted, errors, total: students.length, success: inserted.length });
});

router.get("/students/:id", crmAction("students.view", "student.self"), requireAuth, requireAgentStaffPermission("students"), async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  const access = await assertCanAccessStudent(req, id);
  if (!access.ok) { res.status(access.status).json({ error: access.error }); return; }
  const residence = resolveResidenceAddress(access.student);
  res.json(studentForViewer({ ...access.student, ...residence }, req.user!.role));
});

// --- Education records (FAZ 2) -------------------------------------------
const EDUCATION_LEVELS = ["high_school", "bachelor", "master", "doctorate"] as const;

router.get("/students/:id/education", crmAction("students.view", "student.self"), requireAuth, requireAgentStaffPermission("students"), async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  const access = await assertCanAccessStudent(req, id);
  if (!access.ok) { res.status(access.status).json({ error: access.error }); return; }
  const records = await db.select().from(studentEducationRecordsTable)
    .where(and(eq(studentEducationRecordsTable.studentId, id), isNull(studentEducationRecordsTable.deletedAt)))
    .orderBy(asc(studentEducationRecordsTable.sortOrder), asc(studentEducationRecordsTable.id));
  const levelKey =
    (await resolveAppliedLevelKey(id)) ||
    access.student.interestedLevel ||
    "Bachelor";
  const hydrated = hydrateStudentEducationRecords(
    levelKey,
    access.student,
    records,
  );
  res.json({ records: hydrated });
});

// --- Portal Uyumluluk Katmanı Faz 3 — soft readiness gate (read-only) -----
router.get("/students/:id/portal-readiness", crmAction("students.view"), requireAuth, requireRole(...STAFF_ROLES, ...AGENT_ROLES), requireAgentStaffPermission("students"), async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  const access = await assertCanAccessStudent(req, id);
  if (!access.ok) { res.status(access.status).json({ error: access.error }); return; }
  const portal = String(req.query.portal || "sit").trim().toLowerCase() || "sit";

  // Readiness badges are application-scoped. A student must not inherit the
  // historical default SIT badge merely because SIT is the default query
  // parameter. Resolve each current application through the exact same dynamic
  // membership/standalone routing used by Portal Automation, so changing an
  // active portal university or multi-portal membership is reflected here
  // without a code change or hardcoded university list.
  const applicationTargets = await db
    .select({
      id: applicationsTable.id,
      universityId: applicationsTable.universityId,
      universityName: applicationsTable.universityName,
    })
    .from(applicationsTable)
    .where(and(
      eq(applicationsTable.studentId, id),
      isNull(applicationsTable.deletedAt),
    ));
  const routedTargets = await Promise.all(
    applicationTargets.map(async (application) => ({
      applicationId: application.id,
      routing: await resolvePortalRouting({
        universityId: application.universityId,
        universityName: application.universityName,
      }),
    })),
  );
  const applicableApplicationIds = routedTargets
    .filter(({ routing }) => {
      const portalUniversity = routing?.portalUni;
      if (!portalUniversity) return false;
      return [
        portalUniversity.universityKey,
        portalUniversity.adapterKey,
        portalUniversity.routesVia,
      ]
        .filter(Boolean)
        .some((key) => String(key).trim().toLowerCase() === portal);
    })
    .map(({ applicationId }) => applicationId);

  if (applicableApplicationIds.length === 0) {
    res.json({
      applicable: false,
      supported: true,
      ready: true,
      portal,
      level: null,
      missing: [],
      incompatible: [],
      skipped: [],
      applicationIds: [],
    });
    return;
  }

  const [eduRecords, docs] = await Promise.all([
    db.select().from(educationRecordsTable).where(eq(educationRecordsTable.studentId, id)),
    db.select({ type: documentsTable.type }).from(documentsTable)
      .where(and(eq(documentsTable.studentId, id), isNull(documentsTable.deletedAt))),
  ]);
  const readiness = computeReadiness(access.student, eduRecords, portal, docs.map((d) => d.type));
  res.json({
    ...readiness,
    applicable: true,
    applicationIds: applicableApplicationIds,
  });
});

router.put("/students/:id/education", crmAction("students.edit"), requireAuth, requireAgentStaffPermission("students"), async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  const access = await assertCanAccessStudent(req, id);
  if (!access.ok) { res.status(access.status).json({ error: access.error }); return; }

  const priorRecords=await db.select().from(studentEducationRecordsTable).where(and(eq(studentEducationRecordsTable.studentId,id),isNull(studentEducationRecordsTable.deletedAt)));
  if(await rejectInvalidExamScores(res,req.body,{records:priorRecords}))return;
  const rawRecords = (req.body as any)?.records;
  if (!Array.isArray(rawRecords)) {
    res.status(400).json({ error: "records must be an array" });
    return;
  }
  const s = (v: any, max: number) => (v === undefined || v === null || v === "") ? null : String(v).slice(0, max);
  const seenLevels = new Set<string>();
  const cleaned: Array<{
    level: string; institution: string | null; program: string | null; country: string | null;
    graduationYear: number | null; gpa: string | null; gpaRaw: string | null;
    gpaScale: number | null; languageScore: string | null; sortOrder: number;
  }> = [];
  for (let i = 0; i < rawRecords.length; i++) {
    const r = rawRecords[i] || {};
    const level = String(r.level || "");
    if (!(EDUCATION_LEVELS as readonly string[]).includes(level)) {
      res.status(400).json({ error: `records[${i}].level must be one of: ${EDUCATION_LEVELS.join(", ")}` });
      return;
    }
    if (seenLevels.has(level)) {
      res.status(400).json({ error: `Duplicate level "${level}" — only one record per level is allowed` });
      return;
    }
    seenLevels.add(level);
    const gy = r.graduationYear != null && r.graduationYear !== "" ? parseInt(String(r.graduationYear), 10) : null;
    const gs = r.gpaScale != null && r.gpaScale !== "" ? parseInt(String(r.gpaScale), 10) : null;
    cleaned.push({
      level,
      institution: s(r.institution, 300),
      program: level === "high_school" ? null : s(r.program, 300),
      country: s(r.country, 100),
      graduationYear: Number.isFinite(gy as number) ? gy : null,
      gpa: s(r.gpa, 20),
      gpaRaw: s(r.gpaRaw, 50),
      gpaScale: Number.isFinite(gs as number) ? gs : null,
      languageScore: s(r.languageScore, 50),
      sortOrder: i,
    });
  }

  // Replace-set semantics in one transaction: soft-delete current set, insert new.
  const inserted = await db.transaction(async (tx) => {
    await lockStudentWrite(tx, req, access.student);
    await tx.update(studentEducationRecordsTable)
      .set({ deletedAt: new Date() })
      .where(and(eq(studentEducationRecordsTable.studentId, id), isNull(studentEducationRecordsTable.deletedAt)));
    await writeAuditInTransaction(tx,req.user!.id,"student.education_updated","student",id,{levels:cleaned.map(r=>r.level)},req.ip);
    if (cleaned.length === 0) return [];
    return tx.insert(studentEducationRecordsTable)
      .values(cleaned.map((r) => ({ ...r, studentId: id })))
      .returning();
  });

  res.json({ records: inserted });
});

router.patch("/students/:id", crmAction("students.edit", "students.change_stage", "records.change_assigned"), requireAuth, requireAgentStaffPermission("students"), async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  const role = req.user!.role;
  const isStaff = (STAFF_ROLES as readonly string[]).includes(role);
  const isAgent = isAgentRole(role);
  const isStudent = role === "student";
  if (!isStaff && !isAgent && !isStudent) { res.status(403).json({ error: "Forbidden" }); return; }

  const access = await assertCanAccessStudent(req, id);
  if (!access.ok) { res.status(access.status).json({ error: access.error }); return; }
  const existing = access.student;

  let visibleAgentIds: number[] = [];
  if (isStudent) {
    if (existing.userId !== req.user!.id) {
      res.status(403).json({ error: "You can only edit your own record" }); return;
    }
  } else if (isAgent) {
    visibleAgentIds = await getAgentVisibleIds(req.user!.id, role);
    if (visibleAgentIds.length === 0) { res.status(403).json({ error: "Agent profile not found" }); return; }
    if (!existing.agentId || !visibleAgentIds.includes(existing.agentId)) {
      res.status(403).json({ error: "You can only edit your own students" }); return;
    }
  }

  const isAdmin = (ADMIN_ROLES as readonly string[]).includes(role);
  const perms = isAgent || isStudent || isAdmin
    ? new Set<string>()
    : await getEffectivePermissionSet(req.user!);

  if (!isStudent && !isAgent && !isAdmin) {
    if (!canAccessAssignedRecord(perms, existing.assignedToId, req.user!.id)) {
      res.status(403).json({ error: "Access denied" });
      return;
    }
  }

  const STUDENT_SELF_FIELDS = [
    "firstName", "lastName", "phone", "nationality",
    "dateOfBirth", "passportNumber", "passportIssueDate", "passportExpiry",
    "motherName", "fatherName", "address", "cityOfBirth", "addressCity", "postalCode", "needsVisaSupport", "gender",
    "highSchool", "universityBachelor", "universityMaster",
    "graduationYear", "gpa", "languageScore", "photoUrl",
  ];
  let allowedFields = isStudent
    ? STUDENT_SELF_FIELDS
    : isAgent
    ? STUDENT_PATCH_FIELDS.filter(f => f !== "agentId" && f !== "userId" && f !== "assignedToId" && f !== "status")
    : STUDENT_PATCH_FIELDS;
  // Agent student-status change is governed by the
  // applications.change_student_app_stage permission (Task #564 — replaces the
  // old agentCanChangeStudentAppStage Settings toggle). Agents resolve their
  // effective permission set here since `perms` is empty for the agent branch.
  if (isAgent && req.body.status !== undefined) {
    const agentPerms = await getEffectivePermissionSet(req.user!);
    if (agentPerms.has("applications.change_student_app_stage")) {
      allowedFields = [...allowedFields, "status"];
    }
  }
  if (!isAdmin && !isAgent && !isStudent && !perms.has("students.change_stage")) {
    allowedFields = allowedFields.filter(f => f !== "status");
  }
  if (!isAdmin && !isAgent && !isStudent && req.body.assignedToId !== undefined) {
    // Task #494: strict rule — non-admin may only change assignment when they ARE the current assignee.
    // Exception (Task #507): self-claim of an unassigned record is allowed.
    // Exception: users with records.change_assigned permission may reassign any record.
    const isSelfClaim = existing.assignedToId === null && req.body.assignedToId === req.user!.id;
    const canChangeAssigned = perms.has("records.change_assigned");
    if (!isSelfClaim && !canChangeAssigned && existing.assignedToId !== req.user!.id) {
      res.status(403).json({ error: "Only the current assignee or an admin can change assignment" });
      return;
    }
  }
  let agencyAssignmentTarget: number | null | undefined;
  if (isAgent && req.body.assignedToId !== undefined) {
    const rawTarget = req.body.assignedToId;
    agencyAssignmentTarget = rawTarget === null || rawTarget === "" || rawTarget === "unassigned"
      ? null
      : Number(rawTarget);
    const isAgentManagerRole = role === "agent" || role === "sub_agent";
    if (!isAgentManagerRole) {
      if (agencyAssignmentTarget !== req.user!.id || existing.agencyAssignedToId !== null) {
        res.status(403).json({ error: "Access denied" });
        return;
      }
    } else if (agencyAssignmentTarget !== null) {
      let allowed = Number.isInteger(agencyAssignmentTarget) && agencyAssignmentTarget === req.user!.id;
      if (!allowed && Number.isInteger(agencyAssignmentTarget) && visibleAgentIds.length > 0) {
        const [staffRow] = await db.select({ id: usersTable.id }).from(usersTable).where(and(
          eq(usersTable.id, agencyAssignmentTarget),
          eq(usersTable.role, "agent_staff"),
          inArray(usersTable.managingAgentId, visibleAgentIds),
          eq(usersTable.isActive, true),
          isNull(usersTable.deletedAt),
        ));
        allowed = !!staffRow;
      }
      if (!allowed) {
        res.status(403).json({ error: "Access denied" });
        return;
      }
    }
  }
  if (await rejectInvalidExamScores(res, req.body, existing)) return;
  const updates: Record<string, unknown> = {};
  for (const key of allowedFields) {
    if (req.body[key] !== undefined) updates[key] = req.body[key];
  }
  if (agencyAssignmentTarget !== undefined) {
    updates.agencyAssignedToId = agencyAssignmentTarget;
  }
  if (isAdmin && req.body.originType !== undefined) {
    const validOrigin = ["direct", "agent", "sub_agent"];
    if (validOrigin.includes(req.body.originType)) {
      updates["originType"] = req.body.originType;
      updates["originEntityType"] = req.body.originEntityType ?? null;
      updates["originEntityId"] = req.body.originEntityId ?? null;
      updates["originDisplayName"] = req.body.originDisplayName ?? null;
      updates["originLocked"] = true;
    }
  }
  if (Object.keys(updates).length === 0) {
    res.status(400).json({ error: "No valid fields to update" });
    return;
  }
  if (
    updates.needsVisaSupport !== undefined &&
    updates.needsVisaSupport !== null &&
    typeof updates.needsVisaSupport !== "boolean"
  ) {
    res.status(400).json({ error: "needsVisaSupport must be boolean or null" });
    return;
  }
  for (const key of ["cityOfBirth", "addressCity", "postalCode"] as const) {
    if (typeof updates[key] === "string") {
      updates[key] = (updates[key] as string).trim() || null;
    }
  }
  if (
    ["address", "addressCity", "postalCode", "nationality"].some((key) =>
      Object.prototype.hasOwnProperty.call(updates, key),
    )
  ) {
    const residence = resolveResidenceAddress({
      address: updates.address ?? existing.address,
      addressCity: updates.addressCity ?? existing.addressCity,
      postalCode: updates.postalCode ?? existing.postalCode,
      nationality: updates.nationality ?? existing.nationality,
    });
    updates.addressCity = residence.addressCity;
    updates.postalCode = residence.postalCode;
  }
  if (updates.email && typeof updates.email === "string") {
    const normalizedEmail = (updates.email as string).toLowerCase().trim();
    updates.email = normalizedEmail;
    const [dupEmail] = await db.select({ id: studentsTable.id }).from(studentsTable)
      .where(and(eq(studentsTable.email, normalizedEmail), isNull(studentsTable.deletedAt)));
    if (dupEmail && dupEmail.id !== id) {
      res.status(409).json({ error: "A student with this email already exists" });
      return;
    }
  }
  if (Object.prototype.hasOwnProperty.call(updates, "passportNumber")) {
    const normPassport = updates.passportNumber == null
      ? ""
      : String(updates.passportNumber).trim();
    if (normPassport && validatePassportNumber(normPassport)) {
      res.status(422).json({
        error: "Passport number is not valid. Enter only the number printed on the passport; quotation marks are not allowed.",
        code: "PASSPORT_NUMBER_INVALID",
      });
      return;
    }
    updates.passportNumber = normPassport || null;
    if (normPassport) {
      const [dupPassport] = await db.select({ id: studentsTable.id }).from(studentsTable)
        .where(and(eq(studentsTable.passportNumber, normPassport), isNull(studentsTable.deletedAt)));
      if (dupPassport && dupPassport.id !== id) {
        res.status(409).json({ error: "A student with this passport number already exists" });
        return;
      }
    }
  }
  const { error: nameErr, normalized: normUpdates } = normalizeAndValidateNames(
    updates, EXTENDED_NAME_FIELDS
  );
  if (nameErr) { res.status(400).json({ error: nameErr }); return; }
  if (Object.prototype.hasOwnProperty.call(normUpdates, "phone")) {
    const rawPhone = (normUpdates as any).phone;
    if (rejectInvalidPhone(res, rawPhone)) return;
    (normUpdates as any).phone = rawPhone ? normalizePhoneField(rawPhone) : rawPhone;
    (normUpdates as any).phoneE164 = toE164((normUpdates as any).phone);
  }
  if (
    Object.prototype.hasOwnProperty.call(normUpdates, "status")
    && existing.status !== normUpdates.status
    && !(await canTransitionToPipelineStage("student", String(normUpdates.status), role))
  ) {
    res.status(403).json({
      error: "Your role cannot transition students to this pipeline stage",
      code: "PIPELINE_STAGE_TRANSITION_FORBIDDEN",
    });
    return;
  }
  const studentAssignmentChanged =
    Object.prototype.hasOwnProperty.call(normUpdates, "assignedToId") &&
    existing.assignedToId !== normUpdates.assignedToId;
  const agencyStudentAssignmentChanged =
    Object.prototype.hasOwnProperty.call(normUpdates, "agencyAssignedToId") &&
    existing.agencyAssignedToId !== normUpdates.agencyAssignedToId;
  const canCascadeAssignment = studentAssignmentChanged
    ? await userHasPermission({ id: req.user!.id, role }, "records.cascade_assignment")
    : false;
  const studentStatusChanged = Object.prototype.hasOwnProperty.call(normUpdates, "status") && existing.status !== normUpdates.status;
  // An explicit null also repairs an earlier partial unlink. Student/agent
  // callers cannot put agentId in normUpdates (the field allowlist above).
  const unlinkStudentAgency = Object.prototype.hasOwnProperty.call(normUpdates, "agentId") && normUpdates.agentId === null;

  const studentDiff: Record<string, any> = {};
  for (const k of Object.keys(normUpdates)) {
    if (k === "phoneE164") continue;
    const oldVal = (existing as any)[k];
    const newVal = (normUpdates as any)[k];
    const oldNorm = oldVal instanceof Date ? oldVal.toISOString() : oldVal;
    const newNorm = newVal instanceof Date ? newVal.toISOString() : newVal;
    if (oldNorm !== newNorm) {
      studentDiff[k] = { from: oldVal ?? null, to: newVal ?? null };
    }
  }
  const student = await db.transaction(async (tx) => {
        const grants = await lockStudentWrite(tx, req, existing);
        if (studentStatusChanged && !grants.has(isAgent ? "applications.change_student_app_stage" : "students.change_stage")) {
          throw new WriteAuthorityChanged();
        }
        if (studentAssignmentChanged) {
          const target = normUpdates.assignedToId;
          if (!isAdmin && existing.assignedToId !== req.user!.id && !grants.has("records.change_assigned") &&
              !(existing.assignedToId === null && target === req.user!.id)) throw new WriteAuthorityChanged();
          if (canCascadeAssignment && !grants.has("records.cascade_assignment")) throw new WriteAuthorityChanged();
          await lockStaffAssignee(tx, req, target);
        }
        if (agencyStudentAssignmentChanged && agencyAssignmentTarget != null && agencyAssignmentTarget !== req.user!.id) {
          const [member] = await tx.select().from(usersTable).where(and(eq(usersTable.id, agencyAssignmentTarget),
            eq(usersTable.role, "agent_staff"), eq(usersTable.isActive, true), isNull(usersTable.deletedAt),
            eq(usersTable.managingAgentId, existing.agentId!))).for("share");
          if (!member) throw new WriteAuthorityChanged();
        }
        if (unlinkStudentAgency || ("agentId" in normUpdates && normUpdates.agentId !== existing.agentId)) {
          if (!isAdmin && !grants.has("records.change_assigned")) throw new WriteAuthorityChanged();
          if (normUpdates.agentId !== null) {
            const targetId = Number(normUpdates.agentId);
            if (!Number.isSafeInteger(targetId) || targetId < 1) throw new WriteAuthorityChanged();
            const [target] = await tx.select().from(agentsTable).where(and(eq(agentsTable.id, targetId),
              isNull(agentsTable.deletedAt), eq(agentsTable.status, "active"), eq(agentsTable.accessTier, "full"))).for("share");
            if (!target) throw new WriteAuthorityChanged();
            if (!existing.branchId) throw new WriteAuthorityChanged();
            await requireBranchLinks(tx, [existing.branchId], target.id);
          }
          if (existing.agentId !== normUpdates.agentId) normUpdates.agencyAssignedToId = null;
        }
        const [updatedStudent] = await tx.update(studentsTable).set(normUpdates).where(and(
          eq(studentsTable.id, id), isNull(studentsTable.deletedAt),
          unlinkStudentAgency ? (existing.agentId === null ? isNull(studentsTable.agentId) : eq(studentsTable.agentId, existing.agentId)) : undefined,
        )).returning();
        if (!updatedStudent) return null;
        if (unlinkStudentAgency) await detachOpenStudentApplications(tx, id, req.user!.id, req.ip);
        if (studentStatusChanged) {
          await tx.delete(lifecycleCascadeStateTable).where(and(
            eq(lifecycleCascadeStateTable.entityType, "student"),
            eq(lifecycleCascadeStateTable.entityId, id),
          ));
        }
        if (studentAssignmentChanged && (canCascadeAssignment || updatedStudent.assignedToId !== null)) {
          await cascadeStudentAssignment({
            studentId: id,
            newAssignedToId: updatedStudent.assignedToId,
            actorUserId: req.user!.id,
            ipAddress: req.ip,
            nullFillOnly: !canCascadeAssignment,
            throwOnError: true,
            executor: tx,
          });
        }
        if (agencyStudentAssignmentChanged) {
          await tx.update(leadsTable)
            .set({ agencyAssignedToId: updatedStudent.agencyAssignedToId })
            .where(and(
              eq(leadsTable.convertedStudentId, updatedStudent.id),
              isNull(leadsTable.deletedAt),
            ));
        }

  await writeAuditInTransaction(tx, req.user!.id, "update_student", "student", id, Object.keys(studentDiff).length ? studentDiff : updates, req.ip);
  if (updates.status && updates.status !== existing.status) {
    await enqueueLegacyStudentReconcile(tx,id,String(updates.status),req.user!.id);

    const recipientIds: number[] = [];
    if (updatedStudent.assignedToId) recipientIds.push(updatedStudent.assignedToId);
    if (updatedStudent.userId) recipientIds.push(updatedStudent.userId);
    await enqueueLegacyNotification(tx, {
        actorUserId: req.user!.id,
        event: "student.status_changed",
        title: "Student Status Changed",
        body: `Student ${updatedStudent.firstName} ${updatedStudent.lastName} status changed from "${existing.status}" to "${updates.status}".`,
        actionUrl: `/staff/students/${updatedStudent.id}`,
        icon: "UserCheck",
        recipientUserIds: recipientIds.length > 0 ? recipientIds : undefined,
        data: { studentId: updatedStudent.id, stage: String(updates.status) },
        templateVars: { firstName: updatedStudent.firstName, lastName: updatedStudent.lastName, oldStatus: existing.status || "", newStatus: String(updates.status) },
    });
  }

  if (updates.assignedToId && updates.assignedToId !== existing.assignedToId) {
    await enqueueLegacyNotification(tx, {
    actorUserId: req.user!.id,
      event: "student.assigned",
      title: "Student Assigned to You",
      body: `Student ${updatedStudent.firstName} ${updatedStudent.lastName} has been assigned to you.`,
      actionUrl: `/staff/students/${updatedStudent.id}`,
      icon: "UserCheck",
      recipientUserIds: [updates.assignedToId as number],
      templateVars: { firstName: updatedStudent.firstName, lastName: updatedStudent.lastName },
    });
  }

  if (updates.agentId !== undefined && updates.agentId !== existing.agentId) {
    if (updates.agentId) {
      await enqueueLegacyNotification(tx, {
    actorUserId: req.user!.id,
        event: "student.agent_linked",
        title: "Student Linked to Agent",
        body: `Student ${updatedStudent.firstName} ${updatedStudent.lastName} has been linked to an agent.`,
        actionUrl: `/staff/students/${updatedStudent.id}`,
        icon: "Building2",
        recipientUserIds: updatedStudent.assignedToId ? [updatedStudent.assignedToId] : undefined,
        templateVars: { firstName: updatedStudent.firstName, lastName: updatedStudent.lastName },
      });
    } else {
      await enqueueLegacyNotification(tx, {
    actorUserId: req.user!.id,
        event: "student.agent_unlinked",
        title: "Student Unlinked from Agent",
        body: `Student ${updatedStudent.firstName} ${updatedStudent.lastName} has been unlinked from their agent.`,
        actionUrl: `/staff/students/${updatedStudent.id}`,
        icon: "Unlink",
        recipientUserIds: updatedStudent.assignedToId ? [updatedStudent.assignedToId] : undefined,
        templateVars: { firstName: updatedStudent.firstName, lastName: updatedStudent.lastName },
      });
    }
  }

        if (Object.prototype.hasOwnProperty.call(normUpdates, "interestedLevel") && updatedStudent.interestedLevel !== existing.interestedLevel) {
          await requestStudentEducationReview(tx, updatedStudent.id, req.user!.id);
        }
        return updatedStudent;
      });
  if (!student) { res.status(404).json({ error: "Student not found" }); return; }


  // T4: Cross-sync contact info back to source lead(s) (best-effort)
  const studentSyncFields: Record<string, unknown> = {};
  for (const f of ["firstName", "lastName", "email", "phone", "phoneE164", "nationality"]) {
    if (Object.prototype.hasOwnProperty.call(normUpdates, f)) {
      studentSyncFields[f] = (normUpdates as any)[f];
    }
  }
  if (Object.keys(studentSyncFields).length > 0) {
    try {
      await db.update(leadsTable).set(studentSyncFields).where(eq(leadsTable.convertedStudentId, id));
    } catch (err) {
      console.warn("[student->lead sync] failed:", err);
    }
  }

  // Cascade assignment up to the source lead(s) and across the student's
  // applications so the same person shows one owner across Leads, Students and
  // Applications. With `records.cascade_assignment` permission: OVERWRITES all.
  // Without it: null-fill only — fills unassigned sibling records automatically.

  res.json(studentForViewer(student, role));
});

// Transfer a student (and its full ownership chain) from the acting parent agent
// to one of the agent's OWN sub-agents. The parent keeps its commission share —
// resolveAgentCommission recomputes each commission row so commission.agentId
// stays the PARENT (parentAmount) and subAgentId/subAmount go to the sub-agent.
// Only a parent agent ("agent" role, no parentAgentId) may call this.
router.post("/students/:id/transfer-to-sub-agent", crmAction("students.edit"), requireAuth, requireRole("agent"), async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  if (isNaN(id)) { res.status(400).json({ error: "Invalid id" }); return; }
  const subAgentId = parseInt(String(req.body?.subAgentId), 10);
  if (isNaN(subAgentId)) { res.status(400).json({ error: "subAgentId is required" }); return; }

  const actingAgent = await getAgentRecord(req.user!.id, req.user!.role);
  if (!actingAgent) { res.status(403).json({ error: "Agent profile not found" }); return; }
  // A sub-agent cannot itself transfer students (no second tier exists).
  if (actingAgent.parentAgentId) { res.status(403).json({ error: "Sub-agents cannot transfer students" }); return; }

  const access = await assertCanAccessStudent(req, id);
  if (!access.ok) { res.status(access.status).json({ error: access.error }); return; }
  const existing = access.student;

  // IDOR: the student must currently be inside the acting agent's own tree
  // (the agent itself or one of its own sub-agents).
  const visibleIds = await getAgentVisibleIds(req.user!.id, req.user!.role);
  if (!existing.agentId || !visibleIds.includes(existing.agentId)) {
    res.status(403).json({ error: "You can only transfer your own students" }); return;
  }

  // IDOR: the destination must be one of THIS agent's own sub-agents.
  const [target] = await db.select().from(agentsTable)
    .where(and(eq(agentsTable.id, subAgentId), eq(agentsTable.parentAgentId, actingAgent.id), isNull(agentsTable.deletedAt)));
  if (!target) { res.status(404).json({ error: "Sub-agent not found" }); return; }

  if (existing.agentId === subAgentId) { res.status(400).json({ error: "Student already belongs to this sub-agent" }); return; }

  // Full origin metadata for the destination sub-agent (type + entity + display
  // name). Applied to both student and applications so origin-based filtering
  // and display stay consistent with the new owner. Reads agent rows only.
  const subOrigin = await inferOriginFromAgentId(subAgentId);

  await db.transaction(async (tx) => {
    await lockStudentWrite(tx, req, existing, ["students.edit", "agents.manage_sub_agents"]);
    const [lockedTarget] = await tx.select().from(agentsTable).where(and(
      eq(agentsTable.id, subAgentId), eq(agentsTable.parentAgentId, actingAgent.id),
      eq(agentsTable.status, "active"), eq(agentsTable.accessTier, "full"), isNull(agentsTable.deletedAt))).for("share");
    if (!lockedTarget || !existing.branchId) throw new WriteAuthorityChanged();
    const links = await tx.select().from(agentBranchesTable).where(eq(agentBranchesTable.agentId, subAgentId)).for("share");
    if (!links.some(link => link.branchId === existing.branchId)) throw new WriteAuthorityChanged();
    // 1. Student ownership → sub-agent (full origin reflects the sub-agent tier).
    await tx.update(studentsTable).set({
      agentId: subAgentId, agencyAssignedToId: null,
      originType: subOrigin.originType,
      originEntityType: subOrigin.originEntityType,
      originEntityId: subOrigin.originEntityId,
      originDisplayName: subOrigin.originDisplayName,
    }).where(eq(studentsTable.id, id));

    // 2. Existing applications + their service-fee rows move to the sub-agent.
    const apps = await tx.select({ id: applicationsTable.id, branchId: applicationsTable.branchId }).from(applicationsTable)
      .where(and(eq(applicationsTable.studentId, id), isNull(applicationsTable.deletedAt))).for("update");
    if (apps.some(a => a.branchId !== existing.branchId)) throw new WriteAuthorityChanged();
    const appIds = apps.map(a => a.id);
    if (appIds.length > 0) {
      // agentId AND full origin metadata must move together so origin-based
      // filtering / reporting stays consistent with the new owner (sub-agent).
      await tx.update(applicationsTable).set({
        agentId: subAgentId,
        originType: subOrigin.originType,
        originEntityType: subOrigin.originEntityType,
        originEntityId: subOrigin.originEntityId,
        originDisplayName: subOrigin.originDisplayName,
      }).where(inArray(applicationsTable.id, appIds));
      // Reject the whole transfer if even one linked amount cannot follow this student.
      const viewer = { agencyId: actingAgent.id };
      const fees = await tx.select({ id: serviceFeesTable.id, allowed: ledgerScope(viewer, serviceFeesTable, true) })
        .from(serviceFeesTable).where(inArray(serviceFeesTable.applicationId, appIds)).for("update");
      if (fees.some(fee => !fee.allowed)) throw new WriteAuthorityChanged();
      if (fees.length) await tx.update(serviceFeesTable).set({ agentId: subAgentId })
        .where(inArray(serviceFeesTable.id, fees.map(fee => fee.id)));

      // 3. Recompute each commission row through the chain. The university
      //    commission amount is agent-independent and stays as-is; only the
      //    agent/sub-agent split changes. resolveAgentCommission returns the
      //    PARENT as agentId for a sub-agent, so the parent keeps its share.
      const comms = await tx.select({ id: commissionsTable.id, universityCommissionAmount: commissionsTable.universityCommissionAmount,
        allowed: ledgerScope(viewer, commissionsTable, true) }).from(commissionsTable)
        .where(inArray(commissionsTable.applicationId, appIds)).for("update");
      if (comms.some(comm => !comm.allowed)) throw new WriteAuthorityChanged();
      for (const comm of comms) {
        const uniAmt = parseFloat(String(comm.universityCommissionAmount ?? "0")) || 0;
        const recomputed = await resolveAgentCommission(subAgentId, uniAmt);
        // For zero-amount rows resolveAgentCommission returns the passed id with
        // null amounts; force the parent/sub link so ownership stays consistent.
        await tx.update(commissionsTable).set({
          agentId: uniAmt > 0 ? recomputed.agentId : actingAgent.id,
          agentCommissionRate: recomputed.agentCommissionRate,
          agentCommissionAmount: recomputed.agentCommissionAmount,
          subAgentId: uniAmt > 0 ? recomputed.subAgentId : subAgentId,
          subAgentCommissionRate: recomputed.subAgentCommissionRate,
          subAgentCommissionAmount: recomputed.subAgentCommissionAmount,
        }).where(eq(commissionsTable.id, comm.id));
      }
    }

    // 4. Source lead(s) that converted into this student also follow ownership.
    await tx.update(leadsTable).set({ agentId: subAgentId }).where(eq(leadsTable.convertedStudentId, id));

    await writeAuditInTransaction(tx, req.user!.id, "transfer_student_to_sub_agent", "student", id, { fromAgentId: existing.agentId, toAgentId: subAgentId }, req.ip);
  });



  const [updated] = await db.select().from(studentsTable).where(eq(studentsTable.id, id));
  res.json(updated);
});

router.post("/students/bulk-action", crmAction("students.edit", "students.change_stage", "records.change_assigned"), requireAuth, requireRole(...STAFF_ROLES), async (req, res): Promise<void> => {
  const user = req.user!;
  const isAdmin = (ADMIN_ROLES as readonly string[]).includes(user.role);
  const { ids, action, assignedToId, status } = req.body;
  if (!Array.isArray(ids) || ids.length === 0) { res.status(400).json({ error: "ids required" }); return; }
  if (ids.length > 500) { res.status(413).json({ error: "A maximum of 500 students can be changed at once" }); return; }
  if (!["delete", "assign", "move"].includes(action)) { res.status(400).json({ error: "Invalid action" }); return; }
  // Task #494: non-admin may only bulk-assign their own records; delete/move remain admin-only
  if (!isAdmin && action !== "assign") {
    res.status(403).json({ error: "Only admins can bulk delete or move students" }); return;
  }
  const numericIds = [...new Set(ids.map(Number).filter((n: number) => Number.isSafeInteger(n) && n > 0))];
  if (!numericIds.length) { res.status(400).json({ error: "valid ids required" }); return; }
  const branchIds = await getVisibleBranchIds(user.id, user.role, user);
  const scope = and(
    inArray(studentsTable.id, numericIds), isNull(studentsTable.deletedAt),
    visibleRecordBranches(studentsTable.branchId, branchIds),
    isAdmin ? undefined : eq(studentsTable.assignedToId, user.id),
  );
  let updated = 0;
  if (action === "delete") {
    updated = await db.transaction(async tx => {
      await lockWriteActor(tx, req, ["students.view", "students.delete"]);
      const eligible = await tx.select({ id: studentsTable.id, userId: studentsTable.userId })
        .from(studentsTable).where(scope).orderBy(asc(studentsTable.id)).for("update");
      if (!eligible.length) return 0;
      await archiveStudentJourneys(tx, eligible.map(row => row.id), eligible.flatMap(row => row.userId ? [row.userId] : []), user.id);
      await tx.insert(auditLogsTable).values(eligible.map(row => ({
        userId: user.id, action: "delete_student", resource: "student", resourceId: row.id,
        changes: JSON.stringify({ soft: true, bulk: true }), ipAddress: req.ip ?? null,
      })));
      return eligible.length;
    });
  } else if (action === "assign" && assignedToId !== undefined) {
    const newAssignedToId = assignedToId ? Number(assignedToId) : null;
    const canCascade = await userHasPermission(user, "records.cascade_assignment");
    updated = await db.transaction(async (tx) => {
      await lockWriteActor(tx, req, ["students.view", "students.edit", ...(canCascade ? ["records.cascade_assignment"] : [])]);
      await lockStaffAssignee(tx, req, newAssignedToId);
      const affected = await tx.update(studentsTable).set({ assignedToId: newAssignedToId, updatedAt: new Date() })
        .where(scope).returning({ id: studentsTable.id });
      if (!affected.length) return 0;
      for (const studentRow of affected) {
        if (canCascade || newAssignedToId !== null) {
          await cascadeStudentAssignment({
            studentId: studentRow.id,
            newAssignedToId,
            actorUserId: user.id,
            ipAddress: req.ip,
            nullFillOnly: !canCascade,
            visibleBranchIds: branchIds,
            throwOnError: true,
            executor: tx,
          });
        }
      }
      await tx.insert(auditLogsTable).values({
        userId: user.id, action: "bulk_assign_students", resource: "student",
        changes: JSON.stringify({ ids: affected.map(row => row.id), assignedToId: newAssignedToId }),
        ipAddress: req.ip ?? null,
      });
      return affected.length;
    });
  } else if (action === "move" && status) {
    if (!(await canTransitionToPipelineStage("student", String(status), user.role))) {
      res.status(403).json({
        error: "Your role cannot transition students to this pipeline stage",
        code: "PIPELINE_STAGE_TRANSITION_FORBIDDEN",
      });
      return;
    }
    const visaMovedStudentIds:number[]=[];
    updated = await db.transaction(async (tx) => {
      await lockWriteActor(tx, req, ["students.view", "students.change_stage"]);
      const moved = await tx.update(studentsTable).set({ status, updatedAt: new Date() })
        .where(and(scope, ne(studentsTable.status, status))).returning({ id: studentsTable.id });
      if (!moved.length) return 0;
      await tx.delete(lifecycleCascadeStateTable).where(and(
        eq(lifecycleCascadeStateTable.entityType, "student"),
        inArray(lifecycleCascadeStateTable.entityId, moved.map(row => row.id)),
      ));
      await tx.insert(auditLogsTable).values({
        userId: user.id, action: "bulk_move_students", resource: "student",
        changes: JSON.stringify({ ids: moved.map(row => row.id), status }), ipAddress: req.ip ?? null,
      });
      visaMovedStudentIds.push(...moved.map(row=>row.id));
      return moved.length;
    });
    for(const studentId of visaMovedStudentIds)await maybeReconcileVisaSubject("student",String(studentId),user.id);
  } else {
    res.status(400).json({ error: "Missing required fields for action" }); return;
  }
  res.json({ success: true, updated, skipped: numericIds.length - updated });
});

router.delete("/students/:id", crmAction("students.delete"), requireAuth, requireRole(...STAFF_ROLES), requireAgentStaffPermission("students"), async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  const access = await assertCanAccessStudent(req, id);
  if (!access.ok) { res.status(access.status).json({ error: access.error }); return; }
  const student = access.student;

  await db.transaction(async tx => {
    await lockStudentWrite(tx, req, student, ["students.delete"]);
    await archiveStudentJourneys(tx, [id], student.userId ? [student.userId] : [], req.user!.id);
    await writeAuditInTransaction(tx, req.user!.id, "delete_student", "student", id, { soft: true }, req.ip);
  });


  res.status(204).end();
});

// Cascade soft-delete: student row, its applications, and its documents (all
// have deletedAt). Linked auth user is deactivated rather than soft-deleted —
// keeps login records and historical author refs valid. Notes / invoices /
// follow_ups don't have deletedAt; they're hidden via the parent.deletedAt
// filter on listing endpoints.
async function archiveStudentJourneys(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  studentIds: number[],
  userIds: number[],
  actorUserId: number,
): Promise<void> {
    const apps = await tx.select({ id: applicationsTable.id })
      .from(applicationsTable)
      .where(and(inArray(applicationsTable.studentId, studentIds), isNull(applicationsTable.deletedAt)));
    const appIds = apps.map(a => a.id);
    if (appIds.length > 0) {
      await softDelete(applicationsTable, appIds, { actorUserId, tx });
      await tx.update(documentsTable)
        .set({ deletedAt: sql`now()` })
        .where(and(inArray(documentsTable.applicationId, appIds), isNull(documentsTable.deletedAt)));
    }
    await tx.update(documentsTable)
      .set({ deletedAt: sql`now()` })
      .where(and(inArray(documentsTable.studentId, studentIds), isNull(documentsTable.deletedAt)));
    // Archive the complete converted journey. Leaving live leads pointing at a
    // deleted student produced unresolvable inbox/detail state and made a later
    // restore incomplete. Multiple leads per student are all preserved and
    // archived together; no row is hard-deleted.
    const linkedLeads = await tx.select({ id: leadsTable.id }).from(leadsTable)
      .where(and(inArray(leadsTable.convertedStudentId, studentIds), isNull(leadsTable.deletedAt)));
    if (linkedLeads.length > 0) {
      await softDelete(leadsTable, linkedLeads.map((row) => row.id), { actorUserId, tx });
    }
    await softDelete(studentsTable, studentIds, { actorUserId, tx });
    if (userIds.length > 0) {
      const affectedAccounts = await tx.update(usersTable).set({
        isActive: false, activationPending: false, passwordResetToken: null,
        passwordResetExpires: null, emailVerificationToken: null,
      }).where(and(inArray(usersTable.id, userIds), eq(usersTable.role, "student")))
        .returning({ id: usersTable.id });
      if (affectedAccounts.length !== new Set(userIds).size) throw new WriteAuthorityChanged();
      for (const account of affectedAccounts) await revokeAccountAccess(tx, account.id);
    }
}

// Restore only rows archived by the same student-archive transaction. Because
// PostgreSQL now() is transaction-stable, their deleted_at values are exactly
// equal; applications/documents deleted earlier for another reason stay
// archived and are never accidentally resurrected.
router.post("/students/:id/restore", crmAction("students.edit"), requireAuth, requireRole("super_admin", "admin"), async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  if (isNaN(id)) { res.status(400).json({ error: "Invalid id" }); return; }
  const branches = await getVisibleBranchIds(req.user!.id, req.user!.role, req.user!);
  const archiveScope = and(eq(studentsTable.id, id), isNotNull(studentsTable.deletedAt),
    visibleRecordBranches(studentsTable.branchId, branches));
  const [student] = await db.select().from(studentsTable).where(archiveScope);
  if (!student?.deletedAt) { res.status(404).json({ error: "Archived student not found" }); return; }

  const restored = await db.transaction(async (tx) => {
    await lockWriteActor(tx, req, ["students.view", "students.delete"]);
    // Keep PostgreSQL microseconds: a JavaScript Date truncates the shared
    // archive transaction timestamp and would leave its children archived.
    const [locked] = await tx.select({ exactDeletedAt: sql<string>`${studentsTable.deletedAt}::text` })
      .from(studentsTable).where(and(archiveScope, sql`${studentsTable.userId} is not distinct from ${student.userId}`)).for("update");
    if (!locked?.exactDeletedAt) throw Object.assign(new Error("Archived student changed; refresh before restoring"), { status: 409 });
    const deletedAt = sql`${locked.exactDeletedAt}::timestamptz`;
    const apps = await tx.select({ id: applicationsTable.id }).from(applicationsTable)
      .where(and(eq(applicationsTable.studentId, id), eq(applicationsTable.deletedAt, deletedAt)));
    const appIds = apps.map((row) => row.id);
    const leads = await tx.select({ id: leadsTable.id }).from(leadsTable)
      .where(and(eq(leadsTable.convertedStudentId, id), eq(leadsTable.deletedAt, deletedAt)));

    if (appIds.length > 0) {
      await tx.update(applicationsTable).set({ deletedAt: null, deletedBy: null }).where(inArray(applicationsTable.id, appIds));
      await tx.update(documentsTable).set({ deletedAt: null }).where(and(
        inArray(documentsTable.applicationId, appIds),
        eq(documentsTable.deletedAt, deletedAt),
      ));
    }
    await tx.update(documentsTable).set({ deletedAt: null }).where(and(
      eq(documentsTable.studentId, id),
      eq(documentsTable.deletedAt, deletedAt),
    ));
    if (leads.length > 0) {
      await tx.update(leadsTable).set({ deletedAt: null, deletedBy: null }).where(inArray(leadsTable.id, leads.map((row) => row.id)));
    }
    await tx.update(studentsTable).set({ deletedAt: null, deletedBy: null }).where(eq(studentsTable.id, id));
    if (student.userId) {
      const [account] = await tx.update(usersTable).set({ isActive: true }).where(and(
        eq(usersTable.id, student.userId), eq(usersTable.role, "student"), isNull(usersTable.deletedAt),
        visibleRecordBranches(usersTable.branchId, branches))).returning({ id: usersTable.id });
      if (!account) throw new WriteAuthorityChanged();
    }
    const auditResult = await ({ applications: appIds.length, leads: leads.length });
    await writeAuditInTransaction(tx, req.user!.id, "restore_student_journey", "student", id, auditResult, req.ip);
    return auditResult;
  });


  res.json({ success: true, studentId: id, restored });
});

// Hard-delete (purge) — super_admin only. Permanently removes student and all
// associated rows; loses audit/finance history. Use for GDPR-style purges.
router.post("/students/:id/purge", crmAction("students.delete"), requireAuth, requireRole("super_admin"), async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  if (isNaN(id)) { res.status(400).json({ error: "Invalid id" }); return; }
  const [student] = await db.select().from(studentsTable).where(eq(studentsTable.id, id));
  if (!student) { res.status(404).json({ error: "Student not found" }); return; }
  await db.transaction(async (tx) => {
    await lockWriteActor(tx, req, ["students.delete"]);
    const apps = await tx.select({ id: applicationsTable.id }).from(applicationsTable).where(eq(applicationsTable.studentId, id));
    const appIds = apps.map(a => a.id);
    if (appIds.length > 0) {
      await tx.delete(notesTable).where(and(inArray(notesTable.resourceId, appIds), eq(notesTable.resourceType, "application")));
      await tx.delete(applicationStageDocumentsTable).where(inArray(applicationStageDocumentsTable.applicationId, appIds));
    }
    await tx.delete(notesTable).where(and(eq(notesTable.resourceId, id), eq(notesTable.resourceType, "student")));
    await tx.delete(documentsTable).where(eq(documentsTable.studentId, id));
    await tx.delete(invoicesTable).where(eq(invoicesTable.studentId, id));
    await tx.delete(followUpsTable).where(eq(followUpsTable.studentId, id));
    await tx.delete(studentsTable).where(eq(studentsTable.id, id));

    await writeAuditInTransaction(tx, req.user!.id, "purge_student", "student", id, { hard: true }, req.ip);
  });

  res.json({ success: true });
});

router.patch("/students/:id/origin", crmAction("students.edit"), requireAuth, requireRole("super_admin", "admin"), async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  if (isNaN(id)) { res.status(400).json({ error: "Invalid id" }); return; }
  const { originType, originEntityType, originEntityId, originDisplayName } = req.body;
  if (!originType || !["direct", "agent", "sub_agent"].includes(originType)) {
    res.status(400).json({ error: "originType must be direct, agent, or sub_agent" });
    return;
  }
  const access = await assertCanAccessStudent(req, id);
  if (!access.ok) { res.status(access.status).json({ error: access.error }); return; }
  const existing = access.student;

  const oldOrigin = { originType: existing.originType, originEntityType: existing.originEntityType, originEntityId: existing.originEntityId, originDisplayName: existing.originDisplayName };

  const [updated] = await db.transaction(async (tx) => {
    await lockStudentWrite(tx, req, existing);
    const [updated] = await tx.update(studentsTable).set({
    originType,
    originEntityType: originEntityType || null,
    originEntityId: originEntityId || null,
    originDisplayName: originDisplayName || null,
    originLocked: true,
  }).where(eq(studentsTable.id, id)).returning();
    await writeAuditInTransaction(tx, req.user!.id, "override_origin", "student", id, { old: oldOrigin, new: { originType, originEntityType, originEntityId, originDisplayName } }, req.ip);
    return [updated];
  });
  res.json(updated);
});

router.post("/students/:id/set-password", crmAction("students.edit"), requireAuth, requireRole(...ADMIN_ROLES), async (req, res): Promise<void> => {
  const id = recordId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid id" }); return; }
  const password = validatePassword(req.body?.password);
  if (!password.ok) {
    res.status(400).json({ error: password.message });
    return;
  }
  const [student] = await db.select().from(studentsTable).where(and(eq(studentsTable.id, id), isNull(studentsTable.deletedAt)));
  if (!student) { res.status(404).json({ error: "Student not found" }); return; }

  const hash = await bcrypt.hash(password.value, 10);

  const result = await db.transaction(async tx => {
    const permissions = await lockWriteActor(tx, req, ["students.edit", "users.edit"]);
    const [current] = await tx.select().from(studentsTable)
      .where(and(eq(studentsTable.id,id),isNull(studentsTable.deletedAt))).for("update");
    if (!current || current.userId !== student.userId || current.email !== student.email ||
        (req.user!.role !== "super_admin" && (!current.branchId || current.branchId !== req.user!.branchId ||
          !canAccessAssignedRecord(permissions, current.assignedToId, req.user!.id)))) {
      throw new WriteAuthorityChanged();
    }
    let target = current.userId ? (await tx.select().from(usersTable)
      .where(eq(usersTable.id,current.userId)).for("update"))[0] : undefined;
    let userCreated=false;
    if (current.userId && (!target || target.deletedAt || target.role !== "student" ||
        (req.user!.role !== "super_admin" && target.branchId != null && target.branchId !== current.branchId))) {
      throw new WriteAuthorityChanged();
    }
    if (target) {
      const links = await tx.select({ id: studentsTable.id }).from(studentsTable).where(and(
        eq(studentsTable.userId, target.id), isNull(studentsTable.deletedAt))).limit(2);
      if (links.length !== 1 || links[0].id !== id) throw new WriteAuthorityChanged();
      await tx.update(usersTable).set({passwordHash:hash,passwordResetToken:null,passwordResetExpires:null}).where(eq(usersTable.id,target.id));
      await revokeAccountAccess(tx, target.id);
    } else {
      if (!current.email) throw Object.assign(new Error("Student has no email address"),{status:400});
      const email = current.email.trim().toLowerCase();
      const [existing] = await tx.select({ id: usersTable.id }).from(usersTable)
        .where(sql`lower(btrim(${usersTable.email})) = ${email}`).limit(1);
      if (!email || existing) return null;
      [target] = await tx.insert(usersTable).values({email,passwordHash:hash,firstName:current.firstName||"",lastName:current.lastName||"",
        role:"student",isActive:true,phone:current.phone||null,phoneE164:current.phoneE164||toE164(current.phone||"")||null}).returning();
      userCreated=true;
    }
    await tx.update(studentsTable).set({userId:target.id}).where(eq(studentsTable.id,id));
    await writeAuditInTransaction(tx,req.user!.id,"set_password","student",id,{userId:target.id,createdUser:userCreated},req.ip);
    return {success:true,userId:target.id,...(userCreated?{userCreated:true}:{})};
  });
  if (!result) { res.status(409).json({error:"Resolve the existing account link before setting a password"}); return; }
  res.json(result);
});

router.get("/students/:id/notes", crmAction("students.view", "student.self"), requireAuth, requireRole(...STAFF_ROLES, ...AGENT_ROLES, "student"), requireAgentStaffPermission("students"), async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  if (isNaN(id)) { res.status(400).json({ error: "Invalid id" }); return; }
  const { page = "1", limit = "50", internal } = req.query as Record<string, string>;
  const pageNum = Math.max(1, parseInt(page, 10));
  const limitNum = Math.min(200, Math.max(1, parseInt(limit, 10)));
  const offset = (pageNum - 1) * limitNum;

  const userRole = req.user!.role;
  const isStaff = ["super_admin", "admin", "manager", "staff"].includes(userRole);

  const access = await assertCanAccessStudent(req, id);
  if (!access.ok) { res.status(access.status).json({ error: access.error }); return; }

  const conditions = [eq(notesTable.resourceId, id), eq(notesTable.resourceType, "student")];

  if (!isStaff || internal !== "true") {
    conditions.push(eq(notesTable.isInternal, false));
  } else {
    conditions.push(eq(notesTable.isInternal, true));
  }

  const notes = await db
    .select({
      id: notesTable.id,
      content: notesTable.content,
      authorId: notesTable.authorId,
      authorName: sql<string | null>`concat(${usersTable.firstName}, ' ', ${usersTable.lastName})`,
      isInternal: notesTable.isInternal,
      createdAt: notesTable.createdAt,
    })
    .from(notesTable)
    .leftJoin(usersTable, eq(notesTable.authorId, usersTable.id))
    .where(and(...conditions))
    .orderBy(notesTable.createdAt)
    .limit(limitNum)
    .offset(offset);
  res.json(notes);
});

router.post("/students/:id/notes", crmAction("students.edit"), requireAuth, requireRole(...STAFF_ROLES, ...AGENT_ROLES), requireAgentStaffPermission("students"), async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  if (isNaN(id)) { res.status(400).json({ error: "Invalid id" }); return; }
  const access = await assertCanAccessStudent(req, id);
  if (!access.ok) { res.status(access.status).json({ error: access.error }); return; }
  const { content, isInternal } = req.body;
  if (typeof content !== "string" || !content.trim()) { res.status(400).json({ error: "content is required" }); return; }

  const isStaff = ["super_admin", "admin", "manager", "staff"].includes(req.user!.role);

  const student = access.student;
  const note = await db.transaction(async tx => {
    await lockStudentWrite(tx, req, student);
    const [created] = await tx.insert(notesTable).values({
      content: content.slice(0, 5000), authorId: req.user!.id,
      resourceType: "student", resourceId: id, isInternal: isStaff && isInternal === true,
    }).returning();
    await writeAuditInTransaction(tx, req.user!.id, "create_note", "student", id,
      { noteId: created.id, isInternal: created.isInternal }, req.ip);
    return created;
  });

  if (student) {
    const recipientIds: number[] = [];
    if (student.assignedToId && student.assignedToId !== req.user!.id) {
      recipientIds.push(student.assignedToId);
    }
    if (student.agentId && !note.isInternal) {
      const [agent] = await db.select({ userId: agentsTable.userId }).from(agentsTable)
        .where(and(eq(agentsTable.id, student.agentId), isNull(agentsTable.deletedAt),
          eq(agentsTable.status, "active"), eq(agentsTable.accessTier, "full")));
      if (agent?.userId && agent.userId !== req.user!.id && !recipientIds.includes(agent.userId)) {
        recipientIds.push(agent.userId);
      }
    }
    if (recipientIds.length > 0) {
      dispatchNotification({
    actorUserId: req.user!.id,
        event: "note.created",
        title: "New Note Added",
        body: `A note was added to student ${student.firstName} ${student.lastName}`,
        actionUrl: `/staff/students/${id}`,
        recipientUserIds: recipientIds,
        data: { resourceType: "student", resourceId: id },
      });
    }
  }

  res.status(201).json({ ...note, authorName: `${req.user!.firstName || ""} ${req.user!.lastName || ""}`.trim() });
});

router.delete("/students/:id/notes/:noteId", crmAction("students.edit"), requireAuth, requireRole(...STAFF_ROLES), async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  const noteId = parseInt(String(req.params.noteId), 10);
  if (isNaN(id) || isNaN(noteId)) { res.status(400).json({ error: "Invalid id" }); return; }
  const access = await assertCanAccessStudent(req, id);
  if (!access.ok) { res.status(access.status).json({ error: access.error }); return; }
  const [note] = await db.select({
    id: notesTable.id,
    authorId: notesTable.authorId,
    isInternal: notesTable.isInternal,
  }).from(notesTable).where(and(
    eq(notesTable.id, noteId),
    eq(notesTable.resourceId, id),
    eq(notesTable.resourceType, "student"),
  ));
  if (!note || (note.isInternal && !["super_admin", "admin", "manager", "staff"].includes(req.user!.role))) {
    res.status(404).json({ error: "Note not found" }); return;
  }

  await db.transaction(async (tx) => {
    await lockStudentWrite(tx, req, access.student);
    const [removed] = await tx.delete(notesTable).where(and(eq(notesTable.id, noteId),
      eq(notesTable.resourceId, id), eq(notesTable.resourceType, "student"))).returning({ id: notesTable.id });
    if (!removed) throw new WriteAuthorityChanged();
    await writeAuditInTransaction(tx, req.user!.id, "delete_note", "student", id, {
    noteId,
    isInternal: note.isInternal,
    authorId: note.authorId,
  }, req.ip);

  });

  res.status(204).end();
});

router.get("/students/:id/follow-ups", crmAction("students.view"), requireAuth, requireRole(...STAFF_ROLES), requireAgentStaffPermission("students"), async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  if (isNaN(id)) { res.status(400).json({ error: "Invalid id" }); return; }
  const access = await assertCanAccessStudent(req, id);
  if (!access.ok) { res.status(access.status).json({ error: access.error }); return; }
  const { page = "1", limit = "50" } = req.query as Record<string, string>;
  const pageNum = Math.max(1, parseInt(page, 10));
  const limitNum = Math.min(200, Math.max(1, parseInt(limit, 10)));
  const offset = (pageNum - 1) * limitNum;

  const data = await db
    .select({
      id: followUpsTable.id,
      studentId: followUpsTable.studentId,
      title: followUpsTable.title,
      scheduledAt: followUpsTable.scheduledAt,
      completed: followUpsTable.completed,
      completedAt: followUpsTable.completedAt,
      notes: followUpsTable.notes,
      createdById: followUpsTable.createdById,
      createdByName: sql<string | null>`(SELECT NULLIF(CONCAT_WS(' ', cu.first_name, cu.last_name), '') FROM users cu WHERE cu.id = ${followUpsTable.createdById})`,
      updatedById: followUpsTable.updatedById,
      updatedByName: sql<string | null>`(SELECT NULLIF(CONCAT_WS(' ', uu.first_name, uu.last_name), '') FROM users uu WHERE uu.id = ${followUpsTable.updatedById})`,
      createdAt: followUpsTable.createdAt,
      updatedAt: followUpsTable.updatedAt,
    })
    .from(followUpsTable)
    .where(eq(followUpsTable.studentId, id))
    .orderBy(asc(followUpsTable.scheduledAt))
    .limit(limitNum)
    .offset(offset);
  res.json(data);
});

router.post("/students/:id/follow-ups", crmAction("students.edit"), requireAuth, requireRole(...STAFF_ROLES), requireAgentStaffPermission("students"), async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  if (isNaN(id)) { res.status(400).json({ error: "Invalid id" }); return; }
  const access = await assertCanAccessStudent(req, id);
  if (!access.ok) { res.status(access.status).json({ error: access.error }); return; }
  const { title, scheduledAt, notes } = req.body;
  if (!title?.trim() || !scheduledAt) {
    res.status(400).json({ error: "title and scheduledAt are required" });
    return;
  }
  const scheduledDate = new Date(scheduledAt);
  if (isNaN(scheduledDate.getTime())) {
    res.status(400).json({ error: "Invalid date" });
    return;
  }
  if (scheduledDate < new Date()) {
    res.status(400).json({ error: "Cannot schedule follow-ups in the past" });
    return;
  }
  const [followUp] = await db.transaction(async (tx) => {
    await lockStudentWrite(tx, req, access.student);
    const [followUp] = await tx.insert(followUpsTable).values({
    studentId: id,
    resourceType: "student",
    title: String(title).slice(0, 500),
    scheduledAt: scheduledDate,
    notes: notes ? String(notes).slice(0, 2000) : null,
    createdById: req.user!.id,
    assignedToId: req.user!.id,
  }).returning();
    await writeAuditInTransaction(tx, req.user!.id, "create_follow_up", "student", id, {
    followUpId: followUp.id,
    title: followUp.title,
    scheduledAt: followUp.scheduledAt instanceof Date ? followUp.scheduledAt.toISOString() : followUp.scheduledAt,
    notes: followUp.notes ? String(followUp.notes).slice(0, 200) : null,
  }, req.ip);
    return [followUp];
  });
  res.status(201).json(followUp);
});

router.use(handleWriteAuthorityError);
export default router;
