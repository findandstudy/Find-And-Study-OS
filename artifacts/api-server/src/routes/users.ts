import { crmAction } from "../lib/auth";
import { handleWriteAuthorityError, lockWriteActor, WriteAuthorityChanged } from "../lib/writeAuthority";
import { writeAuditInTransaction } from "../lib/transactionAudit";
import { adminMfaRequired } from "../lib/adminMfaPolicy";
import { Router, type IRouter, type Request } from "express";
import { db, usersTable, rolesTable, studentsTable, getAllPermissions, agentsTable, branchesTable, auditLogsTable } from "@workspace/db";
import { eq, ilike, or, sql, and, isNull, desc, inArray, notInArray } from "drizzle-orm";
import bcrypt from "bcryptjs";
import { requireAuth, requireRole, requirePermission, logAudit } from "../lib/auth";
import { writeAudit } from "../lib/auditLog";
import { ADMIN_ROLES, MANAGER_ROLES, STAFF_ROLES, AGENT_ROLES, requiresDirectBranch } from "../lib/roles";
import { getVisibleBranchIds } from "../lib/branchScope";
import { toE164 } from "../lib/inbox/phone";
import { dispatchAgentProfileChangedNotif } from "../lib/agentProfileNotif";
import { createSession, revokeAccountAccess, getSession, getSessionId, SESSION_TTL, SESSION_COOKIE, type SessionData } from "../lib/replitAuth";
import { getSessionCookieOptions } from "../lib/cookieOptions";
import { validatePassword } from "../lib/passwordPolicy";
import { parsePaginationParams, buildPageMeta } from "@workspace/pagination";
import { z } from "zod";
import { isDeepStrictEqual } from "node:util";
import { recordId } from "../lib/recordId";
import { validate, getValidated } from "../middlewares/validate";
import { userHasPermission } from "../lib/permissions";
import { canAssignUserRole, canManageTargetAccount } from "../lib/userAccountSecurity";
import { evaluateLegacyUserImpersonation } from "../lib/impersonationPolicy";
import { callerOwnsObject, canonicalizeKey } from "../lib/objectAuthz";
import { ObjectStorageService } from "../lib/objectStorage";
import { validateUploadedFileBuffer } from "../lib/fileUploadValidation";
import { consumeFinalizedUploadGrantInDrizzle } from "../lib/uploadGrant";
import {
  canLegacyActorAssignRole,
  evaluateLegacyUserManagement,
  type LegacyUserManagementAction,
  type LegacyUserManagementDecision,
} from "../lib/legacyUserManagementPolicy";

const createUserBodySchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  firstName: z.string().trim().min(1),
  lastName: z.string().trim().min(1),
  role: z.string().min(1),
  phone: z.string().trim().optional().nullable(),
  language: z.string().trim().optional(),
  password: z.string().optional(),
  avatarUrl: z.string().trim().optional().nullable(),
  branchId: z.number().int().positive().optional().nullable(),
});

const branchIdBodySchema = z.number().int().positive().nullable();

const router: IRouter = Router();
router.use("/users", (_req, res, next) => { res.set("Cache-Control", "private, no-store"); next(); });

// Only profile fields are returned. Authentication material is never part of the user API.
function userProfile(u: typeof usersTable.$inferSelect) {
  return {
    id: u.id, email: u.email, firstName: u.firstName, lastName: u.lastName, role: u.role,
    avatarUrl: u.avatarUrl, phone: u.phone, phoneE164: u.phoneE164, language: u.language,
    isActive: u.isActive, activationPending: u.activationPending, emailVerified: u.emailVerified,
    notificationPreferences: u.notificationPreferences, startDate: u.startDate, homeAddress: u.homeAddress,
    passportNumber: u.passportNumber, contractUrl: u.contractUrl, passportUrl: u.passportUrl,
    emergencyContactName: u.emergencyContactName, emergencyContactPhone: u.emergencyContactPhone,
    locationCountry: u.locationCountry, locationCity: u.locationCity, timezone: u.timezone,
    createdFromSource: u.createdFromSource, managingAgentId: u.managingAgentId, academyAccess: u.academyAccess,
    agentStaffPermissions: u.agentStaffPermissions, permissionOverrides: u.permissionOverrides,
    branchId: u.branchId, createdAt: u.createdAt, updatedAt: u.updatedAt,
  };
}

type UserTx = Parameters<Parameters<typeof db.transaction>[0]>[0];
const builtinRoles = ["super_admin", "admin", "manager", "staff", "consultant", "editor", "accountant", "student", "agent", "sub_agent", "pending"];

async function lockAssignment(tx: UserTx, role: string, branchId: number | null) {
  if (!builtinRoles.includes(role)) {
    const [record] = await tx.select({ id: rolesTable.id }).from(rolesTable)
      .where(eq(rolesTable.name, role)).for("share");
    if (!record) throw new WriteAuthorityChanged();
  }
  if (branchId != null) {
    const [branch] = await tx.select({ id: branchesTable.id }).from(branchesTable)
      .where(and(eq(branchesTable.id, branchId), isNull(branchesTable.archivedAt))).for("share");
    if (!branch) throw new WriteAuthorityChanged();
  }
}

