import { lockWriteActor, WriteAuthorityChanged } from "../lib/writeAuthority";
import { logOperationalError } from "../lib/operationalLog";
import { contractStaff } from "../lib/sensitiveRecordAccess";
import { writeAuditObjectInTransaction } from "../lib/transactionAudit";
import express, { Router, type IRouter, type Request, type Response } from "express";
import rateLimit from "express-rate-limit";
import { db, agentsTable, contractBrandProfilesTable, contractTemplatesTable } from "@workspace/db";
import { and, desc, eq, isNull } from "drizzle-orm";
import { requireAuth, requirePermission, requireRole } from "../lib/auth";
import { getEffectivePermissionSet } from "../lib/permissions";
import { isAgentInScope } from "../lib/branchScope";
import {
  contractRequiresEmailVerification, publicContractBranding, mergeContractBranding,
  hasContractCompanySignature,
  sanitizeContractBranding,
  validateContractBrandingInput,
} from "../lib/contractBranding";
import { resolveContractTemplateBranding } from "../lib/contractTemplateBranding";
import { sanitizeContractTemplateHtml } from "../lib/contractHtmlSanitizer";
import { buildUnsignedContractPreview, MAX_PREVIEW_TEMPLATE_BYTES } from "../lib/contractUnsignedPreview";
import { buildUnsignedPreviewPdf } from "../lib/contractPdf";
import { tryWithRenderLock } from "../lib/renderLock";

const router: IRouter = Router();
router.use("/contract-templates", express.json({ limit: "3mb" }));

type Template = typeof contractTemplatesTable.$inferSelect;
function presentTemplate(row: Template) {
  return { ...row, bodyHtml: sanitizeContractTemplateHtml(row.bodyHtml),
    signingPageConfig: publicContractBranding(row.signingPageConfig),
    hasCompanySignature: hasContractCompanySignature(row.signingPageConfig) };
}
function templateId(value: unknown) {
  return typeof value === "string" && /^[1-9]\d{0,9}$/.test(value) && Number(value) <= 2147483647
    ? Number(value) : null;
}
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
async function lockTemplate(tx: Tx, id: number) {
  const [row] = await tx.select().from(contractTemplatesTable)
    .where(and(eq(contractTemplatesTable.id, id), isNull(contractTemplatesTable.deletedAt))).for("update");
  return row;
}


// One bounded process-local bucket, independent of DB and operator identity.
// The shared renderer lock below also refuses queued/concurrent PDF requests.
const unsignedPreviewLimiter = rateLimit({
  windowMs: 60_000, limit: 10, keyGenerator: () => "unsigned-contract-preview",
  standardHeaders: true, legacyHeaders: false,
  message: { error: "Too many previews. Please retry in a minute." },
});

