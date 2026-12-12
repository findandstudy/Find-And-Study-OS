import { normalizeCatalogCurrency } from "@workspace/api-zod/currencies";
import { currentApplicationAgencyAuthority } from "../lib/applicationAgencyAuthority";
import { positiveApplicationCommandId } from "../lib/applicationCommandIdentity";
import { assessStudentApplicationEligibility, assertReviewableApplicationIntent } from "../lib/applicationEligibilityRepository";
import { conversationsTable, externalContactsTable } from "@workspace/db";
import { canManageZernioSandbox, sandboxInboxSetupId } from "../lib/inbox/zernioSandboxInbox";
import { applicationIntentStage, recordApplicationEligibility } from "../lib/applicationEligibilityReceipt";
import { ApplicationEligibilityError, respondApplicationEligibilityProblem } from "../lib/applicationEligibilityErrors";
import { enqueueLegacyNotification, enqueueLegacyApplicationReconcile } from "../lib/legacyNotificationOutbox";
import { writeAuditInTransaction } from "../lib/transactionAudit";
import { maybeReconcileVisaApplication } from "../lib/visaPreparation/lifecycle";
import { Router, type IRouter, type Request, type Response } from "express";
import { exactApplicationVersion } from "../lib/applicationVersion";
import { db, applicationsTable, notesTable, usersTable, studentsTable, leadsTable, agentsTable, commissionsTable, serviceFeesTable, programsTable, universitiesTable, pipelineStagesTable, applicationStageDocumentsTable, documentsTable, settingsTable, lifecycleCascadeStateTable, auditLogsTable, softDelete } from "@workspace/db";
import { eq, sql, and, inArray, asc, desc, ilike, isNull, isNotNull, ne, lt, gte, getTableColumns } from "drizzle-orm";
import { requireAuth, requireRole, requireAgentStaffPermission, logAudit } from "../lib/auth";
import type { SessionUser } from "../lib/replitAuth";
import { STAFF_ROLES, ADMIN_ROLES, AGENT_ROLES, isAgentRole } from "../lib/roles";
import { assertCanAccessStudent } from "../lib/studentAccess";
import { exportApplications } from "../lib/crmExcelExport";
import { getAgentVisibleIds, getAgentRecord, getAgentNotificationRecipientIds } from "../lib/agentVisibility";
import { isAgentSourcedAndBlockedForStaff } from "../lib/rbac/agentSourceScope";
import { getEffectivePermissionSet, canAccessAssignedRecord, userHasPermission } from "../lib/permissions";
import { cascadeApplicationAssignment } from "../lib/leadAssignment";
import { getVisibleBranchIds, resolveCreateBranchId, isInBranchScope } from "../lib/branchScope";
import { or as orFn } from "drizzle-orm";
import { getCommissionFinanceStatus, getServiceFeeFinanceStatus, shouldAutoCancelSiblings, getCancelledStageKey } from "../lib/stageFinance";
import { resolveAgentCommission } from "../lib/agentCommission";
import { dispatchNotification } from "../lib/notificationDispatcher";
import { inferOriginFromAgentId, inferOriginFromUser, type OriginMeta } from "../lib/originHelper";
import { findActiveCampaign, applyCampaignToFees } from "../lib/campaigns";
import { parsePaginationParams, buildPageMeta } from "@workspace/pagination";
import { getCurrentSeason } from "../lib/season";
import { maybeEnqueuePortalSubmission } from "../lib/portalAutoTrigger.js";
import { syncPassportRenewalTask } from "../lib/passportRenewal";
import { maybeFanOutSitStudentForApplication } from "./portalAutomation.js";
import { enqueuePortalSubmissions } from "../lib/portalManualEnqueue.js";
import { getDocLabel } from "../lib/docNaming";
import { checkMandatoryDocsForStudent } from "../lib/mandatoryDocs";
import { resolveApplicationIntakeSnapshot } from "../lib/applicationIntake";
import {
  buildPortalDraftPreflightError,
  prepareRoutedPortalDraftPreflight,
} from "../lib/portalDraftPreflight.js";
import { resolveApplicationCommissionTotal } from "../lib/applicationCommissionTotals";
import { buildStableSignedStudentPhotoThumbnailPath, parseUniversityApplicationId } from "@workspace/portal-adapters";
import { recordRequestSpan } from "../lib/requestTelemetry";
import { canTransitionToPipelineStage } from "../lib/pipelineAudience";
import { loadFacetValue } from "../lib/facetCache";
import { readRecordListFilters, recordAssignmentOptions, matchesAnyStoredListValue, listFacetTokens } from "../lib/recordListMultiFilters";
import { studentHasServablePhotoSql } from "../lib/studentPhoto";
import { syncApplicationFinance } from "@workspace/portal-runner";

const router: IRouter = Router();

/**
 * Existing applications predate intake snapshotting and many lost program_id
 * links during catalogue refreshes. Read precedence is:
 *   1. the immutable application snapshot;
 *   2. the still-linked programme;
 *   3. one exact active programme-name + university match.
 * Ambiguous name matches return null rather than guessing.
 */
function resolvedApplicationIntakeSql() {
  return sql<string | null>`COALESCE(
    NULLIF(BTRIM(${applicationsTable.intake}), ''),
    (
      SELECT NULLIF(BTRIM(p_by_id.intakes), '')
      FROM programs AS p_by_id
      WHERE p_by_id.id = ${applicationsTable.programId}
    ),
    (
      SELECT CASE
        WHEN COUNT(*) = 1 THEN MIN(NULLIF(BTRIM(p_by_name.intakes), ''))
        ELSE NULL
      END
      FROM programs AS p_by_name
      INNER JOIN universities AS u_by_name
        ON u_by_name.id = p_by_name.university_id
      WHERE p_by_name.is_active = true
        AND NULLIF(BTRIM(p_by_name.intakes), '') IS NOT NULL
        AND LOWER(BTRIM(p_by_name.name)) = LOWER(BTRIM(${applicationsTable.programName}))
        AND (
          p_by_name.university_id = ${applicationsTable.universityId}
          OR LOWER(BTRIM(u_by_name.name)) = LOWER(BTRIM(${applicationsTable.universityName}))
        )
    )
  )`;
}

function addApplicationDateRangeCondition(conditions: any[], range?: string): void {
  if (!range || range === "all") return;
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const tomorrow = new Date(today);
  tomorrow.setDate(tomorrow.getDate() + 1);
  if (range === "today") {
    conditions.push(and(gte(applicationsTable.createdAt, today), lt(applicationsTable.createdAt, tomorrow))!);
  } else if (range === "yesterday") {
    const yesterday = new Date(today);
    yesterday.setDate(yesterday.getDate() - 1);
    conditions.push(and(gte(applicationsTable.createdAt, yesterday), lt(applicationsTable.createdAt, today))!);
  } else if (range === "last7") {
    const start = new Date(today);
    start.setDate(start.getDate() - 7);
    conditions.push(gte(applicationsTable.createdAt, start));
  } else if (range === "thisMonth") {
    const start = new Date(now.getFullYear(), now.getMonth(), 1);
    const end = new Date(now.getFullYear(), now.getMonth() + 1, 1);
    conditions.push(and(gte(applicationsTable.createdAt, start), lt(applicationsTable.createdAt, end))!);
  } else if (range === "thisYear") {
    const start = new Date(now.getFullYear(), 0, 1);
    const end = new Date(now.getFullYear() + 1, 0, 1);
    conditions.push(and(gte(applicationsTable.createdAt, start), lt(applicationsTable.createdAt, end))!);
  }
}

// Some applications created through the student/public flow predate direct
// application ownership. Preserve an explicit application assignment when it
// exists; otherwise inherit the linked student's assignment for visibility.
function applicationAssignedTo(userId: number) {
  return orFn(
    eq(applicationsTable.assignedToId, userId),
    and(
      isNull(applicationsTable.assignedToId),
      eq(studentsTable.assignedToId, userId),
    ),
  )!;
}

function applicationIsAssigned() {
  return orFn(
    isNotNull(applicationsTable.assignedToId),
    and(
      isNull(applicationsTable.assignedToId),
      isNotNull(studentsTable.assignedToId),
    ),
  )!;
}

function applicationIsUnassigned() {
  return and(
    isNull(applicationsTable.assignedToId),
    isNull(studentsTable.assignedToId),
  )!;
}

const GLOBAL_APPLICATION_STAFF_ROLES = new Set(["super_admin", "admin"]);
/**
 * Commission values are a privileged financial projection. Agent staff use
 * their explicit portal switch; every other caller must have the canonical
 * applications.view_commission permission (agents/sub-agents retain their
 * existing commission projection).
 */
async function canViewApplicationCommission(user: SessionUser): Promise<boolean> {
  if (user.role === "agent_staff") {
    return (user.agentStaffPermissions ?? []).includes("view_commission_amount");
  }
  if (user.role === "student") return false;
  if (isAgentRole(user.role)) return true;
  return userHasPermission(user, "applications.view_commission");
}


/**
 * Application read scope for branch-bound staff.
 *
 * Legacy rows are intentionally fail-open when they have no branch, or when
 * their branch has no active staff (the transitional "Genel Şube" pool).
 * Conflicting legacy application.branch_id values do not hide a record when
 * the linked student or either effective assignee belongs to the caller's
 * branch. This keeps historical applications such as #1977 visible while new
 * records continue to inherit a real branch at creation time.
 */
function applicationInStaffBranchScope(visibleBranchIds: number[]) {
  const branchIds = visibleBranchIds.length > 0 ? visibleBranchIds : [-1];
  return orFn(
    isNull(applicationsTable.branchId),
    inArray(applicationsTable.branchId, branchIds),
    sql`EXISTS (
      SELECT 1 FROM users application_assignee
      WHERE application_assignee.id = ${applicationsTable.assignedToId}
        AND application_assignee.branch_id IN (${sql.join(branchIds.map(id => sql`${id}`), sql`, `)})
    )`,
    sql`EXISTS (
      SELECT 1 FROM students scoped_student
      LEFT JOIN users student_assignee ON student_assignee.id = scoped_student.assigned_to_id
      WHERE scoped_student.id = ${applicationsTable.studentId}
        AND (
          scoped_student.branch_id IN (${sql.join(branchIds.map(id => sql`${id}`), sql`, `)})
          OR student_assignee.branch_id IN (${sql.join(branchIds.map(id => sql`${id}`), sql`, `)})
        )
    )`,
    sql`(
      ${applicationsTable.branchId} IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM users branch_staff
        WHERE branch_staff.branch_id = ${applicationsTable.branchId}
          AND branch_staff.deleted_at IS NULL
          AND branch_staff.is_active = true
          AND branch_staff.role IN ('staff', 'consultant', 'manager', 'admin', 'editor', 'accountant')
      )
    )`,
  )!;
}

async function isStageFileUploadMandatory(stageKey: string): Promise<boolean> {
  const [row] = await db.select({ isFileUploadMandatory: pipelineStagesTable.isFileUploadMandatory })
    .from(pipelineStagesTable)
    .where(and(
      eq(pipelineStagesTable.entityType, "application"),
      eq(pipelineStagesTable.key, stageKey),
    ));
  return !!row?.isFileUploadMandatory;
}

const APP_PATCH_FIELDS = [
  "stage", "universityId", "programId", "agentId", "assignedToId",
  "universityName", "country", "programName", "intake",
  "universityApplicationId",
  "level", "instructionLanguage", "deadline",
  "tuitionFee", "discountedFee", "scholarship", "commissionRate",
  "serviceFeeAmount", "applicationFee", "enrollmentFee", "depositFee", "advancedFee",
  "languageFee", "currency", "notes", "season",
];

async function autoCancelSiblingApplications(wonAppId: number, studentId: number) {
  const cancelledKey = await getCancelledStageKey();

  const siblings = await db.select().from(applicationsTable)
    .where(and(
      eq(applicationsTable.studentId, studentId),
      sql`${applicationsTable.id} != ${wonAppId}`,
      isNull(applicationsTable.deletedAt),
    ));

  for (const sib of siblings) {
    const sibTriggers = await shouldAutoCancelSiblings(sib.stage);
    if (sibTriggers) continue;
    const alreadyCancelled = sib.stage === cancelledKey;
    if (alreadyCancelled) continue;

    await db.update(applicationsTable).set({ stage: cancelledKey }).where(eq(applicationsTable.id, sib.id));
    await syncApplicationFinance(sib.id);
  }
}

type LostCascadeTargets = {
  studentStage: string;
  leadStage: string;
};

type DbTx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type DbLike = typeof db | DbTx;

async function writeLostCascadeAudit(
  executor: DbLike,
  actorUserId: number,
  action: "stage.lost_cascade" | "stage.lost_cascade_skipped" | "stage.lost_cascade_restored",
  resource: "application" | "student" | "lead",
  resourceId: number,
  changes: Record<string, unknown>,
  ipAddress?: string,
): Promise<void> {
  await executor.insert(auditLogsTable).values({
    userId: actorUserId,
    action,
    resource,
    resourceId,
    changes: JSON.stringify(changes),
    ipAddress: ipAddress || null,
  });
}

async function resolveLostCascadeTargets(applicationStage: string): Promise<LostCascadeTargets | null> {
  const [target] = await db.select({
    variant: pipelineStagesTable.variant,
    mappedStudentStageKey: pipelineStagesTable.mappedStudentStageKey,
  })
    .from(pipelineStagesTable)
    .where(and(
      eq(pipelineStagesTable.entityType, "application"),
      eq(pipelineStagesTable.key, applicationStage),
    ));
  if (target?.variant !== "lost") return null;

  const [studentStages, leadStages] = await Promise.all([
    db.select({ key: pipelineStagesTable.key })
      .from(pipelineStagesTable)
      .where(and(
        eq(pipelineStagesTable.entityType, "student"),
        eq(pipelineStagesTable.variant, "lost"),
        target.mappedStudentStageKey
          ? eq(pipelineStagesTable.key, target.mappedStudentStageKey)
          : undefined,
      ))
      .orderBy(asc(pipelineStagesTable.sortOrder), asc(pipelineStagesTable.id))
      .limit(1),
    db.select({ key: pipelineStagesTable.key })
      .from(pipelineStagesTable)
      .where(and(
        eq(pipelineStagesTable.entityType, "lead"),
        eq(pipelineStagesTable.variant, "lost"),
      ))
      .orderBy(asc(pipelineStagesTable.sortOrder), asc(pipelineStagesTable.id))
      .limit(1),
  ]);

  const studentStage = studentStages[0]?.key;
  const leadStage = leadStages[0]?.key;
  if (!studentStage || !leadStage) {
    throw new Error("LOST cascade requires configured lost stages for both student and lead pipelines");
  }
  return { studentStage, leadStage };
}

async function resolveConfiguredLostCascadeTargets(): Promise<LostCascadeTargets | null> {
  const [lostApplicationStage] = await db.select({ key: pipelineStagesTable.key })
    .from(pipelineStagesTable)
    .where(and(
      eq(pipelineStagesTable.entityType, "application"),
      eq(pipelineStagesTable.variant, "lost"),
    ))
    .orderBy(asc(pipelineStagesTable.sortOrder), asc(pipelineStagesTable.id))
    .limit(1);
  return lostApplicationStage?.key
    ? resolveLostCascadeTargets(lostApplicationStage.key)
    : null;
}