// Authority, target and managed branch must still match when the row is locked.
// Lock the target first so simultaneous self-edits do not upgrade two share locks.
async function lockUserChange(
  tx: UserTx, req: Request, expected: LegacyUserScopeTarget,
  required: readonly string[], action: LegacyUserManagementAction | "impersonate" | "self_password",
) {
  const [target] = await tx.select().from(usersTable).where(eq(usersTable.id, expected.id)).for("update");
  if (!target || target.deletedAt || target.role !== expected.role || target.branchId !== expected.branchId)
    throw new WriteAuthorityChanged();
  await lockWriteActor(tx, req, required);
  const actor = req.user!;
  if (action === "self_password") {
    if (actor.id !== target.id) throw new WriteAuthorityChanged();
    return target;
  }

  const branchIds = new Set<number>();
  if (target.branchId != null) branchIds.add(target.branchId);
  if (target.role === "student" && actor.role !== "super_admin" && actor.id !== target.id) {
    const rows = await tx.select({ branch: studentsTable.branchId }).from(studentsTable)
      .where(and(eq(studentsTable.userId, target.id), isNull(studentsTable.deletedAt))).for("share");
    for (const row of rows) {
      if (row.branch == null) throw new WriteAuthorityChanged();
      branchIds.add(row.branch);
    }
  }
  const subject = { id: target.id, role: target.role, branchIds: [...branchIds], isDeleted: false, isActive: target.isActive };
  const principal = { id: actor.id, role: actor.role, visibleBranchIds: actor.role === "super_admin" ? null : actor.branchId ? [actor.branchId] : [] };
  const allowed = action === "impersonate"
    ? evaluateLegacyUserImpersonation(principal, subject).allowed
    : evaluateLegacyUserManagement(principal, subject, action).allowed;
  if (!allowed) throw new WriteAuthorityChanged();
  return target;
}

const userFileObjectStorage = new ObjectStorageService();

type UserUploadField = "avatarUrl" | "contractUrl" | "passportUrl";

async function prepareUserUpload(field: UserUploadField, objectPath: string): Promise<{
  objectPath: string;
  bytes: Buffer;
  contentType: string;
}> {
  const objectKey = canonicalizeKey(objectPath);
  if (!objectKey) throw new Error("USER_FILE_UPLOAD_INVALID_PATH");
  const file = await userFileObjectStorage.getObjectEntityFile(`/objects/${objectKey}`);
  const [metadata] = await file.getMetadata();
  const contentType = String(metadata.contentType ?? "").split(";", 1)[0].trim().toLowerCase();
  const [bytes] = await file.download();
  const extensionByMime: Record<string, string> = {
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
    "image/gif": "gif",
  };
  if (field !== "avatarUrl") extensionByMime["application/pdf"] = "pdf";
  const extension = extensionByMime[contentType];
  if (!extension) throw new Error("USER_FILE_UPLOAD_UNSUPPORTED_TYPE");
  const maxSize = field === "avatarUrl" ? 5 * 1024 * 1024 : 10 * 1024 * 1024;
  if (bytes.length <= 0 || bytes.length > maxSize) {
    throw new Error("USER_FILE_UPLOAD_INVALID_SIZE");
  }
  const stem = field === "avatarUrl" ? "avatar" : field === "passportUrl" ? "passport" : "contract";
  if (await validateUploadedFileBuffer(`${stem}.${extension}`, contentType, bytes)) {
    throw new Error("USER_FILE_UPLOAD_SIGNATURE_MISMATCH");
  }
  return { objectPath, bytes, contentType };
}

async function prepareUserAvatarUpload(objectPath: string) {
  try {
    return await prepareUserUpload("avatarUrl", objectPath);
  } catch (error) {
    const code = error instanceof Error ? error.message : "USER_FILE_UPLOAD_INVALID";
    throw new Error(code.replace("USER_FILE_UPLOAD_", "USER_AVATAR_UPLOAD_"));
  }
}

const ALLOWED_PATCH_FIELDS = ["email", "firstName", "lastName", "phone", "language", "avatarUrl", "startDate", "homeAddress", "passportNumber", "contractUrl", "passportUrl", "emergencyContactName", "emergencyContactPhone"];
const ADMIN_PATCH_FIELDS = [...ALLOWED_PATCH_FIELDS, "role", "isActive", "permissionOverrides", "branchId"];

async function canAssignActiveBranch(actorId: number, actorRole: string, branchId: number): Promise<boolean> {
  const [branch] = await db
    .select({ id: branchesTable.id })
    .from(branchesTable)
    .where(and(eq(branchesTable.id, branchId), isNull(branchesTable.archivedAt)));
  if (!branch) return false;
  if (actorRole === "super_admin") return true;
  const visibleBranchIds = await getVisibleBranchIds(actorId, actorRole);
  return visibleBranchIds !== null && visibleBranchIds.includes(branchId);
}

type LegacyUserScopeTarget = {
  id: number;
  role: string;
  branchId: number | null;
  deletedAt: Date | null;
};

async function resolveLegacyUserTargetBranchIds(target: LegacyUserScopeTarget): Promise<number[]> {
  if (target.branchId != null) return [target.branchId];
  if (target.role !== "student") return [];
  const rows = await db
    .select({ branchId: studentsTable.branchId })
    .from(studentsTable)
    .where(and(eq(studentsTable.userId, target.id), isNull(studentsTable.deletedAt)));
  return Array.from(new Set(
    rows
      .map((row) => row.branchId)
      .filter((branchId): branchId is number => branchId != null),
  ));
}

async function decideLegacyUserManagement(
  req: Request,
  target: LegacyUserScopeTarget,
  action: LegacyUserManagementAction,
): Promise<LegacyUserManagementDecision> {
  const visibleBranchIds = await getVisibleBranchIds(
    req.user!.id,
    req.user!.role,
    req.user!,
  );
  return evaluateLegacyUserManagement(
    { id: req.user!.id, role: req.user!.role, visibleBranchIds },
    {
      id: target.id,
      role: target.role,
      branchIds: await resolveLegacyUserTargetBranchIds(target),
      isDeleted: target.deletedAt != null,
    },
    action,
  );
}

