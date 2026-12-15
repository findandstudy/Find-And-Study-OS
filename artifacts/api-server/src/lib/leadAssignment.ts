import { db, auditLogsTable, leadAssignmentRulesTable, leadsTable, studentsTable, applicationsTable, universitiesTable, usersTable, type LeadAssignmentRule } from "@workspace/db";
import { and, asc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { logAudit } from "./auth";
import { resolveAgencyPlatformAssignee } from "./agencyStaff";
import { STAFF_ROLES } from "./roles";
import { logOperationalError } from "./operationalLog";
import { visibleRecordBranches } from "./branchScope";
import { matchAssignmentCriteria, parseAssignmentCriteria } from "./leadAssignmentCriteria";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type DbLike = typeof db | Tx;

async function writeAssignmentAudit(
  executor: DbLike,
  actorUserId: number | null,
  action: string,
  resource: string,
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

interface LeadLike {
  id: number;
  agentId?: number | null;
  source?: string | null;
  nationality?: string | null;
  country?: string | null;
  residenceCity?: string | null;
  targetCity?: string | null;
  interestedCountry?: string | null;
  interestedProgram?: string | null;
  interestedUniversity?: string | null;
  notes?: string | null;
  phone?: string | null;
  phoneE164?: string | null;
  /** The real inbox account that originated this lead, when applicable. */
  channelAccountId?: number | null;
}

/**
 * Normalize a phone number for prefix matching: strip everything except
 * digits and the leading '+', collapse double '00' to '+'.
 */
export function normalizePhoneForMatch(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let s = String(raw).trim();
  if (!s) return null;
  if (s.startsWith("00")) s = s.slice(2);
  const digits = s.replace(/[^\d]/g, "");
  return digits ? `+${digits}` : null;
}

function includesCI(haystacks: (string | null | undefined)[], needles: string[]): boolean {
  const hay = haystacks.filter((v): v is string => !!v).map(v => v.toLowerCase());
  if (hay.length === 0) return false;
  const wanted = needles.map(n => n.toLowerCase()).filter(Boolean);
  return wanted.some(n => hay.some(h => h === n || h.includes(n)));
}

async function ruleMatches(rule: LeadAssignmentRule, lead: LeadLike, executor: DbLike = db): Promise<boolean> {
  if (!rule.isActive) return false;
  if (!rule.staffUserIds || rule.staffUserIds.length === 0) return false;

  const haystack = [lead.interestedCountry, lead.nationality, lead.country, lead.interestedProgram, lead.interestedUniversity, lead.notes];

  if (rule.criteria != null) {
    try {
      if (!matchAssignmentCriteria(parseAssignmentCriteria(rule.criteria), {
        nationality: lead.nationality, residenceCountry: lead.country, residenceCity: lead.residenceCity,
        targetCountry: lead.interestedCountry, targetCity: lead.targetCity,
      })) return false;
    } catch { return false; }
  }
  const countries = rule.criteria == null ? rule.countries || [] : [];
  if (countries.length > 0 && !includesCI(haystack, countries)) return false;

  const cities = rule.criteria == null ? rule.cities || [] : [];
  if (cities.length > 0 && !includesCI(haystack, cities)) return false;

  const phoneCodes: string[] = (rule as any).phoneCodes || [];
  if (phoneCodes.length > 0) {
    const normalizedPhones = [lead.phoneE164, lead.phone]
      .map(normalizePhoneForMatch)
      .filter((phone): phone is string => Boolean(phone));
    if (normalizedPhones.length === 0) return false;
    const matched = phoneCodes
      .map((c: string) => normalizePhoneForMatch(c))
      .filter((c): c is string => !!c)
      .some((prefix: string) => normalizedPhones.some((phone) => phone.startsWith(prefix)));
    if (!matched) return false;
  }

  const sources = rule.sources || [];
  if (sources.length > 0) {
    const normalizedSources = sources.map(s => s.toLowerCase());
    const genericSourceMatches = Boolean(
      lead.source && normalizedSources.includes(lead.source.toLowerCase()),
    );
    const accountSourceMatches = Boolean(
      lead.channelAccountId != null &&
      normalizedSources.includes(`channel-account:${lead.channelAccountId}`),
    );
    if (!genericSourceMatches && !accountSourceMatches) return false;
  }

  const universityIds = rule.universityIds || [];
  if (universityIds.length > 0) {
    // Resolve the university names and check whether any appears in the
    // lead's text fields (interestedProgram / interestedCountry — embed
    // widget stores university name in interestedCountry).
    const unis = await executor.select({ name: universitiesTable.name })
      .from(universitiesTable)
      .where(inArray(universitiesTable.id, universityIds));
    const names = unis.map(u => u.name).filter(Boolean);
    if (names.length === 0) return false;
    if (rule.criteria != null) {
      if (!names.some(name => name.trim().toLowerCase() === lead.interestedUniversity?.trim().toLowerCase())) return false;
    } else if (!includesCI(haystack, names)) return false;
  }

  return true;
}

export async function findMatchingLeadAssignmentRule(lead: LeadLike, executor: DbLike = db): Promise<LeadAssignmentRule | null> {
  const rules = await executor.select().from(leadAssignmentRulesTable)
    .where(eq(leadAssignmentRulesTable.isActive, true))
    .orderBy(asc(leadAssignmentRulesTable.priority), asc(leadAssignmentRulesTable.id));
  for (const rule of rules) {
    if (await ruleMatches(rule, lead, executor)) return rule;
  }
  return null;
}

/** Fresh role/active/branch checks under shared row locks; array order remains the configured order. */
async function eligibleAssignmentStaff(tx: Tx, ids: number[], branchId: number | null): Promise<Set<number>> {
  if (!ids.length) return new Set();
  const users = await tx.select().from(usersTable).where(and(
    inArray(usersTable.id, ids), eq(usersTable.isActive, true),
    isNull(usersTable.deletedAt), inArray(usersTable.role, STAFF_ROLES),
  )).orderBy(asc(usersTable.id)).for("share");
  return new Set(users.filter(user => branchId !== null && (user.role === "super_admin" || user.branchId === branchId)).map(user => user.id));
}

/** Locks lead before rule: one committed assignment consumes one round-robin slot.
 * Result audit and null-fill cascades share the same transaction. A failed helper
 * leaves the lead unassigned and the cursor unchanged, preserving caller behavior. */
export async function applyLeadAssignmentRules(lead: LeadLike & { assignedToId?: number | null }, ipAddress?: string): Promise<number | null> {
  try {
    return await db.transaction(async tx => {
      const [current] = await tx.select().from(leadsTable)
        .where(and(eq(leadsTable.id, lead.id), isNull(leadsTable.deletedAt))).for("update");
      if (!current?.branchId || current.assignedToId !== null) return null;
      const context = { ...lead, ...current };
      async function assign(staffId: number, action: string, changes: Record<string, unknown>): Promise<number> {
        await tx.update(leadsTable).set({ assignedToId: staffId }).where(eq(leadsTable.id, current.id));
        await writeAssignmentAudit(tx, null, action, "lead", current.id, changes, ipAddress);
        await cascadeLeadAssignment({
          leadId: current.id, convertedStudentId: current.convertedStudentId, newAssignedToId: staffId,
          actorUserId: null, ipAddress, nullFillOnly: true, throwOnError: true, executor: tx,
          visibleBranchIds: current.branchId === null ? [] : [current.branchId],
        });
        return staffId;
      }
      if (current.agentId) {
        const agencyStaffId = await resolveAgencyPlatformAssignee(current.agentId);
        if (agencyStaffId && (await eligibleAssignmentStaff(tx, [agencyStaffId], current.branchId)).has(agencyStaffId)) {
          return assign(agencyStaffId, "lead.agency_contact_auto_assigned", { agentId: current.agentId, staffId: agencyStaffId });
        }
      }
      const rules = await tx.select().from(leadAssignmentRulesTable).where(eq(leadAssignmentRulesTable.isActive, true))
        .orderBy(asc(leadAssignmentRulesTable.priority), asc(leadAssignmentRulesTable.id));
      for (const candidate of rules) {
        if (!await ruleMatches(candidate, context, tx)) continue;
        const [rule] = await tx.select().from(leadAssignmentRulesTable)
          .where(eq(leadAssignmentRulesTable.id, candidate.id)).for("update");
        if (!rule || !await ruleMatches(rule, context, tx)) continue;
        const ids = rule.staffUserIds;
        const eligible = await eligibleAssignmentStaff(tx, ids, current.branchId);
        if (!eligible.size) continue;
        const initial = rule.strategy === "round_robin" ? ((rule.lastAssignedIndex % ids.length) + ids.length) % ids.length : 0;
        let selected = -1;
        for (let offset = 0; offset < ids.length; offset++) {
          const index = (initial + offset) % ids.length;
          if (eligible.has(ids[index])) { selected = index; break; }
        }
        if (selected < 0) continue;
        if (rule.strategy === "round_robin") {
          await tx.update(leadAssignmentRulesTable).set({ lastAssignedIndex: (selected + 1) % ids.length })
            .where(eq(leadAssignmentRulesTable.id, rule.id));
        }
        return assign(ids[selected], "lead.auto_assigned", { ruleId: rule.id, ruleName: rule.name, staffId: ids[selected] });
      }
      return null;
    });
  } catch (error) {
    logOperationalError("audit.write_failed", error);
    return null;
  }
}

/**
 * Cascade a lead's assigned-staff change down to its converted student and that
 * student's applications.
 *
 * When `nullFillOnly` is false (default): requires the caller to have the
 * `records.cascade_assignment` permission; OVERWRITES already-assigned downstream
 * records so ownership follows the lead change entirely.
 *
 * When `nullFillOnly` is true: runs unconditionally (no permission gate at
 * call-site needed) but only updates records that are currently unassigned
 * (assignedToId IS NULL). This is the "soft" cascade used for first-touch
 * assignment consistency — assigning a lead for the first time automatically
 * fills the matching unassigned student and application records.
 */
export async function cascadeLeadAssignment(opts: {
  leadId: number;
  convertedStudentId: number | null;
  newAssignedToId: number | null;
  actorUserId: number | null;
  ipAddress?: string;
  nullFillOnly?: boolean;
  throwOnError?: boolean;
  executor?: DbLike;
  visibleBranchIds?: number[] | null;
}): Promise<void> {
  const {
    leadId,
    convertedStudentId,
    newAssignedToId,
    actorUserId,
    ipAddress,
    nullFillOnly = false,
    throwOnError = false,
    executor = db,
    visibleBranchIds = null,
  } = opts;
  try {
    if (!convertedStudentId) return;

    const [student] = await executor
      .select({ id: studentsTable.id, assignedToId: studentsTable.assignedToId })
      .from(studentsTable)
      .where(and(eq(studentsTable.id, convertedStudentId), isNull(studentsTable.deletedAt), visibleRecordBranches(studentsTable.branchId, visibleBranchIds)));
    if (!student) return;

    if (student.assignedToId !== newAssignedToId && (!nullFillOnly || student.assignedToId === null)) {
      await executor.update(studentsTable)
        .set({ assignedToId: newAssignedToId })
        .where(and(eq(studentsTable.id, student.id), isNull(studentsTable.deletedAt), visibleRecordBranches(studentsTable.branchId, visibleBranchIds), student.assignedToId === null ? isNull(studentsTable.assignedToId) : eq(studentsTable.assignedToId, student.assignedToId)));
      await writeAssignmentAudit(executor, actorUserId, nullFillOnly ? "assignment.null_fill_cascade" : "assignment.cascade", "student", student.id, {
        from: student.assignedToId ?? null,
        to: newAssignedToId ?? null,
        source: "lead",
        sourceId: leadId,
      }, ipAddress);
    }

    // One person may legitimately have multiple acquisition leads.  Once a
    // lead is converted they all belong to the same student journey, so a full
    // reassignment must not leave an older sibling lead on another owner.
    const siblingLeads = await executor
      .select({ id: leadsTable.id, assignedToId: leadsTable.assignedToId })
      .from(leadsTable)
      .where(and(eq(leadsTable.convertedStudentId, student.id), isNull(leadsTable.deletedAt), visibleRecordBranches(leadsTable.branchId, visibleBranchIds)));
    for (const siblingLead of siblingLeads) {
      if (siblingLead.id === leadId || siblingLead.assignedToId === newAssignedToId) continue;
      if (nullFillOnly && siblingLead.assignedToId !== null) continue;
      await executor.update(leadsTable)
        .set({ assignedToId: newAssignedToId })
        .where(and(eq(leadsTable.id, siblingLead.id), isNull(leadsTable.deletedAt), visibleRecordBranches(leadsTable.branchId, visibleBranchIds), siblingLead.assignedToId === null ? isNull(leadsTable.assignedToId) : eq(leadsTable.assignedToId, siblingLead.assignedToId)));
      await writeAssignmentAudit(executor, actorUserId, nullFillOnly ? "assignment.null_fill_cascade" : "assignment.cascade", "lead", siblingLead.id, {
        from: siblingLead.assignedToId ?? null,
        to: newAssignedToId ?? null,
        source: "lead",
        sourceId: leadId,
      }, ipAddress);
    }

    const apps = await executor
      .select({ id: applicationsTable.id, assignedToId: applicationsTable.assignedToId })
      .from(applicationsTable)
      .where(and(eq(applicationsTable.studentId, student.id), isNull(applicationsTable.deletedAt), visibleRecordBranches(applicationsTable.branchId, visibleBranchIds)));

    for (const app of apps) {
      if (app.assignedToId === newAssignedToId) continue;
      if (nullFillOnly && app.assignedToId !== null) continue;
      await executor.update(applicationsTable)
        .set({ assignedToId: newAssignedToId })
        .where(and(eq(applicationsTable.id, app.id), isNull(applicationsTable.deletedAt), visibleRecordBranches(applicationsTable.branchId, visibleBranchIds), app.assignedToId === null ? isNull(applicationsTable.assignedToId) : eq(applicationsTable.assignedToId, app.assignedToId)));
      await writeAssignmentAudit(executor, actorUserId, nullFillOnly ? "assignment.null_fill_cascade" : "assignment.cascade", "application", app.id, {
        from: app.assignedToId ?? null,
        to: newAssignedToId ?? null,
        source: "lead",
        sourceId: leadId,
      }, ipAddress);
    }
  } catch (err: any) {
    logOperationalError("audit.write_failed", err);
    if (throwOnError) throw err;
  }
}

/**
 * Cascade a student's assigned-staff change up to its source lead(s) and across
 * the student's applications.
 *
 * When `nullFillOnly` is false (default): OVERWRITES already-assigned records
 * (requires permission gate at call-site).
 * When `nullFillOnly` is true: only fills records where assignedToId IS NULL —
 * no permission gate needed; used for first-touch assignment consistency.
 */
export async function cascadeStudentAssignment(opts: {
  studentId: number;
  newAssignedToId: number | null;
  actorUserId: number | null;
  ipAddress?: string;
  nullFillOnly?: boolean;
  throwOnError?: boolean;
  executor?: DbLike;
  visibleBranchIds?: number[] | null;
}): Promise<void> {
  const {
    studentId,
    newAssignedToId,
    actorUserId,
    ipAddress,
    nullFillOnly = false,
    throwOnError = false,
    executor = db,
    visibleBranchIds = null,
  } = opts;
  try {
    const leads = await executor
      .select({ id: leadsTable.id, assignedToId: leadsTable.assignedToId })
      .from(leadsTable)
      .where(and(eq(leadsTable.convertedStudentId, studentId), isNull(leadsTable.deletedAt), visibleRecordBranches(leadsTable.branchId, visibleBranchIds)));

    for (const lead of leads) {
      if (lead.assignedToId === newAssignedToId) continue;
      if (nullFillOnly && lead.assignedToId !== null) continue;
      await executor.update(leadsTable)
        .set({ assignedToId: newAssignedToId })
        .where(and(eq(leadsTable.id, lead.id), isNull(leadsTable.deletedAt), visibleRecordBranches(leadsTable.branchId, visibleBranchIds), lead.assignedToId === null ? isNull(leadsTable.assignedToId) : eq(leadsTable.assignedToId, lead.assignedToId)));
      await writeAssignmentAudit(executor, actorUserId, nullFillOnly ? "assignment.null_fill_cascade" : "assignment.cascade", "lead", lead.id, {
        from: lead.assignedToId ?? null,
        to: newAssignedToId ?? null,
        source: "student",
        sourceId: studentId,
      }, ipAddress);
    }

    const apps = await executor
      .select({ id: applicationsTable.id, assignedToId: applicationsTable.assignedToId })
      .from(applicationsTable)
      .where(and(eq(applicationsTable.studentId, studentId), isNull(applicationsTable.deletedAt), visibleRecordBranches(applicationsTable.branchId, visibleBranchIds)));

    for (const app of apps) {
      if (app.assignedToId === newAssignedToId) continue;
      if (nullFillOnly && app.assignedToId !== null) continue;
      await executor.update(applicationsTable)
        .set({ assignedToId: newAssignedToId })
        .where(and(eq(applicationsTable.id, app.id), isNull(applicationsTable.deletedAt), visibleRecordBranches(applicationsTable.branchId, visibleBranchIds), app.assignedToId === null ? isNull(applicationsTable.assignedToId) : eq(applicationsTable.assignedToId, app.assignedToId)));
      await writeAssignmentAudit(executor, actorUserId, nullFillOnly ? "assignment.null_fill_cascade" : "assignment.cascade", "application", app.id, {
        from: app.assignedToId ?? null,
        to: newAssignedToId ?? null,
        source: "student",
        sourceId: studentId,
      }, ipAddress);
    }
  } catch (err: any) {
    console.error("[cascadeStudentAssignment] failed:", err?.message || err);
    if (throwOnError) throw err;
  }
}

/**
 * One-time null-fill backfill: for every student journey (lead → student → applications),
 * find the authoritative assigned-to value and propagate it to any sibling records
 * that are currently NULL. Never overwrites an explicit assignment.
 *
 * Priority: student.assignedToId > lead.assignedToId
 *
 * Explicit administrative backfill only. It only touches rows where
 * assignedToId IS NULL, so a repeated manual run is a no-op once consistent.
 */
export async function backfillNullAssignments(actorUserId: number | null = null, ipAddress?: string): Promise<{ studentsFixed: number; leadsFixed: number; appsFixed: number }> {
  let studentsFixed = 0;
  let leadsFixed = 0;
  let appsFixed = 0;

  try {
    // --- Pass 1: student.assignedToId → fill their null leads and applications ---
    const assignedStudents = await db
      .select({ id: studentsTable.id, assignedToId: studentsTable.assignedToId, branchId: studentsTable.branchId })
      .from(studentsTable)
      .where(and(isNull(studentsTable.deletedAt), isNotNull(studentsTable.assignedToId)));

    for (const student of assignedStudents) {
      if (!student.assignedToId || !student.branchId) continue;

      // Fill null leads for this student
      const leads = await db
        .select({ id: leadsTable.id, assignedToId: leadsTable.assignedToId })
        .from(leadsTable)
        .where(and(eq(leadsTable.convertedStudentId, student.id), isNull(leadsTable.assignedToId), isNull(leadsTable.deletedAt)));

      for (const lead of leads) {
        const changed = await db.update(leadsTable).set({ assignedToId: student.assignedToId }).where(and(
          eq(leadsTable.id, lead.id), eq(leadsTable.branchId, student.branchId), isNull(leadsTable.deletedAt),
          isNull(leadsTable.assignedToId), eq(leadsTable.convertedStudentId, student.id),
          sql`exists (select 1 from users u join branches b on b.id=${student.branchId} and b.archived_at is null
            where u.id=${student.assignedToId} and u.is_active and u.deleted_at is null and u.role in ('super_admin','admin','manager','staff','consultant')
            and (u.role='super_admin' or u.branch_id=b.id) for share)`,
          sql`exists (select 1 from students src where src.id=${student.id}
            and src.branch_id=${student.branchId} and src.assigned_to_id=${student.assignedToId} and src.deleted_at is null for share)`
        )).returning({id:leadsTable.id});
        if (!changed.length) continue;
        logAudit(actorUserId, "assignment.null_fill_backfill", "lead", lead.id, { from: null, to: student.assignedToId, source: "student", sourceId: student.id }, ipAddress);
        leadsFixed++;
      }

      // Fill null applications for this student
      const apps = await db
        .select({ id: applicationsTable.id, assignedToId: applicationsTable.assignedToId })
        .from(applicationsTable)
        .where(and(eq(applicationsTable.studentId, student.id), isNull(applicationsTable.assignedToId), isNull(applicationsTable.deletedAt)));

      for (const app of apps) {
        const changed = await db.update(applicationsTable).set({ assignedToId: student.assignedToId }).where(and(
          eq(applicationsTable.id, app.id), eq(applicationsTable.branchId, student.branchId), isNull(applicationsTable.deletedAt),
          isNull(applicationsTable.assignedToId), eq(applicationsTable.studentId, student.id),
          sql`exists (select 1 from users u join branches b on b.id=${student.branchId} and b.archived_at is null
            where u.id=${student.assignedToId} and u.is_active and u.deleted_at is null and u.role in ('super_admin','admin','manager','staff','consultant')
            and (u.role='super_admin' or u.branch_id=b.id) for share)`,
          sql`exists (select 1 from students src where src.id=${student.id}
            and src.branch_id=${student.branchId} and src.assigned_to_id=${student.assignedToId} and src.deleted_at is null for share)`
        )).returning({id:applicationsTable.id});
        if (!changed.length) continue;
        logAudit(actorUserId, "assignment.null_fill_backfill", "application", app.id, { from: null, to: student.assignedToId, source: "student", sourceId: student.id }, ipAddress);
        appsFixed++;
      }
    }

    // --- Pass 2: if student is unassigned but their lead has an assignment, promote it ---
    const unassignedStudents = await db
      .select({ id: studentsTable.id, branchId: studentsTable.branchId })
      .from(studentsTable)
      .where(and(isNull(studentsTable.deletedAt), isNull(studentsTable.assignedToId)));

    for (const student of unassignedStudents) {
      if (!student.branchId) continue;
      const [assignedLead] = await db
        .select({ id: leadsTable.id, assignedToId: leadsTable.assignedToId })
        .from(leadsTable)
        .where(and(eq(leadsTable.convertedStudentId, student.id), eq(leadsTable.branchId,student.branchId), isNotNull(leadsTable.assignedToId), isNull(leadsTable.deletedAt)))
        .limit(1);

      if (!assignedLead?.assignedToId) continue;

      // Set student from lead
      const changed = await db.update(studentsTable).set({ assignedToId: assignedLead.assignedToId }).where(and(
          eq(studentsTable.id, student.id), eq(studentsTable.branchId, student.branchId), isNull(studentsTable.deletedAt),
          isNull(studentsTable.assignedToId), 
          sql`exists (select 1 from users u join branches b on b.id=${student.branchId} and b.archived_at is null
            where u.id=${assignedLead.assignedToId} and u.is_active and u.deleted_at is null and u.role in ('super_admin','admin','manager','staff','consultant')
            and (u.role='super_admin' or u.branch_id=b.id) for share)`,
          sql`exists (select 1 from leads src where src.id=${assignedLead.id}
            and src.branch_id=${student.branchId} and src.assigned_to_id=${assignedLead.assignedToId} and src.deleted_at is null and src.converted_student_id=${student.id} for share)`
        )).returning({id:studentsTable.id});
        if (!changed.length) continue;
      logAudit(actorUserId, "assignment.null_fill_backfill", "student", student.id, { from: null, to: assignedLead.assignedToId, source: "lead", sourceId: assignedLead.id }, ipAddress);
      studentsFixed++;

      // Fill null applications for this student
      const apps = await db
        .select({ id: applicationsTable.id })
        .from(applicationsTable)
        .where(and(eq(applicationsTable.studentId, student.id), isNull(applicationsTable.assignedToId), isNull(applicationsTable.deletedAt)));

      for (const app of apps) {
        const changed = await db.update(applicationsTable).set({ assignedToId: assignedLead.assignedToId }).where(and(
          eq(applicationsTable.id, app.id), eq(applicationsTable.branchId, student.branchId), isNull(applicationsTable.deletedAt),
          isNull(applicationsTable.assignedToId), eq(applicationsTable.studentId, student.id),
          sql`exists (select 1 from users u join branches b on b.id=${student.branchId} and b.archived_at is null
            where u.id=${assignedLead.assignedToId} and u.is_active and u.deleted_at is null and u.role in ('super_admin','admin','manager','staff','consultant')
            and (u.role='super_admin' or u.branch_id=b.id) for share)`,
          sql`exists (select 1 from students src where src.id=${student.id}
            and src.branch_id=${student.branchId} and src.assigned_to_id=${assignedLead.assignedToId} and src.deleted_at is null for share)`
        )).returning({id:applicationsTable.id});
        if (!changed.length) continue;
        logAudit(actorUserId, "assignment.null_fill_backfill", "application", app.id, { from: null, to: assignedLead.assignedToId, source: "lead", sourceId: assignedLead.id }, ipAddress);
        appsFixed++;
      }
    }

    if (studentsFixed + leadsFixed + appsFixed > 0) {
      console.log(`[backfillNullAssignments] Fixed: ${studentsFixed} students, ${leadsFixed} leads, ${appsFixed} applications`);
    } else {
      console.log("[backfillNullAssignments] No null assignments to fix — all consistent.");
    }
  } catch (err: any) {
    console.error("[backfillNullAssignments] error:", err?.message || err);
  }

  return { studentsFixed, leadsFixed, appsFixed };
}

/**
 * Cascade an application's assigned-staff change up to its student and that
 * student's source lead(s).
 *
 * When `nullFillOnly` is false (default): OVERWRITES already-assigned records
 * (requires permission gate at call-site).
 * When `nullFillOnly` is true: only fills records where assignedToId IS NULL —
 * no permission gate needed; used for first-touch assignment consistency.
 */
export async function cascadeApplicationAssignment(opts: {
  applicationId: number;
  studentId: number;
  newAssignedToId: number | null;
  actorUserId: number | null;
  ipAddress?: string;
  nullFillOnly?: boolean;
  throwOnError?: boolean;
  executor?: DbLike;
  visibleBranchIds?: number[] | null;
}): Promise<void> {
  const {
    applicationId,
    studentId,
    newAssignedToId,
    actorUserId,
    ipAddress,
    nullFillOnly = false,
    throwOnError = false,
    executor = db,
    visibleBranchIds = null,
  } = opts;
  try {
    const [student] = await executor
      .select({ id: studentsTable.id, assignedToId: studentsTable.assignedToId })
      .from(studentsTable)
      .where(and(eq(studentsTable.id, studentId), isNull(studentsTable.deletedAt), visibleRecordBranches(studentsTable.branchId, visibleBranchIds)));

    if (student && student.assignedToId !== newAssignedToId && (!nullFillOnly || student.assignedToId === null)) {
      await executor.update(studentsTable)
        .set({ assignedToId: newAssignedToId })
        .where(and(eq(studentsTable.id, student.id), isNull(studentsTable.deletedAt), visibleRecordBranches(studentsTable.branchId, visibleBranchIds), student.assignedToId === null ? isNull(studentsTable.assignedToId) : eq(studentsTable.assignedToId, student.assignedToId)));
      await writeAssignmentAudit(executor, actorUserId, nullFillOnly ? "assignment.null_fill_cascade" : "assignment.cascade", "student", student.id, {
        from: student.assignedToId ?? null,
        to: newAssignedToId ?? null,
        source: "application",
        sourceId: applicationId,
      }, ipAddress);
    }

    const leads = await executor
      .select({ id: leadsTable.id, assignedToId: leadsTable.assignedToId })
      .from(leadsTable)
      .where(and(eq(leadsTable.convertedStudentId, studentId), isNull(leadsTable.deletedAt), visibleRecordBranches(leadsTable.branchId, visibleBranchIds)));

    for (const lead of leads) {
      if (lead.assignedToId === newAssignedToId) continue;
      if (nullFillOnly && lead.assignedToId !== null) continue;
      await executor.update(leadsTable)
        .set({ assignedToId: newAssignedToId })
        .where(and(eq(leadsTable.id, lead.id), isNull(leadsTable.deletedAt), visibleRecordBranches(leadsTable.branchId, visibleBranchIds), lead.assignedToId === null ? isNull(leadsTable.assignedToId) : eq(leadsTable.assignedToId, lead.assignedToId)));
      await writeAssignmentAudit(executor, actorUserId, nullFillOnly ? "assignment.null_fill_cascade" : "assignment.cascade", "lead", lead.id, {
        from: lead.assignedToId ?? null,
        to: newAssignedToId ?? null,
        source: "application",
        sourceId: applicationId,
      }, ipAddress);
    }
    // Sibling applications of the same student — keep the whole person's
    // applications in sync when one is reassigned (full-sync consistency).
    const siblingApps = await executor
      .select({ id: applicationsTable.id, assignedToId: applicationsTable.assignedToId })
      .from(applicationsTable)
      .where(and(eq(applicationsTable.studentId, studentId), isNull(applicationsTable.deletedAt), visibleRecordBranches(applicationsTable.branchId, visibleBranchIds)));

    for (const app of siblingApps) {
      if (app.id === applicationId) continue;
      if (app.assignedToId === newAssignedToId) continue;
      if (nullFillOnly && app.assignedToId !== null) continue;
      await executor.update(applicationsTable)
        .set({ assignedToId: newAssignedToId })
        .where(and(eq(applicationsTable.id, app.id), isNull(applicationsTable.deletedAt), visibleRecordBranches(applicationsTable.branchId, visibleBranchIds), app.assignedToId === null ? isNull(applicationsTable.assignedToId) : eq(applicationsTable.assignedToId, app.assignedToId)));
      await writeAssignmentAudit(executor, actorUserId, nullFillOnly ? "assignment.null_fill_cascade" : "assignment.cascade", "application", app.id, {
        from: app.assignedToId ?? null,
        to: newAssignedToId ?? null,
        source: "application",
        sourceId: applicationId,
      }, ipAddress);
    }
  } catch (err: any) {
    console.error("[cascadeApplicationAssignment] failed:", err?.message || err);
    if (throwOnError) throw err;
  }
}