async function cascadeApplicationLostStage(opts: {
  applicationId: number;
  studentId: number;
  leadId: number | null;
  targets: LostCascadeTargets;
  actorUserId: number;
  ipAddress?: string;
  executor?: DbLike;
}): Promise<void> {
  const { applicationId, studentId, leadId, targets, actorUserId, ipAddress, executor = db } = opts;

  const allApplicationsAreLost = async (scope: "student" | "lead", id: number): Promise<boolean> => {
    const rows = await executor.select({ stage: applicationsTable.stage })
      .from(applicationsTable)
      .where(and(
        scope === "student"
          ? eq(applicationsTable.studentId, id)
          : eq(applicationsTable.leadId, id),
        isNull(applicationsTable.deletedAt),
      ));
    if (rows.length === 0) return false;

    const stageKeys = [...new Set(rows.map((row) => row.stage))];
    const stageVariants = await executor.select({
      key: pipelineStagesTable.key,
      variant: pipelineStagesTable.variant,
    })
      .from(pipelineStagesTable)
      .where(and(
        eq(pipelineStagesTable.entityType, "application"),
        inArray(pipelineStagesTable.key, stageKeys),
      ));
    const variantByKey = new Map(stageVariants.map((stage) => [stage.key, stage.variant]));
    return rows.every((row) => variantByKey.get(row.stage) === "lost");
  };

  if (await allApplicationsAreLost("student", studentId)) {
    const [student] = await executor.select({ status: studentsTable.status })
      .from(studentsTable)
      .where(and(eq(studentsTable.id, studentId), isNull(studentsTable.deletedAt)));
    if (student && student.status !== targets.studentStage) {
      await executor.insert(lifecycleCascadeStateTable).values({
        entityType: "student",
        entityId: studentId,
        previousStatus: student.status,
        cascadedStatus: targets.studentStage,
        sourceApplicationId: applicationId,
      }).onConflictDoUpdate({
        target: [lifecycleCascadeStateTable.entityType, lifecycleCascadeStateTable.entityId],
        set: {
          cascadedStatus: targets.studentStage,
          sourceApplicationId: applicationId,
          updatedAt: new Date(),
        },
      });
      await executor.update(studentsTable)
        .set({ status: targets.studentStage })
        .where(and(eq(studentsTable.id, studentId), isNull(studentsTable.deletedAt)));
      await writeLostCascadeAudit(executor, actorUserId, "stage.lost_cascade", "student", studentId, {
        from: student.status,
        to: targets.studentStage,
        source: "application",
        sourceId: applicationId,
        rule: "all_student_applications_lost",
      }, ipAddress);
    }
  } else {
    await writeLostCascadeAudit(executor, actorUserId, "stage.lost_cascade_skipped", "student", studentId, {
      source: "application",
      sourceId: applicationId,
      reason: "student_has_non_lost_application",
    }, ipAddress);
  }

  // A lead is updated only through an explicit application.leadId. Legacy and
  // direct-created applications deliberately remain unlinked; never guess a
  // lead from convertedStudentId because one student can have multiple leads.
  if (leadId == null) {
    await writeLostCascadeAudit(executor, actorUserId, "stage.lost_cascade_skipped", "application", applicationId, {
      reason: "application_has_no_lead_link",
    }, ipAddress);
    return;
  }

  const [lead] = await executor.select({ id: leadsTable.id, status: leadsTable.status })
    .from(leadsTable)
    .where(and(
      eq(leadsTable.id, leadId),
      eq(leadsTable.convertedStudentId, studentId),
      isNull(leadsTable.deletedAt),
    ));
  if (!lead) {
    await writeLostCascadeAudit(executor, actorUserId, "stage.lost_cascade_skipped", "application", applicationId, {
      leadId,
      reason: "lead_link_not_active_for_student",
    }, ipAddress);
    return;
  }

  if (await allApplicationsAreLost("lead", leadId)) {
    if (lead.status === targets.leadStage) return;
    await executor.insert(lifecycleCascadeStateTable).values({
      entityType: "lead",
      entityId: lead.id,
      previousStatus: lead.status,
      cascadedStatus: targets.leadStage,
      sourceApplicationId: applicationId,
    }).onConflictDoUpdate({
      target: [lifecycleCascadeStateTable.entityType, lifecycleCascadeStateTable.entityId],
      set: {
        cascadedStatus: targets.leadStage,
        sourceApplicationId: applicationId,
        updatedAt: new Date(),
      },
    });
    await executor.update(leadsTable)
      .set({ status: targets.leadStage })
      .where(and(eq(leadsTable.id, lead.id), isNull(leadsTable.deletedAt)));
    await writeLostCascadeAudit(executor, actorUserId, "stage.lost_cascade", "lead", lead.id, {
      from: lead.status,
      to: targets.leadStage,
      source: "application",
      sourceId: applicationId,
      rule: "all_lead_applications_lost",
    }, ipAddress);
  } else {
    await writeLostCascadeAudit(executor, actorUserId, "stage.lost_cascade_skipped", "lead", leadId, {
      source: "application",
      sourceId: applicationId,
      reason: "lead_has_non_lost_application",
    }, ipAddress);
  }
}

/**
 * Restore parent statuses only when this service previously changed them.
 * Legacy/manual LOST values have no lifecycle marker and therefore remain
 * untouched for administrator review.
 */
async function restoreApplicationLostCascade(opts: {
  applicationId: number;
  studentId: number;
  leadId: number | null;
  targets: LostCascadeTargets;
  actorUserId: number;
  ipAddress?: string;
  executor?: DbLike;
}): Promise<void> {
  const { applicationId, studentId, leadId, targets, actorUserId, ipAddress, executor = db } = opts;

  const hasNonLostApplication = async (scope: "student" | "lead", id: number): Promise<boolean> => {
    const rows = await executor.select({ stage: applicationsTable.stage })
      .from(applicationsTable)
      .where(and(
        scope === "student" ? eq(applicationsTable.studentId, id) : eq(applicationsTable.leadId, id),
        isNull(applicationsTable.deletedAt),
      ));
    if (rows.length === 0) return false;
    const keys = [...new Set(rows.map((row) => row.stage))];
    const variants = await executor.select({ key: pipelineStagesTable.key, variant: pipelineStagesTable.variant })
      .from(pipelineStagesTable)
      .where(and(eq(pipelineStagesTable.entityType, "application"), inArray(pipelineStagesTable.key, keys)));
    const byKey = new Map(variants.map((row) => [row.key, row.variant]));
    return rows.some((row) => byKey.get(row.stage) !== "lost");
  };

  const restoreEntity = async (entityType: "student" | "lead", entityId: number, currentStatus: string, lostStatus: string) => {
    const [state] = await executor.select().from(lifecycleCascadeStateTable).where(and(
      eq(lifecycleCascadeStateTable.entityType, entityType),
      eq(lifecycleCascadeStateTable.entityId, entityId),
    ));
    if (!state) return;

    // A human changed the status after the cascade. Drop stale automation
    // ownership instead of overwriting that explicit decision.
    if (currentStatus !== state.cascadedStatus || currentStatus !== lostStatus) {
      await executor.delete(lifecycleCascadeStateTable).where(eq(lifecycleCascadeStateTable.id, state.id));
      return;
    }

    if (entityType === "student") {
      await executor.update(studentsTable).set({ status: state.previousStatus })
        .where(and(eq(studentsTable.id, entityId), isNull(studentsTable.deletedAt)));
    } else {
      await executor.update(leadsTable).set({ status: state.previousStatus })
        .where(and(eq(leadsTable.id, entityId), isNull(leadsTable.deletedAt)));
    }
    await executor.delete(lifecycleCascadeStateTable).where(eq(lifecycleCascadeStateTable.id, state.id));
    await writeLostCascadeAudit(executor, actorUserId, "stage.lost_cascade_restored", entityType, entityId, {
      from: currentStatus,
      to: state.previousStatus,
      source: "application",
      sourceId: applicationId,
    }, ipAddress);
  };

  if (await hasNonLostApplication("student", studentId)) {
    const [student] = await executor.select({ status: studentsTable.status }).from(studentsTable)
      .where(and(eq(studentsTable.id, studentId), isNull(studentsTable.deletedAt)));
    if (student) await restoreEntity("student", studentId, student.status, targets.studentStage);
  }

  if (leadId == null || !(await hasNonLostApplication("lead", leadId))) return;
  const [lead] = await executor.select({ id: leadsTable.id, status: leadsTable.status }).from(leadsTable)
    .where(and(
      eq(leadsTable.id, leadId),
      eq(leadsTable.convertedStudentId, studentId),
      isNull(leadsTable.deletedAt),
    ));
  if (lead) await restoreEntity("lead", lead.id, lead.status, targets.leadStage);
}

router.get("/applications", requireAuth, requireAgentStaffPermission("applications"), (req, res) => listApplications(req, res));