async function auditLegacyUserManagementDenied(
  req: Request,
  targetId: number | null,
  action: LegacyUserManagementAction | "create" | "assign_role",
  reason: string,
): Promise<void> {
  await writeAudit({
    userId: req.user!.id,
    action: "user_management.denied",
    resource: "user",
    resourceId: targetId,
    changes: { attemptedAction: action, reason },
    ipAddress: req.ip ?? null,
  });
}

router.get("/users", crmAction("users.view"), requireAuth, requireRole(...STAFF_ROLES), async (req, res): Promise<void> => {
  const asStr = (v: unknown): string => (Array.isArray(v) ? v.join(",") : v == null ? "" : String(v));
  const role = asStr(req.query.role);
  const roles = asStr(req.query.roles);
  const search = asStr(req.query.search);
  const pageParams = parsePaginationParams(req, { defaultLimit: 50, maxLimit: "large" });

  const conditions = [isNull(usersTable.deletedAt)];
  const visibleBranchIds = await getVisibleBranchIds(
    req.user!.id,
    req.user!.role,
    req.user!,
  );
  if (visibleBranchIds !== null) {
    conditions.push(
      visibleBranchIds.length === 0
        ? sql<boolean>`false`
        : inArray(usersTable.branchId, visibleBranchIds),
    );
    conditions.push(notInArray(usersTable.role, [...AGENT_ROLES, "student"]));
  }
  if (role) conditions.push(eq(usersTable.role, role));
  if (roles) {
    const roleList = roles.split(",").map((r) => r.trim()).filter(Boolean);
    if (roleList.length > 0) conditions.push(inArray(usersTable.role, roleList));
  }
  if (search) {
    const searchCond = or(
      ilike(usersTable.firstName, `%${search}%`),
      ilike(usersTable.lastName, `%${search}%`),
      ilike(usersTable.email, `%${search}%`)
    );
    if (searchCond) conditions.push(searchCond);
  }

  const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
  const [{ count }] = await db.select({ count: sql<number>`count(*)` }).from(usersTable).where(whereClause);

  // Non-manager staff (staff/consultant/editor/accountant) may read a minimal
  // directory — id, name, role, active flag, avatar — so they can see WHO a
  // lead/student/application is assigned to. Contact details (email, phone) and
  // permission settings remain restricted to managers/admins.
  const isManager = MANAGER_ROLES.includes(req.user!.role) && await userHasPermission(req.user!, "users.view");
  const data = isManager
    ? await db
        .select({
          id: usersTable.id,
          email: usersTable.email,
          firstName: usersTable.firstName,
          lastName: usersTable.lastName,
          role: usersTable.role,
          phone: usersTable.phone,
          language: usersTable.language,
          isActive: usersTable.isActive,
          avatarUrl: usersTable.avatarUrl,
          branchId: usersTable.branchId,
          branchName: branchesTable.name,
          isSubAgentStaff: sql<boolean>`(${usersTable.role} = 'agent_staff' AND ${agentsTable.parentAgentId} IS NOT NULL)`,
          permissionOverrides: usersTable.permissionOverrides,
          createdAt: usersTable.createdAt,
        })
        .from(usersTable)
        .leftJoin(branchesTable, eq(usersTable.branchId, branchesTable.id))
        .leftJoin(agentsTable, and(
          eq(usersTable.role, "agent_staff"),
          eq(usersTable.managingAgentId, agentsTable.id),
          isNull(agentsTable.deletedAt),
        ))
        .where(whereClause)
        .orderBy(desc(usersTable.createdAt), desc(usersTable.id))
        .limit(pageParams.limit)
        .offset(pageParams.offset)
    : await db
        .select({
          id: usersTable.id,
          firstName: usersTable.firstName,
          lastName: usersTable.lastName,
          role: usersTable.role,
          isActive: usersTable.isActive,
          avatarUrl: usersTable.avatarUrl,
        })
        .from(usersTable)
        .where(whereClause)
        .orderBy(desc(usersTable.createdAt), desc(usersTable.id))
        .limit(pageParams.limit)
        .offset(pageParams.offset);

  res.json({ data, meta: buildPageMeta(Number(count), pageParams) });
});

