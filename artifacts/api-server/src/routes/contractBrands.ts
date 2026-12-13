import { lockWriteActor, WriteAuthorityChanged } from "../lib/writeAuthority";
import { logOperationalError } from "../lib/operationalLog";
import { contractStaff } from "../lib/sensitiveRecordAccess";
import express, { Router, type IRouter } from "express";
import { auditLogsTable, contractBrandProfilesTable, db } from "@workspace/db";
import { asc, eq } from "drizzle-orm";
import { requireAuth, requirePermission } from "../lib/auth";
import {
  hasContractCompanySignature,
  publicContractBranding,
  sanitizeContractBranding,
  validateContractBrandingInput,
} from "../lib/contractBranding";

const router: IRouter = Router();
router.use("/contract-brands", express.json({ limit: "3mb" }));

function normalizeKey(value: unknown): string | null {
  const key = String(value || "").trim().toLowerCase();
  return /^[a-z0-9][a-z0-9_-]{1,63}$/.test(key) ? key : null;
}

function presentBrandProfile<T extends { config: unknown }>(row: T) {
  return {
    ...row,
    config: publicContractBranding(row.config),
    hasCompanySignature: hasContractCompanySignature(row.config),
  };
}

router.get("/contract-brands", requireAuth, contractStaff, requirePermission("contract_templates.view"), async (_req, res): Promise<void> => {
  try {
    const rows = await db.select().from(contractBrandProfilesTable).orderBy(asc(contractBrandProfilesTable.name));
    res.json({ data: rows.map(presentBrandProfile) });
  } catch (err) {
    if (err instanceof WriteAuthorityChanged) { res.status(403).json({ error: "Permission denied" }); return; }
    logOperationalError("http.request_failed", err);
    res.status(500).json({ error: "Failed to list contract brands" });
  }
});

router.post("/contract-brands", requireAuth, contractStaff, requirePermission("contract_templates.manage"), async (req, res): Promise<void> => {
  try {
    const key = normalizeKey(req.body?.key);
    const name = String(req.body?.name || "").trim().slice(0, 120);
    if (!key || !name) { res.status(400).json({ error: "A valid key and name are required" }); return; }
    const brandingError = validateContractBrandingInput(req.body?.config);
    if (brandingError) { res.status(400).json({ error: brandingError }); return; }
    const userId = req.user!.id;
    const row = await db.transaction(async tx => {
      await lockWriteActor(tx, req, ["contract_templates.manage"]);
      const [created] = await tx.insert(contractBrandProfilesTable).values({
        key,
        name,
        config: sanitizeContractBranding(req.body?.config) ?? {},
        isActive: req.body?.isActive !== false,
        createdByUserId: userId,
        updatedByUserId: userId,
      }).returning();
      await tx.insert(auditLogsTable).values({
        userId,
        action: "contract_brand.create",
        resource: "contract_brand",
        resourceId: created.id,
        changes: JSON.stringify({ key, name }),
        ipAddress: req.ip ?? null,
      });
      return created;
    });
    res.status(201).json({ data: presentBrandProfile(row) });
  } catch (err: any) {
    if (err instanceof WriteAuthorityChanged) { res.status(403).json({ error: "Permission denied" }); return; }
    if (err?.code === "23505") { res.status(409).json({ error: "Brand key already exists" }); return; }
    logOperationalError("http.request_failed", err);
    res.status(500).json({ error: "Failed to create contract brand" });
  }
});

