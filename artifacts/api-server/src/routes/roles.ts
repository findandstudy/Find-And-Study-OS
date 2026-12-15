import { crmAction } from "../lib/auth";
import { lockWriteActor, handleWriteAuthorityError } from "../lib/writeAuthority";
import { writeAuditInTransaction } from "../lib/transactionAudit";
import { Router, type IRouter, type ErrorRequestHandler } from "express";
import {
  db,
  rolesTable,
  usersTable,
  PERMISSION_CATEGORIES,
  DEFAULT_ROLE_PERMISSIONS,
  getAllPermissions,
} from "@workspace/db";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { requireAuth, requirePermission, requireRole } from "../lib/auth";
import { validate, getValidated } from "../middlewares/validate";

const createRoleBodySchema = z.object({
  name: z.string().trim().min(1),
  displayName: z.string().trim().min(1),
  description: z.string().trim().optional().nullable(),
  color: z.string().trim().optional(),
  permissions: z.array(z.string().refine(key => getAllPermissions().includes(key), "Unknown permission")).optional(),
});

const patchRoleBodySchema = z.object({
  name: z.string().trim().min(1).optional(),
  displayName: z.string().trim().min(1).optional(),
  description: z.string().trim().optional().nullable(),
  color: z.string().trim().optional(),
  permissions: z.array(z.string().refine(key => getAllPermissions().includes(key), "Unknown permission")).optional(),
}).refine(obj => Object.keys(obj).length > 0, { message: "No valid fields to update" });

const router: IRouter = Router();
router.use("/roles", (_req, res, next) => { res.set("Cache-Control", "private, no-store"); next(); });

const reserved = (name: string) => !name || name in DEFAULT_ROLE_PERMISSIONS;
const slugify = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
class RoleConflict extends Error {}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
async function checkUnassigned(tx: Tx, name: string) {
  const [assigned] = await tx.select({ id: usersTable.id }).from(usersTable).where(eq(usersTable.role, name)).limit(1);
  if (assigned) throw new RoleConflict("Reassign users before changing this role name");
}

router.get("/roles", requireAuth, requirePermission("users.view"), async (_req, res): Promise<void> => {
  const roles = await db.select().from(rolesTable).orderBy(rolesTable.id);
  res.json({ data: roles });
});

router.get("/roles/permissions-schema", requireAuth, requirePermission("users.manage_roles"), async (_req, res): Promise<void> => {
  res.json({ data: PERMISSION_CATEGORIES });
});

router.get("/roles/:id", requireAuth, requirePermission("users.view"), async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!/^[1-9]\d*$/.test(String(req.params.id)) || !Number.isSafeInteger(id) || id > 2147483647) {
    res.status(400).json({ error: "Invalid role id" }); return;
  }
  const [role] = await db.select().from(rolesTable).where(eq(rolesTable.id, id));
  if (!role) {
    res.status(404).json({ error: "Role not found" });
    return;
  }
  res.json(role);
});

router.post("/roles", crmAction("users.manage_roles"), requireAuth, requireRole("super_admin"), validate({ body: createRoleBodySchema }), async (req, res): Promise<void> => {
  const { name, displayName, description, color, permissions } = getValidated<{ body: typeof createRoleBodySchema }>(req).body;

  const slug = slugify(name);
  if (reserved(slug)) { res.status(409).json({ error: "Reserved or invalid role name" }); return; }
  const validPerms = [...new Set(permissions ?? [])];
  const [role] = await db.transaction(async (tx) => {
    await lockWriteActor(tx, req, ["users.manage_roles"]);
    await checkUnassigned(tx, slug);
    const [role] = await tx.insert(rolesTable)
    .values({
      name: slug,
      displayName,
      description: description || null,
      color: color || "blue",
      isSystem: false,
      permissions: validPerms,
    })
    .onConflictDoNothing({ target: rolesTable.name }).returning();
    if (!role) throw new RoleConflict("Role name already exists");
    await writeAuditInTransaction(tx, req.user!.id, "create_role", "role", role.id, {
    name: slug,
    permissions: validPerms,
  }, req.ip);
    return [role];
  });
  res.status(201).json(role);
});