router.post("/users", requireAuth, requirePermission("users.create"), validate({ body: createUserBodySchema }), async (req, res): Promise<void> => {
  const { email: normalizedEmail, firstName, lastName, role, phone, language, password, avatarUrl, branchId } =
    getValidated<{ body: typeof createUserBodySchema }>(req).body;

  const dbRoles = await db.select({ name: rolesTable.name }).from(rolesTable);
  const validRoles = [...new Set([...builtinRoles, ...dbRoles.map(r => r.name)])];
  if (!validRoles.includes(role)) {
    res.status(400).json({ error: "Invalid role" });
    return;
  }
  if (!canAssignUserRole(req.user!.role, role) || !canLegacyActorAssignRole(req.user!.role, role)) {
    await auditLegacyUserManagementDenied(req, null, "create", "role_assignment_denied");
    res.status(403).json({ error: "You cannot assign this role." });
    return;
  }

  if (requiresDirectBranch(role) && branchId == null) {
    res.status(400).json({
      code: "USER_BRANCH_REQUIRED",
      error: "A branch is required for this staff role.",
    });
    return;
  }
  if (branchId != null && !(await canAssignActiveBranch(req.user!.id, req.user!.role, branchId))) {
    res.status(403).json({
      code: "BRANCH_ASSIGNMENT_FORBIDDEN",
      error: "The selected branch is unavailable or outside your branch scope.",
    });
    return;
  }

  const [existingUser] = await db.select().from(usersTable).where(and(eq(usersTable.email, normalizedEmail), isNull(usersTable.deletedAt)));
  if (existingUser) {
    if (existingUser.role !== role) {
      res.status(409).json({ error: `This email is already in use by a ${existingUser.role} account. Same email cannot be used across different roles.` });
    } else {
      res.status(409).json({ error: "A user with this email already exists" });
    }
    return;
  }

  let passwordHash: string | undefined;
  if (password) {
    const pwd = validatePassword(password);
    if (!pwd.ok) {
      res.status(400).json({ error: pwd.message });
      return;
    }
    passwordHash = await bcrypt.hash(pwd.value, 10);
  }

  let preparedAvatar: Awaited<ReturnType<typeof prepareUserAvatarUpload>> | null = null;
  if (avatarUrl) {
    if (!avatarUrl.startsWith("/api/storage/objects/")) {
      res.status(400).json({ error: "Avatar must be an uploaded storage object" });
      return;
    }
    if (!(await callerOwnsObject(req.user!.id, avatarUrl))) {
      res.status(403).json({ error: "The uploaded avatar does not belong to this account" });
      return;
    }
    try {
      preparedAvatar = await prepareUserAvatarUpload(avatarUrl);
    } catch (error) {
      const code = error instanceof Error ? error.message : "USER_AVATAR_UPLOAD_INVALID";
      if (code === "USER_AVATAR_UPLOAD_INVALID_SIZE") {
        res.status(413).json({ error: "Avatar is empty or exceeds 5 MB", code });
      } else {
        res.status(400).json({ error: "Avatar content is invalid", code });
      }
      return;
    }
  }
  let user: typeof usersTable.$inferSelect;
  try {
    user = await db.transaction(async (tx) => {
      await lockWriteActor(tx, req, ["users.create"]);
      await lockAssignment(tx, role, branchId ?? null);
      if (preparedAvatar && !await consumeFinalizedUploadGrantInDrizzle(tx, {
        objectPath: preparedAvatar.objectPath,
        uploadedBy: req.user!.id,
        bytes: preparedAvatar.bytes,
        contentType: preparedAvatar.contentType,
      })) throw new Error("USER_AVATAR_UPLOAD_GRANT_NOT_FINALIZED");
      const [created] = await tx.insert(usersTable).values({
        email: normalizedEmail,
        firstName, lastName, role,
        phone: phone || null,
        language: language || "en",
        avatarUrl: avatarUrl || null,
        branchId: branchId ?? null,
        isActive: true,
        emailVerified: true,
        passwordHash: passwordHash || null,
      }).returning();
      await tx.insert(auditLogsTable).values({
        userId: req.user!.id,
        action: "create_user",
        resource: "user",
        resourceId: created.id,
        changes: JSON.stringify({ role, branchId: branchId ?? null }),
        ipAddress: req.ip ?? null,
      });
      return created;
    });
  } catch (error) {
    if (error instanceof Error && error.message === "USER_AVATAR_UPLOAD_GRANT_NOT_FINALIZED") {
      res.status(409).json({ error: "Uploaded avatar is not finalized or has already been used", code: "UPLOAD_GRANT_NOT_FINALIZED" });
      return;
    }
    throw error;
  }
  res.status(201).json(userProfile(user));
});

router.get("/users/:id", requireAuth, requireRole(...MANAGER_ROLES), requirePermission("users.view"), async (req, res): Promise<void> => {
  const id = recordId(req.params.id);
  if (id === null) { res.status(400).json({ error: "Invalid user ID" }); return; }
  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, id));
  if (!user) { res.status(404).json({ error: "User not found" }); return; }
  const decision = await decideLegacyUserManagement(req, user, "read");
  if (!decision.allowed) {
    await auditLegacyUserManagementDenied(req, id, "read", decision.reason);
    res.status(403).json({ code: "USER_SCOPE_FORBIDDEN", error: "User is outside your management scope." });
    return;
  }
  res.json(userProfile(user));
});