router.patch("/contract-brands/:id", requireAuth, contractStaff, requirePermission("contract_templates.manage"), async (req, res): Promise<void> => {
  try {
    const id = Number(req.params.id);
    if (!/^[1-9]\d{0,9}$/.test(String(req.params.id)) || id > 2147483647) { res.status(400).json({ error: "Invalid id" }); return; }
    const row = await db.transaction(async tx => {
      await lockWriteActor(tx, req, ["contract_templates.manage"]);
      const [existing] = await tx.select().from(contractBrandProfilesTable).where(eq(contractBrandProfilesTable.id, id)).for("update");
      if (!existing) return null;
      const userId = req.user!.id;
      const updates: Record<string, unknown> = { updatedByUserId: userId };
      const auditChanges: Record<string, unknown> = {};
      if ("key" in (req.body || {})) {
        const key = normalizeKey(req.body.key);
        if (!key) throw new Error("INVALID_BRAND_KEY");
        updates.key = key;
        auditChanges.key = key;
      }
      if ("name" in (req.body || {})) {
        const name = String(req.body.name || "").trim().slice(0, 120);
        if (!name) throw new Error("INVALID_BRAND_NAME");
        updates.name = name;
        auditChanges.name = name;
      }
      if ("config" in (req.body || {})) {
        const brandingError = validateContractBrandingInput(req.body.config);
        if (brandingError) throw new Error(`INVALID_BRAND_CONFIG:${brandingError}`);
        const incoming = req.body.config && typeof req.body.config === "object" && !Array.isArray(req.body.config)
          ? { ...req.body.config }
          : {};
        const existingConfig = sanitizeContractBranding(existing.config) || {};
        if (!Object.prototype.hasOwnProperty.call(incoming, "companySignatureDataUrl") && existingConfig.companySignatureDataUrl) {
          incoming.companySignatureDataUrl = existingConfig.companySignatureDataUrl;
        }
        updates.config = sanitizeContractBranding(incoming) ?? {};
        auditChanges.configUpdated = true;
        auditChanges.companySignatureConfigured = hasContractCompanySignature(updates.config);
      }
      if ("isActive" in (req.body || {})) {
        updates.isActive = req.body.isActive !== false;
        auditChanges.isActive = updates.isActive;
      }
      const [updated] = await tx.update(contractBrandProfilesTable).set(updates).where(eq(contractBrandProfilesTable.id, id)).returning();
      await tx.insert(auditLogsTable).values({
        userId,
        action: "contract_brand.update",
        resource: "contract_brand",
        resourceId: id,
        changes: JSON.stringify(auditChanges),
        ipAddress: req.ip ?? null,
      });
      return updated;
    });
    if (!row) { res.status(404).json({ error: "Not found" }); return; }
    res.json({ data: presentBrandProfile(row) });
  } catch (err: any) {
    if (err instanceof WriteAuthorityChanged) { res.status(403).json({ error: "Permission denied" }); return; }
    if (err instanceof Error && err.message === "INVALID_BRAND_KEY") { res.status(400).json({ error: "Invalid brand key" }); return; }
    if (err instanceof Error && err.message === "INVALID_BRAND_NAME") { res.status(400).json({ error: "Name is required" }); return; }
    if (err instanceof Error && err.message.startsWith("INVALID_BRAND_CONFIG:")) { res.status(400).json({ error: err.message.slice("INVALID_BRAND_CONFIG:".length) }); return; }
    if (err?.code === "23505") { res.status(409).json({ error: "Brand key already exists" }); return; }
    logOperationalError("http.request_failed", err);
    res.status(500).json({ error: "Failed to update contract brand" });
  }
});

router.delete("/contract-brands/:id", requireAuth, contractStaff, requirePermission("contract_templates.manage"), async (req, res): Promise<void> => {
  try {
    const id = Number(req.params.id);
    if (!/^[1-9]\d{0,9}$/.test(String(req.params.id)) || id > 2147483647) { res.status(400).json({ error: "Invalid id" }); return; }
    const userId = req.user!.id;
    const row = await db.transaction(async tx => {
      await lockWriteActor(tx, req, ["contract_templates.manage"]);
      const [updated] = await tx.update(contractBrandProfilesTable).set({ isActive: false, updatedByUserId: userId }).where(eq(contractBrandProfilesTable.id, id)).returning();
      if (!updated) return null;
      await tx.insert(auditLogsTable).values({
        userId,
        action: "contract_brand.deactivate",
        resource: "contract_brand",
        resourceId: id,
        ipAddress: req.ip ?? null,
      });
      return updated;
    });
    if (!row) { res.status(404).json({ error: "Not found" }); return; }
    res.json({ success: true });
  } catch (err) {
    if (err instanceof WriteAuthorityChanged) { res.status(403).json({ error: "Permission denied" }); return; }
    logOperationalError("http.request_failed", err);
    res.status(500).json({ error: "Failed to deactivate contract brand" });
  }
});

export default router;