export async function listApplications(req: Request, res: Response, exportIds?: number[]): Promise<void> {
  const query = req.query as Record<string, string>;
  const multi = readRecordListFilters(query.filterValues, ["stage", "country", "universityId", "level", "intake", "assignment"]);
  if (!multi) { res.status(400).json({ error: "Invalid filter values" }); return; }
  const {
    studentId, agentId, stage, season, originType: originFilter, search,
    country, universityId, universityType, createdSource, assignment,
    dateRange, name, program, level, intake, sortKey = "date", sortDir = "desc",
  } = query;
  const includeFacets = !exportIds && query.includeFacets !== "0";
  const includeTotals = query.includeTotals !== "0";
  const pipelineSummaryOnly = !exportIds && query.pipelineSummary === "1";
  const pageParams = parsePaginationParams(req, { defaultLimit: 20, maxLimit: 5000 });
  const pageNum = pageParams.page;
  const limitNum = pageParams.limit;
  const offset = pageParams.offset;

  const user = req.user!;
  const isStaff = STAFF_ROLES.includes(user.role as any);
  const canExposeCommission = await canViewApplicationCommission(user);

  const conditions = [isNull(applicationsTable.deletedAt)];
  if (exportIds?.length) conditions.push(inArray(applicationsTable.id, exportIds));
  const scopeResolveStartedAt = process.hrtime.bigint();
  let permissionKeys: string[] | null = null;
  let assignmentVisibility: string | null = null;
  let agencyAgentIds: number[] = [];
  let agentVisibleIds: number[] | null = null;
  let visibleBranchIds: number[] | null = null;
  let studentScopeId: number | null = null;

  if (season) conditions.push(eq(applicationsTable.season, season));
  if (originFilter && ["direct", "agent", "sub_agent"].includes(originFilter)) {
    conditions.push(eq(applicationsTable.originType, originFilter));
  }

  if (isStaff) {
    if (studentId) conditions.push(eq(applicationsTable.studentId, parseInt(studentId, 10)));
    // Super admins/admins retain global read access. Other staff roles see
    // their branch plus branchless/shared legacy rows.
    if (!GLOBAL_APPLICATION_STAFF_ROLES.has(user.role)) {
      visibleBranchIds = await getVisibleBranchIds(user.id, user.role, user);
      conditions.push(applicationInStaffBranchScope(visibleBranchIds ?? []));
    }
  } else if (user.role === "student") {
    const [studentRec] = await db.select().from(studentsTable).where(eq(studentsTable.userId, user.id));
    if (!studentRec) {
      res.json({ data: [], meta: { total: 0, totalCommission: canExposeCommission ? 0 : null, page: pageNum, limit: limitNum, totalPages: 0 } });
      return;
    }
    studentScopeId = studentRec.id;
    conditions.push(eq(applicationsTable.studentId, studentRec.id));
  } else if (isAgentRole(user.role)) {
    agentVisibleIds = await getAgentVisibleIds(user.id, user.role);
    if (agentVisibleIds.length === 0) {
      res.json({ data: [], meta: { total: 0, totalCommission: canExposeCommission ? 0 : null, page: pageNum, limit: limitNum, totalPages: 0 } });
      return;
    }
    conditions.push(inArray(applicationsTable.agentId, agentVisibleIds));
    if (studentId) conditions.push(eq(applicationsTable.studentId, parseInt(studentId, 10)));
  }

  // Staff application visibility is global. Branch scoping remains enforced
  // for agents; students are already limited to their own application rows.
  if (!isStaff && user.role !== "student") {
    visibleBranchIds = await getVisibleBranchIds(user.id, user.role, user);
    if (visibleBranchIds !== null) {
      if (visibleBranchIds.length === 0) {
        conditions.push(isNull(applicationsTable.branchId));
      } else {
        conditions.push(orFn(inArray(applicationsTable.branchId, visibleBranchIds), isNull(applicationsTable.branchId))!);
      }
    }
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
    studentScopeId,
  };

  // Keep the unfiltered, permission-scoped base for filter facets. This lets
  // the UI request only one page of rows without losing university/country/
  // agent options that happen to be on later pages.
  const scopeWhereClause = conditions.length > 0 ? and(...conditions) : undefined;
  const applicationFacetsPromise = includeFacets
    ? loadFacetValue({
        namespace: "applications-list",
        scope: facetScope,
        filters: { season, originFilter, studentId },
        load: async () => {
          const [countryRows, universityRows, agentRows, intakeRows] = await Promise.all([
            db.selectDistinct({ country: applicationsTable.country })
              .from(applicationsTable)
              .leftJoin(studentsTable, eq(applicationsTable.studentId, studentsTable.id))
              .where(and(scopeWhereClause, isNotNull(applicationsTable.country)))
              .orderBy(applicationsTable.country),
            db.selectDistinct({ id: applicationsTable.universityId, name: applicationsTable.universityName })
              .from(applicationsTable)
              .leftJoin(studentsTable, eq(applicationsTable.studentId, studentsTable.id))
              .where(and(scopeWhereClause, isNotNull(applicationsTable.universityId), isNotNull(applicationsTable.universityName)))
              .orderBy(applicationsTable.universityName),
            db.selectDistinct({ id: applicationsTable.agentId, name: agentsTable.companyName })
              .from(applicationsTable)
              .innerJoin(agentsTable, eq(applicationsTable.agentId, agentsTable.id))
              .leftJoin(studentsTable, eq(applicationsTable.studentId, studentsTable.id))
              .where(scopeWhereClause)
              .orderBy(agentsTable.companyName),
            isStaff ? db.selectDistinct({ value: resolvedApplicationIntakeSql() })
              .from(applicationsTable)
              .leftJoin(studentsTable, eq(applicationsTable.studentId, studentsTable.id))
              .where(scopeWhereClause) : [],
          ]);
          return { countryRows, universityRows, agentRows, intakeRows };
        },
      })
    : Promise.resolve({
        intakeRows: [] as { value: string | null }[],
        countryRows: [] as { country: string | null }[],
        universityRows: [] as { id: number | null; name: string | null }[],
        agentRows: [] as { id: number | null; name: string | null }[],
      });

  if (search) {
    const term = `%${search.trim()}%`;
    conditions.push(orFn(
      ilike(studentsTable.firstName, term),
      ilike(studentsTable.lastName, term),
      ilike(studentsTable.email, term),
      ilike(applicationsTable.universityName, term),
      ilike(applicationsTable.programName, term),
      sql`(coalesce(${studentsTable.firstName}, '') || ' ' || coalesce(${studentsTable.lastName}, '')) ILIKE ${term}`,
    )!);
  }
  if (multi.stage) conditions.push(inArray(applicationsTable.stage, multi.stage));
  if (stage && stage !== "all") conditions.push(eq(applicationsTable.stage, stage));
  if (multi.country) conditions.push(inArray(applicationsTable.country, multi.country));
  if (country && country !== "all") conditions.push(eq(applicationsTable.country, country));
  if (multi.universityId) conditions.push(inArray(applicationsTable.universityId, multi.universityId.map(Number)));
  if (universityId && universityId !== "all") {
    const parsed = parseInt(universityId, 10);
    if (Number.isFinite(parsed)) conditions.push(eq(applicationsTable.universityId, parsed));
  }
  if (universityType && universityType !== "all") {
    if (universityType === "state" || universityType === "public") {
      conditions.push(sql`lower(coalesce(${universitiesTable.universityType}, '')) IN ('state', 'public')`);
    } else {
      conditions.push(sql`lower(coalesce(${universitiesTable.universityType}, '')) = lower(${universityType})`);
    }
  }
  if (agentId && agentId !== "all") {
    if (agentId === "none") conditions.push(isNull(applicationsTable.agentId));
    else {
      const parsed = parseInt(agentId, 10);
      if (Number.isFinite(parsed)) conditions.push(eq(applicationsTable.agentId, parsed));
    }
  }
  if (multi.assignment) conditions.push(orFn(...recordAssignmentOptions(multi.assignment, user.id, applicationAssignedTo, applicationIsUnassigned))!);
  if (assignment === "mine") conditions.push(applicationAssignedTo(user.id));
  else if (assignment === "unassigned") conditions.push(applicationIsUnassigned());
  else if (assignment === "mine_unassigned") {
    conditions.push(orFn(applicationAssignedTo(user.id), applicationIsUnassigned())!);
  } else if (assignment && assignment !== "all") {
    const parsed = parseInt(assignment, 10);
    if (Number.isFinite(parsed)) conditions.push(applicationAssignedTo(parsed));
  }
  if (createdSource === "exclude_automation") {
    conditions.push(sql`coalesce(${applicationsTable.createdSource}, 'student') != 'automation'`);
  } else if (createdSource === "only_automation") {
    conditions.push(eq(applicationsTable.createdSource, "automation"));
  }
  if (name) {
    const term = `%${name.trim()}%`;
    conditions.push(orFn(
      ilike(studentsTable.firstName, term),
      ilike(studentsTable.lastName, term),
      sql`(coalesce(${studentsTable.firstName}, '') || ' ' || coalesce(${studentsTable.lastName}, '')) ILIKE ${term}`,
    )!);
  }
  if (program) conditions.push(ilike(applicationsTable.programName, `%${program.trim()}%`));
  if (multi.level) conditions.push(inArray(applicationsTable.level, multi.level));
  if (level && level !== "all") conditions.push(eq(applicationsTable.level, level));
  if (multi.intake) conditions.push(matchesAnyStoredListValue(resolvedApplicationIntakeSql(), multi.intake));
  if (intake) conditions.push(ilike(resolvedApplicationIntakeSql(), `%${intake.trim()}%`));
  addApplicationDateRangeCondition(conditions, dateRange);

  const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

  const isAgentUser = req.user && isAgentRole(req.user.role);
  let isSubAgentUser = false;
  if (isAgentUser) {
    const agentRec = await getAgentRecord(req.user!.id, req.user!.role);
    isSubAgentUser = req.user!.role === "sub_agent" || !!agentRec?.parentAgentId;
  }

  // Pipeline columns used to issue one full list request per configured stage.
  // With 20+ stages that repeated the same count/commission scans and saturated
  // the DB pool before the visible cards could render. Return all stage totals
  // in one permission-scoped query; card requests can then skip totals entirely.
  if (pipelineSummaryOnly) {
    const filteredApplications = db
      .select({
        id: applicationsTable.id,
        stage: applicationsTable.stage,
      })
      .from(applicationsTable)
      .leftJoin(studentsTable, eq(applicationsTable.studentId, studentsTable.id))
      .leftJoin(universitiesTable, eq(applicationsTable.universityId, universitiesTable.id))
      .where(whereClause)
      .as("pipeline_filtered_applications");

    const [summaryRows, facetRows] = await Promise.all([
      db
        .select({
          stage: filteredApplications.stage,
          count: sql<number>`count(DISTINCT ${filteredApplications.id})`,
          universityCommissionTotal: sql<string>`COALESCE(SUM(COALESCE(${commissionsTable.universityCommissionAmount}::numeric, 0)), 0)`,
          agentCommissionTotal: sql<string>`COALESCE(SUM(COALESCE(${commissionsTable.agentCommissionAmount}::numeric, 0)), 0)`,
          subAgentCommissionTotal: sql<string>`COALESCE(SUM(COALESCE(${commissionsTable.subAgentCommissionAmount}::numeric, 0)), 0)`,
        })
        .from(filteredApplications)
        .leftJoin(commissionsTable, eq(filteredApplications.id, commissionsTable.applicationId))
        .groupBy(filteredApplications.stage),
      applicationFacetsPromise,
    ]);
    const { countryRows, universityRows, agentRows, intakeRows } = facetRows;

    const stages = summaryRows.map(row => ({
      stage: row.stage,
      total: Number(row.count ?? 0),
      totalCommission: canExposeCommission ? resolveApplicationCommissionTotal({
        universityCommissionTotal: row.universityCommissionTotal,
        agentCommissionTotal: row.agentCommissionTotal,
        subAgentCommissionTotal: row.subAgentCommissionTotal,
        isAgentUser: Boolean(isAgentUser),
        isSubAgentUser,
      }) : null,
    }));

    res.json({
      data: [],
      meta: {
        total: stages.reduce((sum, row) => sum + row.total, 0),
        stages,
        ...(includeFacets ? {
          facets: {
            countries: countryRows.map(r => r.country).filter((v): v is string => Boolean(v)),
            intakes: listFacetTokens(intakeRows),
            universities: universityRows
              .filter((r): r is { id: number; name: string } => Number.isFinite(r.id) && Boolean(r.name))
              .map(r => ({ id: r.id, name: r.name })),
            agents: agentRows
              .filter((r): r is { id: number; name: string } => Number.isFinite(r.id) && Boolean(r.name))
              .map(r => ({ id: r.id, name: r.name })),
          },
        } : {}),
      },
    });
    return;
  }

  // Application stages are admin-configurable and their keys are not ordered
  // alphabetically in workflow order. Sorting by `applications.stage` before
  // pagination caused the API to choose the wrong 25-row window; the client
  // could only re-order that incomplete page, so early stages such as Inquiry
  // appeared to be missing. Resolve the configured pipeline position in SQL so
  // ordering is correct across the full result set before LIMIT/OFFSET.
  const applicationStageSortOrder = sql<number | null>`(
    SELECT ps.sort_order
    FROM pipeline_stages ps
    WHERE ps.entity_type = 'application'
      AND ps.key = ${applicationsTable.stage}
    LIMIT 1
  )`;
  const applicationStageIsUnknown = sql<number>`CASE
    WHEN ${applicationStageSortOrder} IS NULL THEN 1
    ELSE 0
  END`;

  const sortColumns: Record<string, any> = {
    student: sql`lower(coalesce(${studentsTable.firstName}, '') || ' ' || coalesce(${studentsTable.lastName}, ''))`,
    country: applicationsTable.country,
    university: applicationsTable.universityName,
    program: applicationsTable.programName,
    level: applicationsTable.level,
    intake: resolvedApplicationIntakeSql(),
    fee: commissionsTable.universityCommissionAmount,
    date: applicationsTable.createdAt,
  };
  const resolvedSortKey = !canExposeCommission && sortKey === "fee" ? "date" : sortKey;
  const orderColumn = sortColumns[resolvedSortKey] || applicationsTable.createdAt;
  const order = sortDir === "asc" ? asc(orderColumn) : desc(orderColumn);
  const orderBy = resolvedSortKey === "stage"
    ? [
        // Unknown/retired custom stages stay at the end in both directions.
        asc(applicationStageIsUnknown),
        sortDir === "asc" ? asc(applicationStageSortOrder) : desc(applicationStageSortOrder),
        sortDir === "asc" ? asc(applicationsTable.stage) : desc(applicationsTable.stage),
      ]
    : [order];

  if (exportIds) return exportApplications(req, res, whereClause, [...orderBy, desc(applicationsTable.id)], canExposeCommission);

  const rowsQuery = db
    .select({
      id: applicationsTable.id,
      studentId: applicationsTable.studentId,
      programId: applicationsTable.programId,
      universityId: applicationsTable.universityId,
      agentId: applicationsTable.agentId,
      assignedToId: sql<number | null>`COALESCE(${applicationsTable.assignedToId}, ${studentsTable.assignedToId})`.as("assigned_to_id"),
      season: applicationsTable.season,
      stage: applicationsTable.stage,
      intake: resolvedApplicationIntakeSql().as("intake"),
      level: applicationsTable.level,
      instructionLanguage: applicationsTable.instructionLanguage,
      deadline: applicationsTable.deadline,
      programName: applicationsTable.programName,
      universityName: applicationsTable.universityName,
      universityApplicationId: applicationsTable.universityApplicationId,
      country: applicationsTable.country,
      tuitionFee: applicationsTable.tuitionFee,
      scholarship: applicationsTable.scholarship,
      notes: applicationsTable.notes,
      createdSource: applicationsTable.createdSource,
      createdAt: applicationsTable.createdAt,
      updatedAt: applicationsTable.updatedAt,
      studentFirstName: studentsTable.firstName,
      studentLastName: studentsTable.lastName,
      studentEmail: studentsTable.email,
      studentPhone: studentsTable.phone,
      studentHasPhoto: studentHasServablePhotoSql(),
      commissionAmount: commissionsTable.universityCommissionAmount,
      agentCommissionAmount: commissionsTable.agentCommissionAmount,
      subAgentCommissionAmount: commissionsTable.subAgentCommissionAmount,
      universityType: universitiesTable.universityType,
      agentName: agentsTable.companyName,
      currentStageDocCount: sql<number>`(
        SELECT COUNT(*)::int
        FROM application_stage_documents
        WHERE application_id = ${applicationsTable.id}
          AND stage = ${applicationsTable.stage}
          AND (is_missing_doc_note IS NULL OR is_missing_doc_note = false)
      )`.as("current_stage_doc_count"),
      currentStageMissingRequestCount: sql<number>`(
        SELECT COUNT(*)::int
        FROM application_stage_documents
        WHERE application_id = ${applicationsTable.id}
          AND stage = ${applicationsTable.stage}
          AND is_missing_doc_note = true
          AND fulfilled_at IS NULL
      )`.as("current_stage_missing_request_count"),
      currentStageRespondedRequestCount: sql<number>`(
        SELECT COUNT(*)::int
        FROM application_stage_documents
        WHERE application_id = ${applicationsTable.id}
          AND stage = ${applicationsTable.stage}
          AND is_missing_doc_note = true
          AND fulfilled_at IS NULL
          AND responded_at IS NOT NULL
      )`.as("current_stage_responded_request_count"),
      studentDocumentCount: sql<number>`(
        SELECT COUNT(*)::int
        FROM documents d
        WHERE d.student_id = ${applicationsTable.studentId}
          AND d.deleted_at IS NULL
      )`.as("student_document_count"),
      studentPendingDocumentCount: sql<number>`(
        SELECT COUNT(*)::int
        FROM documents d
        WHERE d.student_id = ${applicationsTable.studentId}
          AND d.deleted_at IS NULL
          AND LOWER(COALESCE(d.status, '')) = 'pending'
      )`.as("student_pending_document_count"),
    })
    .from(applicationsTable)
    .leftJoin(studentsTable, eq(applicationsTable.studentId, studentsTable.id))
    .leftJoin(commissionsTable, eq(applicationsTable.id, commissionsTable.applicationId))
    .leftJoin(universitiesTable, eq(applicationsTable.universityId, universitiesTable.id))
    .leftJoin(agentsTable, eq(applicationsTable.agentId, agentsTable.id))
    .where(whereClause)
    .limit(limitNum)
    .offset(offset)
    .orderBy(...orderBy, desc(applicationsTable.id));

  // Keep the cards paginated, but calculate the column summary over every
  // application matching the current scope and filters.  The derived table
  // prevents commission joins from inflating the application count.
  const filteredApplicationIds = db
    .select({ id: applicationsTable.id })
    .from(applicationsTable)
    .leftJoin(studentsTable, eq(applicationsTable.studentId, studentsTable.id))
    .leftJoin(universitiesTable, eq(applicationsTable.universityId, universitiesTable.id))
    .where(whereClause)
    .as("filtered_application_ids");

  const applicationTotalsQuery = db
    .select({
      count: sql<number>`count(DISTINCT ${filteredApplicationIds.id})`,
      universityCommissionTotal: sql<string>`COALESCE(SUM(COALESCE(${commissionsTable.universityCommissionAmount}::numeric, 0)), 0)`,
      agentCommissionTotal: sql<string>`COALESCE(SUM(COALESCE(${commissionsTable.agentCommissionAmount}::numeric, 0)), 0)`,
      subAgentCommissionTotal: sql<string>`COALESCE(SUM(COALESCE(${commissionsTable.subAgentCommissionAmount}::numeric, 0)), 0)`,
    })
    .from(filteredApplicationIds)
    .leftJoin(commissionsTable, eq(filteredApplicationIds.id, commissionsTable.applicationId));

  const [countRows, rows, facetRows] = await Promise.all([
    includeTotals ? applicationTotalsQuery : Promise.resolve([]),
    rowsQuery,
    applicationFacetsPromise,
  ]);
  const { countryRows, universityRows, agentRows, intakeRows } = facetRows;
  const count = includeTotals ? (countRows[0]?.count ?? 0) : rows.length;
  const totalCommission = includeTotals && canExposeCommission ? resolveApplicationCommissionTotal({
    universityCommissionTotal: countRows[0]?.universityCommissionTotal,
    agentCommissionTotal: countRows[0]?.agentCommissionTotal,
    subAgentCommissionTotal: countRows[0]?.subAgentCommissionTotal,
    isAgentUser: Boolean(isAgentUser),
    isSubAgentUser,
  }) : (includeTotals ? null : undefined);
  const mappedRows = rows.map(r => {
    const { agentCommissionAmount, subAgentCommissionAmount, commissionAmount: uniAmt, ...rest } = r;
    if (!canExposeCommission) {
      return {
        ...rest,
        commissionAmount: null,
        studentPhotoUrl: rest.studentHasPhoto ? buildStableSignedStudentPhotoThumbnailPath(rest.studentId) : null,
      };
    }
    const uniNum = parseFloat(String(uniAmt ?? "0")) || 0;
    const agentNum = parseFloat(String(agentCommissionAmount ?? "0")) || 0;
    const subNum = parseFloat(String(subAgentCommissionAmount ?? "0")) || 0;
    if (isAgentUser) {
      if (isSubAgentUser) {
        return {
          ...rest,
          commissionAmount: subAgentCommissionAmount,
          studentPhotoUrl: rest.studentHasPhoto ? buildStableSignedStudentPhotoThumbnailPath(rest.studentId) : null,
        };
      }
      const parentNet = agentCommissionAmount == null ? null : String(agentNum - subNum);
      return {
        ...rest,
        commissionAmount: parentNet,
        studentPhotoUrl: rest.studentHasPhoto ? buildStableSignedStudentPhotoThumbnailPath(rest.studentId) : null,
      };
    }
    const netAgency = uniAmt == null ? null : String(uniNum - agentNum);
    return {
      ...rest,
      commissionAmount: netAgency,
      studentPhotoUrl: rest.studentHasPhoto ? buildStableSignedStudentPhotoThumbnailPath(rest.studentId) : null,
    };
  });

  res.json({
    data: mappedRows,
    meta: {
      total: Number(count),
      totalCommission,
      page: pageNum,
      limit: limitNum,
      totalPages: Math.ceil(Number(count) / limitNum),
      ...(includeFacets ? {
        facets: {
          countries: countryRows.map(r => r.country).filter((v): v is string => Boolean(v)),
          intakes: listFacetTokens(intakeRows),
          universities: universityRows
            .filter((r): r is { id: number; name: string } => Number.isFinite(r.id) && Boolean(r.name))
            .map(r => ({ id: r.id, name: r.name })),
          agents: agentRows
            .filter((r): r is { id: number; name: string } => Number.isFinite(r.id) && Boolean(r.name))
            .map(r => ({ id: r.id, name: r.name })),
        },
      } : {}),
    },
  });
}

router.get("/applications/doc-required-stages", requireAuth, async (_req, res) => {
  const rows = await db.select({ key: pipelineStagesTable.key })
    .from(pipelineStagesTable)
    .where(and(
      eq(pipelineStagesTable.entityType, "application"),
      eq(pipelineStagesTable.isFileUploadMandatory, true),
    ));
  res.json(rows.map(r => r.key));
});

router.get("/applications/offer-letter-deadlines", requireAuth, async (req, res): Promise<void> => {
  const user = req.user!;

  // Super admin sees nothing per product rules.
  if (user.role === "super_admin") {
    res.json({ data: [] });
    return;
  }

  const expiryStageRows = await db.select({ key: pipelineStagesTable.key })
    .from(pipelineStagesTable)
    .where(and(
      eq(pipelineStagesTable.entityType, "application"),
      eq(pipelineStagesTable.tracksOfferExpiry, true),
    ));
  const expiryStageKeys = expiryStageRows.map(r => r.key);
  if (expiryStageKeys.length === 0) {
    res.json({ data: [] });
    return;
  }

  const isStaff = STAFF_ROLES.includes(user.role as any);

  const conditions = [
    isNull(applicationsTable.deletedAt),
    isNotNull(applicationStageDocumentsTable.validUntil),
    inArray(applicationStageDocumentsTable.stage, expiryStageKeys),
  ];

  if (user.role === "student") {
    const [studentRec] = await db.select().from(studentsTable).where(eq(studentsTable.userId, user.id));
    if (!studentRec) { res.json({ data: [] }); return; }
    conditions.push(eq(applicationsTable.studentId, studentRec.id));
  } else if (isAgentRole(user.role)) {
    const visibleIds = await getAgentVisibleIds(user.id, user.role);
    if (visibleIds.length === 0) { res.json({ data: [] }); return; }
    conditions.push(inArray(applicationsTable.agentId, visibleIds));
  } else if (!isStaff) {
    res.json({ data: [] });
    return;
  }

  const rows = await db.select({
    docId: applicationStageDocumentsTable.id,
    applicationId: applicationsTable.id,
    stage: applicationStageDocumentsTable.stage,
    fileName: applicationStageDocumentsTable.fileName,
    validUntil: applicationStageDocumentsTable.validUntil,
    studentFirstName: studentsTable.firstName,
    studentLastName: studentsTable.lastName,
    universityName: applicationsTable.universityName,
    programName: applicationsTable.programName,
  })
    .from(applicationStageDocumentsTable)
    .innerJoin(applicationsTable, eq(applicationStageDocumentsTable.applicationId, applicationsTable.id))
    .leftJoin(studentsTable, eq(applicationsTable.studentId, studentsTable.id))
    .where(and(...conditions))
    .orderBy(applicationStageDocumentsTable.validUntil);

  const now = Date.now();
  const data = rows
    .map(r => {
      const validUntil = r.validUntil ? new Date(r.validUntil) : null;
      const daysLeft = validUntil ? Math.ceil((validUntil.getTime() - now) / (1000 * 60 * 60 * 24)) : null;
      return { ...r, validUntil: validUntil?.toISOString() || null, daysLeft };
    })
    .filter(r => r.daysLeft !== null && r.daysLeft > -7)
    .slice(0, 50);

  res.json({ data });
});