router.patch("/users/:id", crmAction("users.edit"), requireAuth, async (req, res): Promise<void> => {
  const id = recordId(req.params.id);
  if (id === null) { res.status(400).json({ error: "Invalid user ID" }); return; }
  const isAdmin = await userHasPermission(req.user!, "users.edit");
  const isSelf = req.user!.id === id;

  if (!isAdmin && !isSelf) {
    res.status(403).json({ error: "Insufficient permissions" });
    return;
  }

  // Resolve the target before accepting privileged fields. Account tiers are
  // strict: an actor may manage only lower-tier accounts (super_admin excepted).
  const [targetCheck] = await db.select({
    id: usersTable.id,
    role: usersTable.role,
    branchId: usersTable.branchId,
    avatarUrl: usersTable.avatarUrl,
    contractUrl: usersTable.contractUrl,
    passportUrl: usersTable.passportUrl,
    deletedAt: usersTable.deletedAt,
  })
    .from(usersTable).where(eq(usersTable.id, id));
  if (!targetCheck) {
    res.status(404).json({ error: "User not found" });
    return;
  }

  const managementDecision = await decideLegacyUserManagement(req, targetCheck, "update");
  if (!managementDecision.allowed || (!isSelf && !canManageTargetAccount(req.user!.role, targetCheck.role))) {
    await auditLegacyUserManagementDenied(
      req,
      id,
      "update",
      managementDecision.allowed ? "peer_or_higher_privilege" : managementDecision.reason,
    );
    res.status(403).json({ code: "USER_SCOPE_FORBIDDEN", error: "User is outside your management scope." });
    return;
  }

  if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
    res.status(400).json({ error: "Invalid profile" });
    return;
  }
  const AGENT_IMMUTABLE_ROLES = ["agent", "sub_agent"];
  if (!isAdmin && AGENT_IMMUTABLE_ROLES.includes(req.user!.role)) {
    const IMMUTABLE_FIELDS = ["email", "firstName", "lastName"];
    const attempted = IMMUTABLE_FIELDS.filter(f => req.body[f] !== undefined);
    if (attempted.length > 0) {
      await writeAudit({
        userId: req.user!.id,
        action: "profile_immutable_field_change_denied",
        resource: "user",
        resourceId: id,
        changes: { attempted },
        ipAddress: req.ip ?? null,
      });
      res.status(403).json({ error: "Email, first name and last name can only be changed by an admin." });
      return;
    }
  }

  const allowedFields = isAdmin ? ADMIN_PATCH_FIELDS : ALLOWED_PATCH_FIELDS;
  const updates: Record<string, unknown> = {};
  for (const key of allowedFields) {
    if (req.body[key] !== undefined) updates[key] = req.body[key];
  }

  if (updates.email !== undefined) {
    const email = z.string().trim().toLowerCase().max(255).email().safeParse(updates.email);
    if (!email.success) { res.status(400).json({ error: "Invalid email" }); return; }
    updates.email = email.data;
  }
  if (!isAdmin && updates.role !== undefined) {
    delete updates.role;
  }

  if (updates.role !== undefined) {
    const dbR = await db.select({ name: rolesTable.name }).from(rolesTable);
    const valid = [...new Set([...builtinRoles, ...dbR.map(r => r.name)])];
    if (!valid.includes(updates.role as string)) {
      res.status(400).json({ error: "Invalid role" });
      return;
    }
    if (isSelf) {
      res.status(403).json({ error: "You cannot change your own role." });
      return;
    }
    if (!canAssignUserRole(req.user!.role, updates.role as string) ||
        !canLegacyActorAssignRole(req.user!.role, updates.role as string)) {
      await auditLegacyUserManagementDenied(req, id, "assign_role", "role_assignment_denied");
      res.status(403).json({ error: "You cannot assign this role." });
      return;
    }
  }

  if (updates.permissionOverrides !== undefined && req.user!.role !== "super_admin") {
    await auditLegacyUserManagementDenied(req, id, "update", "permission_overrides_require_super_admin");
    res.status(403).json({
      code: "PERMISSION_OVERRIDE_REQUIRES_SUPER_ADMIN",
      error: "Permission overrides require Super Admin approval.",
    });
    return;
  }


  if (updates.branchId !== undefined) {
    const parsedBranchId = branchIdBodySchema.safeParse(updates.branchId);
    if (!parsedBranchId.success) {
      res.status(400).json({ error: "branchId must be a positive integer or null" });
      return;
    }
    updates.branchId = parsedBranchId.data;
  }

  if (isSelf && (updates.permissionOverrides !== undefined || updates.isActive !== undefined ||
      (updates.branchId !== undefined && updates.branchId !== targetCheck.branchId))) {
    res.status(403).json({ error: "You cannot change your own access" });
    return;
  }
  const branchAssignmentChanged = updates.role !== undefined || updates.branchId !== undefined;
  if (branchAssignmentChanged) {
    const finalRole = (updates.role as string | undefined) ?? targetCheck.role;
    const finalBranchId = updates.branchId !== undefined
      ? updates.branchId as number | null
      : targetCheck.branchId;
    if (requiresDirectBranch(finalRole) && finalBranchId == null) {
      res.status(400).json({
        code: "USER_BRANCH_REQUIRED",
        error: "A branch is required for this staff role.",
      });
      return;
    }
    if (finalBranchId != null && updates.branchId !== undefined &&
        !(await canAssignActiveBranch(req.user!.id, req.user!.role, finalBranchId))) {
      res.status(403).json({
        code: "BRANCH_ASSIGNMENT_FORBIDDEN",
        error: "The selected branch is unavailable or outside your branch scope.",
      });
      return;
    }
  }

  if (updates.permissionOverrides !== undefined) {
    const po = updates.permissionOverrides;
    if (po === null) {
      updates.permissionOverrides = null;
    } else if (typeof po !== "object" || Array.isArray(po)) {
      res.status(400).json({ error: "permissionOverrides must be an object" });
      return;
    } else {
      const cleaned: Record<string, boolean> = {};
      for (const [k, v] of Object.entries(po as Record<string, unknown>)) {
        if (typeof v !== "boolean" || !getAllPermissions().includes(k)) {
          res.status(400).json({ error: "Unknown permission or invalid grant" });
          return;
        }
        cleaned[k] = v;
      }
      updates.permissionOverrides = cleaned;
    }
  }

  if (updates.isActive !== undefined) {
    if (typeof updates.isActive !== "boolean") {
      res.status(400).json({ error: "isActive must be a boolean" });
      return;
    }
    updates.activationPending = false;
    if (!updates.isActive) {
      updates.passwordResetToken = null;
      updates.passwordResetExpires = null;
      updates.emailVerificationToken = null;
    }
  }

  const preparedFiles: Array<Awaited<ReturnType<typeof prepareUserUpload>> & { field: UserUploadField }> = [];
  for (const field of ["avatarUrl", "contractUrl", "passportUrl"] as const) {
    if (updates[field] === undefined) continue;
    const value = typeof updates[field] === "string" ? updates[field].trim() : updates[field];
    if (value === targetCheck[field]) {
      delete updates[field];
    } else if (value === "" || value === null) {
      updates[field] = null;
    } else if (typeof value !== "string" || !value.startsWith("/api/storage/objects/")) {
      res.status(400).json({ error: `${field} must be an uploaded storage object` });
      return;
    } else {
      if (!(await callerOwnsObject(req.user!.id, value))) {
        res.status(403).json({ error: `The uploaded file does not belong to this account (${field})` });
        return;
      }
      try {
        preparedFiles.push({ field, ...(await prepareUserUpload(field, value)) });
        updates[field] = value;
      } catch (error) {
        const code = error instanceof Error ? error.message : "USER_FILE_UPLOAD_INVALID";
        res.status(code === "USER_FILE_UPLOAD_INVALID_SIZE" ? 413 : 400)
          .json({ error: `Uploaded file content is invalid (${field})`, code });
        return;
      }
    }
  }

  if (Object.keys(updates).length === 0) {
    res.status(400).json({ error: "No valid fields to update" });
    return;
  }

  let oldPhone: string | null = null;
  if (updates.phone !== undefined) {
    const [pre] = await db.select({ phone: usersTable.phone, role: usersTable.role }).from(usersTable).where(eq(usersTable.id, id));
    if (pre && AGENT_ROLES.includes(pre.role as any)) oldPhone = pre.phone ?? null;
  }
  let user: any = null;
  let syncedAgentId: number | null = null;
  try {
    await db.transaction(async (tx) => {
      const current = await lockUserChange(tx, req, targetCheck, isAdmin ? ["users.edit"] : [], "update");
      if (branchAssignmentChanged) await lockAssignment(tx, (updates.role as string | undefined) ?? current.role,
        updates.branchId === undefined ? current.branchId : updates.branchId as number | null);
      const addressChanged = updates.email !== undefined && updates.email !== current.email;
      if (addressChanged) {
        // A verified address and its recovery grants belong to the previous identity.
        updates.emailVerified = false;
        updates.passwordResetToken = null;
        updates.passwordResetExpires = null;
        updates.emailVerificationToken = null;
      }
      for (const file of preparedFiles) {
        if (!await consumeFinalizedUploadGrantInDrizzle(tx, {
          objectPath: file.objectPath,
          uploadedBy: req.user!.id,
          bytes: file.bytes,
          contentType: file.contentType,
        })) throw new Error("USER_FILE_UPLOAD_GRANT_NOT_FINALIZED");
      }
      const [u] = await tx.update(usersTable).set(updates).where(eq(usersTable.id, id)).returning();
      if (!u) return;
      user = u;
      if (!u.isActive || addressChanged || current.role !== u.role || current.branchId !== u.branchId ||
          !isDeepStrictEqual(current.permissionOverrides, u.permissionOverrides)) {
        await revokeAccountAccess(tx, id);
      }
      if (updates.phone !== undefined && AGENT_ROLES.includes(u.role as any)) {
        const phoneE164 = toE164(u.phone ?? null);
        const [agentRow] = await tx.update(agentsTable)
          .set({ phone: u.phone ?? null, phoneE164 })
          .where(eq(agentsTable.userId, u.id))
          .returning({ id: agentsTable.id });
        syncedAgentId = agentRow?.id ?? null;
      }
      await tx.insert(auditLogsTable).values({
        userId: req.user!.id,
        action: "update_user",
        resource: "user",
        resourceId: id,
        changes: JSON.stringify({ changedFields: Object.keys(updates) }),
        ipAddress: req.ip ?? null,
      });
    });
  } catch (error) {
    if (error instanceof Error && error.message === "USER_FILE_UPLOAD_GRANT_NOT_FINALIZED") {
      res.status(409).json({
        error: "Uploaded file is not finalized or has already been used",
        code: "UPLOAD_GRANT_NOT_FINALIZED",
      });
      return;
    }
    throw error;
  }
  if (!user) { res.status(404).json({ error: "User not found" }); return; }
  if (updates.phone !== undefined && AGENT_ROLES.includes(user.role as any) && syncedAgentId !== null) {
    await writeAudit({
      userId: req.user!.id,
      action: "agent_profile_field_changed",
      resource: "agent_profile",
      resourceId: syncedAgentId,
      changes: { phone: { from: oldPhone, to: user.phone ?? null } },
      ipAddress: req.ip ?? null,
    });
    try {
      const [agentInfo] = await db.select({
        id: agentsTable.id,
        firstName: agentsTable.firstName,
        lastName: agentsTable.lastName,
        companyName: agentsTable.companyName,
      }).from(agentsTable).where(eq(agentsTable.id, syncedAgentId));
      if (agentInfo) {
        const agentName = `${agentInfo.firstName ?? ""} ${agentInfo.lastName ?? ""}`.trim() || agentInfo.companyName || `Agent #${agentInfo.id}`;
        await dispatchAgentProfileChangedNotif({
          agentId: agentInfo.id,
          agentName,
          changedFields: { phone: { from: oldPhone, to: user.phone ?? null } },
          actorUserId: req.user!.id,
          actionUrl: `/staff/agents/${agentInfo.id}`,
        });
      }
    } catch (err) {
      console.error("[users/patch] phone notification failed:", err);
    }
  }
  res.json(userProfile(user));
});