async function handleUnsignedPreview(req: Request, res: Response): Promise<void> {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  const idText = String(req.params.id);
  const id = Number(idText);
  if (!/^[1-9]\d{0,9}$/.test(idText) || !Number.isSafeInteger(id) || id > 2_147_483_647) { res.status(400).json({ error: "Invalid template id" }); return; }
  const documentRequest = req.method === "GET";
  // Format is selected by an authenticated registered route, never GET input.
  const body = documentRequest ? { format: req.route.path === "/contract-templates/:id/unsigned-preview.pdf" ? "pdf" : "html" } : req.body;
  if (!body || Array.isArray(body) || typeof body !== "object" || Object.keys(body).length !== 1
    || !["html", "pdf"].includes(body.format)) {
    res.status(400).json({ error: "Choose html or pdf. Preview accepts no personal data or agent reference." }); return;
  }
  try {
    const pending = tryWithRenderLock(async () => {
      const [row] = await db.select().from(contractTemplatesTable)
        .where(and(eq(contractTemplatesTable.id, id), isNull(contractTemplatesTable.deletedAt)));
      if (!row) return { kind: "error" as const, status: 404, error: "Template not found" };
      if (Buffer.byteLength(row.bodyHtml, "utf8") > MAX_PREVIEW_TEMPLATE_BYTES) return { kind: "error" as const, status: 413, error: "Template is too large for preview" };
      const branding = await resolveContractTemplateBranding(row);
      const html = await buildUnsignedContractPreview(row.bodyHtml, row.language, branding);
      if (body.format === "pdf") return { kind: "pdf" as const, bytes: await buildUnsignedPreviewPdf(html) };
      return { kind: "html" as const, data: { html, templateName: row.name, version: row.version, language: row.language, unsignedTestPreview: true } };
    });
    if (!pending) { res.setHeader("Retry-After", "5"); res.status(429).json({ error: "The contract renderer is busy. Please retry shortly." }); return; }
    const result = await pending;
    if (result.kind === "error") { res.status(result.status).json({ error: result.error }); return; }
    if (result.kind === "pdf") {
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `attachment; filename="UNSIGNED-TEST-template-${id}.pdf"`);
      res.send(Buffer.from(result.bytes));
    } else if (documentRequest) {
      // A srcDoc frame inherits the admin SPA's style-src 'self'. A real
      // authenticated document gets only this scoped policy; global CSP stays
      // unchanged. No scripts, remote images, forms or navigation are allowed.
      res.setHeader("Content-Security-Policy", "sandbox; default-src 'none'; style-src 'unsafe-inline'; script-src 'none'; img-src data:; font-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'");
      res.setHeader("Referrer-Policy", "no-referrer");
      res.type("html").send(result.data.html);
    } else res.json({ data: result.data });
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    if (/^preview_.*(?:too_large|too_complex|too_many_pages)$/.test(code)) {
      res.status(413).json({ error: "This template exceeds the preview size or complexity limit." });
    } else {
      console.error("[contract-templates] unsigned preview failed");
      res.status(503).json({ error: "The unsigned preview could not be generated. Please retry shortly." });
    }
  }
}

router.post("/contract-templates/:id/unsigned-preview", requireAuth, contractStaff, requireRole("admin", "super_admin"), requirePermission("contract_templates.view"), unsignedPreviewLimiter, handleUnsignedPreview);
router.get("/contract-templates/:id/unsigned-preview.html", requireAuth, contractStaff, requireRole("admin", "super_admin"), requirePermission("contract_templates.view"), unsignedPreviewLimiter, handleUnsignedPreview);
router.get("/contract-templates/:id/unsigned-preview.pdf", requireAuth, contractStaff, requireRole("admin", "super_admin"), requirePermission("contract_templates.view"), unsignedPreviewLimiter, handleUnsignedPreview);

router.get("/contract-templates", requireAuth, contractStaff, requirePermission("contract_templates.view"), async (req, res): Promise<void> => {
  try {
    const filters: any[] = [isNull(contractTemplatesTable.deletedAt)];
    const language = (req.query.language as string) || null;
    const entityType = (req.query.entityType as string) || null;
    const isActiveQ = req.query.isActive;
    const publicationStatus = String(req.query.publicationStatus || "");
    if (language) filters.push(eq(contractTemplatesTable.language, language));
    if (entityType === "company" || entityType === "individual") filters.push(eq(contractTemplatesTable.entityType, entityType));
    if (isActiveQ === "true") filters.push(eq(contractTemplatesTable.isActive, true));
    if (isActiveQ === "false") filters.push(eq(contractTemplatesTable.isActive, false));
    if (["draft", "review_pending", "published", "archived"].includes(publicationStatus)) filters.push(eq(contractTemplatesTable.publicationStatus, publicationStatus));
    const rows = await db.select().from(contractTemplatesTable)
      .where(and(...filters))
      .orderBy(desc(contractTemplatesTable.updatedAt));
    res.json({ data: rows.map(presentTemplate) });
  } catch (err) {
    if (err instanceof WriteAuthorityChanged) { res.status(403).json({ error: "Permission denied" }); return; }
    logOperationalError("http.request_failed", err);
    res.status(500).json({ error: "Failed to list contract templates" });
  }
});