router.post("/applications", requireAuth, requireRole(...STAFF_ROLES, ...AGENT_ROLES), requireAgentStaffPermission("applications"), async (req, res): Promise<void> => {
  try {
  const user = req.user!;
  const {
    studentId, stage = "inquiry", universityId, programId, agentId,
    universityName, country, programName, intake, level, instructionLanguage,
    deadline, tuitionFee, scholarship, notes, season, sandboxConversationId: requestedSandbox,
  } = req.body;
  const resolvedStudentId = positiveApplicationCommandId(studentId);
  const resolvedProgramId = programId == null || programId === "" ? null : positiveApplicationCommandId(programId);
  if (!resolvedStudentId || programId != null && programId !== "" && !resolvedProgramId) {
    res.status(400).json({ error: "Valid studentId and programId are required" }); return;
  }
  const sandboxConversationId = requestedSandbox == null ? null : positiveApplicationCommandId(requestedSandbox);
  let sandboxSetup: string | null = null;
  if (requestedSandbox != null) {
    if (!sandboxConversationId || !resolvedProgramId || stage !== "inquiry" || !canManageZernioSandbox(req)) {
      res.status(400).json({ error: "Invalid sandbox application" }); return;
    }
    const [linked] = await db.select({ metadata: conversationsTable.metadata })
      .from(conversationsTable).innerJoin(externalContactsTable, eq(externalContactsTable.id, conversationsTable.externalContactId))
      .where(and(eq(conversationsTable.id, sandboxConversationId), eq(externalContactsTable.studentId, resolvedStudentId)));
    sandboxSetup = sandboxInboxSetupId(linked?.metadata);
    if (!sandboxSetup) { res.status(404).json({ error: "No linked student in this sandbox conversation" }); return; }
  }
  const currentYear = await getCurrentSeason();
  let resolvedAgentId = agentId || null;
  if (isAgentRole(user.role)) {
    const [agentRec, visibleIds] = await Promise.all([
      getAgentRecord(user.id, user.role),
      getAgentVisibleIds(user.id, user.role),
    ]);
    if (!agentRec) {
      res.status(403).json({ error: "No agent record found" });
      return;
    }
    resolvedAgentId = agentRec.id;
    const [studentRec] = await db.select({ agentId: studentsTable.agentId }).from(studentsTable).where(eq(studentsTable.id, parseInt(studentId, 10)));
    if (!studentRec || !visibleIds.includes(studentRec.agentId!)) {
      res.status(403).json({ error: "Student not in your scope" });
      return;
    }
  }
  const studentAccess = await assertCanAccessStudent(req, resolvedStudentId);
  if (!studentAccess.ok) { res.status(studentAccess.status).json({error:studentAccess.error}); return; }
  const studentFull = studentAccess.student;
  const missingFields: string[] = [];
  if (!studentFull.firstName) missingFields.push("firstName");
  if (!studentFull.lastName) missingFields.push("lastName");
  if (!studentFull.email) missingFields.push("email");
  if (!studentFull.phone) missingFields.push("phone");
  if (!studentFull.nationality) missingFields.push("nationality");
  if (!studentFull.passportNumber) missingFields.push("passportNumber");
  if (missingFields.length > 0) {
    res.status(422).json({
      error: "Student is missing required information for application creation",
      missingFields,
    });
    return;
  }

  // A1 gate: block application creation when mandatory documents (program-level
  // OR degree-level) are missing for the student. Runs whenever a programId
  // OR a level is supplied — guards against applications created without a
  // photo, passport, or other degree-level required document even when no
  // specific program is selected yet.
  if (programId || level) {
    const studentIdNum = parseInt(String(studentId), 10);
    const docStatus = await checkMandatoryDocsForStudent(
      programId ? parseInt(String(programId), 10) : null,
      studentIdNum,
      level ? String(level) : null,
    );
    if (docStatus.missing.length > 0) {
      const missingDocLabels = docStatus.missing.map((type) => getDocLabel(type));
      res.status(422).json({
        error: `Mandatory student documents are missing for this application: ${missingDocLabels.join(", ")}`,
        code: "STUDENT_DOCS_REQUIRED",
        missingDocTypes: docStatus.missing,
        missingDocLabels,
      });
      return;
    }
  }

  const studentRec2 = studentFull;
  const studentFullName = `${studentRec2.firstName || ""} ${studentRec2.lastName || ""}`.trim();

  let observedProgramSnapshot: string | null = null;
  let observedInstitutionSnapshot: string | null = null;
  let snapshotTuitionFee = tuitionFee ? Number(tuitionFee) : null;
  let snapshotDiscountedFee: number | null = null;
  let snapshotScholarship = scholarship ? Number(scholarship) : null;
  let snapshotCommissionRate: number | null = null;
  let snapshotServiceFeeAmount: number | null = null;
  let snapshotApplicationFee: number | null = null;
  let snapshotEnrollmentFee: number | null = null;
  let snapshotDepositFee: number | null = null;
  let snapshotAdvancedFee: number | null = null;
  let snapshotLanguageFee: number | null = null;
  let snapshotCurrency = "USD";
  let snapshotProgramName = programName || null;
  let snapshotUniversityName = universityName || null;
  let snapshotCountry = country || null;
  let snapshotLevel: string | null = level || null;
  let snapshotLanguage: string | null = instructionLanguage || null;
  let snapshotIntake: string | null = resolveApplicationIntakeSnapshot(intake, null);
  let snapshotUniversityId = universityId || null;
  let isStateUniversity = false;

  if (programId) {
    const [prog] = await db.select().from(programsTable).where(eq(programsTable.id, parseInt(String(programId), 10)));
    if (prog) {
      observedProgramSnapshot = JSON.stringify(prog);
      const normalizedCurrency = normalizeCatalogCurrency(prog.currency);
      if (!normalizedCurrency) throw new ApplicationEligibilityError("PROGRAM_CURRENCY_REQUIRED");
      if (prog.quota != null) {
        const wonStages = await db.select({ key: pipelineStagesTable.key })
          .from(pipelineStagesTable)
          .where(and(eq(pipelineStagesTable.entityType, "application"), eq(pipelineStagesTable.variant, "won")));
        const wonKeys = wonStages.map(s => s.key);
        if (wonKeys.length > 0) {
          const currentYear = await getCurrentSeason();
          const [{ cnt }] = await db.select({ cnt: sql<number>`count(*)` })
            .from(applicationsTable)
            .where(and(
              eq(applicationsTable.programId, prog.id),
              eq(applicationsTable.season, season || currentYear),
              inArray(applicationsTable.stage, wonKeys),
              isNull(applicationsTable.deletedAt),
            ));
          if (Number(cnt) >= prog.quota) {
            res.status(422).json({
              error: `Program quota is full for this year (${prog.quota}/${prog.quota} enrolled)`,
              code: "QUOTA_FULL",
            });
            return;
          }
        }
      }

      snapshotTuitionFee = snapshotTuitionFee ?? prog.tuitionFee ?? null;
      snapshotDiscountedFee = (prog.discountedFee != null && !isNaN(Number(prog.discountedFee))) ? Number(prog.discountedFee) : null;
      snapshotScholarship = snapshotScholarship ?? prog.scholarship ?? null;
      snapshotCommissionRate = prog.commissionRate ?? null;
      snapshotServiceFeeAmount = prog.serviceFeeAmount ?? null;
      snapshotApplicationFee = prog.applicationFee ?? null;
      snapshotEnrollmentFee = prog.enrollmentFee ?? null;
      snapshotDepositFee = prog.depositFee ?? null;
      snapshotAdvancedFee = prog.advancedFee ?? null;
      snapshotLanguageFee = prog.languageFee ?? null;
      snapshotCurrency = normalizeCatalogCurrency(prog.currency)!;
      snapshotProgramName = prog.name;
      snapshotLevel = prog.degree || null;
      snapshotLanguage = prog.language || null;
      snapshotIntake = resolveApplicationIntakeSnapshot(snapshotIntake, prog.intakes);
      snapshotUniversityId = prog.universityId;

      if (prog.universityId) {
        const [uni] = await db.select().from(universitiesTable).where(eq(universitiesTable.id, prog.universityId));
        if (uni) {
          observedInstitutionSnapshot = JSON.stringify(uni);
          snapshotUniversityName = uni.name;
          snapshotCountry = uni.country || null;
          isStateUniversity = ["public", "state"].includes((uni.universityType ?? "").toLowerCase());
        }
      }
    }
  }

  // Final destination-aware intake gate. Unlike the generic required-document
  // configuration above, this also knows that e.g. SIT needs addressCity and
  // Topkapı needs its four core files. Safe values are recovered from existing
  // documents first; unresolved items block creation before an Inquiry row is
  // written.
  const admissionScope = { academicYear: season || currentYear, intake: snapshotIntake };
  const eligibilityPreview = await assessStudentApplicationEligibility(resolvedStudentId, resolvedProgramId, undefined, false, undefined, admissionScope);
  assertReviewableApplicationIntent(eligibilityPreview.assessment);
  const routedPreflight = await prepareRoutedPortalDraftPreflight({
    universityId: snapshotUniversityId ? Number(snapshotUniversityId) : null,
    universityName: snapshotUniversityName,
    draft: {
      studentId: parseInt(String(studentId), 10),
      programId: programId ? parseInt(String(programId), 10) : null,
      level: snapshotLevel,
      programName: snapshotProgramName,
      universityName: snapshotUniversityName,
    },
    actorUserId: req.user!.id,
    ip: req.ip,
  });
  if (
    eligibilityPreview.assessment.decision === "compatible" &&
    routedPreflight?.preflight.supported &&
    !routedPreflight.preflight.ready
  ) {
    res.status(422).json(buildPortalDraftPreflightError(routedPreflight));
    return;
  }

  // -------- Campaign price adjustment --------
  // If an active campaign matches this program's university and (when set)
  // the agent's country, apply its percentage to all snapshotted fees.
  // The result becomes the on-record price, so commission and service-fee
  // math automatically inherits the campaign price.
  let appliedCampaignId: number | null = null;
  let appliedCampaignName: string | null = null;
  let appliedCampaignType: string | null = null;
  let appliedCampaignPercent: number | null = null;
  if (snapshotUniversityId) {
    let campaignAgentCountry: string | null = null;
    if (resolvedAgentId) {
      const [ag] = await db.select({ country: agentsTable.country }).from(agentsTable).where(eq(agentsTable.id, resolvedAgentId));
      campaignAgentCountry = ag?.country || null;
    }
    const campaign = await findActiveCampaign(snapshotUniversityId, campaignAgentCountry);
    if (campaign) {
      const adjusted = applyCampaignToFees({
        tuitionFee: snapshotTuitionFee,
        discountedFee: snapshotDiscountedFee,
        serviceFeeAmount: snapshotServiceFeeAmount,
        applicationFee: snapshotApplicationFee,
        enrollmentFee: snapshotEnrollmentFee,
        depositFee: snapshotDepositFee,
        advancedFee: snapshotAdvancedFee,
        languageFee: snapshotLanguageFee,
      }, campaign);
      snapshotTuitionFee = adjusted.tuitionFee ?? null;
      snapshotDiscountedFee = adjusted.discountedFee ?? null;
      snapshotServiceFeeAmount = adjusted.serviceFeeAmount ?? null;
      snapshotApplicationFee = adjusted.applicationFee ?? null;
      snapshotEnrollmentFee = adjusted.enrollmentFee ?? null;
      snapshotDepositFee = adjusted.depositFee ?? null;
      snapshotAdvancedFee = adjusted.advancedFee ?? null;
      snapshotLanguageFee = adjusted.languageFee ?? null;
      appliedCampaignId = campaign.id;
      appliedCampaignName = campaign.name;
      appliedCampaignType = campaign.changeType;
      appliedCampaignPercent = Number(campaign.changePercent);
    }
  }
  // ------------------------------------------

  // studentFull already contains origin fields — no extra query needed
  const origin: OriginMeta = studentFull.originType
    ? { originType: studentFull.originType as any, originEntityType: studentFull.originEntityType, originEntityId: studentFull.originEntityId, originDisplayName: studentFull.originDisplayName }
    : await inferOriginFromUser(user);

  let inheritedBranchId: number | null;
  if (user.role === "super_admin") {
    inheritedBranchId = studentFull.branchId
      ?? (await resolveCreateBranchId(user.id, user.role, req.body.branchId ?? null, user));
  } else {
    const callerVisible = await getVisibleBranchIds(user.id, user.role, user);
    if (!isAgentRole(user.role) && callerVisible !== null && callerVisible.length === 0) {
      res.status(403).json({
        code: "USER_BRANCH_REQUIRED",
        error: "Your account is not assigned to a branch. Ask an administrator to assign your branch.",
      });
      return;
    }
    if (!isAgentRole(user.role) && callerVisible !== null && studentFull.branchId != null &&
        !callerVisible.includes(studentFull.branchId)) {
      res.status(403).json({
        code: "STUDENT_BRANCH_SCOPE_MISMATCH",
        error: "This student belongs to a branch outside your access scope.",
      });
      return;
    }
    inheritedBranchId = studentFull.branchId
      ?? (await resolveCreateBranchId(user.id, user.role, req.body.branchId ?? null, user));
    if (inheritedBranchId == null && !isAgentRole(user.role)) {
      res.status(403).json({ error: "No accessible branch — cannot create application" });
      return;
    }
  }
  const [app] = await db.transaction(async tx => {
    const [currentActor] = await tx.select({role:usersTable.role,isActive:usersTable.isActive,managingAgentId:usersTable.managingAgentId}).from(usersTable).where(eq(usersTable.id,user.id)).for("share");
    if (!currentActor?.isActive || currentActor.role !== user.role) throw Object.assign(new Error("Application actor authority changed"),{status:403});
    const [currentStudent] = await tx.select().from(studentsTable).where(eq(studentsTable.id,resolvedStudentId)).for("update");
    if (!currentStudent || currentStudent.deletedAt || ["userId","agentId","assignedToId","branchId"].some(key=>currentStudent[key as keyof typeof currentStudent] !== studentFull[key as keyof typeof studentFull])) throw Object.assign(new Error("Student assignment changed; refresh before applying"),{status:409});
    const currentAgencyId = await currentApplicationAgencyAuthority(tx,{id:user.id,role:currentActor.role,managingAgentId:currentActor.managingAgentId},currentStudent.agentId);
    if (isAgentRole(user.role) && currentAgencyId !== resolvedAgentId) throw Object.assign(new Error("Agency context changed; refresh before applying"),{status:409});
    if (resolvedProgramId) {
      const [currentProgram] = await tx.select().from(programsTable).where(eq(programsTable.id,resolvedProgramId)).for("share");
      if (!currentProgram || JSON.stringify(currentProgram) !== observedProgramSnapshot) throw Object.assign(new Error("Program details changed; refresh before applying"),{status:409});
      const [currentInstitution] = await tx.select().from(universitiesTable).where(eq(universitiesTable.id,currentProgram.universityId)).for("share");
      if (!currentInstitution || JSON.stringify(currentInstitution) !== observedInstitutionSnapshot) throw Object.assign(new Error("Institution details changed; refresh before applying"),{status:409});
    }
    const eligibility = await assessStudentApplicationEligibility(resolvedStudentId,resolvedProgramId,tx,true,undefined,admissionScope);
    assertReviewableApplicationIntent(eligibility.assessment);
    if (routedPreflight?.preflight.supported && !routedPreflight.preflight.ready) eligibility.assessment = {...eligibility.assessment,decision:"review_required",reasons:[...eligibility.assessment.reasons,{code:"portal_preflight_requires_review",outcome:"review"}]};
    const resolvedStage = eligibility.assessment.decision === "review_required" ? await applicationIntentStage(tx,"review_required") : stage;
    const settledIntake = eligibility.program?.publishedAdmission?.term ?? snapshotIntake;
    if (sandboxConversationId && sandboxSetup && resolvedProgramId) {
      const [linked] = await tx.select({ metadata: conversationsTable.metadata })
        .from(conversationsTable).innerJoin(externalContactsTable, eq(externalContactsTable.id, conversationsTable.externalContactId))
        .where(and(eq(conversationsTable.id, sandboxConversationId), eq(externalContactsTable.studentId, resolvedStudentId))).for("share");
      if (sandboxInboxSetupId(linked?.metadata) !== sandboxSetup) {
        throw Object.assign(new Error("Sandbox student match changed"), { status: 409 });
      }
      // The student lock above serializes retrying the same programme and intake.
      const [existing] = await tx.select().from(applicationsTable).where(and(
        eq(applicationsTable.studentId, resolvedStudentId), eq(applicationsTable.programId, resolvedProgramId),
        eq(applicationsTable.season, season || currentYear),
        sql`${applicationsTable.intake} IS NOT DISTINCT FROM ${settledIntake}`, isNull(applicationsTable.deletedAt),
      )).limit(1);
      if (existing) return [{ ...existing, alreadySaved: true as const }];
    }
  const [app] = await tx.insert(applicationsTable).values({
    branchId: inheritedBranchId,
    // Authenticated panel "New Application" create = staff/admin (also agents).
    createdSource: "staff",
    studentId, stage:resolvedStage,
    season: season || currentYear,
    universityId: snapshotUniversityId || null,
    programId: programId || null,
    agentId: resolvedAgentId,
    assignedToId: studentRec2?.assignedToId || null,
    universityName: snapshotUniversityName,
    country: snapshotCountry,
    programName: snapshotProgramName,
    intake: settledIntake,
    level: snapshotLevel,
    instructionLanguage: snapshotLanguage,
    deadline: deadline || null,
    tuitionFee: snapshotTuitionFee,
    discountedFee: snapshotDiscountedFee,
    scholarship: snapshotScholarship,
    commissionRate: snapshotCommissionRate,
    serviceFeeAmount: snapshotServiceFeeAmount,
    applicationFee: snapshotApplicationFee,
    enrollmentFee: snapshotEnrollmentFee,
    depositFee: snapshotDepositFee,
    advancedFee: snapshotAdvancedFee,
    languageFee: snapshotLanguageFee,
    currency: snapshotCurrency,
    notes: notes || null,
    campaignId: appliedCampaignId,
    campaignName: appliedCampaignName,
    campaignType: appliedCampaignType,
    campaignPercent: appliedCampaignPercent,
    ...origin,
    originStudentId: parseInt(studentId, 10),
  }).returning();

  const eligibilityReceipt = await recordApplicationEligibility(tx,{applicationId:app.id,studentId:resolvedStudentId,actorUserId:user.id,source:"staff_application",purpose:"creation",assessment:eligibility});

  // One transaction/one client: complete reconciliation before the next write.
  await syncApplicationFinance(app.id, tx);

    // Review intents never mark a student's journey as won/completed.
    await (async () => {
      if (eligibility.assessment.decision !== "compatible") return;
        const [appMadeStage] = await tx.select({ key: pipelineStagesTable.key })
          .from(pipelineStagesTable)
          .where(and(eq(pipelineStagesTable.entityType, "student"), eq(pipelineStagesTable.variant, "won")));
        if (appMadeStage) {
          const [stu] = await tx.select({ status: studentsTable.status }).from(studentsTable).where(eq(studentsTable.id, parseInt(studentId, 10)));
          if (stu && (stu.status === "active" || stu.status === "inactive")) {
            await tx.update(studentsTable).set({ status: appMadeStage.key }).where(eq(studentsTable.id, parseInt(studentId, 10)));
          }
        }
    })();

  await writeAuditInTransaction(tx, req.user!.id, "create_application", "application", app.id, { studentId }, req.ip);

  await enqueueLegacyNotification(tx, {
    actorUserId: req.user!.id,
    event: "application.created",
    title: "New Application Created",
    body: `A new application has been created for ${studentFullName || "a student"} — ${snapshotUniversityName || "University"} / ${snapshotProgramName || "Program"}.`,
    actionUrl: `/staff/applications/${app.id}`,
    icon: "FileText",
    templateVars: { studentName: studentFullName || "", universityName: snapshotUniversityName || "", programName: snapshotProgramName || "" },
    createdSource: app.createdSource,
  });

  await enqueueLegacyApplicationReconcile(tx, app.id, app.studentId, String(app.stage), req.user!.id);

    return [{...app,eligibility:eligibilityReceipt}];
  });

  res.status("alreadySaved" in app ? 200 : 201).json(app);
  } catch (error) {
    if (respondApplicationEligibilityProblem(res,error)) return;
    throw error;
  }
});