router.delete("/users/:id", requireAuth, requirePermission("users.delete"), async (req, res): Promise<void> => {
  const id = recordId(req.params.id);
  if (id === null) { res.status(400).json({ error: "Invalid user ID" }); return; }
  if (req.user!.id === id) {
    res.status(400).json({ error: "Cannot delete your own account" });
    return;
  }
  const [existing] = await db.select({
    id: usersTable.id,
    email: usersTable.email,
    role: usersTable.role,
    branchId: usersTable.branchId,
    deletedAt: usersTable.deletedAt,
  })
    .from(usersTable)
    .where(and(eq(usersTable.id, id), isNull(usersTable.deletedAt)));
  if (!existing) { res.status(404).json({ error: "User not found" }); return; }
  const decision = await decideLegacyUserManagement(req, existing, "delete");
  if (!decision.allowed || !canManageTargetAccount(req.user!.role, existing.role)) {
    await auditLegacyUserManagementDenied(
      req,
      id,
      "delete",
      decision.allowed ? "peer_or_higher_privilege" : decision.reason,
    );
    res.status(403).json({ code: "USER_SCOPE_FORBIDDEN", error: "User is outside your management scope." });
    return;
  }

  // Soft-delete: set deletedAt/deletedBy, deactivate, and free the email so
  // a fresh account can reuse the same address. Original is preserved with a
  // `<id>__deleted_<email>` prefix for forensic reference and to keep the
  // unique index satisfied.
  const renamedEmail = existing.email
    ? `${id}__deleted_${existing.email}`.slice(0, 255)
    : null;
  await db.transaction(async (tx) => {
    const target = await lockUserChange(tx, req, existing, ["users.delete"], "delete");
    if (target.email !== existing.email) throw new WriteAuthorityChanged();
    await revokeAccountAccess(tx, id);
    await tx.update(usersTable).set({
    passwordResetToken: null, passwordResetExpires: null, emailVerificationToken: null,
    deletedAt: sql`now()`,
    deletedBy: req.user!.id,
    isActive: false,
    email: renamedEmail,
  }).where(eq(usersTable.id, id));
    await writeAuditInTransaction(tx, req.user!.id, "delete_user", "user", id, { soft: true }, req.ip);

  });
  res.sendStatus(204);
});