// Render a template against an arbitrary intake payload — used by admins to
// preview the final HTML before sending or saving template edits.
router.post("/contract-templates/:id/preview", requireAuth, contractStaff, requirePermission("contract_templates.view"), async (req, res): Promise<void> => {
  try {
    const id = templateId(req.params.id);
    if (!id) { res.status(400).json({ error: "Invalid id" }); return; }
    const [row] = await db.select().from(contractTemplatesTable)
      .where(and(eq(contractTemplatesTable.id, id), isNull(contractTemplatesTable.deletedAt)));
    if (!row) { res.status(404).json({ error: "Not found" }); return; }
    const { renderTemplate, buildAgentContext } = await import("../lib/contractRenderer");
    let agent: any = null;
    const agentIdRaw = req.body?.agentId;
    if (agentIdRaw !== undefined && agentIdRaw !== null) {
      const aid = templateId(String(agentIdRaw));
      if (!aid || !(await getEffectivePermissionSet(req.user!)).has("agents.view") ||
          !await isAgentInScope(req.user!.id, req.user!.role, aid)) {
        res.status(404).json({ error: "Agent not found" }); return;
      }
      [agent] = await db.select().from(agentsTable).where(and(eq(agentsTable.id, aid), isNull(agentsTable.deletedAt)));
      if (!agent) { res.status(404).json({ error: "Agent not found" }); return; }
    }
    const ctx = buildAgentContext(agent, req.body?.intakeData || null, {
      signerEmail: req.body?.signerEmail || (agent?.email ?? ""),
      signerName: req.body?.signerName || (agent ? `${agent.firstName || ""} ${agent.lastName || ""}`.trim() : ""),
    });
    const html = renderTemplate(row.bodyHtml, ctx);
    res.json({ data: { html, templateName: row.name, language: row.language, entityType: row.entityType, version: row.version } });
  } catch (err) {
    if (err instanceof WriteAuthorityChanged) { res.status(403).json({ error: "Permission denied" }); return; }
    logOperationalError("http.request_failed", err);
    res.status(500).json({ error: "Failed to render preview" });
  }
});

router.get("/contract-templates/:id", requireAuth, contractStaff, requirePermission("contract_templates.view"), async (req, res): Promise<void> => {
  try {
    const id = templateId(req.params.id);
    if (!id) { res.status(400).json({ error: "Invalid id" }); return; }
    const [row] = await db.select().from(contractTemplatesTable)
      .where(and(eq(contractTemplatesTable.id, id), isNull(contractTemplatesTable.deletedAt)));
    if (!row) { res.status(404).json({ error: "Not found" }); return; }
    res.json({ data: presentTemplate(row) });
  } catch (err) {
    if (err instanceof WriteAuthorityChanged) { res.status(403).json({ error: "Permission denied" }); return; }
    logOperationalError("http.request_failed", err);
    res.status(500).json({ error: "Failed to fetch contract template" });
  }
});