router.get("/applications/:id", requireAuth, requireAgentStaffPermission("applications"), async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  const [row] = await db
    .select({
      id: applicationsTable.id,
      studentId: applicationsTable.studentId,
      programId: applicationsTable.programId,
      universityId: applicationsTable.universityId,
      agentId: applicationsTable.agentId,
      assignedToId: applicationsTable.assignedToId,
      season: applicationsTable.season,
      stage: applicationsTable.stage,
      intake: resolvedApplicationIntakeSql().as("intake"),
      level: applicationsTable.level,
      instructionLanguage: applicationsTable.instructionLanguage,
      deadline: applicationsTable.deadline,
      programName: applicationsTable.programName,
      universityName: applicationsTable.universityName,
      universityApplicationId: applicationsTable.universityApplicationId,
      country: applicationsTable.country,
      tuitionFee: applicationsTable.tuitionFee,
      scholarship: applicationsTable.scholarship,
      notes: applicationsTable.notes,
      createdSource: applicationsTable.createdSource,
      createdAt: applicationsTable.createdAt,
      updatedAt: applicationsTable.updatedAt,
      studentFirstName: studentsTable.firstName,
      studentLastName: studentsTable.lastName,
      studentEmail: studentsTable.email,
      studentPhone: studentsTable.phone,
      studentHasPhoto: studentHasServablePhotoSql(),
      commissionAmount: commissionsTable.universityCommissionAmount,
      agentCommissionAmount: commissionsTable.agentCommissionAmount,
      subAgentCommissionAmount: commissionsTable.subAgentCommissionAmount,
      commissionStatus: commissionsTable.status,
      branchId: applicationsTable.branchId,
    })
    .from(applicationsTable)
    .leftJoin(studentsTable, eq(applicationsTable.studentId, studentsTable.id))
    .leftJoin(commissionsTable, eq(applicationsTable.id, commissionsTable.applicationId))
    .where(and(eq(applicationsTable.id, id), isNull(applicationsTable.deletedAt)));
  if (!row) { res.status(404).json({ error: "Application not found" }); return; }

  const user = req.user!;
  const isStaff = STAFF_ROLES.includes(user.role as any);
  const canExposeCommission = await canViewApplicationCommission(user);
  if (isStaff && !GLOBAL_APPLICATION_STAFF_ROLES.has(user.role)) {
    const visibleBranchIds = await getVisibleBranchIds(user.id, user.role, user);
    const [visibleRow] = await db
      .select({ id: applicationsTable.id })
      .from(applicationsTable)
      .leftJoin(studentsTable, eq(applicationsTable.studentId, studentsTable.id))
      .where(and(
        eq(applicationsTable.id, id),
        isNull(applicationsTable.deletedAt),
        applicationInStaffBranchScope(visibleBranchIds ?? []),
      ));
    if (!visibleRow) { res.status(404).json({ error: "Application not found" }); return; }
  }
  // Agent and student access checks remain below.
  if (!canExposeCommission) {
    (row as any).commissionAmount = null;
    (row as any).commissionStatus = null;
  } else if (isAgentRole(user.role)) {
    const agentRec = await getAgentRecord(user.id, user.role);
    const isSubAgentUser = user.role === "sub_agent" || !!agentRec?.parentAgentId;
    const agentNum = parseFloat(String((row as any).agentCommissionAmount ?? "0")) || 0;
    const subNum = parseFloat(String((row as any).subAgentCommissionAmount ?? "0")) || 0;
    if (isSubAgentUser) {
      (row as any).commissionAmount = (row as any).subAgentCommissionAmount;
    } else {
      (row as any).commissionAmount = (row as any).agentCommissionAmount == null ? null : String(agentNum - subNum);
    }
  } else {
    const uniNum = parseFloat(String(row.commissionAmount ?? "0")) || 0;
    const agentNum = parseFloat(String(row.agentCommissionAmount ?? "0")) || 0;
    (row as any).commissionAmount = row.commissionAmount == null ? null : String(uniNum - agentNum);
  }
  delete (row as any).agentCommissionAmount;
  delete (row as any).subAgentCommissionAmount;
  if (!isStaff) {
    if (user.role === "student") {
      const [studentRec] = await db.select().from(studentsTable).where(eq(studentsTable.userId, user.id));
      if (!studentRec || studentRec.id !== row.studentId) {
        res.status(403).json({ error: "Access denied" }); return;
      }
    } else if (isAgentRole(user.role)) {
      const visibleIds = await getAgentVisibleIds(user.id, user.role);
      if (!row.agentId || !visibleIds.includes(row.agentId)) {
        res.status(403).json({ error: "Access denied" }); return;
      }
    } else {
      res.status(403).json({ error: "Access denied" }); return;
    }
  }

  res.json(row);
});