// Hard-delete (purge) — super_admin only. Drops the row entirely; only run
// after audit / commission references have been re-attributed.
router.post("/users/:id/purge", crmAction("users.delete"), requireAuth, requireRole("super_admin"), async (req, res): Promise<void> => {
  const id = recordId(req.params.id);
  if (id === null) { res.status(400).json({ error: "Invalid user ID" }); return; }
  if (req.user!.id === id) {
    res.status(400).json({ error: "Cannot purge your own account" });
    return;
  }
  const result = await db.transaction(async (tx) => {
    await lockWriteActor(tx, req, ["users.delete"]);
    const [retired] = await tx.select({ deletedAt: usersTable.deletedAt, active: usersTable.isActive })
      .from(usersTable).where(eq(usersTable.id, id)).for("update");
    if (!retired?.deletedAt || retired.active !== false) throw new WriteAuthorityChanged();
    await revokeAccountAccess(tx, id);
    const result = await tx.delete(usersTable).where(eq(usersTable.id, id));
    await writeAuditInTransaction(tx, req.user!.id, "purge_user", "user", id, { hard: true }, req.ip);
    return result;
  });
  res.json({ success: true, deleted: result.rowCount ?? 0 });
});

router.post("/users/:id/set-password", requireAuth, requirePermission("users.edit"), async (req, res): Promise<void> => {
  const id = recordId(req.params.id);
  if (id === null) { res.status(400).json({ error: "Invalid user ID" }); return; }
  if (req.user!.id === id) {
    res.status(400).json({ error: "Use the authenticated change-password flow for your own account." });
    return;
  }
  const { password } = req.body;
  const pwd = validatePassword(password);
  if (!pwd.ok) {
    res.status(400).json({ error: pwd.message });
    return;
  }
  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, id));
  if (!user) { res.status(404).json({ error: "User not found" }); return; }
  const decision = await decideLegacyUserManagement(req, user, "set_password");
  if (!decision.allowed || !canManageTargetAccount(req.user!.role, user.role)) {
    await auditLegacyUserManagementDenied(
      req,
      id,
      "set_password",
      decision.allowed ? "peer_or_higher_privilege" : decision.reason,
    );
    res.status(403).json({ code: "USER_SCOPE_FORBIDDEN", error: "User is outside your management scope." });
    return;
  }
  const hash = await bcrypt.hash(pwd.value, 10);
  await db.transaction(async tx => {
    await lockUserChange(tx, req, user, ["users.edit"], "set_password");
    const changed=await tx.update(usersTable).set({passwordHash:hash,passwordResetToken:null,passwordResetExpires:null})
      .where(and(eq(usersTable.id,id),user.passwordHash===null?isNull(usersTable.passwordHash):eq(usersTable.passwordHash,user.passwordHash))).returning({id:usersTable.id});
    if (!changed.length) throw Object.assign(new Error("Password state changed"),{status:409});
    await revokeAccountAccess(tx, id);
    await writeAuditInTransaction(tx, req.user!.id, "auth.set_password", "user", id, { adminInitiated: true }, req.ip);
  });
  res.json({ success: true });
});

router.get("/users/me/profile", crmAction("session.self"), requireAuth, async (req, res): Promise<void> => {
  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, req.user!.id));
  if (!user) { res.status(404).json({ error: "User not found" }); return; }
  res.json(userProfile(user));
});