router.post("/contract-templates", requireAuth, contractStaff, requirePermission("contract_templates.manage"), async (req, res): Promise<void> => {
  try {
    const { name, title, language, entityType, version, bodyHtml, intakeSchema, isActive, signingPageConfig, brandProfileId } = req.body || {};
    if (!name || typeof name !== "string") { res.status(400).json({ error: "name is required" }); return; }
    if (!bodyHtml || typeof bodyHtml !== "string") { res.status(400).json({ error: "bodyHtml is required" }); return; }
    const brandingError = validateContractBrandingInput(signingPageConfig);
    if (brandingError) { res.status(400).json({ error: brandingError }); return; }
    const norm = {
      name: String(name).slice(0, 200),
      title: title && typeof title === "string" ? String(title).slice(0, 500) : "",
      language: language && typeof language === "string" ? language.slice(0, 8) : "en",
      entityType: entityType === "individual" ? "individual" : "company",
      version: Number.isInteger(version) && version > 0 ? version : 1,
      bodyHtml: sanitizeContractTemplateHtml(String(bodyHtml)),
      intakeSchema: Array.isArray(intakeSchema) ? intakeSchema : null,
      isActive: isActive !== false,
      signingPageConfig: sanitizeContractBranding(signingPageConfig),
      brandProfileId: Number.isInteger(brandProfileId) && brandProfileId > 0 ? brandProfileId : null,
      publicationStatus: "draft",
    };
    const [row] = await db.transaction(async tx => {
      await lockWriteActor(tx, req, ["contract_templates.manage"]);
      const [row] = await tx.insert(contractTemplatesTable).values(norm).returning();
      await writeAuditObjectInTransaction(tx, {
        userId: req.user!.id,
        action: "contract_template.create",
        resource: "contract_template",
        resourceId: row.id,
        changes: {
          name: row.name,
          language: row.language,
          entityType: row.entityType,
          version: row.version,
          emailVerificationRequired: contractRequiresEmailVerification(row.signingPageConfig),
        },
        ipAddress: req.ip,
      });
      return [row];
    });

    res.status(201).json({ data: presentTemplate(row) });
  } catch (err) {
    if (err instanceof WriteAuthorityChanged) { res.status(403).json({ error: "Permission denied" }); return; }
    logOperationalError("http.request_failed", err);
    res.status(500).json({ error: "Failed to create contract template" });
  }
});

router.patch("/contract-templates/:id", requireAuth, contractStaff, requirePermission("contract_templates.manage"), async (req, res): Promise<void> => {
  try {
    const id = templateId(req.params.id);
    if (!id) { res.status(400).json({ error: "Invalid id" }); return; }
    const updates: any = {};
    const allowed = ["name", "title", "language", "entityType", "version", "bodyHtml", "intakeSchema", "isActive", "signingPageConfig", "brandProfileId"];
    for (const k of allowed) {
      if (k in (req.body || {})) updates[k] = req.body[k];
    }
    if ("bodyHtml" in updates) {
      if (typeof updates.bodyHtml !== "string" || !updates.bodyHtml.trim()) {
        res.status(400).json({ error: "bodyHtml must be a non-empty string" });
        return;
      }
      updates.bodyHtml = sanitizeContractTemplateHtml(updates.bodyHtml);
    }
    if (updates.entityType && updates.entityType !== "individual") updates.entityType = "company";
    if (updates.intakeSchema != null && !Array.isArray(updates.intakeSchema)) updates.intakeSchema = null;
    if ("signingPageConfig" in updates) {
      const brandingError = validateContractBrandingInput(updates.signingPageConfig);
      if (brandingError) { res.status(400).json({ error: brandingError }); return; }
      updates.signingPageConfig = sanitizeContractBranding(updates.signingPageConfig);
    }
    if (Object.keys(updates).length === 0) { res.status(400).json({ error: "No fields to update" }); return; }
    const immutableFields = ["version", "title", "language", "entityType", "bodyHtml", "intakeSchema", "signingPageConfig", "brandProfileId"];
    const auditChanges = { ...updates };
    if ("bodyHtml" in auditChanges) auditChanges.bodyHtml = { changed: true };
    if ("intakeSchema" in auditChanges) auditChanges.intakeSchema = { changed: true };
    if ("signingPageConfig" in auditChanges) {
      auditChanges.signingPageConfig = {
        configUpdated: true,
        companySignatureConfigured: hasContractCompanySignature(updates.signingPageConfig),
        emailVerificationRequired: contractRequiresEmailVerification(updates.signingPageConfig),
      };
    }
    const result = await db.transaction(async tx => {
      await lockWriteActor(tx, req, ["contract_templates.manage"]);
      const existing = await lockTemplate(tx, id);
      if (!existing) return { status: 404, error: "Not found" };
      if (immutableFields.some(key => key in updates)) {
        if (existing.publicationStatus === "published" || existing.publicationStatus === "archived") {
          return { status: 409, error: "Create a new version before changing published content" };
        }
        if (existing.publicationStatus === "review_pending") updates.publicationStatus = "draft";
      }
      // The editor only sees a redacted projection. Preserve the private signature
      // across ordinary edits unless a different brand is explicitly selected.
      const priorSignature = sanitizeContractBranding(existing.signingPageConfig)?.companySignatureDataUrl;
      if ("signingPageConfig" in updates && priorSignature && !updates.signingPageConfig?.companySignatureDataUrl &&
          (!("brandProfileId" in updates) || updates.brandProfileId === existing.brandProfileId) &&
          req.body.signingPageConfig?.companySignatureDataUrl !== null && req.body.signingPageConfig !== null) {
        updates.signingPageConfig = { ...updates.signingPageConfig, companySignatureDataUrl: priorSignature };
        auditChanges.signingPageConfig.companySignatureConfigured = true;
      }
      const [row] = await tx.update(contractTemplatesTable).set(updates)
        .where(and(eq(contractTemplatesTable.id, id), isNull(contractTemplatesTable.deletedAt)))
        .returning();
      if (row) await writeAuditObjectInTransaction(tx, {
        userId: req.user!.id,
        action: "contract_template.update",
        resource: "contract_template",
        resourceId: row.id,
        changes: auditChanges,
        ipAddress: req.ip,
      });
      return { status: 200, row };
    });
    if (!result.row) { res.status(result.status).json({ error: result.error }); return; }
    res.json({ data: presentTemplate(result.row) });
  } catch (err) {
    if (err instanceof WriteAuthorityChanged) { res.status(403).json({ error: "Permission denied" }); return; }
    logOperationalError("http.request_failed", err);
    res.status(500).json({ error: "Failed to update contract template" });
  }
});

