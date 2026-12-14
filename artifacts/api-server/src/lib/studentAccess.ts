import type { Request } from "express";
import { db, studentsTable } from "@workspace/db";
import { and, eq, isNull } from "drizzle-orm";
import { STAFF_ROLES, ADMIN_ROLES, isAgentRole } from "./roles";
import { getAgentVisibleIds } from "./agentVisibility";
import { getAgencyMemberAgentIds } from "./agencyStaff";
import { isInBranchScope } from "./branchScope";
import { canAccessAssignedRecord, getEffectivePermissionSet } from "./permissions";

export type StudentAccessResult =
  | { ok: true; student: typeof studentsTable.$inferSelect }
  | { ok: false; status: 403 | 404; error: string };

/**
 * Centralized authorization check for per-student endpoints.
 * Mirrors the visibility logic of GET /students/:id so endpoints like
 * /students/:id/photo cannot leak data via id-enumeration (IDOR).
 * Document routes check their action grants before using the same record
 * boundary. A document grant must never grant access to the profile itself.
 */
export async function assertCanAccessStudent(
  req: Request,
  studentId: number,
  purpose: "profile" | "document" = "profile",
): Promise<StudentAccessResult> {
  const user = req.user;
  if (!user) return { ok: false, status: 403, error: "Access denied" };

  if (!Number.isSafeInteger(studentId) || studentId <= 0) {
    return { ok: false, status: 404, error: "Student not found" };
  }

  const [student] = await db
    .select()
    .from(studentsTable)
    .where(and(eq(studentsTable.id, studentId), isNull(studentsTable.deletedAt)));
  if (!student) return { ok: false, status: 404, error: "Student not found" };

  const isStaff = (STAFF_ROLES as readonly string[]).includes(user.role);
  const isAdmin = (ADMIN_ROLES as readonly string[]).includes(user.role);
  const isOwnProfile = user.role === "student" && student.userId === user.id;
  const isAgent = isAgentRole(user.role);

  if (isOwnProfile) return { ok: true, student };
  if (!isStaff && !isAgent) return { ok: false, status: 403, error: "Access denied" };
  const perms = await getEffectivePermissionSet(user);
  if (purpose !== "document" && !perms.has("students.view")) return { ok: false, status: 403, error: "Access denied" };

  if (isAgent) {
    const visibleIds = await getAgentVisibleIds(user.id, user.role);
    if (!student.agentId || !visibleIds.includes(student.agentId)) {
      return { ok: false, status: 403, error: "Access denied" };
    }
  }

  // An administrative assignment bypass does not grant another branch.
  if (!await isInBranchScope(user.id, user.role, student.branchId, user)) {
    return { ok: false, status: 404, error: "Student not found" };
  }
  if (isStaff && !isAdmin && !canAccessAssignedRecord(perms, student.assignedToId, user.id)) {
    const linked = student.agentId !== null && (await getAgencyMemberAgentIds(user.id)).includes(student.agentId);
    if (!linked) return { ok: false, status: 403, error: "Access denied" };
  }

  return { ok: true, student };
}
