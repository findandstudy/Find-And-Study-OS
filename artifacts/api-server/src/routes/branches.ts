import { crmAction } from "../lib/auth";
import { intakeBranchId } from "../lib/branchAssignment";
import { writeAuditInTransaction } from "../lib/transactionAudit";
import { Router, type IRouter } from "express";
import { db, branchesTable, agentBranchesTable, agentsTable, usersTable, auditLogsTable } from "@workspace/db";
import { eq, isNull, and, sql, inArray, getTableColumns } from "drizzle-orm";
import { z } from "zod";
import { requireAuth, requireRole, logAudit } from "../lib/auth";
import { validate, getValidated } from "../middlewares/validate";
import { STAFF_ROLES } from "../lib/roles";
import { getVisibleBranchIds } from "../lib/branchScope";
import { callerOwnsObject, canonicalizeKey } from "../lib/objectAuthz";
import { ObjectStorageService } from "../lib/objectStorage";
import { validateUploadedFileBuffer } from "../lib/fileUploadValidation";
import { consumeFinalizedUploadGrantInDrizzle } from "../lib/uploadGrant";

// Optional URL/email fields arrive from the UI as "" when the user clears them.
// Coerce blank strings to null BEFORE .email()/.url() so clearing a field never
// trips validation (Job D: "Branch save 400 on empty contactEmail/logoUrl").
const emptyToNull = (v: unknown) => (typeof v === "string" && v.trim() === "" ? null : v);

// Logos are uploaded to object storage and stored as a RELATIVE path
// (/api/storage/objects/branding/...), not an absolute URL — so a strict
// z.url() rejects every branch that carries a logo. Mirror the agents route's
// isValidStorageUrl rule: accept a relative storage path or an absolute https
// URL (empty/cleared already coerced to null by emptyToNull above).
const isStorageUrl = (v: string): boolean =>
  v.startsWith("/api/storage/objects/") || v.startsWith("https://");

const logoUrlSchema = z.preprocess(
  emptyToNull,
  z
    .string()
    .trim()
    .refine(isStorageUrl, { message: "Geçersiz logo adresi." })
    .nullable()
    .optional(),
);

const createBranchBodySchema = z.object({
  name: z.string().trim().min(1, "Şube adı zorunludur."),
  country: z.string().trim().optional().nullable(),
  city: z.string().trim().optional().nullable(),
  contactName: z.string().trim().optional().nullable(),
  contactEmail: z.preprocess(emptyToNull, z.string().trim().email().nullable().optional()),
  contactPhone: z.string().trim().optional().nullable(),
  contactUserId: z.number().int().optional().nullable(),
  logoUrl: logoUrlSchema,
  notes: z.string().trim().optional().nullable(),
});

const patchBranchBodySchema = z.object({
  name: z.string().trim().min(1, "Şube adı boş olamaz.").optional(),
  country: z.string().trim().optional().nullable(),
  city: z.string().trim().optional().nullable(),
  contactName: z.string().trim().optional().nullable(),
  contactEmail: z.preprocess(emptyToNull, z.string().trim().email().nullable().optional()),
  contactPhone: z.string().trim().optional().nullable(),
  contactUserId: z.number().int().optional().nullable(),
  logoUrl: logoUrlSchema,
  notes: z.string().trim().optional().nullable(),
});

const router: IRouter = Router();
const branchLogoObjectStorage = new ObjectStorageService();

async function prepareBranchLogoUpload(objectPath: string): Promise<{
  objectPath: string;
  bytes: Buffer;
  contentType: string;
}> {
  const objectKey = canonicalizeKey(objectPath);
  if (!objectKey) throw new Error("BRANCH_LOGO_UPLOAD_INVALID_PATH");
  const file = await branchLogoObjectStorage.getObjectEntityFile(`/objects/${objectKey}`);
  const [metadata] = await file.getMetadata();
  const contentType = String(metadata.contentType ?? "").split(";", 1)[0].trim().toLowerCase();
  const [bytes] = await file.download();
  const extensionByMime: Record<string, string> = {
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
    "image/gif": "gif",
  };
  const extension = extensionByMime[contentType];
  if (!extension) throw new Error("BRANCH_LOGO_UPLOAD_UNSUPPORTED_TYPE");
  if (bytes.length <= 0 || bytes.length > 5 * 1024 * 1024) {
    throw new Error("BRANCH_LOGO_UPLOAD_INVALID_SIZE");
  }
  if (await validateUploadedFileBuffer(`branch-logo.${extension}`, contentType, bytes)) {
    throw new Error("BRANCH_LOGO_UPLOAD_SIGNATURE_MISMATCH");
  }
  return { objectPath, bytes, contentType };
}

async function resolveBranchLogoUpload(
  userId: number,
  logoUrl: string | null | undefined,
): Promise<Awaited<ReturnType<typeof prepareBranchLogoUpload>> | null> {
  if (!logoUrl?.startsWith("/api/storage/objects/")) return null;
  if (!(await callerOwnsObject(userId, logoUrl))) throw new Error("BRANCH_LOGO_UPLOAD_NOT_OWNED");
  try {
    return await prepareBranchLogoUpload(logoUrl);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("BRANCH_LOGO_UPLOAD_")) throw error;
    throw new Error("BRANCH_LOGO_UPLOAD_UNREADABLE");
  }
}