router.post("/contract-templates/:id/submit-review", requireAuth, contractStaff, requirePermission("contract_templates.manage"), async (req, res): Promise<void> => {
  try {
    const id = templateId(req.params.id);
    if (!id) { res.status(400).json({ error: "Invalid id" }); return; }
    const [row] = await db.transaction(async tx => {
      await lockWriteActor(tx, req, ["contract_templates.manage"]);
      const [row] = await tx.update(contractTemplatesTable).set({ publicationStatus: "review_pending" })
        .where(and(eq(contractTemplatesTable.id, id), eq(contractTemplatesTable.publicationStatus, "draft"), isNull(contractTemplatesTable.deletedAt))).returning();
      if (row) await writeAuditObjectInTransaction(tx, { userId: req.user!.id, action: "contract_template.submit_review", resource: "contract_template", resourceId: id, ipAddress: req.ip });
      return [row];
    });
    if (!row) { res.status(409).json({ error: "Only a draft template can be submitted for review" }); return; }

    res.json({ data: presentTemplate(row) });
  } catch (err) {
    if (err instanceof WriteAuthorityChanged) { res.status(403).json({ error: "Permission denied" }); return; }
    logOperationalError("http.request_failed", err);
    res.status(500).json({ error: "Failed to submit template for review" });
  }
});

router.post("/contract-templates/:id/publish", requireAuth, contractStaff, requirePermission("contract_templates.manage"), async (req, res): Promise<void> => {
  try {
    const id = templateId(req.params.id);
    if (!id) { res.status(400).json({ error: "Invalid id" }); return; }
    const userId = req.user!.id;
    const result = await db.transaction(async tx => {
      await lockWriteActor(tx, req, ["contract_templates.manage"]);
      const existing = await lockTemplate(tx, id);
      if (!existing || !["draft", "review_pending"].includes(existing.publicationStatus)) {
        return { status: 409, error: "Only draft or review-pending templates can be published" };
      }
      if (!existing.bodyHtml.trim() || !Array.isArray(existing.intakeSchema)) {
        return { status: 400, error: "Contract body and form fields must be valid before publishing" };
      }
      const [brand] = existing.brandProfileId ? await tx.select().from(contractBrandProfilesTable)
        .where(and(eq(contractBrandProfilesTable.id, existing.brandProfileId),
          eq(contractBrandProfilesTable.isActive, true))).for("share") : [];
      if ((existing.brandProfileId && !brand) ||
          !hasContractCompanySignature(mergeContractBranding(brand?.config, existing.signingPageConfig))) {
        return { status: 409, error: "Add an official company signature to an active brand before publishing" };
      }
      const now = new Date();
      const [row] = await tx.update(contractTemplatesTable).set({
        publicationStatus: "published",
        isActive: true,
        reviewedAt: now,
        reviewedByUserId: userId,
        publishedAt: now,
        publishedByUserId: userId,
      }).where(eq(contractTemplatesTable.id, id)).returning();
      await writeAuditObjectInTransaction(tx, { userId, action: "contract_template.publish", resource: "contract_template", resourceId: id, changes: { version: row.version }, ipAddress: req.ip });
      return { status: 200, row };
    });
    if (!result.row) { res.status(result.status).json({ error: result.error }); return; }
    res.json({ data: presentTemplate(result.row) });
  } catch (err) {
    if (err instanceof WriteAuthorityChanged) { res.status(403).json({ error: "Permission denied" }); return; }
    logOperationalError("http.request_failed", err);
    res.status(500).json({ error: "Failed to publish template" });
  }
});