router.patch("/applications/:id", requireAuth, requireRole(...STAFF_ROLES, ...AGENT_ROLES), requireAgentStaffPermission("applications"), async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  const user = req.user!;
  const isStaff = STAFF_ROLES.includes(user.role as any);
  const changesConcurrencySensitiveState = req.body.stage !== undefined || req.body.assignedToId !== undefined;
  const expectedUpdatedAtRaw = req.body.expectedUpdatedAt;
  let expectedUpdatedAt: Date | null = null;
  if (changesConcurrencySensitiveState) {
    if (typeof expectedUpdatedAtRaw !== "string") {
      res.status(428).json({
        error: "The current application version is required",
        code: "APPLICATION_VERSION_REQUIRED",
      });
      return;
    }
    expectedUpdatedAt = new Date(expectedUpdatedAtRaw);
    if (!Number.isFinite(expectedUpdatedAt.getTime()) || expectedUpdatedAt.toISOString() !== expectedUpdatedAtRaw) {
      res.status(400).json({ error: "expectedUpdatedAt must be a canonical ISO timestamp" });
      return;
    }
  }

  const isAdmin = (ADMIN_ROLES as readonly string[]).includes(user.role);
  const perms = isAdmin || !isStaff
    ? new Set<string>()
    : await getEffectivePermissionSet(user);
  const AGENT_PATCH_FIELDS: string[] = [];
  let allowedFields = isStaff ? [...APP_PATCH_FIELDS] : [...AGENT_PATCH_FIELDS];
  // Task #167 — admin-tier (super_admin/admin/manager) can always move stage.
  // Lower-tier staff and agents can move stage ONLY when the requested
  // transition matches a configured action on the application's current
  // stage AND the user passes that action's per-type permission gate
  // (governed transition). Arbitrary stage edits remain blocked.
  let stageGovernedAllowed = false;
  if (req.body.stage !== undefined) {
    const [currentApp] = await db.select({ stage: applicationsTable.stage })
      .from(applicationsTable)
      .where(and(eq(applicationsTable.id, id), isNull(applicationsTable.deletedAt)));
    if (currentApp) {
      const [stageRow] = await db.select({
        actions: pipelineStagesTable.actions,
        uploadPermissionLevel: pipelineStagesTable.uploadPermissionLevel,
        completionTargetStageId: pipelineStagesTable.missingDocsFulfilledTargetStageId,
      })
        .from(pipelineStagesTable)
        .where(and(eq(pipelineStagesTable.entityType, "application"), eq(pipelineStagesTable.key, currentApp.stage)));
      const actions = Array.isArray(stageRow?.actions) ? stageRow!.actions : [];
      const permLevel = stageRow?.uploadPermissionLevel || "none";
      const isAgent = isAgentRole(user.role);
      let completionTargetStageKey: string | null = null;
      if (stageRow?.completionTargetStageId) {
        const [completionTarget] = await db
          .select({ key: pipelineStagesTable.key })
          .from(pipelineStagesTable)
          .where(and(
            eq(pipelineStagesTable.entityType, "application"),
            eq(pipelineStagesTable.id, stageRow.completionTargetStageId),
          ));
        completionTargetStageKey = completionTarget?.key ?? null;
      }
      for (const act of actions as Array<{ type?: string; targetStageKey?: string | null }>) {
        if (!act) continue;
        const configuredTarget = completionTargetStageKey ?? act.targetStageKey ?? null;
        if (configuredTarget !== req.body.stage) continue;
        let ok = false;
        if (act.type === "upload") {
          ok = (
            (permLevel === "admin_only" && isAdmin) ||
            (permLevel === "staff_only" && isStaff) ||
            (permLevel === "staff_and_agent" && (isStaff || isAgent)) ||
            (permLevel === "everyone")
          );
        } else if (act.type === "download") {
          ok = isStaff || isAgent;
        } else if (act.type === "missing_docs") {
          ok = (
            (permLevel === "admin_only" && isAdmin) ||
            (permLevel === "staff_only" && isStaff) ||
            (permLevel === "staff_and_agent" && (isStaff || isAgent)) ||
            (permLevel === "everyone")
          );
        }
        if (ok) { stageGovernedAllowed = true; break; }
      }
    }
  }
  // Admin-tier (super_admin/admin/manager) can move stage freely as before.
  // Lower-tier staff regain stage write via the applications.change_stage
  // permission OR a governed action transition.
  if (!isAdmin && isStaff && !perms.has("applications.change_stage") && !stageGovernedAllowed) {
    allowedFields = allowedFields.filter(f => f !== "stage");
  }
  // Agents normally have no patch fields, but governed action transitions
  // need stage to be writable for them too — gated by the
  // applications.change_student_app_stage permission (Task #564 — replaces the
  // old agentCanChangeStudentAppStage Settings toggle).
  if (!isStaff && isAgentRole(user.role) && stageGovernedAllowed) {
    const agentPerms = await getEffectivePermissionSet(user);
    if (agentPerms.has("applications.change_student_app_stage")) {
      allowedFields = ["stage"];
    }
  }

  if (isStaff && !isAdmin && req.body.assignedToId !== undefined) {
    const [existingApp] = await db.select({ assignedToId: applicationsTable.assignedToId }).from(applicationsTable).where(and(eq(applicationsTable.id, id), isNull(applicationsTable.deletedAt)));
    if (!existingApp) { res.status(404).json({ error: "Application not found" }); return; }
    // Task #494: strict rule — non-admin may only change assignment when they ARE the current assignee.
    // Exception (Task #507): self-claim of an unassigned record is allowed.
    // Exception: users with records.change_assigned or applications.change_assigned may reassign any record.
    const isSelfClaim = existingApp.assignedToId === null && req.body.assignedToId === user.id;
    const canChangeAssigned = perms.has("records.change_assigned") || perms.has("applications.change_assigned");
    if (!isSelfClaim && !canChangeAssigned && existingApp.assignedToId !== user.id) {
      res.status(403).json({ error: "Only the current assignee or an admin can change assignment" });
      return;
    }
  }

  const updates: Record<string, unknown> = {};
  for (const key of allowedFields) {
    if (req.body[key] === undefined) continue;
    if (key === "universityApplicationId") {
      const parsed = parseUniversityApplicationId(req.body[key]);
      if (!parsed.ok) {
        res.status(400).json({ error: parsed.error, code: "INVALID_UNIVERSITY_APPLICATION_ID" });
        return;
      }
      updates[key] = parsed.value;
    } else {
      updates[key] = req.body[key];
    }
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
    updates.stage !== undefined
    && !(await canTransitionToPipelineStage("application", String(updates.stage), user.role))
  ) {
    res.status(403).json({
      error: "Your role cannot transition applications to this pipeline stage",
      code: "PIPELINE_STAGE_TRANSITION_FORBIDDEN",
    });
    return;
  }

  if (updates.stage && (await isStageFileUploadMandatory(updates.stage as string))) {
    const targetStage = updates.stage as string;
    const existingDocs = await db.select({ id: applicationStageDocumentsTable.id })
      .from(applicationStageDocumentsTable)
      .where(and(
        eq(applicationStageDocumentsTable.applicationId, id),
        eq(applicationStageDocumentsTable.stage, targetStage),
        eq(applicationStageDocumentsTable.isMissingDocNote, false),
      ));
    if (existingDocs.length === 0) {
      res.status(422).json({
        error: "Required documents must be uploaded before moving to this stage",
        code: "DOCS_REQUIRED",
        requiredStage: targetStage,
      });
      return;
    }
  }

  if (updates.stage === "documents_collected") {
    const [currentApp] = await db.select({
      programId: applicationsTable.programId,
      level: applicationsTable.level,
      studentId: applicationsTable.studentId,
    }).from(applicationsTable).where(and(eq(applicationsTable.id, id), isNull(applicationsTable.deletedAt)));

    if (currentApp?.studentId) {
      const { missing: missingDocTypes } = await checkMandatoryDocsForStudent(
        currentApp.programId,
        currentApp.studentId,
        currentApp.level,
      );

      if (missingDocTypes.length > 0) {
        const missingDocLabels = missingDocTypes.map((t) => getDocLabel(t));
        res.status(422).json({
          error: `Mandatory student documents are missing for this application's program: ${missingDocLabels.join(", ")}`,
          code: "STUDENT_DOCS_REQUIRED",
          missingDocTypes,
          missingDocLabels,
        });
        return;
      }
    }
  }

  // Task #269 — Stage document-request gating. Centralizes the document
  // request flow on the TARGET stage so it fires from EVERY stage-change
  // entry point (kanban drag, list, ApplicationDetail dropdown), not just a
  // source-stage action button. Two independent checks, only when the stage
  // actually changes:
  //   (1) Exit guard (DOCS_INCOMPLETE) — moving FORWARD out of a stage that
  //       still has unfulfilled document requests is blocked; the missing
  //       list is returned so the UI can clearly show what is outstanding.
  //   (2) Entry interceptor (DOC_SELECTION_REQUIRED) — entering a stage whose
  //       configured actions include a `missing_docs` action, when no requests
  //       have been recorded yet for this application+stage, is blocked so the
  //       UI can prompt staff to select which catalog/custom documents to
  //       request. Once selections are saved (POST .../missing-doc-notes), the
  //       retried PATCH passes this check and the move completes.
  if (updates.stage) {
    const targetStage = updates.stage as string;
    const [curRow] = await db.select({ stage: applicationsTable.stage, studentId: applicationsTable.studentId })
      .from(applicationsTable)
      .where(and(eq(applicationsTable.id, id), isNull(applicationsTable.deletedAt)));
    const currentStage = curRow?.stage;
    if (currentStage && currentStage !== targetStage) {
      const stageRowsAll = await db.select({
        key: pipelineStagesTable.key,
        sortOrder: pipelineStagesTable.sortOrder,
        actions: pipelineStagesTable.actions,
      })
        .from(pipelineStagesTable)
        .where(eq(pipelineStagesTable.entityType, "application"));
      const orderOf = new Map<string, number>();
      let targetActions: unknown[] = [];
      let currentActions: unknown[] = [];
      for (const s of stageRowsAll) {
        orderOf.set(s.key, s.sortOrder ?? 0);
        if (s.key === targetStage) targetActions = Array.isArray(s.actions) ? s.actions : [];
        if (s.key === currentStage) currentActions = Array.isArray(s.actions) ? s.actions : [];
      }
      const curOrder = orderOf.get(currentStage);
      const tgtOrder = orderOf.get(targetStage);
      const isForward = curOrder !== undefined && tgtOrder !== undefined && tgtOrder > curOrder;

      // (1) Exit guard.
      if (isForward) {
        const openReqs = await db.select({
          id: applicationStageDocumentsTable.id,
          fileName: applicationStageDocumentsTable.fileName,
          isCustom: applicationStageDocumentsTable.isCustom,
          note: applicationStageDocumentsTable.note,
          respondedAt: applicationStageDocumentsTable.respondedAt,
        })
          .from(applicationStageDocumentsTable)
          .where(and(
            eq(applicationStageDocumentsTable.applicationId, id),
            eq(applicationStageDocumentsTable.stage, currentStage),
            eq(applicationStageDocumentsTable.isMissingDocNote, true),
            isNull(applicationStageDocumentsTable.fulfilledAt),
          ));
        if (openReqs.length > 0) {
          res.status(422).json({
            error: "Bu aşamadaki belge talepleri tamamlanmadan ileri aşamaya geçilemez",
            code: "DOCS_INCOMPLETE",
            currentStage,
            missing: openReqs.map(r => ({
              id: r.id,
              documentType: r.isCustom ? null : r.fileName,
              customTitle: r.isCustom ? r.fileName : null,
              isCustom: r.isCustom,
              note: r.note,
              respondedAt: r.respondedAt,
            })),
          });
          return;
        }
      }

      // (2) Entry interceptor. The primary (new) model triggers off the
      //     TARGET stage's own `missing_docs` action. For backward
      //     compatibility with pipelines configured under the older
      //     source-stage model, also trigger when the CURRENT stage has a
      //     `missing_docs` action whose `targetStageKey` points at the stage
      //     being entered. In both cases requests are recorded against the
      //     target stage, keeping storage/checks consistent.
      type MdAction = { type?: string; requiredDocTypes?: unknown; label?: unknown; targetStageKey?: unknown };
      const mdAction =
        (targetActions as MdAction[]).find(a => a && a.type === "missing_docs")
        ?? (currentActions as MdAction[]).find(a => a && a.type === "missing_docs" && a.targetStageKey === targetStage)
        // Built-in "missing_docs" stage always triggers the document-request
        // dialog, even when no explicit missing_docs action is configured on it.
        // This matches the stage KEY, not just the action type.
        ?? (targetStage === "missing_docs" ? ({ type: "missing_docs", requiredDocTypes: [], label: null } as MdAction) : undefined);
      if (mdAction) {
        const [existingReq] = await db.select({ id: applicationStageDocumentsTable.id })
          .from(applicationStageDocumentsTable)
          .where(and(
            eq(applicationStageDocumentsTable.applicationId, id),
            eq(applicationStageDocumentsTable.stage, targetStage),
            eq(applicationStageDocumentsTable.isMissingDocNote, true),
          ))
          .limit(1);
        if (!existingReq) {
          const configuredTypes = Array.isArray(mdAction.requiredDocTypes)
            ? (mdAction.requiredDocTypes as unknown[]).filter((t): t is string => typeof t === "string")
            : [];
          // Always pre-select every configured doc type in the dialog,
          // regardless of what the student has already uploaded.  Staff can
          // deselect any they don't need.  Previously the list was filtered
          // through findMissingMandatoryTypes, which caused all checkboxes to
          // appear empty (or the dialog to be skipped entirely) when the student
          // already had matching documents on file.
          const suggestedDocTypes: string[] = configuredTypes;
          res.status(422).json({
            error: "Bu aşamaya geçmeden önce talep edilecek belgeleri seçin",
            code: "DOC_SELECTION_REQUIRED",
            requiredStage: targetStage,
            suggestedDocTypes,
            actionLabel: typeof mdAction.label === "string" ? mdAction.label : null,
          });
          return;
        }
      }
    }
  }

  const [preUpdateApp] = await db.select({
    assignedToId: applicationsTable.assignedToId,
    agentId: applicationsTable.agentId,
    branchId: applicationsTable.branchId,
    universityApplicationId: applicationsTable.universityApplicationId,
    updatedAt: applicationsTable.updatedAt,
    exactUpdatedAt: sql<string>`${applicationsTable.updatedAt}::text`,
  }).from(applicationsTable).where(and(eq(applicationsTable.id, id), isNull(applicationsTable.deletedAt)));

  // KURAL 1: non-admin staff cannot update agent-sourced applications
  // unless they have records.view_others (Task #494) — within branch scope only
  if (isAgentSourcedAndBlockedForStaff(user, preUpdateApp?.agentId ?? null) && !perms.has("records.view_others")) {
    res.status(404).json({ error: "Application not found" }); return;
  }
  if (perms.has("records.view_others") && !(await isInBranchScope(user.id, user.role, preUpdateApp?.branchId ?? null, user))) {
    res.status(404).json({ error: "Application not found" }); return;
  }

  const conditions = [eq(applicationsTable.id, id), isNull(applicationsTable.deletedAt)];
  if (!isStaff) {
    const visibleIds = await getAgentVisibleIds(user.id, user.role);
    if (visibleIds.length === 0) { res.status(403).json({ error: "No agent record found" }); return; }
    conditions.push(inArray(applicationsTable.agentId, visibleIds));
  }
  if (expectedUpdatedAt) {
    // JSON dates carry milliseconds; PostgreSQL defaults may carry microseconds.
    // Resolve the displayed version to the exact server-read timestamp, then
    // retain an exact atomic CAS. Never truncate the UPDATE predicate or retry
    // a stale client command with a newer version.
    const exactVersion = exactApplicationVersion(expectedUpdatedAt,preUpdateApp?.updatedAt,preUpdateApp?.exactUpdatedAt);
    conditions.push(sql`${applicationsTable.updatedAt} = ${exactVersion}::timestamptz`);
  }

  const lostCascadeTargets = updates.stage !== undefined
    ? await resolveLostCascadeTargets(String(updates.stage))
    : null;
  const lifecycleTargets = updates.stage !== undefined
    ? (lostCascadeTargets ?? await resolveConfiguredLostCascadeTargets())
    : null;
  const mappedStudentStage = updates.stage !== undefined && !lostCascadeTargets
    ? (await db.select({ mapped: pipelineStagesTable.mappedStudentStageKey })
        .from(pipelineStagesTable)
        .where(and(
          eq(pipelineStagesTable.entityType, "application"),
          eq(pipelineStagesTable.key, String(updates.stage)),
        )))[0]?.mapped ?? null
    : null;
  const appAssignmentChanged =
    Object.prototype.hasOwnProperty.call(updates, "assignedToId") &&
    preUpdateApp != null &&
    updates.assignedToId !== preUpdateApp.assignedToId;
  const canCascadeAssignment = appAssignmentChanged
    ? await userHasPermission({ id: req.user!.id, role: req.user!.role }, "records.cascade_assignment")
    : false;
  const auditChanges = updates.universityApplicationId !== undefined
    ? {
        ...updates,
        universityApplicationId: {
          from: preUpdateApp?.universityApplicationId ?? null,
          to: updates.universityApplicationId ?? null,
        },
      }
    : updates;
  const app = await db.transaction(async (tx) => {
        const [updatedApp] = await tx.update(applicationsTable).set(updates).where(and(...conditions)).returning();
        if (!updatedApp) return null;
        const newAssignedToId = typeof updatedApp.assignedToId === "number" ? updatedApp.assignedToId : null;
        if (appAssignmentChanged) await syncPassportRenewalTask(tx, updatedApp.id, newAssignedToId);
        if (appAssignmentChanged && (canCascadeAssignment || newAssignedToId !== null)) {
          await cascadeApplicationAssignment({
            applicationId: updatedApp.id,
            studentId: updatedApp.studentId,
            newAssignedToId,
            actorUserId: req.user!.id,
            ipAddress: req.ip,
            nullFillOnly: !canCascadeAssignment,
            throwOnError: true,
            executor: tx,
          });
        }
        if (updates.stage !== undefined && lifecycleTargets) {
          const lifecycleOpts = {
            applicationId: updatedApp.id,
            studentId: updatedApp.studentId,
            leadId: updatedApp.leadId ?? null,
            targets: lifecycleTargets,
            actorUserId: user.id,
            ipAddress: req.ip,
            executor: tx,
          };
          if (lostCascadeTargets) await cascadeApplicationLostStage(lifecycleOpts);
          else await restoreApplicationLostCascade(lifecycleOpts);
        }
        if (mappedStudentStage) {
          await tx.update(studentsTable).set({ status: mappedStudentStage })
            .where(and(eq(studentsTable.id, updatedApp.studentId), isNull(studentsTable.deletedAt)));
          await tx.delete(lifecycleCascadeStateTable).where(and(
            eq(lifecycleCascadeStateTable.entityType, "student"),
            eq(lifecycleCascadeStateTable.entityId, updatedApp.studentId),
          ));
        }
        await tx.insert(auditLogsTable).values({
          userId: req.user!.id,
          action: "update_application",
          resource: "application",
          resourceId: id,
          changes: JSON.stringify(auditChanges),
          ipAddress: req.ip || null,
        });
        if (updates.stage !== undefined) {
          // Stage and its finance projection are one atomic command. If the
          // reconciliation fails, neither the stage nor the audit receipt is
          // committed; callers may safely retry with the same version.
          await syncApplicationFinance(updatedApp.id, tx);
        }
  if (updates.stage !== undefined) {
    const stageStr = String(updates.stage);
    const [stageMeta] = await tx.select({ label: pipelineStagesTable.label })
      .from(pipelineStagesTable)
      .where(and(
        eq(pipelineStagesTable.entityType, "application"),
        eq(pipelineStagesTable.key, stageStr),
      ))
      .limit(1);
    const stageLabel = stageMeta?.label?.trim() || stageStr;
    const [studentRec3] = await tx.select({ firstName: studentsTable.firstName, lastName: studentsTable.lastName, userId: studentsTable.userId }).from(studentsTable).where(eq(studentsTable.id, updatedApp.studentId));
    const sName3 = studentRec3 ? `${studentRec3.firstName || ""} ${studentRec3.lastName || ""}`.trim() : "";
    const recipientIds: number[] = [];
    // Agent-owned applications fan out to the owning agent and its active
    // agency/sub-agent staff chain. This keeps status changes visible to the
    // responsible agency without leaking them to sibling tenants.
    if (updatedApp.agentId) {
      const agentRecipients = await getAgentNotificationRecipientIds(updatedApp.agentId);
      for (const recipientId of agentRecipients) {
        if (!recipientIds.includes(recipientId)) recipientIds.push(recipientId);
      }
    } else if (studentRec3?.userId) {
      recipientIds.push(studentRec3.userId);
    }
    if (updatedApp.assignedToId && !recipientIds.includes(updatedApp.assignedToId)) recipientIds.push(updatedApp.assignedToId);

    await enqueueLegacyNotification(tx, {
      actorUserId: req.user!.id,
      event: "application.stage_changed",
      title: "Application Status Changed",
      body: `Application for ${sName3 || "student"} — ${updatedApp.universityName || "University"} has moved to "${stageLabel}".`,
      actionUrl: `/staff/applications/${updatedApp.id}`,
      icon: "ArrowRight",
      recipientUserIds: recipientIds.length > 0 ? recipientIds : undefined,
      templateVars: { studentName: sName3, universityName: updatedApp.universityName || "", programName: updatedApp.programName || "", newStage: stageLabel, newStageKey: stageStr },
      data: { applicationId: updatedApp.id, stage: stageStr, stageLabel },
      createdSource: updatedApp.createdSource,
    });
  }

  if (updates.assignedToId && preUpdateApp && updates.assignedToId !== preUpdateApp.assignedToId) {
    const [studentRec4] = await tx.select({ firstName: studentsTable.firstName, lastName: studentsTable.lastName }).from(studentsTable).where(eq(studentsTable.id, updatedApp.studentId));
    const sName4 = studentRec4 ? `${studentRec4.firstName || ""} ${studentRec4.lastName || ""}`.trim() : "student";
    await enqueueLegacyNotification(tx, {
    actorUserId: req.user!.id,
      event: "application.assigned",
      title: "Application Assigned to You",
      body: `Application for ${sName4} — ${updatedApp.universityName || "University"} has been assigned to you.`,
      actionUrl: `/staff/applications/${updatedApp.id}`,
      icon: "UserCheck",
      recipientUserIds: [updates.assignedToId as number],
      templateVars: { studentName: sName4, universityName: updatedApp.universityName || "", programName: updatedApp.programName || "" },
      createdSource: updatedApp.createdSource,
    });
  }

  if (updates.agentId !== undefined && preUpdateApp && updates.agentId !== preUpdateApp.agentId) {
    const [studentRec5] = await tx.select({ firstName: studentsTable.firstName, lastName: studentsTable.lastName }).from(studentsTable).where(eq(studentsTable.id, updatedApp.studentId));
    const sName5 = studentRec5 ? `${studentRec5.firstName || ""} ${studentRec5.lastName || ""}`.trim() : "student";
    if (updates.agentId) {
      await enqueueLegacyNotification(tx, {
    actorUserId: req.user!.id,
        event: "application.agent_linked",
        title: "Application Linked to Agent",
        body: `Application for ${sName5} — ${updatedApp.universityName || "University"} has been linked to an agent.`,
        actionUrl: `/staff/applications/${updatedApp.id}`,
        icon: "Building2",
        recipientUserIds: updatedApp.assignedToId ? [updatedApp.assignedToId] : undefined,
        templateVars: { studentName: sName5, universityName: updatedApp.universityName || "" },
        createdSource: updatedApp.createdSource,
      });
    } else {
      await enqueueLegacyNotification(tx, {
    actorUserId: req.user!.id,
        event: "application.agent_unlinked",
        title: "Application Unlinked from Agent",
        body: `Application for ${sName5} — ${updatedApp.universityName || "University"} has been unlinked from their agent.`,
        actionUrl: `/staff/applications/${updatedApp.id}`,
        icon: "Unlink",
        recipientUserIds: updatedApp.assignedToId ? [updatedApp.assignedToId] : undefined,
        templateVars: { studentName: sName5, universityName: updatedApp.universityName || "" },
        createdSource: updatedApp.createdSource,
      });
    }
  }


        if (updates.stage !== undefined) await enqueueLegacyApplicationReconcile(tx,updatedApp.id,updatedApp.studentId,String(updatedApp.stage),req.user!.id);
        return updatedApp;
      });
  if (!app) {
    if (expectedUpdatedAt) {
      const [current] = await db.select({ updatedAt: applicationsTable.updatedAt })
        .from(applicationsTable)
        .where(and(...conditions.slice(0, -1)));
      if (current) {
        res.status(409).json({
          error: "Application changed after this screen was loaded. Refresh and review the latest values.",
          code: "APPLICATION_VERSION_CONFLICT",
          currentUpdatedAt: current.updatedAt.toISOString(),
        });
        return;
      }
    }
    res.status(404).json({ error: "Application not found" }); return;
  }

  try {
  if (updates.stage !== undefined) {
    const newStage = updates.stage as string;
    const [commStatus, sfStatus] = await Promise.all([
      getCommissionFinanceStatus(newStage),
      getServiceFeeFinanceStatus(newStage),
    ]);

    const toNum = (v: any) => parseFloat(String(v ?? 0)) || 0;

    const [existingComms, existingSFs] = await Promise.all([
      db.select().from(commissionsTable).where(eq(commissionsTable.applicationId, id)),
      db.select().from(serviceFeesTable).where(eq(serviceFeesTable.applicationId, id)),
    ]);
    if (existingComms.length === 0 && commStatus !== "excluded") {
      const [studentRec] = await db.select({ firstName: studentsTable.firstName, lastName: studentsTable.lastName }).from(studentsTable).where(eq(studentsTable.id, app.studentId));
      const sName = studentRec ? `${studentRec.firstName || ""} ${studentRec.lastName || ""}`.trim() : null;
      const baseFee = (app.discountedFee != null && !isNaN(app.discountedFee))
        ? app.discountedFee : app.tuitionFee;
      const uCommAmt = baseFee && app.commissionRate ? (baseFee * app.commissionRate) / 100 : 0;
      const agentComm = await resolveAgentCommission(app.agentId, uCommAmt);
      await db.insert(commissionsTable).values({
        applicationId: id, studentId: app.studentId, agentId: agentComm.agentId,
        studentName: sName, universityName: app.universityName || null,
        programName: app.programName || null, season: app.season || (await getCurrentSeason()),
        currency: app.currency || "USD", status: commStatus,
        programFee: baseFee ? String(baseFee) : null,
        universityCommissionRate: app.commissionRate ? String(app.commissionRate) : null,
        universityCommissionAmount: uCommAmt > 0 ? String(uCommAmt) : null,
        agentCommissionRate: agentComm.agentCommissionRate,
        agentCommissionAmount: agentComm.agentCommissionAmount,
        subAgentId: agentComm.subAgentId,
        subAgentCommissionRate: agentComm.subAgentCommissionRate,
        subAgentCommissionAmount: agentComm.subAgentCommissionAmount,
        ...(commStatus === "confirmed" ? { confirmedAt: new Date() } : {}),
      });
    }
    for (const comm of existingComms) {
      if (commStatus === "excluded") {
        if (!["collected_partial", "collected_full", "settled"].includes(comm.status)) {
          await db.update(commissionsTable).set({ status: "excluded" }).where(eq(commissionsTable.id, comm.id));
        }
      } else if (commStatus === "confirmed") {
        if (comm.status === "potential" || comm.status === "excluded") {
          await db.update(commissionsTable).set({ status: "confirmed", confirmedAt: new Date() }).where(eq(commissionsTable.id, comm.id));
        }
      } else {
        if (comm.status === "confirmed" && toNum(comm.universityCollected) <= 0) {
          await db.update(commissionsTable).set({ status: "potential", confirmedAt: null }).where(eq(commissionsTable.id, comm.id));
        }
        if (comm.status === "excluded") {
          await db.update(commissionsTable).set({ status: "potential" }).where(eq(commissionsTable.id, comm.id));
        }
      }
    }

    if (existingSFs.length === 0 && sfStatus !== "excluded") {
      const [studentRec] = existingComms.length > 0 ? [null] : await db.select({ firstName: studentsTable.firstName, lastName: studentsTable.lastName }).from(studentsTable).where(eq(studentsTable.id, app.studentId));
      const sName2 = studentRec ? `${studentRec.firstName || ""} ${studentRec.lastName || ""}`.trim() : (existingComms[0]?.studentName || null);
      const sfAmt = app.serviceFeeAmount ? String(app.serviceFeeAmount) : "0";
      const sfHalf = app.serviceFeeAmount ? String(app.serviceFeeAmount / 2) : null;
      await db.insert(serviceFeesTable).values({
        applicationId: id, studentId: app.studentId, agentId: app.agentId,
        studentName: sName2, universityName: app.universityName || null,
        season: app.season || (await getCurrentSeason()),
        currency: app.currency || "USD",
        totalAmount: sfAmt,
        firstInstallmentAmount: sfHalf,
        secondInstallmentAmount: sfHalf,
        financeStatus: sfStatus, status: "pending",
      });
    }
    for (const sf of existingSFs) {
      const hasPaid = !!sf.firstInstallmentPaidAt || !!sf.secondInstallmentPaidAt;
      if (sfStatus === "excluded") {
        if (!hasPaid) {
          await db.update(serviceFeesTable).set({ financeStatus: "excluded" }).where(eq(serviceFeesTable.id, sf.id));
        }
      } else if (sfStatus === "confirmed") {
        await db.update(serviceFeesTable).set({ financeStatus: "confirmed" }).where(eq(serviceFeesTable.id, sf.id));
      } else {
        if ((sf.financeStatus === "excluded" || sf.financeStatus === "confirmed") && !hasPaid) {
          await db.update(serviceFeesTable).set({ financeStatus: "potential" }).where(eq(serviceFeesTable.id, sf.id));
        }
      }
    }
  }
  } catch (error) {
    // The canonical finance projection committed atomically with the stage
    // above. This compatibility reconciliation is temporary and must never
    // turn an already-committed command into a misleading HTTP failure.
    console.error("[applications] post-commit legacy finance reconciliation failed", {
      applicationId: id,
      message: error instanceof Error ? error.message : "unknown_error",
    });
  }

  if (updates.stage !== undefined) {
    const cancelSiblings = await shouldAutoCancelSiblings(String(updates.stage));
    if (cancelSiblings) {
      await autoCancelSiblingApplications(id, app.studentId);
    }

    if (mappedStudentStage) {
      console.log(`[APPLICATIONS] Stage '${updates.stage}' mapped student #${app.studentId} → status='${mappedStudentStage}'`);
    }
  }

  res.json(app);
});