// List branches. Staff can read; super_admin sees all incl. archived (?archived=1).
router.get("/branches", crmAction("dashboard.view"), requireAuth, requireRole(...STAFF_ROLES), async (req, res): Promise<void> => {
  const includeArchived = req.query.archived === "1" || req.query.archived === "true";
  const conditions = [];
  if (!includeArchived) conditions.push(isNull(branchesTable.archivedAt));

  // Non-super_admin staff only see their visible branches.
  const visible = await getVisibleBranchIds(req.user!.id, req.user!.role, req.user!);
  if (visible !== null) {
    if (visible.length === 0) {
      res.json({ data: [] });
      return;
    }
    conditions.push(inArray(branchesTable.id, visible));
  }

  const where = conditions.length > 0 ? and(...conditions) : undefined;
  const rows = await db
    .select({
      ...getTableColumns(branchesTable),
      contactUserFirstName: usersTable.firstName,
      contactUserLastName: usersTable.lastName,
      contactUserEmail: usersTable.email,
    })
    .from(branchesTable)
    .leftJoin(usersTable, eq(branchesTable.contactUserId, usersTable.id))
    .where(where)
    .orderBy(branchesTable.name);
  res.json({ data: rows });
});

router.post("/branches", crmAction("settings.edit"), requireAuth, requireRole("super_admin"), validate({ body: createBranchBodySchema }), async (req, res): Promise<void> => {
  const { name, country, city, contactName, contactEmail, contactPhone, contactUserId, logoUrl, notes } =
    getValidated<{ body: typeof createBranchBodySchema }>(req).body;
  try {
    const preparedLogo = await resolveBranchLogoUpload(req.user!.id, logoUrl);
    const branch = await db.transaction(async (tx) => {
      if (preparedLogo && !await consumeFinalizedUploadGrantInDrizzle(tx, {
        objectPath: preparedLogo.objectPath,
        uploadedBy: req.user!.id,
        bytes: preparedLogo.bytes,
        contentType: preparedLogo.contentType,
      })) throw new Error("BRANCH_LOGO_UPLOAD_GRANT_NOT_FINALIZED");
      const [created] = await tx.insert(branchesTable).values({
        name,
        country: country || null,
        city: city || null,
        contactName: contactName || null,
        contactEmail: contactEmail || null,
        contactPhone: contactPhone || null,
        contactUserId: contactUserId ?? null,
        logoUrl: logoUrl || null,
        notes: notes || null,
      }).returning();
      await tx.insert(auditLogsTable).values({
        userId: req.user!.id,
        action: "platform_config.branch.create",
        resource: "branch",
        resourceId: created.id,
        changes: JSON.stringify({ changedFields: ["name"] }),
        ipAddress: req.ip ?? null,
      });
      return created;
    });
    res.status(201).json(branch);
  } catch (err: any) {
    if (err?.message === "BRANCH_LOGO_UPLOAD_NOT_OWNED") {
      res.status(403).json({ error: "The uploaded branch logo does not belong to this account" });
      return;
    }
    if (err?.message === "BRANCH_LOGO_UPLOAD_GRANT_NOT_FINALIZED") {
      res.status(409).json({ error: "Uploaded logo is not finalized or has already been used", code: "UPLOAD_GRANT_NOT_FINALIZED" });
      return;
    }
    if (String(err?.message ?? "").startsWith("BRANCH_LOGO_UPLOAD_")) {
      res.status(err?.message === "BRANCH_LOGO_UPLOAD_INVALID_SIZE" ? 413 : 400)
        .json({ error: "Uploaded branch logo content is invalid", code: err.message });
      return;
    }
    if (err?.code === "23505") {
      res.status(409).json({ error: "Bu isimde bir şube zaten var." });
      return;
    }
    res.status(500).json({ error: "Failed to create branch" });
  }
});