router.post("/contract-templates/:id/new-version", requireAuth, contractStaff, requirePermission("contract_templates.manage"), async (req, res): Promise<void> => {
  try {
    const id = templateId(req.params.id);
    if (!id) { res.status(400).json({ error: "Invalid id" }); return; }
    const [row] = await db.transaction(async tx => {
      await lockWriteActor(tx, req, ["contract_templates.manage"]);
      const source = await lockTemplate(tx, id);
      if (!source) return [];
      const [row] = await tx.insert(contractTemplatesTable).values({
        name: source.name,
        title: source.title,
        language: source.language,
        entityType: source.entityType,
        version: source.version + 1,
        bodyHtml: sanitizeContractTemplateHtml(source.bodyHtml),
        intakeSchema: source.intakeSchema,
        signingPageConfig: source.signingPageConfig,
        brandProfileId: source.brandProfileId,
        publicationStatus: "draft",
        supersedesTemplateId: source.id,
        isActive: true,
      }).returning();
      await writeAuditObjectInTransaction(tx, { userId: req.user!.id, action: "contract_template.new_version", resource: "contract_template", resourceId: row.id, changes: { sourceId: id, version: row.version }, ipAddress: req.ip });
      return [row];
    });

    if (!row) { res.status(404).json({ error: "Not found" }); return; }
    res.status(201).json({ data: presentTemplate(row) });
  } catch (err) {
    if (err instanceof WriteAuthorityChanged) { res.status(403).json({ error: "Permission denied" }); return; }
    logOperationalError("http.request_failed", err);
    res.status(500).json({ error: "Failed to create a new template version" });
  }
});

router.delete("/contract-templates/:id", requireAuth, contractStaff, requirePermission("contract_templates.manage"), async (req, res): Promise<void> => {
  try {
    const id = templateId(req.params.id);
    if (!id) { res.status(400).json({ error: "Invalid id" }); return; }
    const deleted = await db.transaction(async tx => {
      await lockWriteActor(tx, req, ["contract_templates.manage"]);
      const [removed] = await tx.update(contractTemplatesTable)
        .set({ deletedAt: new Date(), isActive: false })
        .where(and(eq(contractTemplatesTable.id, id), isNull(contractTemplatesTable.deletedAt)))
        .returning({ id: contractTemplatesTable.id });
      if (!removed) return false;
      await writeAuditObjectInTransaction(tx, {
        userId: req.user!.id,
        action: "contract_template.delete",
        resource: "contract_template",
        resourceId: id,
        ipAddress: req.ip,
      });
      return true;
    });
    if (!deleted) { res.status(404).json({ error: "Not found" }); return; }
    res.json({ success: true });
  } catch (err) {
    if (err instanceof WriteAuthorityChanged) { res.status(403).json({ error: "Permission denied" }); return; }
    logOperationalError("http.request_failed", err);
    res.status(500).json({ error: "Failed to delete contract template" });
  }
});

export default router;