router.post("/applications/bulk-action", requireAuth, requireRole(...STAFF_ROLES), async (req, res): Promise<void> => {
  const user = req.user!;
  const isAdmin = (ADMIN_ROLES as readonly string[]).includes(user.role);
  const { ids, action, assignedToId, stage } = req.body;
  if (!Array.isArray(ids) || ids.length === 0) { res.status(400).json({ error: "ids required" }); return; }
  if (ids.length > 500) { res.status(413).json({ error: "A maximum of 500 applications can be changed at once", code: "BULK_APPLICATION_LIMIT" }); return; }
  if (!["delete", "assign", "move", "run_portal_automation"].includes(action)) { res.status(400).json({ error: "Invalid action" }); return; }
  // Task #494: non-admin may only bulk-assign their own records; delete/move remain admin-only.
  // run_portal_automation is staff-accessible (same gate as the rest of the Applications
  // list bulk toolbar) — it only enqueues portal_submissions rows, it never deletes/moves data.
  if (!isAdmin && !["assign", "run_portal_automation"].includes(action)) {
    res.status(403).json({ error: "Only admins can bulk delete or move applications" }); return;
  }
  const numericIds = [...new Set(ids.map(Number).filter((n: number) => Number.isInteger(n) && n > 0))];
  if (numericIds.length === 0) { res.status(400).json({ error: "valid ids required" }); return; }
  const branchIds = GLOBAL_APPLICATION_STAFF_ROLES.has(user.role)
    ? null : await getVisibleBranchIds(user.id, user.role, user);
  const selectionScope = and(
    inArray(applicationsTable.id, numericIds), isNull(applicationsTable.deletedAt),
    branchIds === null ? undefined : applicationInStaffBranchScope(branchIds),
  );
  let updated = 0;
  if (action === "delete") {
    updated = await db.transaction(async (tx) => {
      const existing = await tx.select({ id: applicationsTable.id }).from(applicationsTable)
        .where(selectionScope).orderBy(asc(applicationsTable.id)).for("update");
      const liveIds = existing.map(r => r.id);
      if (!liveIds.length) return 0;
      const count = await softDelete(applicationsTable, liveIds, { actorUserId: user.id, tx });
      if (liveIds.length > 0) {
        // documents lacks deletedBy; cascade soft-delete with deletedAt only.
        await tx.update(documentsTable).set({ deletedAt: new Date() }).where(and(inArray(documentsTable.applicationId, liveIds), isNull(documentsTable.deletedAt)));
        await tx.insert(auditLogsTable).values(liveIds.map(applicationId => ({
          userId: user.id,
          action: "delete_application",
          resource: "application",
          resourceId: applicationId,
          changes: JSON.stringify({ soft: true, bulk: true }),
          ipAddress: req.ip || null,
        })));
      }
      return count;
    });
  } else if (action === "assign" && assignedToId !== undefined) {
    const newAssignedToId = assignedToId ? Number(assignedToId) : null;
    const canCascadeApps = await userHasPermission(user, "records.cascade_assignment");
    updated = await db.transaction(async (tx) => {
      const affectedApps = await tx.update(applicationsTable).set({ assignedToId: newAssignedToId, updatedAt: new Date() })
        .where(and(selectionScope, isAdmin ? undefined : eq(applicationsTable.assignedToId, user.id)))
        .returning({ id: applicationsTable.id, studentId: applicationsTable.studentId });
      if (!affectedApps.length) return 0;
      for (const app of affectedApps) await syncPassportRenewalTask(tx, app.id, newAssignedToId);
      const firstByStudent = new Map<number, number>();
      for (const app of affectedApps) if (!firstByStudent.has(app.studentId)) firstByStudent.set(app.studentId, app.id);
      for (const [studentId, applicationId] of firstByStudent) {
        if (canCascadeApps || newAssignedToId !== null) {
          await cascadeApplicationAssignment({
            applicationId,
            studentId,
            newAssignedToId,
            actorUserId: user.id,
            ipAddress: req.ip,
            nullFillOnly: !canCascadeApps,
            visibleBranchIds: branchIds,
            throwOnError: true,
            executor: tx,
          });
        }
      }
      await tx.insert(auditLogsTable).values({
        userId: user.id,
        action: "bulk_assign_applications",
        resource: "application",
        changes: JSON.stringify({ ids: affectedApps.map(app => app.id), assignedToId: newAssignedToId }),
        ipAddress: req.ip || null,
      });
      return affectedApps.length;
    });
  } else if (action === "move" && stage) {
    if (!(await canTransitionToPipelineStage("application", String(stage), user.role))) {
      res.status(403).json({
        error: "Your role cannot transition applications to this pipeline stage",
        code: "PIPELINE_STAGE_TRANSITION_FORBIDDEN",
      });
      return;
    }
    const allApps = await db.select({
      ...getTableColumns(applicationsTable), writeVersion: sql<string>`${applicationsTable.updatedAt}::text`,
    }).from(applicationsTable).where(selectionScope);
    // Task #269 — bulk move cannot prompt a per-application document
    // selection modal, so it instead SKIPS any application that would need
    // one (target stage has a missing_docs action with no requests yet) or
    // that has incomplete document requests on its current stage (forward
    // move). Skipped applications are reported back so the UI can surface
    // them; the rest move normally.
    const stageRowsAll = await db.select({
      key: pipelineStagesTable.key,
      sortOrder: pipelineStagesTable.sortOrder,
      actions: pipelineStagesTable.actions,
      mappedStudentStageKey: pipelineStagesTable.mappedStudentStageKey,
    })
      .from(pipelineStagesTable)
      .where(eq(pipelineStagesTable.entityType, "application"));
    const orderOf = new Map<string, number>();
    let targetActions: unknown[] = [];
    let targetMappedStudentStage: string | null = null;
    for (const s of stageRowsAll) {
      orderOf.set(s.key, s.sortOrder ?? 0);
      if (s.key === String(stage)) {
        targetActions = Array.isArray(s.actions) ? s.actions : [];
        targetMappedStudentStage = s.mappedStudentStageKey ?? null;
      }
    }
    const targetHasMissingDocs = (targetActions as Array<{ type?: string }>).some(a => a && a.type === "missing_docs");
    const tgtOrder = orderOf.get(String(stage));
    const visibleIds = new Set(allApps.map(app => app.id));
    const bulkSkipped = numericIds.filter(id => !visibleIds.has(id)).map(id => ({ id, reason: "UNAVAILABLE" }));
    const apps: typeof allApps = [];
    for (const app of allApps) {
      if (app.stage === stage) { bulkSkipped.push({ id: app.id, reason: "STAGE_UNCHANGED" }); continue; }
      const curOrder = orderOf.get(app.stage);
      const isForward = curOrder !== undefined && tgtOrder !== undefined && tgtOrder > curOrder;
      if (isForward) {
        const [openReq] = await db.select({ id: applicationStageDocumentsTable.id })
          .from(applicationStageDocumentsTable)
          .where(and(
            eq(applicationStageDocumentsTable.applicationId, app.id),
            eq(applicationStageDocumentsTable.stage, app.stage),
            eq(applicationStageDocumentsTable.isMissingDocNote, true),
            isNull(applicationStageDocumentsTable.fulfilledAt),
          ))
          .limit(1);
        if (openReq) { bulkSkipped.push({ id: app.id, reason: "DOCS_INCOMPLETE" }); continue; }
      }
      if (targetHasMissingDocs) {
        const [existingReq] = await db.select({ id: applicationStageDocumentsTable.id })
          .from(applicationStageDocumentsTable)
          .where(and(
            eq(applicationStageDocumentsTable.applicationId, app.id),
            eq(applicationStageDocumentsTable.stage, String(stage)),
            eq(applicationStageDocumentsTable.isMissingDocNote, true),
          ))
          .limit(1);
        if (!existingReq) { bulkSkipped.push({ id: app.id, reason: "DOC_SELECTION_REQUIRED" }); continue; }
      }
      apps.push(app);
    }
    // Hoisted out of the per-app loop: one DB roundtrip vs N when bulk-moving.
    const fallbackSeason = await getCurrentSeason();
    const lostCascadeTargets = await resolveLostCascadeTargets(String(stage));
    const lifecycleTargets = lostCascadeTargets ?? await resolveConfiguredLostCascadeTargets();
    const mappedStudentStage = lostCascadeTargets ? null : targetMappedStudentStage;
    for (const app of apps) {
      const moved = await db.transaction(async (tx) => {
        const [saved] = await tx.update(applicationsTable).set({ stage, updatedAt: new Date() })
          .where(and(selectionScope, eq(applicationsTable.id, app.id), sql`${applicationsTable.updatedAt} = ${app.writeVersion}::timestamp`))
          .returning({ id: applicationsTable.id });
        if (!saved) return false;
        if (lifecycleTargets) {
          const lifecycleOpts = {
            applicationId: app.id,
            studentId: app.studentId,
            leadId: app.leadId ?? null,
            targets: lifecycleTargets,
            actorUserId: user.id,
            ipAddress: req.ip,
            executor: tx,
          };
          if (lostCascadeTargets) await cascadeApplicationLostStage(lifecycleOpts);
          else await restoreApplicationLostCascade(lifecycleOpts);
        }
        if (mappedStudentStage) {
          await tx.update(studentsTable).set({ status: mappedStudentStage })
            .where(and(eq(studentsTable.id, app.studentId), isNull(studentsTable.deletedAt)));
          await tx.delete(lifecycleCascadeStateTable).where(and(
            eq(lifecycleCascadeStateTable.entityType, "student"),
            eq(lifecycleCascadeStateTable.entityId, app.studentId),
          ));
        }
        await tx.insert(auditLogsTable).values({
          userId: req.user!.id,
          action: "bulk_move_application",
          resource: "application",
          resourceId: app.id,
          changes: JSON.stringify({ stage }),
          ipAddress: req.ip || null,
        });
        // Keep the canonical finance projection in the same command boundary
        // as the bulk stage mutation and its audit receipt. A reconciliation
        // failure therefore rolls the application stage back as well.
        await syncApplicationFinance(app.id, tx);
        return true;
      });
      if (!moved) { bulkSkipped.push({ id: app.id, reason: "APPLICATION_CHANGED" }); continue; }
      const [commStatus, sfStatus] = await Promise.all([
        getCommissionFinanceStatus(stage),
        getServiceFeeFinanceStatus(stage),
      ]);
      const toNum = (v: any) => parseFloat(String(v ?? 0)) || 0;
      const [existingComms, existingSFs] = await Promise.all([
        db.select().from(commissionsTable).where(eq(commissionsTable.applicationId, app.id)),
        db.select().from(serviceFeesTable).where(eq(serviceFeesTable.applicationId, app.id)),
      ]);
      if (existingComms.length === 0 && commStatus !== "excluded") {
        const [studentRec] = await db.select({ firstName: studentsTable.firstName, lastName: studentsTable.lastName }).from(studentsTable).where(eq(studentsTable.id, app.studentId));
        const sName = studentRec ? `${studentRec.firstName || ""} ${studentRec.lastName || ""}`.trim() : null;
        const baseFee = (app.discountedFee != null && !isNaN(app.discountedFee)) ? app.discountedFee : app.tuitionFee;
        const uCommAmt = baseFee && app.commissionRate ? (baseFee * app.commissionRate) / 100 : 0;
        const agentComm = await resolveAgentCommission(app.agentId, uCommAmt);
        await db.insert(commissionsTable).values({
          applicationId: app.id, studentId: app.studentId, agentId: agentComm.agentId,
          studentName: sName, universityName: app.universityName || null,
          programName: app.programName || null, season: app.season || fallbackSeason,
          currency: app.currency || "USD", status: commStatus,
          programFee: baseFee ? String(baseFee) : null,
          universityCommissionRate: app.commissionRate ? String(app.commissionRate) : null,
          universityCommissionAmount: uCommAmt > 0 ? String(uCommAmt) : null,
          agentCommissionRate: agentComm.agentCommissionRate,
          agentCommissionAmount: agentComm.agentCommissionAmount,
          subAgentId: agentComm.subAgentId,
          subAgentCommissionRate: agentComm.subAgentCommissionRate,
          subAgentCommissionAmount: agentComm.subAgentCommissionAmount,
          ...(commStatus === "confirmed" ? { confirmedAt: new Date() } : {}),
        });
      }
      for (const comm of existingComms) {
        if (commStatus === "excluded") {
          if (!["collected_partial", "collected_full", "settled"].includes(comm.status)) {
            await db.update(commissionsTable).set({ status: "excluded" }).where(eq(commissionsTable.id, comm.id));
          }
        } else if (commStatus === "confirmed") {
          if (comm.status === "potential" || comm.status === "excluded") {
            await db.update(commissionsTable).set({ status: "confirmed", confirmedAt: new Date() }).where(eq(commissionsTable.id, comm.id));
          }
        } else {
          if (comm.status === "confirmed" && toNum(comm.universityCollected) <= 0) {
            await db.update(commissionsTable).set({ status: "potential", confirmedAt: null }).where(eq(commissionsTable.id, comm.id));
          }
          if (comm.status === "excluded") {
            await db.update(commissionsTable).set({ status: "potential" }).where(eq(commissionsTable.id, comm.id));
          }
        }
      }
      if (existingSFs.length === 0 && sfStatus !== "excluded") {
        const [studentRec2] = existingComms.length > 0 ? [null] : await db.select({ firstName: studentsTable.firstName, lastName: studentsTable.lastName }).from(studentsTable).where(eq(studentsTable.id, app.studentId));
        const sName2 = studentRec2 ? `${studentRec2.firstName || ""} ${studentRec2.lastName || ""}`.trim() : (existingComms[0]?.studentName || null);
        const sfAmt = app.serviceFeeAmount ? String(app.serviceFeeAmount) : "0";
        const sfHalf = app.serviceFeeAmount ? String(app.serviceFeeAmount / 2) : null;
        await db.insert(serviceFeesTable).values({
          applicationId: app.id, studentId: app.studentId, agentId: app.agentId,
          studentName: sName2, universityName: app.universityName || null,
          season: app.season || fallbackSeason,
          currency: app.currency || "USD",
          totalAmount: sfAmt,
          firstInstallmentAmount: sfHalf, secondInstallmentAmount: sfHalf,
          financeStatus: sfStatus, status: "pending",
        });
      }
      for (const sf of existingSFs) {
        const hasPaid = !!sf.firstInstallmentPaidAt || !!sf.secondInstallmentPaidAt;
        if (sfStatus === "excluded") {
          if (!hasPaid) await db.update(serviceFeesTable).set({ financeStatus: "excluded" }).where(eq(serviceFeesTable.id, sf.id));
        } else if (sfStatus === "confirmed") {
          await db.update(serviceFeesTable).set({ financeStatus: "confirmed" }).where(eq(serviceFeesTable.id, sf.id));
        } else {
          if ((sf.financeStatus === "excluded" || sf.financeStatus === "confirmed") && !hasPaid) {
            await db.update(serviceFeesTable).set({ financeStatus: "potential" }).where(eq(serviceFeesTable.id, sf.id));
          }
        }
      }
      const cancelSiblings = await shouldAutoCancelSiblings(stage);
      if (cancelSiblings) {
        await autoCancelSiblingApplications(app.id, app.studentId);
      }

      await maybeReconcileVisaApplication(app.id,user.id);
      updated++;
    }
    if (bulkSkipped.length > 0) {
      res.json({ success: true, updated, skipped: bulkSkipped });
      return;
    }
  } else if (action === "run_portal_automation") {
    // Bulk "Run" — enqueue selected applications into portal automation
    // (mode="real") by reusing the SAME enqueue loop as the admin Manual
    // Submit dialog. Never write new send logic here; only orchestrate it.
    const allowedRows = await db.select({ id: applicationsTable.id }).from(applicationsTable).where(selectionScope);
    const allowedIds = allowedRows.map(row => row.id);
    const { queued, skipped } = await enqueuePortalSubmissions({
      applicationIds: allowedIds,
      mode: "real",
      userId: user.id,
    });
    await logAudit(
      user.id,
      "bulk_run_portal_automation",
      "application",
      undefined,
      { ids: allowedIds, queued: queued.length, skipped: skipped.length, unavailable: numericIds.length - allowedIds.length },
      req.ip,
    );
    res.json({ success: true, queued, skipped });
    return;
  } else {
    res.status(400).json({ error: "Missing required fields for action" }); return;
  }
  res.json({ success: true, updated, skipped: numericIds.length - updated });
});

