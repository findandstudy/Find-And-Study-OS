import type { Request } from "express";
import { and, eq, isNull, sql } from "drizzle-orm";
import { db, applicationsTable, studentsTable, usersTable, rolesTable, DEFAULT_ROLE_PERMISSIONS, getAllPermissions } from "@workspace/db";
import { STAFF_ROLES, AGENT_ROLES, isAgentRole } from "./roles";
import { agencyMemberSwitches, applyPermissionOverrides, canAccessAssignedRecord, limitToRequest, matchesRequestPackage } from "./permissions";
import { assertCanAccessStudent } from "./studentAccess";
import { currentApplicationAgencyAuthority } from "./applicationAgencyAuthority";
import { ApplicationEligibilityError } from "./applicationEligibilityErrors";
type Reader = Pick<typeof db, "select">;
const unavailable = (): never => { throw new ApplicationEligibilityError("ALTERNATIVE_OFFER_NOT_AVAILABLE"); };
const denied = (): never => { throw new ApplicationEligibilityError("ALTERNATIVES_ACCESS_DENIED"); };
const boundedPolicy = (column: import("drizzle-orm/pg-core").AnyPgColumn) => sql<unknown>`CASE WHEN ${column} IS NULL THEN NULL WHEN octet_length(${column}::text) <= 65536 THEN ${column} ELSE '{"invalid":null}'::jsonb END`;

/** Call inside the same transaction as a command. Actor, role package and
 * subject/application scope remain locked until receipt/audit commit.
 * This legacy boundary grants no Institution/Journey or provider authority.
 */
export async function lockApplicationAlternativeAccess(req: Request, applicationId: number, executor: Reader, mode: "read" | "prepare" | "student_decision") {
  if (!req.user || !req.user.isActive || !matchesRequestPackage(req.user)) return denied();
  const [actor] = await executor.select({ id: usersTable.id, role: usersTable.role, isActive: usersTable.isActive,
    deletedAt: usersTable.deletedAt, branchId: usersTable.branchId, managingAgentId: usersTable.managingAgentId,
    permissionOverrides: boundedPolicy(usersTable.permissionOverrides), agentStaffPermissions: boundedPolicy(usersTable.agentStaffPermissions) })
    .from(usersTable).where(eq(usersTable.id, req.user.id)).for("share");
  if (!actor?.isActive || actor.deletedAt || actor.role !== req.user.role) return denied();
  const isStudent = actor.role === "student";
  if (!(isStudent || [...STAFF_ROLES, ...AGENT_ROLES].includes(actor.role))) return denied();
  if ((mode === "prepare" && isStudent) || (mode === "student_decision" && !isStudent)) return denied();
  if (!isStudent && (actor.branchId !== (req.user.branchId ?? null) ||
      actor.managingAgentId !== (req.user.managingAgentId ?? null))) return denied();
  if (actor.role === "agent_staff") {
    const switches = limitToRequest(req.user, agencyMemberSwitches(actor.agentStaffPermissions, actor.permissionOverrides), "switches");
    if (!switches.has("applications") || !switches.has("students")) return denied();
  }
  const [role] = await executor.select({ permissions: boundedPolicy(rolesTable.permissions) }).from(rolesTable).where(eq(rolesTable.name, actor.role)).for("share");
  const base = actor.role === "super_admin" ? getAllPermissions()
    : role ? (role.permissions as string[] | null) ?? [] : (DEFAULT_ROLE_PERMISSIONS as Record<string, string[]>)[actor.role] ?? [];
  if (!Array.isArray(base) || base.length > 500 || base.some(value => typeof value !== "string" || value.length > 120 || !/^[a-z][a-z0-9_.]*$/.test(value))) return denied();
  if (actor.permissionOverrides !== null && (typeof actor.permissionOverrides !== "object" || Array.isArray(actor.permissionOverrides)
    || Object.keys(actor.permissionOverrides).length > 500 || Object.entries(actor.permissionOverrides).some(([key, value]) => key.length > 120 || !/^[a-z][a-z0-9_.]*$/.test(key) || typeof value !== "boolean"))) return denied();
  const permissions = limitToRequest(req.user, applyPermissionOverrides(base, actor.permissionOverrides as Record<string, boolean> | null));
  if (!isStudent && (!permissions.has("applications.view") || mode === "prepare" && !permissions.has("applications.create"))) return denied();
  const [application] = await executor.select({ id: applicationsTable.id, studentId: applicationsTable.studentId,
    programId: applicationsTable.programId, universityId: applicationsTable.universityId, stage: applicationsTable.stage,
    agentId: applicationsTable.agentId, assignedToId: applicationsTable.assignedToId, branchId: applicationsTable.branchId })
    .from(applicationsTable).where(and(eq(applicationsTable.id, applicationId), isNull(applicationsTable.deletedAt))).for("share");
  if (!application) return unavailable();
  const [student] = await executor.select({ id: studentsTable.id, userId: studentsTable.userId,
    agentId: studentsTable.agentId, assignedToId: studentsTable.assignedToId, branchId: studentsTable.branchId })
    .from(studentsTable).where(and(eq(studentsTable.id, application.studentId), isNull(studentsTable.deletedAt))).for("share");
  if (!student) return unavailable();
  if (isStudent) {
    if (student.userId !== actor.id) return unavailable();
  } else {
    if (actor.role !== "super_admin" && (!student.branchId || student.branchId !== application.branchId)) return unavailable();
    const scopedRequest: Request = Object.create(req);
    scopedRequest.user = { ...req.user, id: actor.id, role: actor.role, branchId: actor.branchId,
      managingAgentId: actor.managingAgentId, isActive: actor.isActive, effectivePermissions: [...permissions] };
    const access = await assertCanAccessStudent(scopedRequest, student.id);
    if (!access.ok) return unavailable();
    if (isAgentRole(actor.role)) {
      try {
        await currentApplicationAgencyAuthority(executor, actor, student.agentId, student.branchId);
        await currentApplicationAgencyAuthority(executor, actor, application.agentId, application.branchId);
      } catch { return unavailable(); }
    } else if (actor.role !== "super_admin") {
      // No legacy alternate-branch/orphan fallback is an offer write grant.
      if (student.branchId !== actor.branchId) return unavailable();
      if (!canAccessAssignedRecord(permissions, application.assignedToId ?? student.assignedToId, actor.id)) return unavailable();
    }
  }
  return { actor, application, student, permissions };
}