router.patch("/branches/:id", crmAction("settings.edit"), requireAuth, requireRole("super_admin"), validate({ body: patchBranchBodySchema }), async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  if (isNaN(id)) { res.status(400).json({ error: "Invalid id" }); return; }
  const rawBody = getValidated<{ body: typeof patchBranchBodySchema }>(req).body;
  const updates: Record<string, unknown> = {};
  for (const k of ["name", "country", "city", "contactName", "contactEmail", "contactPhone", "contactUserId", "logoUrl", "notes"] as const) {
    if ((rawBody as Record<string, unknown>)[k] !== undefined) {
      updates[k] = (rawBody as Record<string, unknown>)[k] ?? null;
    }
  }
  const [existing] = await db.select().from(branchesTable).where(eq(branchesTable.id, id));
  if (!existing) { res.status(404).json({ error: "Branch not found" }); return; }
  if (updates.logoUrl !== undefined && updates.logoUrl === existing.logoUrl) delete updates.logoUrl;
  if (Object.keys(updates).length === 0) {
    res.json(existing);
    return;
  }
  try {
    const preparedLogo = await resolveBranchLogoUpload(req.user!.id, updates.logoUrl as string | null | undefined);
    const branch = await db.transaction(async (tx) => {
      if (preparedLogo && !await consumeFinalizedUploadGrantInDrizzle(tx, {
        objectPath: preparedLogo.objectPath,
        uploadedBy: req.user!.id,
        bytes: preparedLogo.bytes,
        contentType: preparedLogo.contentType,
      })) throw new Error("BRANCH_LOGO_UPLOAD_GRANT_NOT_FINALIZED");
      const [saved] = await tx.update(branchesTable).set(updates).where(eq(branchesTable.id, id)).returning();
      if (!saved) throw new Error("BRANCH_NOT_FOUND");
      await tx.insert(auditLogsTable).values({
        userId: req.user!.id,
        action: "platform_config.branch.update",
        resource: "branch",
        resourceId: id,
        changes: JSON.stringify({ changedFields: Object.keys(updates) }),
        ipAddress: req.ip ?? null,
      });
      return saved;
    });
    res.json(branch);
  } catch (err: any) {
    if (err?.message === "BRANCH_LOGO_UPLOAD_NOT_OWNED") {
      res.status(403).json({ error: "The uploaded branch logo does not belong to this account" });
      return;
    }
    if (err?.message === "BRANCH_LOGO_UPLOAD_GRANT_NOT_FINALIZED") {
      res.status(409).json({ error: "Uploaded logo is not finalized or has already been used", code: "UPLOAD_GRANT_NOT_FINALIZED" });
      return;
    }
    if (String(err?.message ?? "").startsWith("BRANCH_LOGO_UPLOAD_")) {
      res.status(err?.message === "BRANCH_LOGO_UPLOAD_INVALID_SIZE" ? 413 : 400)
        .json({ error: "Uploaded branch logo content is invalid", code: err.message });
      return;
    }
    if (err?.code === "23505") {
      res.status(409).json({ error: "Bu isimde bir şube zaten var." });
      return;
    }
    res.status(500).json({ error: "Failed to update branch" });
  }
});

router.post("/branches/:id/archive", crmAction("settings.edit"), requireAuth, requireRole("super_admin"), async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  if (isNaN(id)) { res.status(400).json({ error: "Invalid id" }); return; }
  const branch = await db.transaction(async tx => {
    const [current] = await tx.select({ id: branchesTable.id }).from(branchesTable)
      .where(eq(branchesTable.id,id)).for("update");
    if (!current) return null;
    const linked = await tx.execute(sql`
      SELECT 1 FROM (
        SELECT branch_id FROM agent_branches WHERE branch_id=${id}
        UNION ALL SELECT branch_id FROM users WHERE branch_id=${id} AND deleted_at IS NULL AND is_active
        UNION ALL SELECT branch_id FROM students WHERE branch_id=${id} AND deleted_at IS NULL
        UNION ALL SELECT branch_id FROM applications WHERE branch_id=${id} AND deleted_at IS NULL
        UNION ALL SELECT branch_id FROM leads WHERE branch_id=${id} AND deleted_at IS NULL
      ) records LIMIT 1`);
    if (id === intakeBranchId() || linked.rows.length) return "in_use" as const;
    const [changed] = await tx.update(branchesTable).set({ archivedAt: new Date() }).where(eq(branchesTable.id, id)).returning();
    if (changed) await writeAuditInTransaction(tx,req.user!.id,"platform_config.branch.archive","branch",id,{},req.ip);
    return changed;
  });
  if (branch === "in_use") {
    res.status(409).json({ error: "Move linked records and intake routing before archiving.", code: "BRANCH_IN_USE" });
    return;
  }
  if (!branch) { res.status(404).json({ error: "Branch not found" }); return; }
  res.json(branch);
});

router.post("/branches/:id/unarchive", crmAction("settings.edit"), requireAuth, requireRole("super_admin"), async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  if (isNaN(id)) { res.status(400).json({ error: "Invalid id" }); return; }
  const branch = await db.transaction(async tx => {
    const [changed] = await tx.update(branchesTable).set({ archivedAt: null }).where(eq(branchesTable.id, id)).returning();
    if (changed) await writeAuditInTransaction(tx,req.user!.id,"platform_config.branch.unarchive","branch",id,{},req.ip);
    return changed;
  });
  if (!branch) { res.status(404).json({ error: "Branch not found" }); return; }
  res.json(branch);
});

// Stats: how many agents/users are linked to each branch (super_admin only).
router.get("/branches/stats", crmAction("dashboard.view"), requireAuth, requireRole("super_admin"), async (_req, res): Promise<void> => {
  const rows = await db.execute<{ branch_id: number; agents: string; }>(sql`
    SELECT b.id AS branch_id,
           (SELECT COUNT(*)::text FROM agent_branches ab WHERE ab.branch_id = b.id) AS agents
    FROM branches b
  `);
  const result: Record<number, { agents: number }> = {};
  for (const r of rows.rows as any[]) {
    result[Number(r.branch_id)] = { agents: parseInt(r.agents, 10) || 0 };
  }
  res.json(result);
});

export default router;