router.post("/users/me/change-password", crmAction("session.self"), requireAuth, async (req, res): Promise<void> => {
  const { currentPassword, newPassword } = req.body;
  if (!currentPassword || !newPassword) {
    res.status(400).json({ error: "Current and new password are required" });
    return;
  }
  const pwd = validatePassword(newPassword);
  if (!pwd.ok) {
    res.status(400).json({ error: pwd.message });
    return;
  }
  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, req.user!.id));
  if (!user || !user.passwordHash) {
    res.status(400).json({ error: "Cannot change password" });
    return;
  }
  const valid = await bcrypt.compare(currentPassword, user.passwordHash);
  if (!valid) {
    res.status(400).json({ error: "Current password is incorrect" });
    return;
  }
  const hash = await bcrypt.hash(pwd.value, 10);
  await db.transaction(async tx => {
    await lockUserChange(tx, req, user, [], "self_password");
    const changed=await tx.update(usersTable).set({passwordHash:hash,passwordResetToken:null,passwordResetExpires:null})
      .where(and(eq(usersTable.id,req.user!.id),user.passwordHash===null?isNull(usersTable.passwordHash):eq(usersTable.passwordHash,user.passwordHash))).returning({id:usersTable.id});
    if (!changed.length) throw Object.assign(new Error("Password state changed"),{status:409});
    await revokeAccountAccess(tx, req.user!.id, getSessionId(req));
    await writeAuditInTransaction(tx, req.user!.id, "auth.change_password", "user", req.user!.id, {}, req.ip);
  });
  res.json({ success: true });
});

router.post("/users/:id/impersonate", requireAuth, requirePermission("users.edit"), async (req, res): Promise<void> => {
  const id = recordId(req.params.id);
  if (id === null) { res.status(400).json({ error: "Invalid user ID" }); return; }
  if (req.user!.id === id) {
    res.status(400).json({ error: "Cannot impersonate yourself" });
    return;
  }
  const [targetUser] = await db.select().from(usersTable).where(eq(usersTable.id, id));
  if (!targetUser) { res.status(404).json({ error: "User not found" }); return; }

  if (adminMfaRequired(targetUser)) {
    res.status(403).json({ error: "This account requires direct two-step sign-in" });
    return;
  }
  const currentSid = req.cookies[SESSION_COOKIE];
  if (!currentSid) { res.status(400).json({ error: "Session cookie required for impersonation" }); return; }
  const currentSession = await getSession(currentSid);
  if (!currentSession || currentSession.originalSid) {
    await logAudit(req.user!.id, "auth.impersonate.denied", "user", id, {
      reason: currentSession ? "nested_impersonation" : "invalid_session",
      targetRole: targetUser.role,
    }, req.ip);
    res.status(403).json({ error: "Impersonation cannot be started from this session" });
    return;
  }

  const targetBranchIds = await resolveLegacyUserTargetBranchIds(targetUser);
  const visibleBranchIds = await getVisibleBranchIds(
    req.user!.id,
    req.user!.role,
    req.user!,
  );
  const decision = evaluateLegacyUserImpersonation(
    { id: req.user!.id, role: req.user!.role, visibleBranchIds },
    {
      id: targetUser.id,
      role: targetUser.role,
      branchIds: targetBranchIds,
      isActive: targetUser.isActive,
      isDeleted: targetUser.deletedAt != null,
    },
  );
  if (!decision.allowed) {
    await logAudit(req.user!.id, "auth.impersonate.denied", "user", id, {
      reason: decision.reason,
      targetRole: targetUser.role,
      targetBranchIds,
    }, req.ip);
    res.status(403).json({ error: "Impersonation is not permitted for this target" });
    return;
  }

  const sessionData: SessionData = {
    user: {
      id: targetUser.id,
      replitId: targetUser.replitId || `impersonated-${targetUser.id}`,
      email: targetUser.email,
      firstName: targetUser.firstName,
      lastName: targetUser.lastName,
      role: targetUser.role,
      avatarUrl: targetUser.avatarUrl,
      language: targetUser.language,
      isActive: targetUser.isActive,
      emailVerified: targetUser.emailVerified,
    },
    access_token: `impersonation-${Date.now()}`,
    originalSid: currentSid,
    issued_at: currentSession.issued_at,
  };

  const sid = await db.transaction(async tx => {
    const current = await lockUserChange(tx, req, targetUser, ["users.edit"], "impersonate");
    if (adminMfaRequired(current) || current.updatedAt.getTime() !== targetUser.updatedAt.getTime()) throw new WriteAuthorityChanged();
    const childSid = await createSession(sessionData, undefined, tx);
      await writeAuditInTransaction(tx, req.user!.id, "auth.impersonate.start", "user", id, {
      targetRole: targetUser.role, targetBranchIds, policyReason: decision.reason,
    }, req.ip);
    return childSid;
  });
  res.cookie(SESSION_COOKIE, sid, getSessionCookieOptions(req, SESSION_TTL));
  let redirectTo = "/staff";
  if (ADMIN_ROLES.includes(targetUser.role as any)) redirectTo = "/admin";
  else if (targetUser.role === "student") redirectTo = "/student";
  else if (["agent", "sub_agent", "agent_staff"].includes(targetUser.role)) redirectTo = "/agent";
  else if (STAFF_ROLES.includes(targetUser.role as any)) redirectTo = "/staff";
  res.json({ success: true, redirectTo, role: targetUser.role });
});

router.use(handleWriteAuthorityError);
export default router;