router.delete("/applications/:id", requireAuth, requireRole(...STAFF_ROLES), requireAgentStaffPermission("applications"), async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  const [existing] = await db
    .select({ id: applicationsTable.id, studentId: applicationsTable.studentId, agentId: applicationsTable.agentId })
    .from(applicationsTable)
    .where(and(eq(applicationsTable.id, id), isNull(applicationsTable.deletedAt)));
  if (!existing) { res.status(404).json({ error: "Application not found" }); return; }
  // KURAL 1: non-admin staff cannot delete agent-sourced applications
  if (isAgentSourcedAndBlockedForStaff(req.user!, existing.agentId)) {
    res.status(404).json({ error: "Application not found" }); return;
  }
  if (existing.studentId) {
    const access = await assertCanAccessStudent(req, existing.studentId);
    if (!access.ok) { res.status(access.status).json({ error: access.error }); return; }
  }
  // Soft-delete the application; cascade soft-delete on documents (which has
  // its own deletedAt). Notes and application_stage_documents are hidden via
  // the parent.deletedAt filter on listing endpoints (no orphan exposure).
  await db.transaction(async (tx) => {
    await softDelete(applicationsTable, [id], { actorUserId: req.user!.id, tx });
    await tx.update(documentsTable)
      .set({ deletedAt: sql`now()` })
      .where(and(eq(documentsTable.applicationId, id), isNull(documentsTable.deletedAt)));
    await tx.insert(auditLogsTable).values({
      userId: req.user!.id,
      action: "delete_application",
      resource: "application",
      resourceId: id,
      changes: JSON.stringify({ soft: true }),
      ipAddress: req.ip || null,
    });
  });
  res.sendStatus(204);
});

// Hard-delete (purge) — super_admin only. Permanently removes the row and all
// child rows. Use only when retention is no longer required.
router.post("/applications/:id/purge", requireAuth, requireRole("super_admin"), async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  if (isNaN(id)) { res.status(400).json({ error: "Invalid id" }); return; }
  const purged = await db.transaction(async (tx) => {
    const [existing] = await tx.select({ id: applicationsTable.id })
      .from(applicationsTable)
      .where(eq(applicationsTable.id, id))
      .for("update");
    if (!existing) return false;
    await tx.delete(notesTable).where(and(eq(notesTable.resourceId, id), eq(notesTable.resourceType, "application")));
    await tx.delete(documentsTable).where(eq(documentsTable.applicationId, id));
    await tx.delete(applicationStageDocumentsTable).where(eq(applicationStageDocumentsTable.applicationId, id));
    await tx.delete(applicationsTable).where(eq(applicationsTable.id, id));
    await tx.insert(auditLogsTable).values({
      userId: req.user!.id,
      action: "purge_application",
      resource: "application",
      resourceId: id,
      changes: JSON.stringify({ hard: true }),
      ipAddress: req.ip || null,
    });
    return true;
  });
  if (!purged) { res.status(404).json({ error: "Application not found" }); return; }
  res.json({ success: true });
});

router.get("/applications/:id/notes", requireAuth, requireRole(...STAFF_ROLES, ...AGENT_ROLES), requireAgentStaffPermission("applications"), async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  const { page = "1", limit = "50", internal } = req.query as Record<string, string>;
  const pageNum = Math.max(1, parseInt(page, 10));
  const limitNum = Math.min(200, Math.max(1, parseInt(limit, 10)));
  const offset = (pageNum - 1) * limitNum;

  // Notes follow the same read visibility as the application detail: staff
  // can read notes for every application, while agent permissions are still
  // enforced by the route's role/permission middleware.
  const [noteApp] = await db.select({ id: applicationsTable.id }).from(applicationsTable).where(and(eq(applicationsTable.id, id), isNull(applicationsTable.deletedAt)));
  if (!noteApp) { res.status(404).json({ error: "Application not found" }); return; }
  if (STAFF_ROLES.includes(req.user!.role as any) && !GLOBAL_APPLICATION_STAFF_ROLES.has(req.user!.role)) {
    const visibleBranchIds = await getVisibleBranchIds(req.user!.id, req.user!.role, req.user!);
    const [visibleRow] = await db
      .select({ id: applicationsTable.id })
      .from(applicationsTable)
      .leftJoin(studentsTable, eq(applicationsTable.studentId, studentsTable.id))
      .where(and(
        eq(applicationsTable.id, id),
        isNull(applicationsTable.deletedAt),
        applicationInStaffBranchScope(visibleBranchIds ?? []),
      ));
    if (!visibleRow) { res.status(404).json({ error: "Application not found" }); return; }
  }

  const isStaff = ["super_admin", "admin", "manager", "staff"].includes(req.user!.role);
  const conditions = [eq(notesTable.resourceId, id), eq(notesTable.resourceType, "application")];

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

router.post("/applications/:id/notes", requireAuth, requireRole(...STAFF_ROLES, ...AGENT_ROLES), requireAgentStaffPermission("applications"), async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  const { content, isInternal } = req.body;
  if (!content?.trim()) { res.status(400).json({ error: "content is required" }); return; }

  const isStaff = ["super_admin", "admin", "manager", "staff"].includes(req.user!.role);

  const [note] = await db.insert(notesTable).values({
    content: String(content).slice(0, 5000),
    authorId: req.user!.id,
    resourceType: "application",
    resourceId: id,
    isInternal: isStaff && isInternal === true,
  }).returning();

  const [app] = await db.select({
    assignedToId: applicationsTable.assignedToId,
    agentId: applicationsTable.agentId,
    studentId: applicationsTable.studentId,
  }).from(applicationsTable).where(eq(applicationsTable.id, id));

  if (app) {
    const recipientIds: number[] = [];
    if (app.assignedToId && app.assignedToId !== req.user!.id) {
      recipientIds.push(app.assignedToId);
    }
    // Private notes are restricted to the main account. They must never
    // notify an agent, sub-agent, or agent staff member.
    if (app.agentId && !(isStaff && isInternal === true)) {
      const agentRecipients = await getAgentNotificationRecipientIds(app.agentId);
      for (const recipientId of agentRecipients) {
        if (recipientId !== req.user!.id && !recipientIds.includes(recipientId)) {
          recipientIds.push(recipientId);
        }
      }
    }
    if (recipientIds.length > 0) {
      dispatchNotification({
    actorUserId: req.user!.id,
        event: "note.created",
        title: "New Note Added",
        body: `A note was added to application #${id}`,
        actionUrl: `/staff/applications/${id}`,
        recipientUserIds: recipientIds,
        data: { resourceType: "application", resourceId: id },
      });
    }
  }

  res.status(201).json({ ...note, authorName: `${req.user!.firstName || ""} ${req.user!.lastName || ""}`.trim() });
});

router.patch("/applications/:id/origin", requireAuth, requireRole("super_admin", "admin"), async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  if (isNaN(id)) { res.status(400).json({ error: "Invalid id" }); return; }
  const { originType, originEntityType, originEntityId, originDisplayName } = req.body;
  if (!originType || !["direct", "agent", "sub_agent"].includes(originType)) {
    res.status(400).json({ error: "originType must be direct, agent, or sub_agent" });
    return;
  }
  const [existing] = await db.select().from(applicationsTable).where(and(eq(applicationsTable.id, id), isNull(applicationsTable.deletedAt)));
  if (!existing) { res.status(404).json({ error: "Application not found" }); return; }

  const oldOrigin = { originType: existing.originType, originEntityType: existing.originEntityType, originEntityId: existing.originEntityId, originDisplayName: existing.originDisplayName };

  const [updated] = await db.transaction(async (tx) => {
    const [updated] = await tx.update(applicationsTable).set({
    originType,
    originEntityType: originEntityType || null,
    originEntityId: originEntityId || null,
    originDisplayName: originDisplayName || null,
    originLocked: true,
  }).where(eq(applicationsTable.id, id)).returning();
    await writeAuditInTransaction(tx, req.user!.id, "override_origin", "application", id, { old: oldOrigin, new: { originType, originEntityType, originEntityId, originDisplayName } }, req.ip);
    return [updated];
  });
  res.json(updated);
});

// Historical bulk rejection must never convert grade scales or reject an
// existing case because new catalogue information is absent. Explicit IDs only;
// preview is advisory and cannot alter pipeline/finance/evidence state.
router.post("/applications/reject-unqualified", requireAuth, requireRole("super_admin"), async (_req, res): Promise<void> => {
  res.status(409).json({code: "ELIGIBILITY_PREVIEW_REQUIRED", error: "Automatic academic rejection is unavailable. Review the selected applications first.", previewPath: "/api/applications/eligibility-preview", authorizationEffect: "NONE"});
});

router.post("/applications/eligibility-preview", requireAuth, requireRole("super_admin"), async (req, res): Promise<void> => {
  const raw = req.body?.applicationIds;
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 50 || raw.some(value => !positiveApplicationCommandId(value))) {
    res.status(400).json({error: "Select between 1 and 50 application IDs."}); return;
  }
  const ids = [...new Set(raw.map(value => positiveApplicationCommandId(value)!))];
  const applications = await db.select({id:applicationsTable.id, studentId:applicationsTable.studentId, programId:applicationsTable.programId,
    academicYear:applicationsTable.season, intake:applicationsTable.intake})
    .from(applicationsTable).where(and(inArray(applicationsTable.id,ids),isNull(applicationsTable.deletedAt))).limit(50);
  if (applications.length !== ids.length) { res.status(404).json({error:"One or more selected applications are unavailable."}); return; }
  const results = [];
  for (const application of applications) {
    try {
      const snapshot = await assessStudentApplicationEligibility(application.studentId, application.programId, undefined, false, undefined, application);
      results.push({applicationId:application.id, assessment:snapshot.assessment, assessedAt:snapshot.assessedAt});
    } catch (error) {
      if (!(error instanceof ApplicationEligibilityError)) throw error;
      results.push({applicationId:application.id, assessment:{decision:"review_required",academicStatus:"review_required",reasons:[{code:"current_eligibility_requires_review",outcome:"review"}]}});
    }
  }
  res.setHeader("Cache-Control","private, no-store");
  res.json({schemaVersion:1,results,changed:0,authorizationEffect:"NONE"});
});

export default router;