router.patch("/roles/:id", crmAction("users.manage_roles"), requireAuth, requireRole("super_admin"), validate({ body: patchRoleBodySchema }), async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!/^[1-9]\d*$/.test(String(req.params.id)) || !Number.isSafeInteger(id) || id > 2147483647) {
    res.status(400).json({ error: "Invalid role id" }); return;
  }
  const [existing] = await db.select().from(rolesTable).where(eq(rolesTable.id, id));
  if (!existing) {
    res.status(404).json({ error: "Role not found" });
    return;
  }

  const body = getValidated<{ body: typeof patchRoleBodySchema }>(req).body;
  const updates: Record<string, unknown> = {};
  if (body.displayName !== undefined) updates.displayName = body.displayName;
  if (body.description !== undefined) updates.description = body.description;
  if (body.color !== undefined) updates.color = body.color;
  if (body.permissions !== undefined) {
    const allPerms = getAllPermissions();
    updates.permissions = body.permissions.filter((p) => allPerms.includes(p));
  }
  if (body.name !== undefined && slugify(body.name) !== existing.name) {
    const target = slugify(body.name);
    if (existing.isSystem || reserved(existing.name) || reserved(target)) {
      res.status(409).json({ error: "Cannot rename a system role or use a reserved name" }); return;
    }
    updates.name = target;
  }

  if (Object.keys(updates).length === 0) {
    res.status(400).json({ error: "No valid fields to update" });
    return;
  }

  const [role] = await db.transaction(async (tx) => {
    await lockWriteActor(tx, req, ["users.manage_roles"]);
    const [current] = await tx.select().from(rolesTable).where(eq(rolesTable.id, id)).for("update");
    if (!current || current.name !== existing.name || current.isSystem !== existing.isSystem) {
      throw new RoleConflict("Role changed, reload and retry");
    }
    if (typeof updates.name === "string") {
      await checkUnassigned(tx, current.name);
      await checkUnassigned(tx, updates.name);
    }
    const [role] = await tx.update(rolesTable).set(updates).where(eq(rolesTable.id, id)).returning();
    await writeAuditInTransaction(tx, req.user!.id, "update_role", "role", id, updates, req.ip);
    return [role];
  });
  res.json(role);
});

router.delete("/roles/:id", crmAction("users.manage_roles"), requireAuth, requireRole("super_admin"), async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!/^[1-9]\d*$/.test(String(req.params.id)) || !Number.isSafeInteger(id) || id > 2147483647) {
    res.status(400).json({ error: "Invalid role id" }); return;
  }
  const [existing] = await db.select().from(rolesTable).where(eq(rolesTable.id, id));
  if (!existing) {
    res.status(404).json({ error: "Role not found" });
    return;
  }
  if (existing.isSystem || reserved(existing.name)) {
    res.status(400).json({ error: "Cannot delete system roles" });
    return;
  }
  await db.transaction(async (tx) => {
    await lockWriteActor(tx, req, ["users.manage_roles"]);
    const [current] = await tx.select().from(rolesTable).where(eq(rolesTable.id, id)).for("update");
    if (!current || current.isSystem || current.name !== existing.name) throw new RoleConflict("Role changed, reload and retry");
    await checkUnassigned(tx, current.name);
    await tx.delete(rolesTable).where(eq(rolesTable.id, id));
    await writeAuditInTransaction(tx, req.user!.id, "delete_role", "role", id, { name: existing.name }, req.ip);

  });
  res.sendStatus(204);
});

const roleConflict: ErrorRequestHandler = (error, _req, res, next) => {
  if (error instanceof RoleConflict) { res.status(409).json({ error: error.message }); return; }
  if (error?.cause?.code === "23505" && error?.cause?.table === "roles") {
    res.status(409).json({ error: "Role name already exists" }); return;
  }
  next(error);
};
router.use(handleWriteAuthorityError, roleConflict);
export default router;
