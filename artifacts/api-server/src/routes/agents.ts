import { crmAction } from "../lib/auth";
import { activeAgencyBranches, intakeBranch, requireBranchLinks } from "../lib/branchAssignment";
import { lockWriteActor, handleWriteAuthorityError, WriteAuthorityChanged } from "../lib/writeAuthority";
import { recordId, recordIds } from "../lib/recordId";
import { buildPasswordResetEmail, generateSecureToken } from "../lib/email";
import { writeAuditObjectInTransaction } from "../lib/transactionAudit";
import { writeAuditInTransaction } from "../lib/transactionAudit";
import { syncAgentAcademyPermission } from "../lib/agentAcademyAccess";
import { ledgerScope } from "../lib/financeBranchScope";
import { Router, type IRouter, type Request, json, raw } from "express";
import crypto from "crypto";
import { z } from "zod";
import {
  emptySummary,
  tallyResult,
  isValidConflictStrategy,
  ImportValidationError,
  type ConflictStrategy,
} from "../lib/exportImport";
import {
  buildWorkbookBuffer,
  parseWorkbookBuffer,
  XLSX_CONTENT_TYPE,
  AGENTS_KIND,
  agentColumns,
  agentExportRows,
  buildAgentReferenceSheets,
  toAgentInsertValues,
  type AgentCatalog,
} from "../lib/exportImportExcel";
import { db, agentsTable, agencyAssignedStaffTable, agentIntegrationsTable, usersTable, rolesTable, DEFAULT_ROLE_PERMISSIONS, getAllPermissions, commissionsTable, agentBranchesTable, contractTemplatesTable, signingSessionsTable, settingsTable, emailVerificationCodesTable, conversationsTable, messagesTable, broadcastsTable, messageTemplatesTable, notesTable, applicationStageDocumentsTable, auditLogsTable } from "@workspace/db";
import { loadNewestSignedContractForAgent } from "../lib/signContract";
import { agentSignedContractSummary } from "../lib/agentSignedContractSummary";
import { readContractDeliveryStatus } from "../lib/contractDeliveryStatus";
import { eq, sql, isNull, isNotNull, and, or, ilike, inArray, desc, type SQL } from "drizzle-orm";
import { requireAuth, requireRole, requireAgentStaffPermission, logAudit, AGENT_STAFF_PERMISSIONS as PERM_KEYS } from "../lib/auth";
import { writeAudit } from "../lib/auditLog";
import { assertSafeTenantSmtpDestination, sendEmail, getAppBaseUrl } from "../lib/email";
import { createSigningToken } from "../lib/signingTokens";
import { ONBOARDING_HELPERS } from "./agentOnboarding";
import { STAFF_ROLES, MANAGER_ROLES, AGENT_ROLES } from "../lib/roles";
import { getVisibleBranchIds, isAgentInScope } from "../lib/branchScope";
import bcrypt from "bcryptjs";
import { createSession, getSession, deleteSession, revokeAccountAccess, SESSION_COOKIE, SESSION_TTL, type SessionData } from "../lib/replitAuth";
import { getSessionCookieOptions } from "../lib/cookieOptions";
import { dispatchNotification } from "../lib/notificationDispatcher";
import { hasContractCompanySignature, type ContractBrandingConfig } from "../lib/contractBranding";
import { resolveContractTemplateBranding } from "../lib/contractTemplateBranding";
import { dispatchAgentProfileChangedNotif } from "../lib/agentProfileNotif";
import { toE164 } from "../lib/inbox/phone";
import { getCurrentSeason } from "../lib/season";
import { setAgencyStaff, getAgencyStaff, getAgencyStaffWithLegacy, getAgencyStaffMap, parseStaffInput, staffDisplayName, validAgencyStaff, lockAgencyStaff as lockPlatformStaff, lockAgencyAssignmentTarget } from "../lib/agencyStaff";
import { validatePassword } from "../lib/passwordPolicy";
import { callerOwnsObject, canonicalizeKey } from "../lib/objectAuthz";
import { ObjectStorageService } from "../lib/objectStorage";
import { validateUploadedFileBuffer } from "../lib/fileUploadValidation";
import { consumeFinalizedUploadGrantInDrizzle } from "../lib/uploadGrant";
import {
  isHexBrandColor,
  normalizeAgentPlan,
  normalizeFeatureOverrides,
  resolveAgentFeatures,
  type AgentFeatureKey,
} from "../lib/agentFeatures";
import { decryptConfig, encryptConfig } from "../lib/encryption";
import { maskSecrets, mergeConfig } from "../lib/configMasking";
import { applyPermissionOverrides } from "../lib/permissions";

const router: IRouter = Router();
const agentProfileObjectStorage = new ObjectStorageService();

type PreparedAgentProfileUpload = {
  field: "logoUrl" | "agentIdProofUrl" | "businessCertUrl" | "contractUrl";
  objectPath: string;
  bytes: Buffer;
  contentType: string;
};

async function prepareAgentProfileUpload(
  field: PreparedAgentProfileUpload["field"],
  objectPath: string,
): Promise<PreparedAgentProfileUpload> {
  const objectKey = canonicalizeKey(objectPath);
  if (!objectKey) throw new Error("AGENT_PROFILE_UPLOAD_INVALID_PATH");
  const file = await agentProfileObjectStorage.getObjectEntityFile(`/objects/${objectKey}`);
  const [metadata] = await file.getMetadata();
  const contentType = String(metadata.contentType ?? "").split(";", 1)[0].trim().toLowerCase();
  const [bytes] = await file.download();
  const allowed = field === "logoUrl"
    ? new Set(["image/jpeg", "image/png", "image/webp", "image/gif"])
    : new Set(["application/pdf", "image/jpeg", "image/png", "image/webp"]);
  if (!allowed.has(contentType)) throw new Error("AGENT_PROFILE_UPLOAD_UNSUPPORTED_TYPE");
  const maxSize = field === "logoUrl" ? 5 * 1024 * 1024 : 10 * 1024 * 1024;
  if (bytes.length <= 0 || bytes.length > maxSize) throw new Error("AGENT_PROFILE_UPLOAD_INVALID_SIZE");
  const extensionByMime: Record<string, string> = {
    "application/pdf": "pdf",
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
    "image/gif": "gif",
  };
  // Generic object keys are UUIDs without the original extension. Use a
  // server-derived synthetic name so signature validation compares the
  // authoritative MIME with the matching format instead of trusting a client
  // filename that is not persisted in the object key.
  const fileStem = field === "logoUrl"
    ? "logo"
    : field === "agentIdProofUrl"
      ? "identity-proof"
      : field === "contractUrl"
        ? "contract"
        : "certificate";
  const fileName = `${fileStem}.${extensionByMime[contentType]}`;
  if (await validateUploadedFileBuffer(fileName, contentType, bytes)) {
    throw new Error("AGENT_PROFILE_UPLOAD_SIGNATURE_MISMATCH");
  }
  return { field, objectPath, bytes, contentType };
}

const AGENT_PATCH_FIELDS = [
  "firstName", "lastName", "email", "phone",
  "status", "commissionRate", "notes", "companyName", "country",
  "state", "city", "address", "businessName",
  "entityType", "taxNumber", "preferredContractLanguage", "assignedContractTemplateId",
  "category", "logoUrl", "agentIdProofUrl", "businessCertUrl",
  "contractUrl", "contractStartDate", "contractEndDate",
  "branch", "parentAgentId",
  "subAgentCommissionRate", "hideServiceFees", "assignedStaffId", "canManageStaff",
  "planTier", "featureOverrides", "primaryBrandColor", "secondaryBrandColor",
];

const AGENT_SELF_PATCH_FIELDS = [
  "businessName", "logoUrl", "businessCertUrl",
  "primaryBrandColor", "secondaryBrandColor",
];

const AGENT_INTEGRATION_FEATURE: Record<string, AgentFeatureKey> = {
  email: "email_integration",
  whatsapp: "whatsapp_integration",
};

async function getAgentForActor(userId: number, role: string) {
  if (role === "agent_staff") {
    const [staff] = await db.select({ managingAgentId: usersTable.managingAgentId })
      .from(usersTable).where(eq(usersTable.id, userId));
    if (!staff?.managingAgentId) return null;
    const [agent] = await db.select().from(agentsTable).where(and(
      eq(agentsTable.id, staff.managingAgentId), isNull(agentsTable.deletedAt),
    ));
    return agent ?? null;
  }
  const [agent] = await db.select().from(agentsTable).where(and(
    eq(agentsTable.userId, userId), isNull(agentsTable.deletedAt),
  ));
  return agent ?? null;
}

function publicAgentIntegration(row: typeof agentIntegrationsTable.$inferSelect) {
  return {
    id: row.id,
    agentId: row.agentId,
    kind: row.kind,
    isEnabled: row.isEnabled,
    config: maskSecrets(decryptConfig((row.config as Record<string, any>) || {})),
    updatedAt: row.updatedAt,
  };
}

function isAgentIntegrationReady(row: typeof agentIntegrationsTable.$inferSelect): boolean {
  if (!row.isEnabled) return false;
  const config = decryptConfig((row.config as Record<string, any>) || {});
  if (row.kind === "email") {
    return Boolean(config.host && config.username && config.password && (config.fromEmail || config.username));
  }
  if (row.kind === "whatsapp") {
    return Boolean(config.phoneNumberId && config.accessToken);
  }
  return false;
}

function escapePreviewText(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
    "'": "&#39;",
  })[character] || character);
}

function webToLeadPreviewHtml(agent: typeof agentsTable.$inferSelect): string {
  const features = resolveAgentFeatures(agent.planTier, agent.featureOverrides);
  const primary = features.custom_branding && isHexBrandColor(agent.primaryBrandColor)
    ? agent.primaryBrandColor
    : "#2563EB";
  const secondary = features.custom_branding && isHexBrandColor(agent.secondaryBrandColor)
    ? agent.secondaryBrandColor
    : "#1D4ED8";
  const agencyName = escapePreviewText(agent.businessName || agent.companyName || "Find & Study");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>
  *{box-sizing:border-box}html,body{margin:0;min-height:100%;background:transparent;font-family:system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#111827}
  body{padding:16px}.form{max-width:440px;margin:0 auto;padding:32px;border:1px solid #e5e7eb;border-radius:16px;background:#fff;box-shadow:0 4px 24px rgba(15,23,42,.08)}
  h1{margin:0 0 4px;text-align:center;font-size:20px;line-height:1.35}p{margin:0 0 20px;text-align:center;color:#6b7280;font-size:13px}.row{display:grid;grid-template-columns:1fr 1fr;gap:10px}.field{margin-bottom:14px}
  label{display:block;margin-bottom:4px;color:#374151;font-size:12px;font-weight:600}.required{color:#ef4444}input,select{width:100%;min-width:0;padding:10px 12px;border:1px solid #d1d5db;border-radius:8px;background:#fff;color:#111827;font:inherit;font-size:14px;outline:none}.phone{display:grid;grid-template-columns:105px 1fr;gap:6px}
  button{width:100%;padding:12px;border:0;border-radius:8px;background:linear-gradient(135deg,${primary},${secondary});color:#fff;font-size:15px;font-weight:700}.privacy{margin:12px 0 0;color:#9ca3af;font-size:11px}.brand{margin-top:8px;color:#94a3b8;font-size:10px}
  @media(max-width:480px){body{padding:8px}.form{padding:22px}.row{grid-template-columns:1fr}}
</style></head><body><form class="form">
  <h1>Get in Touch</h1><p>Fill in your details and we'll contact you shortly.</p>
  <div class="row"><div class="field"><label>First Name <span class="required">*</span></label><input type="text" autocomplete="off"></div><div class="field"><label>Last Name <span class="required">*</span></label><input type="text" autocomplete="off"></div></div>
  <div class="field"><label>Phone <span class="required">*</span></label><div class="phone"><select><option>🇹🇷 +90</option></select><input type="tel" placeholder="555 000 0000"></div></div>
  <div class="field"><label>Email <span class="required">*</span></label><input type="email" placeholder="you@example.com"></div>
  <button type="button">Submit</button><p class="privacy">Your information is secure and will not be shared.</p><p class="brand">${agencyName}</p>
</form></body></html>`;
}

async function setUserAcademyAccessOverride(userId: number, enabled: boolean, executor: typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0] = db): Promise<void> {
  // Persist the administrator's explicit choice. Removing the override when it
  // happens to match a static role default is unsafe because DB-managed roles
  // are authoritative and may intentionally differ from those seed defaults.
  await executor.execute(sql`
    UPDATE users
    SET permission_overrides = COALESCE(permission_overrides, '{}'::jsonb)
      || ${JSON.stringify({ "academy.access": enabled })}::jsonb
    WHERE id = ${userId}
  `);
}

async function resolveAcademyAccessByUserIds(userIds: number[]): Promise<Map<number, boolean>> {
  const uniqueUserIds = [...new Set(userIds)];
  const accessByUserId = new Map<number, boolean>();
  if (uniqueUserIds.length === 0) return accessByUserId;

  const users = await db
    .select({
      id: usersTable.id,
      role: usersTable.role,
      permissionOverrides: usersTable.permissionOverrides,
    })
    .from(usersTable)
    .where(inArray(usersTable.id, uniqueUserIds));

  const roleNames = [...new Set(users.map((user) => user.role))];
  const roleRows = roleNames.length > 0
    ? await db
      .select({ name: rolesTable.name, permissions: rolesTable.permissions })
      .from(rolesTable)
      .where(inArray(rolesTable.name, roleNames))
    : [];
  const permissionsByRole = new Map<string, string[]>(
    roleRows.map((role) => [role.name, (role.permissions as string[] | null) ?? []] as const),
  );

  for (const user of users) {
    const basePermissions = user.role === "super_admin"
      ? getAllPermissions()
      : permissionsByRole.get(user.role)
        ?? ((DEFAULT_ROLE_PERMISSIONS as Record<string, string[]>)[user.role] ?? []);
    const effectivePermissions = applyPermissionOverrides(
      basePermissions,
      user.permissionOverrides as Record<string, boolean> | null,
    );
    accessByUserId.set(user.id, effectivePermissions.has("academy.access"));
  }

  return accessByUserId;
}

async function withAcademyAccess<T extends { userId: number | null }>(agents: T[]): Promise<Array<T & { academyAccess: boolean | null }>> {
  const userIds = agents.map((agent) => agent.userId).filter((id): id is number => id != null);
  const accessByUserId = await resolveAcademyAccessByUserIds(userIds);

  return agents.map((agent) => ({
    ...agent,
    academyAccess: agent.userId != null ? (accessByUserId.get(agent.userId) ?? null) : null,
  }));
}

function isValidStorageUrl(url: string): boolean {
  if (!url) return true;
  return url.startsWith("/api/storage/objects/") || url.startsWith("https://");
}

function browserStorageUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  if (/^https:\/\//i.test(value) && !value.includes("/api/storage/objects/")) return value;
  const key = canonicalizeKey(value);
  if (!key) return value;
  return `/api/storage/objects/${key.split("/").map(encodeURIComponent).join("/")}`;
}

router.get("/agents/contract-alerts", crmAction("agents.view"), requireAuth, requireRole(...STAFF_ROLES), async (req, res): Promise<void> => {
  try {
    const sixtyDaysFromNow = new Date(Date.now() + 60 * 24 * 60 * 60 * 1000);
    const conditions: SQL[] = [
      isNotNull(agentsTable.contractEndDate),
      isNull(agentsTable.deletedAt),
      eq(agentsTable.status, "active"),
      sql`${agentsTable.contractEndDate} <= ${sixtyDaysFromNow.toISOString().split("T")[0]}`,
    ];
    // Branch scoping: restrict to agents the caller is allowed to see.
    const visible = await getVisibleBranchIds(req.user!.id, req.user!.role, req.user!);
    if (visible !== null) {
      if (visible.length === 0) { res.json([]); return; }
      // Use inArray with a subquery — raw sql `ANY(${visible})` does not
      // correctly serialize a JS number[] as a PostgreSQL array parameter.
      conditions.push(
        inArray(
          agentsTable.id,
          db.select({ id: agentBranchesTable.agentId })
            .from(agentBranchesTable)
            .where(inArray(agentBranchesTable.branchId, visible)),
        ),
      );
    }
    const rows = await db.select({
      id: agentsTable.id,
      firstName: agentsTable.firstName,
      lastName: agentsTable.lastName,
      companyName: agentsTable.companyName,
      contractEndDate: agentsTable.contractEndDate,
    }).from(agentsTable)
      .where(and(...conditions))
      .orderBy(agentsTable.contractEndDate);
    res.json(rows);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

// ── Excel export / import / template ─────────────────────────────────────
// Registered before the `/agents/:id` routes so "export"/"import"/"template"
// are never parsed as an :id. Restricted to managers — bulk creation and
// data export are administrative operations.

// `visible` is the caller's visible branch IDs (null = sees everything).
// Parent-agent suggestions are scoped to that visibility so branch-limited
// managers don't see cross-branch agent names/companies in the reference
// sheet. Contract templates are org-wide config shared by all managers.
async function loadAgentCatalog(visible: number[] | null): Promise<AgentCatalog> {
  const parentConditions: SQL[] = [isNull(agentsTable.parentAgentId), isNull(agentsTable.deletedAt)];
  if (visible !== null) {
    if (visible.length === 0) parentConditions.push(sql`false`);
    else parentConditions.push(sql`${agentsTable.id} IN (SELECT agent_id FROM agent_branches WHERE branch_id = ANY(${visible}))`);
  }
  const [templates, parents] = await Promise.all([
    db.select({
      id: contractTemplatesTable.id,
      name: contractTemplatesTable.name,
      language: contractTemplatesTable.language,
      entityType: contractTemplatesTable.entityType,
    }).from(contractTemplatesTable)
      .where(and(isNull(contractTemplatesTable.deletedAt), eq(contractTemplatesTable.isActive, true), eq(contractTemplatesTable.publicationStatus, "published")))
      .orderBy(contractTemplatesTable.name),
    db.select({
      id: agentsTable.id,
      firstName: agentsTable.firstName,
      lastName: agentsTable.lastName,
      companyName: agentsTable.companyName,
    }).from(agentsTable)
      .where(and(...parentConditions))
      .orderBy(agentsTable.firstName),
  ]);
  const languages = Array.from(
    new Set(templates.map(t => (t.language ?? "").trim()).filter(Boolean)),
  ).sort();
  return {
    languages,
    contractTemplates: templates,
    parentAgents: parents.map(p => ({
      id: p.id,
      name: `${p.firstName ?? ""} ${p.lastName ?? ""}`.trim(),
      company: p.companyName,
    })),
  };
}

router.post("/agents/export", crmAction("agents.view"), requireAuth, requireRole(...MANAGER_ROLES), json({ limit: "64kb" }), async (req, res): Promise<void> => {
  const { ids } = (req.body || {}) as { ids?: unknown };
  const visible = await getVisibleBranchIds(req.user!.id, req.user!.role, req.user!);
  const conditions: SQL[] = [isNull(agentsTable.deletedAt)];
  if (visible !== null) {
    conditions.push(visible.length === 0
      ? sql`false`
      : sql`${agentsTable.id} IN (SELECT agent_id FROM agent_branches WHERE branch_id = ANY(${visible}))`);
  }
  if (Array.isArray(ids) && ids.length > 0) {
    const numericIds = ids.map((v) => Number(v)).filter((n) => Number.isInteger(n) && n > 0);
    if (numericIds.length === 0) { res.status(400).json({ error: "ids must be a non-empty array of positive integers" }); return; }
    conditions.push(inArray(agentsTable.id, numericIds));
  }
  const rows = await db.select().from(agentsTable).where(and(...conditions)).orderBy(agentsTable.firstName);
  const catalog = await loadAgentCatalog(visible);
  const buf = await buildWorkbookBuffer({
    sheets: [
      { name: "Agents", columns: agentColumns(catalog), rows: agentExportRows(rows as Array<Record<string, unknown>>) },
      ...buildAgentReferenceSheets(catalog),
    ],
    meta: { kind: AGENTS_KIND, version: "1", exportedAt: new Date().toISOString() },
  });
  await logAudit(req.user!.id, "export_agents", "agent", undefined, { count: rows.length }, req.ip);
  res.setHeader("Content-Type", XLSX_CONTENT_TYPE);
  res.setHeader("Content-Disposition", `attachment; filename="agents-${new Date().toISOString().slice(0, 10)}.xlsx"`);
  res.send(buf);
});

router.get("/agents/template", crmAction("agents.view"), requireAuth, requireRole(...MANAGER_ROLES), async (req, res): Promise<void> => {
  const visible = await getVisibleBranchIds(req.user!.id, req.user!.role, req.user!);
  const catalog = await loadAgentCatalog(visible);
  const exampleRows = [
    {
      firstName: "EXAMPLE — delete this row",
      lastName: "Agent",
      email: "agent@example.com",
      phone: "+15551234567",
      status: "active",
      entityType: "company",
      companyName: "Example Agency Ltd",
      country: "Turkey",
      city: "Istanbul",
      preferredContractLanguage: catalog.languages[0] ?? "en",
      commissionRate: 10,
      hideServiceFees: false,
      canManageStaff: true,
    },
  ];
  const buf = await buildWorkbookBuffer({
    sheets: [
      { name: "Agents", columns: agentColumns(catalog), rows: exampleRows as Array<Record<string, unknown>> },
      ...buildAgentReferenceSheets(catalog),
    ],
    meta: { kind: AGENTS_KIND, version: "1", exportedAt: new Date().toISOString() },
  });
  res.setHeader("Content-Type", XLSX_CONTENT_TYPE);
  res.setHeader("Content-Disposition", `attachment; filename="agents-template.xlsx"`);
  res.send(buf);
});

router.post(
  "/agents/import",
  crmAction("agents.create"),
  requireAuth,
  requireRole(...MANAGER_ROLES),
  raw({ type: XLSX_CONTENT_TYPE, limit: "2mb" }),
  async (req, res): Promise<void> => {
    const conflict: ConflictStrategy = isValidConflictStrategy(req.query.conflict) ? req.query.conflict : "skip";
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      res.status(400).json({ error: "Upload an .xlsx file with Content-Type " + XLSX_CONTENT_TYPE });
      return;
    }
    const columns = agentColumns();
    let parsed;
    try {
      parsed = await parseWorkbookBuffer(req.body, { expectedKind: AGENTS_KIND }, { Agents: columns });
    } catch (err) {
      const e = err as ImportValidationError;
      res.status(e.status || 400).json({ error: e.message });
      return;
    }
    const rawItems = parsed.sheets.get("Agents")?.rows ?? [];
    const summary = emptySummary(rawItems.length);

    // Scope existing matches independently. Never add an import branch on overwrite.
    const visible = await getVisibleBranchIds(req.user!.id, req.user!.role, req.user!);
    if (visible !== null && visible.length !== 1) { res.status(403).json({ error: "Branch required" }); return; }
    const scopeSql = visible !== null
      ? (visible.length === 0
          ? sql`false`
          : sql`${agentsTable.id} IN (SELECT agent_id FROM agent_branches WHERE branch_id = ANY(${visible}))`)
      : null;

    async function importAgency(values: typeof agentsTable.$inferInsert) {
      return db.transaction(async tx => {
        await lockWriteActor(tx, req, ["agents.create"]);
        const branchId = await intakeBranch(tx, null, visible?.[0]);
        const [created] = await tx.insert(agentsTable).values(values).returning({ id: agentsTable.id });
        await tx.insert(agentBranchesTable).values({ agentId: created.id, branchId });
        await tx.insert(auditLogsTable).values({ userId: req.user!.id, action: "import_agent", resource: "agent",
          resourceId: created.id, changes: JSON.stringify({ branchId }), ipAddress: req.ip ?? null });
      });
    }

    for (let i = 0; i < rawItems.length; i++) {
      const item = rawItems[i];
      // Surface a human-friendly identifier in the per-row result.
      const label = typeof item.email === "string" && item.email.trim()
        ? item.email.trim()
        : `${typeof item.firstName === "string" ? item.firstName : ""} ${typeof item.lastName === "string" ? item.lastName : ""}`.trim() || null;
      try {
        const values = toAgentInsertValues(item);

        // Validate optional foreign keys so we never persist dangling refs.
        // Parent agent must be within the caller's scope.
        if (values.parentAgentId) {
          if (!(await isAgentInScope(req.user!.id, req.user!.role, values.parentAgentId as number))) {
            throw new Error(`Parent agent ID ${values.parentAgentId} not found or out of scope`);
          }
        }
        // Contract template must be published, active and not deleted (matches the
        // reference sheet shown in the template/export workbook).
        if (values.assignedContractTemplateId) {
          const [tpl] = await db.select({ id: contractTemplatesTable.id }).from(contractTemplatesTable)
            .where(and(
              eq(contractTemplatesTable.id, values.assignedContractTemplateId as number),
              eq(contractTemplatesTable.isActive, true),
              eq(contractTemplatesTable.publicationStatus, "published"),
              isNull(contractTemplatesTable.deletedAt),
            ));
          if (!tpl) throw new Error(`Contract template ID ${values.assignedContractTemplateId} not found, inactive, unpublished, or deleted`);
        }

        const insertValues: any = {
          ...values,
          phoneE164: toE164((values.phone as string | null) ?? null),
          embedToken: crypto.randomUUID(),
        };

        const email = values.email as string | null;
        // Match existing agents by EXACT case-insensitive email, restricted to
        // the caller's visible branches. Exact equality (not ILIKE) prevents
        // wildcard characters in the cell from matching unintended rows. Rows
        // without an email can never conflict, so they are always created.
        const matchConditions: SQL[] = [
          sql`lower(${agentsTable.email}) = lower(${email})`,
          isNull(agentsTable.deletedAt),
        ];
        if (scopeSql) matchConditions.push(scopeSql);
        const existing = email
          ? (await db.select().from(agentsTable).where(and(...matchConditions)).orderBy(agentsTable.id))[0]
          : undefined;

        if (existing) {
          if (conflict === "skip") {
            tallyResult(summary, { index: i, slug: label, status: "skipped" });
            continue;
          }
          if (conflict === "overwrite") {
            const { embedToken, ...updateValues } = insertValues;
            await db.update(agentsTable).set(updateValues).where(eq(agentsTable.id, existing.id));
            tallyResult(summary, { index: i, slug: label, status: "updated" });
            continue;
          }
          // "rename" → import as a new record (duplicate email allowed; the
          // schema does not enforce email uniqueness).
          await importAgency(insertValues);
          tallyResult(summary, { index: i, slug: label, status: "renamed" });
          continue;
        }

        await importAgency(insertValues);
        tallyResult(summary, { index: i, slug: label, status: "created" });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        tallyResult(summary, { index: i, slug: label, status: "error", error: msg });
      }
    }

    await logAudit(req.user!.id, "import_agents", "agent", undefined, {
      total: summary.total, created: summary.created, updated: summary.updated,
      renamed: summary.renamed, skipped: summary.skipped, errors: summary.errors, conflict,
    }, req.ip);
    res.json(summary);
  },
);

router.get("/agents/me", crmAction("session.self"), requireAuth, requireRole(...AGENT_ROLES), async (req, res): Promise<void> => {
  const userId = req.user!.id;
  const userRole = req.user!.role;

  let agent;
  if (userRole === "agent_staff") {
    const [staffUser] = await db.select({ managingAgentId: usersTable.managingAgentId }).from(usersTable).where(eq(usersTable.id, userId));
    if (!staffUser?.managingAgentId) { res.status(404).json({ error: "Agent profile not found" }); return; }
    [agent] = await db.select().from(agentsTable).where(eq(agentsTable.id, staffUser.managingAgentId));
  } else {
    [agent] = await db.select().from(agentsTable).where(eq(agentsTable.userId, userId));
  }
  if (!agent) { res.status(404).json({ error: "Agent profile not found" }); return; }

  const assignedStaffList = await getAgencyStaffWithLegacy(agent.id, agent.assignedStaffId ?? null);
  const primaryEntry = assignedStaffList.find(s => s.isPrimary) || assignedStaffList[0] || null;
  const assignedStaff = primaryEntry ? {
    id: primaryEntry.userId,
    firstName: primaryEntry.firstName,
    lastName: primaryEntry.lastName,
    email: primaryEntry.email,
    phone: primaryEntry.phone,
    avatarUrl: primaryEntry.avatarUrl,
    role: primaryEntry.role,
  } : null;

  let parentAgent = null;
  if (userRole === "sub_agent" && agent.parentAgentId) {
    const [parentAgentRow] = await db.select().from(agentsTable).where(eq(agentsTable.id, agent.parentAgentId));
    if (parentAgentRow && parentAgentRow.userId) {
      const [parentUser] = await db.select({
        id: usersTable.id,
        firstName: usersTable.firstName,
        lastName: usersTable.lastName,
        email: usersTable.email,
        phone: usersTable.phone,
        avatarUrl: usersTable.avatarUrl,
        role: usersTable.role,
      }).from(usersTable).where(eq(usersTable.id, parentAgentRow.userId));
      if (parentUser) {
        parentAgent = {
          ...parentUser,
          companyName: parentAgentRow.companyName,
          logoUrl: browserStorageUrl(parentAgentRow.logoUrl),
        };
      }
    }
  }

  // Effective commission rate: the rate the logged-in agent actually earns of a
  // university commission, used by Course Finder / PDF proposals to show an
  // estimate consistent with the value finance later books via
  // resolveAgentCommission. This MUST follow the same cascade + fallback rules:
  //   - Sub-agent with a valid parent: parentRate × subRate / 100 (multiplicative).
  //   - Parent / standalone agent: its own commissionRate.
  //   - Orphan parent (parentAgentId set but parent deleted) or self-reference:
  //     fall back to standalone (own rate), mirroring resolveAgentCommission.
  let effectiveCommissionRate: number | null = agent.commissionRate ?? null;
  if (agent.parentAgentId && agent.parentAgentId !== agent.id) {
    const [commissionParent] = await db.select().from(agentsTable).where(eq(agentsTable.id, agent.parentAgentId));
    if (commissionParent) {
      const parentRate = commissionParent.commissionRate ?? 0;
      const subRate = agent.commissionRate ?? 0;
      effectiveCommissionRate = (parentRate * subRate) / 100;
    }
  }

  // Effective service-fee visibility: the hideServiceFees flag is meant to
  // cascade DOWN the sub-agent tree. If any ancestor (the agent's parent, its
  // parent, and so on) has hideServiceFees = true, then the current agent must
  // also have service fees hidden — even when their OWN flag is false. Without
  // walking the chain, a grandparent's "hide" only affected its direct child,
  // letting deeper sub-agents still see the service fee. Walk up via
  // parentAgentId, OR-ing the flag, with a visited-set guard against cycles.
  let effectiveHideServiceFees = agent.hideServiceFees === true;
  if (!effectiveHideServiceFees) {
    const visited = new Set<number>([agent.id]);
    let ancestorId: number | null = agent.parentAgentId ?? null;
    while (ancestorId && !visited.has(ancestorId)) {
      visited.add(ancestorId);
      const [ancestor]: Array<{ hideServiceFees: boolean | null; parentAgentId: number | null }> =
        await db.select({ hideServiceFees: agentsTable.hideServiceFees, parentAgentId: agentsTable.parentAgentId })
          .from(agentsTable).where(eq(agentsTable.id, ancestorId));
      if (!ancestor) break;
      if (ancestor.hideServiceFees === true) { effectiveHideServiceFees = true; break; }
      ancestorId = ancestor.parentAgentId ?? null;
    }
  }

  // Keep signature existence separate from the derived PDF. A newer signed
  // contract awaiting rendering must not show an older contract or "not uploaded".
  let contractUrl = agent.contractUrl;
  let signedContract: ReturnType<typeof agentSignedContractSummary> = null;
  try {
    const newest = await loadNewestSignedContractForAgent(agent.id);
    const emailDelivery = newest ? await readContractDeliveryStatus(newest.session.id, agent.id) : undefined;
    signedContract = agentSignedContractSummary(agent.id, newest, emailDelivery);
    if (signedContract) contractUrl = signedContract.downloadUrl;
  } catch (err) {
    console.error(`[agents/me] failed to resolve newest contract url for agent ${agent.id}:`, err);
  }

  const browserAgent = {
    ...agent,
    assignedStaffId: primaryEntry?.userId ?? null,
    signedContract,
    logoUrl: browserStorageUrl(agent.logoUrl),
    agentIdProofUrl: browserStorageUrl(agent.agentIdProofUrl),
    businessCertUrl: browserStorageUrl(agent.businessCertUrl),
    effectiveFeatures: resolveAgentFeatures(agent.planTier, agent.featureOverrides),
  };

  if (agent.accessTier !== "full") {
    res.json({
      ...browserAgent,
      agencyCode: null,
      commissionRate: null,
      subAgentCommissionRate: null,
      embedToken: null,
      commercialActivatedAt: null,
      contractUrl,
      assignedStaff,
      assignedStaffList,
      parentAgent,
      effectiveCommissionRate: null,
      effectiveHideServiceFees: true,
    });
    return;
  }

  res.json({ ...browserAgent, contractUrl, assignedStaff, assignedStaffList, parentAgent, effectiveCommissionRate, effectiveHideServiceFees });
});

router.patch("/agents/me", crmAction("session.self"), requireAuth, requireRole("agent", "sub_agent"), async (req, res): Promise<void> => {
  const userId = req.user!.id;
  const [agent] = await db.select().from(agentsTable).where(eq(agentsTable.userId, userId));
  if (!agent) { res.status(404).json({ error: "Agent profile not found" }); return; }
  const features = resolveAgentFeatures(agent.planTier, agent.featureOverrides);
  const updates: Record<string, unknown> = {};
  const preparedUploads: PreparedAgentProfileUpload[] = [];
  for (const key of AGENT_SELF_PATCH_FIELDS) {
    if (req.body[key] !== undefined) {
      const val = req.body[key] || null;
      if ((key === "logoUrl" || key === "businessCertUrl") && val && !isValidStorageUrl(val)) {
        res.status(400).json({ error: `Invalid URL for ${key}` });
        return;
      }
      if ((key === "logoUrl" || key === "businessCertUrl") && val && !(await callerOwnsObject(userId, val))) {
        res.status(403).json({ error: `The uploaded object does not belong to this account (${key})` });
        return;
      }
      if ((agent as Record<string, unknown>)[key] === val) continue;
      if ((key === "logoUrl" || key === "businessCertUrl") && typeof val === "string") {
        try {
          preparedUploads.push(await prepareAgentProfileUpload(key, val));
        } catch (error) {
          const code = error instanceof Error ? error.message : "AGENT_PROFILE_UPLOAD_INVALID";
          if (code === "AGENT_PROFILE_UPLOAD_INVALID_SIZE") {
            res.status(413).json({ error: `Uploaded file is empty or too large (${key})`, code });
          } else {
            res.status(400).json({ error: `Uploaded file content is invalid (${key})`, code });
          }
          return;
        }
      }
      if (key === "businessName" && val && typeof val === "string" && val.length > 200) {
        res.status(400).json({ error: "Business name too long (max 200 characters)" });
        return;
      }
      if ((key === "primaryBrandColor" || key === "secondaryBrandColor") && !isHexBrandColor(val)) {
        res.status(400).json({ error: `Invalid brand color (${key})` });
        return;
      }
      if ((key === "primaryBrandColor" || key === "secondaryBrandColor") && !features.custom_branding) {
        res.status(403).json({ error: "Custom branding is not enabled for this agency", code: "AGENT_FEATURE_DISABLED" });
        return;
      }
      updates[key] = val;
    }
  }
  if (Object.keys(updates).length === 0) {
    res.json(agent);
    return;
  }
  const changedFields: Record<string, { from: unknown; to: unknown }> = {};
  for (const key of Object.keys(updates)) {
    const oldVal = (agent as Record<string, unknown>)[key];
    const newVal = updates[key];
    if (oldVal !== newVal) changedFields[key] = { from: oldVal ?? null, to: newVal ?? null };
  }
  let updated: typeof agentsTable.$inferSelect;
  try {
    updated = await db.transaction(async (tx) => {
      for (const upload of preparedUploads) {
        if (!await consumeFinalizedUploadGrantInDrizzle(tx, {
          objectPath: upload.objectPath,
          uploadedBy: userId,
          bytes: upload.bytes,
          contentType: upload.contentType,
        })) throw new Error("AGENT_PROFILE_UPLOAD_GRANT_NOT_FINALIZED");
      }
      const [saved] = await tx.update(agentsTable)
        .set(updates)
        .where(eq(agentsTable.id, agent.id))
        .returning();
      await tx.insert(auditLogsTable).values({
        userId,
        action: "agent_profile_field_changed",
        resource: "agent_profile",
        resourceId: agent.id,
        changes: JSON.stringify(changedFields),
        ipAddress: req.ip ?? null,
      });
      return saved;
    });
  } catch (error) {
    if (error instanceof Error && error.message === "AGENT_PROFILE_UPLOAD_GRANT_NOT_FINALIZED") {
      res.status(409).json({
        error: "Uploaded file is not finalized or has already been used",
        code: "UPLOAD_GRANT_NOT_FINALIZED",
      });
      return;
    }
    throw error;
  }
  if (Object.keys(changedFields).length > 0) {
    try {
      const agentName = `${agent.firstName ?? ""} ${agent.lastName ?? ""}`.trim() || agent.companyName || `Agent #${agent.id}`;
      await dispatchAgentProfileChangedNotif({
        agentId: agent.id,
        agentName,
        changedFields,
        actorUserId: userId,
        actionUrl: `/staff/agents/${agent.id}`,
      });
    } catch (err) {
      console.error("[agents/me] admin notification failed:", err);
    }
  }
  res.json(updated);
});

router.get("/agents/me/embed-token", crmAction("session.self"), requireAuth, async (req, res): Promise<void> => {
  const agent = await getAgentForActor(req.user!.id, req.user!.role);
  if (!agent) { res.status(404).json({ error: "Agent profile not found" }); return; }
  if (!resolveAgentFeatures(agent.planTier, agent.featureOverrides).web_to_lead) {
    res.status(403).json({ error: "Web to Lead is not enabled for this agency", code: "AGENT_FEATURE_DISABLED" });
    return;
  }
  if (!agent.embedToken) {
    const token = crypto.randomUUID();
    await db.update(agentsTable).set({ embedToken: token }).where(eq(agentsTable.id, agent.id));
    res.json({ embedToken: token });
    return;
  }
  res.json({ embedToken: agent.embedToken });
});

// A srcDoc frame inherits the SPA's strict `style-src 'self'` policy, which
// strips the generated form's inline styling in production. This real,
// same-origin preview document has its own narrow CSP: CSS is allowed while
// scripts, navigation and form submission remain disabled.
router.get("/agents/me/web-to-lead-preview", crmAction("session.self"), requireAuth, requireRole(...AGENT_ROLES), async (req, res): Promise<void> => {
  const agent = await getAgentForActor(req.user!.id, req.user!.role);
  if (!agent || !resolveAgentFeatures(agent.planTier, agent.featureOverrides).web_to_lead) {
    res.status(404).send("Preview unavailable");
    return;
  }
  res.setHeader("Content-Security-Policy", "sandbox; default-src 'none'; style-src 'unsafe-inline'; script-src 'none'; img-src data:; form-action 'none'; base-uri 'none'; frame-ancestors 'self'");
  res.setHeader("Cache-Control", "private, no-store");
  res.type("html").send(webToLeadPreviewHtml(agent));
});

router.get("/agents/me/integrations", crmAction("session.self"), requireAuth, requireRole(...AGENT_ROLES), async (req, res): Promise<void> => {
  const agent = await getAgentForActor(req.user!.id, req.user!.role);
  if (!agent) { res.status(404).json({ error: "Agent profile not found" }); return; }
  const features = resolveAgentFeatures(agent.planTier, agent.featureOverrides);
  const rows = await db.select().from(agentIntegrationsTable).where(eq(agentIntegrationsTable.agentId, agent.id));
  res.json({
    planTier: agent.planTier,
    features,
    // Agency staff only need channel availability for Quick Contact. Do not
    // expose even masked connector configuration to non-owner team accounts.
    integrations: req.user!.role === "agent_staff" ? [] : rows.map(publicAgentIntegration),
    channelAvailability: {
      email: features.email_integration && rows.some(row => row.kind === "email" && isAgentIntegrationReady(row)),
      whatsapp: features.whatsapp_integration && rows.some(row => row.kind === "whatsapp" && isAgentIntegrationReady(row)),
      // Social channels stay absent until a tenant-scoped connector is both
      // entitled and implemented. They must never leak the platform account.
      instagram: false,
    },
  });
});

router.put("/agents/me/integrations/:kind", crmAction("session.self"), requireAuth, requireRole("agent", "sub_agent"), async (req, res): Promise<void> => {
  const kind = String(req.params.kind);
  const featureKey = AGENT_INTEGRATION_FEATURE[kind];
  if (!featureKey) { res.status(400).json({ error: "Unsupported integration kind" }); return; }
  const agent = await getAgentForActor(req.user!.id, req.user!.role);
  if (!agent) { res.status(404).json({ error: "Agent profile not found" }); return; }
  const features = resolveAgentFeatures(agent.planTier, agent.featureOverrides);
  if (!features[featureKey]) {
    res.status(403).json({ error: "This integration is not enabled for your agency plan", code: "AGENT_FEATURE_DISABLED" });
    return;
  }
  const incoming = req.body?.config;
  if (!incoming || typeof incoming !== "object" || Array.isArray(incoming)) {
    res.status(400).json({ error: "config object is required" }); return;
  }
  const [existing] = await db.select().from(agentIntegrationsTable).where(and(
    eq(agentIntegrationsTable.agentId, agent.id),
    eq(agentIntegrationsTable.kind, kind),
  ));
  const existingPlain = existing ? decryptConfig((existing.config as Record<string, any>) || {}) : {};
  const merged = mergeConfig(existingPlain, incoming as Record<string, any>);
  if (kind === "email" && req.body?.isEnabled === true) {
    const port = Number(merged.port) || 587;
    if (!merged.host || !merged.username || !merged.password) {
      res.status(400).json({ error: "Email host, username and password are required" }); return;
    }
    try {
      await assertSafeTenantSmtpDestination(String(merged.host), port);
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : "unsafe_smtp_destination" }); return;
    }
    merged.port = port;
  }
  const encrypted = encryptConfig(merged);
  const [saved] = await db.transaction(async (tx) => {
    const [saved] = await tx.insert(agentIntegrationsTable).values({
    agentId: agent.id,
    kind,
    isEnabled: req.body?.isEnabled === true,
    config: encrypted,
  }).onConflictDoUpdate({
    target: [agentIntegrationsTable.agentId, agentIntegrationsTable.kind],
    set: { isEnabled: req.body?.isEnabled === true, config: encrypted, updatedAt: new Date() },
  }).returning();
    await writeAuditInTransaction(tx, req.user!.id, "agent.integration.update", "agent", agent.id, { kind, isEnabled: saved.isEnabled }, req.ip);
    return [saved];
  });
  res.json(publicAgentIntegration(saved));
});

router.get("/agents/:id/integrations", crmAction("agents.view"), requireAuth, requireRole(...MANAGER_ROLES), async (req, res): Promise<void> => {
  const agentId = Number(req.params.id);
  if (!Number.isSafeInteger(agentId) || !(await isAgentInScope(req.user!.id, req.user!.role, agentId))) {
    res.status(404).json({ error: "Agent not found" }); return;
  }
  const rows = await db.select().from(agentIntegrationsTable).where(eq(agentIntegrationsTable.agentId, agentId));
  res.json(rows.map(publicAgentIntegration));
});

router.get("/agents/:agentId/embed-token", crmAction("agents.view"), requireAuth, requireRole("super_admin"), async (req, res): Promise<void> => {
  const agentId = parseInt(String(req.params.agentId), 10);
  if (isNaN(agentId)) { res.status(400).json({ error: "Invalid agent id" }); return; }
  const [agent] = await db.select().from(agentsTable).where(eq(agentsTable.id, agentId));
  if (!agent) { res.status(404).json({ error: "Agent not found" }); return; }
  if (!agent.embedToken) {
    const token = crypto.randomUUID();
    await db.update(agentsTable).set({ embedToken: token }).where(eq(agentsTable.id, agentId));
    res.json({ embedToken: token });
    return;
  }
  res.json({ embedToken: agent.embedToken });
});

router.get("/agents/me/sub-agents", crmAction("agents.manage_sub_agents"), requireAuth, requireRole("agent"), async (req, res): Promise<void> => {
  const userId = req.user!.id;
  const [agent] = await db.select().from(agentsTable).where(eq(agentsTable.userId, userId));
  if (!agent) { res.status(404).json({ error: "Agent profile not found" }); return; }

  const { search, status, page = "1", limit = "50" } = req.query as Record<string, string>;
  const pageNum = Math.max(1, parseInt(page, 10));
  const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10)));
  const offset = (pageNum - 1) * limitNum;

  const conditions: SQL[] = [eq(agentsTable.parentAgentId, agent.id), isNull(agentsTable.deletedAt)];

  if (status && status !== "all") {
    conditions.push(eq(agentsTable.status, status));
  }
  if (search) {
    conditions.push(
      or(
        ilike(agentsTable.firstName, `%${search}%`),
        ilike(agentsTable.lastName, `%${search}%`),
        ilike(agentsTable.email, `%${search}%`),
        ilike(agentsTable.phone, `%${search}%`),
      )!
    );
  }

  const whereClause = and(...conditions);
  const [{ count }] = await db.select({ count: sql<number>`count(*)` }).from(agentsTable).where(whereClause);

  const data = await db
    .select()
    .from(agentsTable)
    .where(whereClause)
    .limit(limitNum)
    .offset(offset)
    .orderBy(desc(agentsTable.createdAt));

  const dataWithAcademyAccess = await withAcademyAccess(data);
  res.json({
    data: dataWithAcademyAccess,
    meta: { total: Number(count), page: pageNum, limit: limitNum, totalPages: Math.ceil(Number(count) / limitNum) },
  });
});

router.post("/agents/me/sub-agents", crmAction("agents.manage_sub_agents"), requireAuth, requireRole("agent"), async (req, res): Promise<void> => {
  const userId = req.user!.id;
  const [parentAgent] = await db.select().from(agentsTable).where(eq(agentsTable.userId, userId));
  if (!parentAgent) { res.status(404).json({ error: "Agent profile not found" }); return; }

  const { firstName, lastName, email, phone, commissionRate, password, companyName, logoUrl, hideServiceFees } = req.body;
  if (!firstName || !lastName) {
    res.status(400).json({ error: "First name and last name are required" });
    return;
  }
  let preparedLogo: PreparedAgentProfileUpload | null = null;
  if (logoUrl) {
    if (!isValidStorageUrl(logoUrl)) {
      res.status(400).json({ error: "Sub-agent logo must be an uploaded storage object" });
      return;
    }
    if (!(await callerOwnsObject(userId, logoUrl))) {
      res.status(403).json({ error: "The uploaded sub-agent logo does not belong to this account" });
      return;
    }
    try {
      preparedLogo = await prepareAgentProfileUpload("logoUrl", logoUrl);
    } catch (error) {
      const code = error instanceof Error ? error.message : "AGENT_PROFILE_UPLOAD_INVALID";
      res.status(code === "AGENT_PROFILE_UPLOAD_INVALID_SIZE" ? 413 : 400)
        .json({ error: "Uploaded sub-agent logo content is invalid", code });
      return;
    }
  }

  let existingUser: typeof usersTable.$inferSelect | undefined;
  if (email) {
    [existingUser] = await db.select().from(usersTable).where(eq(usersTable.email, email));
    if (existingUser) {
      res.status(400).json({ error: "A user with this email already exists" });
      return;
    }
  }
  let passwordHash: string | undefined;
  if (password) {
    const pwd = validatePassword(password);
    if (!pwd.ok) { res.status(400).json({ error: pwd.message }); return; }
    passwordHash = await bcrypt.hash(pwd.value, 10);
  }

  let subAgent: typeof agentsTable.$inferSelect;
  try {
    subAgent = await db.transaction(async (tx) => {
      await lockOwnAgency(tx, req, parentAgent.id, "children");
      const parentBranches = await activeAgencyBranches(tx, parentAgent.id);
      if (!parentBranches.length) throw new WriteAuthorityChanged();
      if (preparedLogo && !await consumeFinalizedUploadGrantInDrizzle(tx, {
        objectPath: preparedLogo.objectPath,
        uploadedBy: userId,
        bytes: preparedLogo.bytes,
        contentType: preparedLogo.contentType,
      })) throw new Error("AGENT_PROFILE_UPLOAD_GRANT_NOT_FINALIZED");
      let newUserId: number | null = null;
      if (email) {
        const [newUser] = await tx.insert(usersTable).values({
          email, firstName, lastName, role: "sub_agent", phone: phone || null,
          phoneE164: toE164(phone || null), emailVerified: true, passwordHash,
        }).returning();
        newUserId = newUser.id;
      }
      const [created] = await tx.insert(agentsTable).values({
        userId: newUserId, parentAgentId: parentAgent.id, firstName, lastName,
        email: email || null, phone: phone || null, phoneE164: toE164(phone || null),
        commissionRate: commissionRate ? parseFloat(commissionRate) : (parentAgent.subAgentCommissionRate || null),
        status: "active",
        agencyCode: sql`('FAS-' || TO_CHAR(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYYMMDD') || '-' || LPAD(nextval('agent_agency_code_seq')::text, 6, '0'))`,
        country: parentAgent.country || null,
        companyName: companyName || parentAgent.companyName || null,
        businessName: parentAgent.businessName || null,
        logoUrl: logoUrl || null,
        hideServiceFees: hideServiceFees === true,
        embedToken: crypto.randomUUID(),
      }).returning();
      await tx.insert(agentBranchesTable).values(parentBranches.map(branchId => ({agentId: created.id, branchId})));
      await tx.insert(auditLogsTable).values({
        userId, action: "agent.sub_agent.create", resource: "agent", resourceId: created.id,
        changes: JSON.stringify({ parentAgentId: parentAgent.id, branchIds: parentBranches, logoUploaded: Boolean(preparedLogo) }),
        ipAddress: req.ip ?? null,
      });
      await syncAgentAcademyPermission(tx,created);
      return created;
    });
  } catch (error) {
    if (error instanceof Error && error.message === "AGENT_PROFILE_UPLOAD_GRANT_NOT_FINALIZED") {
      res.status(409).json({ error: "Uploaded logo is not finalized or has already been used", code: "UPLOAD_GRANT_NOT_FINALIZED" });
      return;
    }
    throw error;
  }

  try {
    await dispatchNotification({
      actorUserId: req.user!.id,
      event: "agent.sub_agent_added",
      title: "Sub-Agent Added",
      body: `A new sub-agent ${firstName} ${lastName} has been added.`,
      actionUrl: `/staff/agents`,
      icon: "UserPlus",
      templateVars: { firstName, lastName, email: email || "" },
    });
  } catch (err) {
    console.error("[AGENTS] sub_agent_added dispatch error:", err);
  }

  res.status(201).json(subAgent);
});

router.patch("/agents/me/sub-agents/:id", crmAction("agents.manage_sub_agents"), requireAuth, requireRole("agent"), async (req, res): Promise<void> => {
  const userId = req.user!.id;
  const subAgentId = recordId(req.params.id);
  if (!subAgentId) { res.status(400).json({error:"Invalid id"}); return; }
  const [parentAgent] = await db.select().from(agentsTable).where(eq(agentsTable.userId, userId));
  if (!parentAgent) { res.status(404).json({ error: "Agent profile not found" }); return; }

  const [subAgent] = await db.select().from(agentsTable).where(and(eq(agentsTable.id, subAgentId), eq(agentsTable.parentAgentId, parentAgent.id)));
  if (!subAgent) { res.status(404).json({ error: "Sub-agent not found" }); return; }

  const allowed = ["firstName", "lastName", "email", "phone", "commissionRate", "status", "companyName", "logoUrl", "hideServiceFees", "canManageStaff"];
  const updates: Record<string, unknown> = {};
  for (const key of allowed) {
    if (req.body[key] !== undefined) {
      if (key === "commissionRate") {
        updates[key] = req.body[key] !== null && req.body[key] !== "" ? parseFloat(req.body[key]) : null;
      } else if (key === "hideServiceFees" || key === "canManageStaff") {
        updates[key] = req.body[key] === true;
      } else {
        updates[key] = req.body[key] || null;
      }
    }
  }

  if ((updates.status !== undefined && !["active", "inactive"].includes(String(updates.status))) ||
      (updates.commissionRate != null && (!Number.isFinite(updates.commissionRate) ||
        Number(updates.commissionRate) < 0 || Number(updates.commissionRate) > 100))) {
    res.status(400).json({error:"Invalid status or commission rate"}); return;
  }
  if (Object.keys(updates).length === 0) {
    res.json(subAgent);
    return;
  }

  if (Object.prototype.hasOwnProperty.call(updates, "phone")) {
    (updates as any).phoneE164 = toE164((updates as any).phone);
  }
  let preparedLogo: PreparedAgentProfileUpload | null = null;
  if (updates.logoUrl !== undefined && updates.logoUrl !== subAgent.logoUrl) {
    const value = updates.logoUrl;
    if (value !== null) {
      if (typeof value !== "string" || !isValidStorageUrl(value)) {
        res.status(400).json({ error: "Sub-agent logo must be an uploaded storage object" }); return;
      }
      if (!(await callerOwnsObject(userId, value))) {
        res.status(403).json({ error: "The uploaded sub-agent logo does not belong to this account" }); return;
      }
      try {
        preparedLogo = await prepareAgentProfileUpload("logoUrl", value);
      } catch (error) {
        const code = error instanceof Error ? error.message : "AGENT_PROFILE_UPLOAD_INVALID";
        res.status(code === "AGENT_PROFILE_UPLOAD_INVALID_SIZE" ? 413 : 400)
          .json({ error: "Uploaded sub-agent logo content is invalid", code });
        return;
      }
    }
  } else if (updates.logoUrl === subAgent.logoUrl) {
    delete updates.logoUrl;
  }
  let updated: typeof agentsTable.$inferSelect;
  try {
    updated = await db.transaction(async (tx) => {
      const account = await lockAgencyAccount(tx, req, subAgent, parentAgent.id);
      if (preparedLogo && !await consumeFinalizedUploadGrantInDrizzle(tx, {
        objectPath: preparedLogo.objectPath, uploadedBy: userId,
        bytes: preparedLogo.bytes, contentType: preparedLogo.contentType,
      })) throw new Error("AGENT_PROFILE_UPLOAD_GRANT_NOT_FINALIZED");
      const [saved] = await tx.update(agentsTable).set(updates).where(eq(agentsTable.id, subAgentId)).returning();
      if (account) {
        const userUpdates: Record<string, unknown> = {};
        if (updates.firstName !== undefined) userUpdates.firstName = updates.firstName;
        if (updates.lastName !== undefined) userUpdates.lastName = updates.lastName;
        // A profile contact change cannot change the login/recovery email.
        if (updates.status !== undefined) userUpdates.isActive = updates.status === "active";
        if (updates.status !== undefined || updates.canManageStaff !== undefined) {
          userUpdates.passwordResetToken = null;
          userUpdates.passwordResetExpires = null;
          await revokeAccountAccess(tx, account.id);
        }
        if (updates.phone !== undefined) {
          userUpdates.phone = updates.phone;
          userUpdates.phoneE164 = toE164(updates.phone as string | null);
        }
        if (Object.keys(userUpdates).length > 0) await tx.update(usersTable).set(userUpdates).where(eq(usersTable.id, account.id));
      }
      if (updates.commissionRate !== undefined && updates.commissionRate !== subAgent.commissionRate) {
        const season = await getCurrentSeason(tx);
        const rate = saved.commissionRate ?? 0;
        await tx.update(commissionsTable).set({
          subAgentCommissionRate: String(rate),
          subAgentCommissionAmount: sql`round(${commissionsTable.agentCommissionAmount} * ${rate}::numeric / 100, 2)`,
        }).where(and(ledgerScope({ agencyId: parentAgent.id }, commissionsTable, true),
          eq(commissionsTable.agentId,parentAgent.id), eq(commissionsTable.subAgentId,subAgentId),
          eq(commissionsTable.season,season), unsettledDraft(), sql`${commissionsTable.agentCommissionAmount} > 0`));
      }
      await tx.insert(auditLogsTable).values({
        userId, action: "agent.sub_agent.update", resource: "agent", resourceId: subAgentId,
        changes: JSON.stringify({ changedFields: Object.keys(updates) }), ipAddress: req.ip ?? null,
      });
      return saved;
    });
  } catch (error) {
    if (error instanceof Error && error.message === "AGENT_PROFILE_UPLOAD_GRANT_NOT_FINALIZED") {
      res.status(409).json({ error: "Uploaded logo is not finalized or has already been used", code: "UPLOAD_GRANT_NOT_FINALIZED" }); return;
    }
    throw error;
  }

  res.json(updated);
});

router.delete("/agents/me/sub-agents/:id", crmAction("agents.manage_sub_agents"), requireAuth, requireRole("agent"), async (req, res): Promise<void> => {
  const userId = req.user!.id;
  const subAgentId = recordId(req.params.id);
  if (!subAgentId) { res.status(400).json({error:"Invalid id"}); return; }
  const [parentAgent] = await db.select().from(agentsTable).where(eq(agentsTable.userId, userId));
  if (!parentAgent) { res.status(404).json({ error: "Agent profile not found" }); return; }

  const [subAgent] = await db.select().from(agentsTable).where(and(eq(agentsTable.id, subAgentId), eq(agentsTable.parentAgentId, parentAgent.id)));
  if (!subAgent) { res.status(404).json({ error: "Sub-agent not found" }); return; }

  await db.transaction(async tx => {
    const account = await lockAgencyAccount(tx, req, subAgent, parentAgent.id);
    if (account) {
      await retireAgencyAccount(tx, account.id);
    }
    await tx.update(agentsTable).set({ deletedAt:new Date(), status:"inactive" }).where(eq(agentsTable.id, subAgentId));
    await writeAuditInTransaction(tx, userId, "agent.sub_agent.delete", "agent", subAgentId, {parentAgentId:parentAgent.id}, req.ip);
  });
  res.json({ success: true });
});

router.post("/agents/me/sub-agents/:id/set-password", crmAction("agents.manage_sub_agents"), requireAuth, requireRole("agent"), async (req, res): Promise<void> => {
  const userId = req.user!.id;
  const subAgentId = recordId(req.params.id);
  if (!subAgentId) { res.status(400).json({error:"Invalid id"}); return; }
  const [parentAgent] = await db.select().from(agentsTable).where(eq(agentsTable.userId, userId));
  if (!parentAgent) { res.status(404).json({ error: "Agent profile not found" }); return; }

  const [subAgent] = await db.select().from(agentsTable).where(and(eq(agentsTable.id, subAgentId), eq(agentsTable.parentAgentId, parentAgent.id)));
  if (!subAgent) { res.status(404).json({ error: "Sub-agent not found" }); return; }
  if (!subAgent.userId) { res.status(400).json({ error: "Sub-agent has no login account" }); return; }

  const { password } = req.body;
  const pwd = validatePassword(password);
  if (!pwd.ok) { res.status(400).json({ error: pwd.message }); return; }
  const hash = await bcrypt.hash(pwd.value, 10);
  await setAgencyPassword(req, subAgent, hash, parentAgent.id);
  res.json({ success: true });
});

router.patch("/agents/me/sub-agents/:id/status", crmAction("agents.manage_sub_agents"), requireAuth, requireRole("agent"), async (req, res): Promise<void> => {
  const userId = req.user!.id;
  const subAgentId = recordId(req.params.id);
  if (!subAgentId) { res.status(400).json({error:"Invalid id"}); return; }
  const [parentAgent] = await db.select().from(agentsTable).where(eq(agentsTable.userId, userId));
  if (!parentAgent) { res.status(404).json({ error: "Agent profile not found" }); return; }

  const [subAgent] = await db.select().from(agentsTable).where(and(eq(agentsTable.id, subAgentId), eq(agentsTable.parentAgentId, parentAgent.id)));
  if (!subAgent) { res.status(404).json({ error: "Sub-agent not found" }); return; }

  const { status } = req.body;
  if (!["active", "inactive"].includes(status)) {
    res.status(400).json({ error: "Status must be 'active' or 'inactive'" });
    return;
  }
  const updated = await db.transaction(async tx => {
    const account = await lockAgencyAccount(tx, req, subAgent, parentAgent.id);
    const [saved] = await tx.update(agentsTable).set({ status }).where(eq(agentsTable.id, subAgentId)).returning();
    if (account) {
      await tx.update(usersTable).set({ isActive: status === "active", passwordResetToken:null, passwordResetExpires:null })
        .where(eq(usersTable.id, account.id));
      await revokeAccountAccess(tx, account.id);
    }
    await writeAuditInTransaction(tx, userId, "agent.sub_agent.status", "agent", subAgentId, {status}, req.ip);
    return saved;
  });
  res.json(updated);
});

router.post("/agents/me/sub-agents/:id/impersonate", crmAction("agents.manage_sub_agents"), requireAuth, requireRole("agent"), async (req, res): Promise<void> => {
  const userId = req.user!.id;
  const subAgentId = recordId(req.params.id);
  if (!subAgentId) { res.status(400).json({error:"Invalid id"}); return; }
  const [parentAgent] = await db.select().from(agentsTable).where(eq(agentsTable.userId, userId));
  if (!parentAgent) { res.status(404).json({ error: "Agent profile not found" }); return; }

  const [subAgent] = await db.select().from(agentsTable).where(and(eq(agentsTable.id, subAgentId), eq(agentsTable.parentAgentId, parentAgent.id)));
  if (!subAgent) { res.status(404).json({ error: "Sub-agent not found" }); return; }
  if (!subAgent.userId) { res.status(400).json({ error: "Sub-agent has no login account" }); return; }

  if (subAgent.status !== "active") { res.status(400).json({ error: "Sub-agent account is deactivated" }); return; }

  const [targetUser] = await db.select().from(usersTable).where(eq(usersTable.id, subAgent.userId));
  if (!targetUser) { res.status(404).json({ error: "User not found" }); return; }

  const currentSid = req.cookies[SESSION_COOKIE];
  if (!currentSid) { res.status(400).json({ error: "Session cookie required for impersonation" }); return; }
  const currentSession = await getSession(currentSid);
  if (!currentSession || currentSession.originalSid) {
    await logAudit(req.user!.id, "auth.impersonate.denied", "user", targetUser.id, {
      reason: currentSession ? "nested_impersonation" : "invalid_session",
      via: "agents/sub-agents",
    }, req.ip);
    res.status(403).json({ error: "Impersonation cannot be started from this session" });
    return;
  }
  if (!targetUser.isActive || targetUser.deletedAt != null) {
    await logAudit(req.user!.id, "auth.impersonate.denied", "user", targetUser.id, {
      reason: "inactive_target",
      via: "agents/sub-agents",
    }, req.ip);
    res.status(403).json({ error: "Cannot impersonate an inactive account" });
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
    access_token: `agent-impersonation-${Date.now()}`,
    originalSid: currentSid,
    issued_at: currentSession.issued_at,
  };

  const sid = await createSession(sessionData);
  res.cookie(SESSION_COOKIE, sid, getSessionCookieOptions(req, SESSION_TTL));
  await logAudit(req.user!.id, "auth.impersonate.start", "user", targetUser.id, { targetRole: targetUser.role, via: "agents/sub-agents" }, req.ip);
  res.json({ success: true, redirectTo: "/agent" });
});

router.post("/agents/me/return-to-agent", requireAuth, async (req, res): Promise<void> => {
  const currentSid = req.cookies[SESSION_COOKIE];
  if (!currentSid) { res.status(400).json({ error: "No active session" }); return; }

  const sessionData = await getSession(currentSid);
  if (!sessionData) { res.status(400).json({ error: "Invalid session" }); return; }

  const originalSid = sessionData.originalSid;
  if (!originalSid) { res.status(400).json({ error: "No parent session to return to" }); return; }

  const originalSession = await getSession(originalSid);
  if (!originalSession) { res.status(400).json({ error: "Original session expired. Please log in again." }); return; }

  await deleteSession(currentSid);

  res.cookie(SESSION_COOKIE, originalSid, getSessionCookieOptions(req, SESSION_TTL));
  const originalUserId = originalSession.user?.id ?? null;
  const impersonatedUserId = req.user?.id;
  await logAudit(originalUserId, "auth.impersonate.end", "user", impersonatedUserId, {}, req.ip);
  res.json({ success: true, redirectTo: "/" });
});

const AGENT_STAFF_PERMISSIONS = PERM_KEYS.map(key => ({
  key,
  label: key.replace(/_/g, " ").replace(/\b\w/g, c => c.toUpperCase()),
}));

type AgencyWriteTx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type AgencyRow = typeof agentsTable.$inferSelect;

async function lockOwnAgency(tx: AgencyWriteTx, req: Request, id: number, operation: "staff" | "children") {
  await lockWriteActor(tx, req, operation === "children" ? ["agents.manage_sub_agents"] : []);
  const actor = req.user!;
  const [agency, duplicate] = await tx.select().from(agentsTable)
    .where(and(eq(agentsTable.userId, actor.id), isNull(agentsTable.deletedAt))).limit(2).for("share");
  if (!agency || duplicate || agency.id !== id || agency.status !== "active" ||
      actor.role !== (agency.parentAgentId === null ? "agent" : "sub_agent") ||
      (operation === "staff" ? !agency.canManageStaff : actor.role !== "agent")) throw new WriteAuthorityChanged();
}

async function lockAgencyAccount(tx: AgencyWriteTx, req: Request, snapshot: AgencyRow, parentId?: number) {
  if (parentId !== undefined) await lockOwnAgency(tx, req, parentId, "children");
  else {
    if (!req.user || !MANAGER_ROLES.includes(req.user.role)) throw new WriteAuthorityChanged();
    await lockWriteActor(tx, req, ["agents.edit", "users.edit"]);
  }
  const user = snapshot.userId ? (await tx.select().from(usersTable)
    .where(eq(usersTable.id, snapshot.userId)).for("update"))[0] : undefined;
  const [agent] = await tx.select().from(agentsTable).where(eq(agentsTable.id, snapshot.id)).for("update");
  if (!agent || agent.deletedAt || agent.userId !== snapshot.userId || agent.status !== snapshot.status || agent.email !== snapshot.email ||
      agent.parentAgentId !== snapshot.parentAgentId || (parentId !== undefined && agent.parentAgentId !== parentId))
    throw new WriteAuthorityChanged();
  if (parentId === undefined && req.user!.role !== "super_admin") {
    const links = await tx.select({ branch: agentBranchesTable.branchId }).from(agentBranchesTable)
      .where(eq(agentBranchesTable.agentId, agent.id)).for("share");
    // A branch manager cannot rotate credentials for a shared account.
    if (!req.user!.branchId || !links.length || links.some(link => link.branch !== req.user!.branchId) ||
        (user?.branchId != null && user.branchId !== req.user!.branchId)) throw new WriteAuthorityChanged();
  }
  if (agent.userId !== null) {
    if (!user || user.deletedAt || user.id === req.user!.id ||
        user.role !== (agent.parentAgentId === null ? "agent" : "sub_agent")) throw new WriteAuthorityChanged();
    const links = await tx.select({ id: agentsTable.id }).from(agentsTable)
      .where(and(eq(agentsTable.userId, user.id), isNull(agentsTable.deletedAt))).limit(2);
    if (links.length !== 1 || links[0].id !== agent.id) throw new WriteAuthorityChanged();
  }
  return user;
}

async function setAgencyPassword(req: Request, agency: AgencyRow, hash: string, parentId?: number) {
  await db.transaction(async tx => {
    const target = await lockAgencyAccount(tx, req, agency, parentId);
    if (!target || !target.isActive || agency.status !== "active") throw new WriteAuthorityChanged();
    await tx.update(usersTable).set({ passwordHash:hash, passwordResetToken:null, passwordResetExpires:null })
      .where(eq(usersTable.id,target.id));
    await revokeAccountAccess(tx, target.id);
    await writeAuditInTransaction(tx, req.user!.id, "auth.set_password", "user", target.id, {agentId:agency.id}, req.ip);
  });
}

async function lockAgencyStaff(tx: AgencyWriteTx, req: Request, agentId: number, staffId: number) {
  await lockOwnAgency(tx, req, agentId, "staff");
  const [staff] = await tx.select().from(usersTable).where(and(eq(usersTable.id,staffId),
    eq(usersTable.role,"agent_staff"),eq(usersTable.managingAgentId,agentId),isNull(usersTable.deletedAt))).for("update");
  if (!staff || staff.id === req.user!.id) throw new WriteAuthorityChanged();
  return staff;
}

function unsettledDraft() {
  return and(eq(commissionsTable.status, "potential"), isNull(commissionsTable.confirmedAt),
    eq(commissionsTable.universityCollected, "0"), eq(commissionsTable.agentPaid, "0"),
    eq(commissionsTable.subAgentPaid, "0"), eq(commissionsTable.offsetAmount, "0"));
}

async function retireAgencyAccount(tx: AgencyWriteTx, id: number) {
  await tx.update(usersTable).set({isActive:false, deletedAt:new Date(), passwordResetToken:null,
    passwordResetExpires:null, emailVerificationToken:null, activationPending:false}).where(eq(usersTable.id,id));
  await revokeAccountAccess(tx, id);
}

async function resolveManagingAgent(userId: number, userRole: string) {
  if (userRole === "agent" || userRole === "sub_agent") {
    const [agent] = await db.select().from(agentsTable).where(eq(agentsTable.userId, userId));
    return agent && !agent.deletedAt && agent.status === "active" && agent.canManageStaff ? agent : null;
  }
  if (userRole === "agent_staff") {
    const [staffUser] = await db.select({ managingAgentId: usersTable.managingAgentId }).from(usersTable).where(eq(usersTable.id, userId));
    if (!staffUser?.managingAgentId) return null;
    const [agent] = await db.select().from(agentsTable).where(eq(agentsTable.id, staffUser.managingAgentId));
    return agent && !agent.deletedAt && agent.status === "active" && agent.canManageStaff ? agent : null;
  }
  return null;
}

router.get("/agents/me/staff", crmAction("session.self"), requireAuth, requireRole("agent", "sub_agent"), async (req, res): Promise<void> => {
  const userId = req.user!.id;
  const userRole = req.user!.role;
  const agent = await resolveManagingAgent(userId, userRole);
  if (!agent) { res.status(404).json({ error: "Agent profile not found" }); return; }
  const { search, page = "1", limit = "50" } = req.query as Record<string, string>;
  const pageNum = Math.max(1, parseInt(page, 10));
  const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10)));
  const offset = (pageNum - 1) * limitNum;

  const conditions: SQL[] = [
    eq(usersTable.role, "agent_staff"),
    isNull(usersTable.deletedAt),
    eq(usersTable.managingAgentId, agent.id),
  ];

  if (search) {
    conditions.push(
      or(
        ilike(usersTable.firstName, `%${search}%`),
        ilike(usersTable.lastName, `%${search}%`),
        ilike(usersTable.email, `%${search}%`),
      )!
    );
  }

  const whereClause = and(...conditions);
  const [{ count }] = await db.select({ count: sql<number>`count(*)` }).from(usersTable).where(whereClause);

  const data = await db
    .select({
      id: usersTable.id,
      firstName: usersTable.firstName,
      lastName: usersTable.lastName,
      email: usersTable.email,
      phone: usersTable.phone,
      isActive: usersTable.isActive,
      agentStaffPermissions: usersTable.agentStaffPermissions,
      createdAt: usersTable.createdAt,
    })
    .from(usersTable)
    .where(whereClause)
    .limit(limitNum)
    .offset(offset)
    .orderBy(desc(usersTable.createdAt));

  res.json({
    data,
    meta: { total: Number(count), page: pageNum, limit: limitNum, totalPages: Math.ceil(Number(count) / limitNum) },
  });
});

router.post("/agents/me/staff", crmAction("session.self"), requireAuth, requireRole("agent", "sub_agent"), async (req, res): Promise<void> => {
  const userId = req.user!.id;
  const userRole = req.user!.role;
  const agent = await resolveManagingAgent(userId, userRole);
  if (!agent) { res.status(404).json({ error: "Agent profile not found" }); return; }

  const { firstName, lastName, email, phone, password, permissions } = req.body;
  if (!firstName || !lastName || !email) {
    res.status(400).json({ error: "First name, last name, and email are required" });
    return;
  }
  if (typeof email !== "string" || !z.string().email().safeParse(email.trim()).success ||
      (permissions !== undefined && (!Array.isArray(permissions) ||
        !permissions.every((p:unknown) => AGENT_STAFF_PERMISSIONS.some(asp => asp.key === p))))) {
    res.status(400).json({error:"Invalid email or permissions"}); return;
  }
  const pwdNew = validatePassword(password);
  if (!pwdNew.ok) { res.status(400).json({ error: pwdNew.message }); return; }

  const [existingUser] = await db.select().from(usersTable).where(sql`lower(btrim(${usersTable.email})) = ${email.trim().toLowerCase()}`);
  if (existingUser) {
    res.status(400).json({ error: "A user with this email already exists" });
    return;
  }

  const validPerms = Array.isArray(permissions)
    ? permissions.filter((p: string) => AGENT_STAFF_PERMISSIONS.some(asp => asp.key === p))
    : ["leads", "students", "applications", "documents", "course_finder"];

  const passwordHash = await bcrypt.hash(password, 10);
  const newUser = await db.transaction(async tx => {
    await lockOwnAgency(tx, req, agent.id, "staff");
    const [created] = await tx.insert(usersTable).values({
      email:email.toLowerCase().trim(), firstName, lastName, phone:phone || null, phoneE164:toE164(phone || null),
      role:"agent_staff", passwordHash, managingAgentId:agent.id, agentStaffPermissions:validPerms,
      isActive:true, emailVerified:true,
    }).returning();
    await writeAuditInTransaction(tx, userId, "agent.staff.create", "user", created.id, {agentId:agent.id}, req.ip);
    return created;
  });

  res.status(201).json({
    id: newUser.id,
    firstName: newUser.firstName,
    lastName: newUser.lastName,
    email: newUser.email,
    phone: newUser.phone,
    isActive: newUser.isActive,
    agentStaffPermissions: newUser.agentStaffPermissions,
    createdAt: newUser.createdAt,
  });
});

router.patch("/agents/me/staff/:id", crmAction("session.self"), requireAuth, requireRole("agent", "sub_agent"), async (req, res): Promise<void> => {
  const userId = req.user!.id;
  const userRole = req.user!.role;
  const staffId = recordId(req.params.id);
  if (!staffId) { res.status(400).json({error:"Invalid id"}); return; }
  const agent = await resolveManagingAgent(userId, userRole);
  if (!agent) { res.status(404).json({ error: "Agent profile not found" }); return; }

  const [staffUser] = await db.select().from(usersTable).where(
    and(eq(usersTable.id, staffId), eq(usersTable.role, "agent_staff"), eq(usersTable.managingAgentId, agent.id))
  );
  if (!staffUser) { res.status(404).json({ error: "Staff member not found" }); return; }

  const updates: Record<string, unknown> = {};
  if (req.body.firstName !== undefined) updates.firstName = req.body.firstName;
  if (req.body.lastName !== undefined) updates.lastName = req.body.lastName;
  if (req.body.phone !== undefined) {
    updates.phone = req.body.phone || null;
    (updates as any).phoneE164 = toE164(req.body.phone || null);
  }
  if (req.body.isActive !== undefined) {
    if (typeof req.body.isActive !== "boolean") { res.status(400).json({error:"Invalid status"}); return; }
    updates.isActive = req.body.isActive;
  }
  if (req.body.permissions !== undefined) {
    if (!Array.isArray(req.body.permissions) || !req.body.permissions.every((p:unknown) =>
        AGENT_STAFF_PERMISSIONS.some(asp => asp.key === p))) {
      res.status(400).json({error:"Invalid staff permissions"}); return;
    }
    updates.agentStaffPermissions = [...new Set(req.body.permissions)];
  }
  if (req.body.password) {
    const pwd = validatePassword(req.body.password);
    if (!pwd.ok) { res.status(400).json({ error: pwd.message }); return; }
    updates.passwordHash = await bcrypt.hash(pwd.value, 10);
  }

  const updated = await db.transaction(async tx => {
    const member = await lockAgencyStaff(tx, req, agent.id, staffId);
    const fields = Object.keys(updates);
    if (!fields.length) return member;
    const retire = updates.passwordHash || updates.agentStaffPermissions !== undefined || updates.isActive !== undefined;
    if (retire) Object.assign(updates, {passwordResetToken:null, passwordResetExpires:null});
    const [changed] = await tx.update(usersTable).set(updates).where(eq(usersTable.id, staffId)).returning();
    if (retire) await revokeAccountAccess(tx, staffId);
    await writeAuditInTransaction(tx, userId, "agent.staff.update", "user", staffId,
      {agentId:agent.id, fields:fields.map(field => field === "passwordHash" ? "password" : field)}, req.ip);
    return changed;
  });
  res.json({
    id: updated.id,
    firstName: updated.firstName,
    lastName: updated.lastName,
    email: updated.email,
    phone: updated.phone,
    isActive: updated.isActive,
    agentStaffPermissions: updated.agentStaffPermissions,
    createdAt: updated.createdAt,
  });
});

router.delete("/agents/me/staff/:id", crmAction("session.self"), requireAuth, requireRole("agent", "sub_agent"), async (req, res): Promise<void> => {
  const userId = req.user!.id;
  const userRole = req.user!.role;
  const staffId = recordId(req.params.id);
  if (!staffId) { res.status(400).json({error:"Invalid id"}); return; }
  const agent = await resolveManagingAgent(userId, userRole);
  if (!agent) { res.status(404).json({ error: "Agent profile not found" }); return; }

  const [staffUser] = await db.select().from(usersTable).where(
    and(eq(usersTable.id, staffId), eq(usersTable.role, "agent_staff"), eq(usersTable.managingAgentId, agent.id))
  );
  if (!staffUser) { res.status(404).json({ error: "Staff member not found" }); return; }

  await db.transaction(async tx => {
    await lockAgencyStaff(tx, req, agent.id, staffId);
    await retireAgencyAccount(tx, staffId);
    await writeAuditInTransaction(tx, userId, "agent.staff.delete", "user", staffId, {agentId:agent.id}, req.ip);
  });
  res.json({ success: true });
});

router.get("/agents/me/staff/permissions", crmAction("session.self"), requireAuth, requireRole("agent", "sub_agent"), async (_req, res): Promise<void> => {
  res.json(AGENT_STAFF_PERMISSIONS);
});

router.get("/agents", crmAction("agents.view"), requireAuth, requireRole(...STAFF_ROLES), async (req, res): Promise<void> => {
  const { search, status, page = "1", limit = "50", type, country, branchId } = req.query as Record<string, string>;
  const pageNum = Math.max(1, parseInt(page, 10));
  const limitNum = Math.min(500, Math.max(1, parseInt(limit, 10)));
  const offset = (pageNum - 1) * limitNum;

  const conditions: SQL[] = [];

  // Branch scoping: super_admin sees all (or filtered by ?branchId=).
  // Other staff are restricted to agents linked to their visible branches.
  const visible = await getVisibleBranchIds(req.user!.id, req.user!.role, req.user!);
  const requestedBranchId = branchId && branchId !== "all" ? parseInt(branchId, 10) : null;
  if (visible !== null) {
    if (visible.length === 0) {
      res.json({ data: [], meta: { total: 0, page: pageNum, limit: limitNum, totalPages: 0 } });
      return;
    }
    // Bind each visible branch as a typed IN-list value. Passing the JS array
    // directly to ANY(${visible}) produced `ANY(($1))`, which node-postgres sent
    // as an untyped scalar and caused every branch-scoped agent search to 500.
    const visibleAgentIds = db
      .select({ id: agentBranchesTable.agentId })
      .from(agentBranchesTable)
      .where(inArray(agentBranchesTable.branchId, visible));
    conditions.push(inArray(agentsTable.id, visibleAgentIds));
  } else if (requestedBranchId && !isNaN(requestedBranchId)) {
    conditions.push(sql`${agentsTable.id} IN (SELECT agent_id FROM agent_branches WHERE branch_id = ${requestedBranchId})`);
  }

  if (type === "agent") {
    conditions.push(isNull(agentsTable.parentAgentId));
  } else if (type === "sub_agent") {
    conditions.push(isNotNull(agentsTable.parentAgentId));
  }

  if (status && status !== "all") {
    conditions.push(eq(agentsTable.status, status));
  }

  if (country && country !== "all") {
    conditions.push(eq(agentsTable.country, country));
  }

  if (search) {
    conditions.push(
      or(
        ilike(agentsTable.firstName, `%${search}%`),
        ilike(agentsTable.lastName, `%${search}%`),
        ilike(agentsTable.email, `%${search}%`),
        ilike(agentsTable.companyName, `%${search}%`),
        ilike(agentsTable.agencyCode, `%${search}%`),
        ilike(agentsTable.legacyAgencyCode, `%${search}%`),
        ilike(agentsTable.businessName, `%${search}%`),
      )!
    );
  }

  const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

  const [{ count }] = await db.select({ count: sql<number>`count(*)` }).from(agentsTable).where(whereClause);

  const rows = await db
    .select()
    .from(agentsTable)
    .where(whereClause)
    .limit(limitNum)
    .offset(offset)
    .orderBy(desc(agentsTable.createdAt));

  // Pull branch links and assigned-staff for the current page in one query each.
  const agentIds = rows.map(r => r.id);
  const branchLinks = agentIds.length > 0
    ? await db.select({ agentId: agentBranchesTable.agentId, branchId: agentBranchesTable.branchId })
        .from(agentBranchesTable).where(inArray(agentBranchesTable.agentId, agentIds))
    : [];
  const branchesByAgent = new Map<number, number[]>();
  for (const l of branchLinks) {
    const arr = branchesByAgent.get(l.agentId) || [];
    arr.push(l.branchId);
    branchesByAgent.set(l.agentId, arr);
  }
  const staffByAgent = await getAgencyStaffMap(agentIds);

  // Back-compat: agents whose join rows haven't been backfilled yet — resolve
  // legacy scalar to a synthetic primary entry in one batched user query.
  const legacyOnlyIds = new Map<number, number>();
  for (const r of rows) {
    if ((staffByAgent.get(r.id)?.length ?? 0) === 0 && r.assignedStaffId) {
      legacyOnlyIds.set(r.id, r.assignedStaffId);
    }
  }
  if (legacyOnlyIds.size > 0) {
    const legacyUsers = await db.select({
      agentId: agentsTable.id,
      id: usersTable.id,
      firstName: usersTable.firstName,
      lastName: usersTable.lastName,
      email: usersTable.email,
      phone: usersTable.phone,
      avatarUrl: usersTable.avatarUrl,
      role: usersTable.role,
    }).from(agentsTable).innerJoin(usersTable, eq(usersTable.id, agentsTable.assignedStaffId))
      .where(and(inArray(agentsTable.id, Array.from(legacyOnlyIds.keys())), validAgencyStaff(agentsTable.id, usersTable.id)));
    for (const u of legacyUsers) {
      const agentId = u.agentId;
      staffByAgent.set(agentId, [{
        userId: u.id, isPrimary: true,
        firstName: u.firstName, lastName: u.lastName, email: u.email,
        phone: u.phone, avatarUrl: u.avatarUrl, role: u.role,
      }]);
    }
  }

  const data = rows.map(r => {
    const list = staffByAgent.get(r.id) || [];
    const primary = list.find(s => s.isPrimary) || list[0] || null;
    return {
      ...r,
      logoUrl: browserStorageUrl(r.logoUrl),
      agentIdProofUrl: browserStorageUrl(r.agentIdProofUrl),
      businessCertUrl: browserStorageUrl(r.businessCertUrl),
      branchIds: branchesByAgent.get(r.id) || [],
      assignedStaffId: primary?.userId ?? null,
      assignedStaffName: primary ? staffDisplayName(primary) : null,
      assignedStaffList: list,
    };
  });

  res.json({
    data,
    meta: {
      total: Number(count),
      page: pageNum,
      limit: limitNum,
      totalPages: Math.ceil(Number(count) / limitNum),
    },
  });
});

router.get("/agents/:id/sub-agents", crmAction("agents.view"), requireAuth, requireRole(...STAFF_ROLES), async (req, res): Promise<void> => {
  const parentId = parseInt(String(req.params.id), 10);
  if (!(await isAgentInScope(req.user!.id, req.user!.role, parentId))) {
    res.status(403).json({ error: "Agent not in your branch scope" });
    return;
  }
  const { page = "1", limit = "50" } = req.query as Record<string, string>;
  const pageNum = Math.max(1, parseInt(page, 10));
  const limitNum = Math.min(200, Math.max(1, parseInt(limit, 10)));
  const offset = (pageNum - 1) * limitNum;
  const subs = await db.select().from(agentsTable).where(eq(agentsTable.parentAgentId, parentId)).orderBy(desc(agentsTable.createdAt)).limit(limitNum).offset(offset);
  res.json(await withAcademyAccess(subs));
});

// PATCH /agents/:id/academy-access — süper admin (herkes için) veya agent (sadece kendi sub_agent'ı için)
router.patch("/agents/:id/academy-access", crmAction("agents.edit"), requireAuth, async (req, res): Promise<void> => {
  const agentId = parseInt(String(req.params.id), 10);
  if (Number.isNaN(agentId)) { res.status(400).json({ error: "Invalid agent id" }); return; }
  const parsed = z.object({ academyAccess: z.boolean() }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid body" }); return; }
  const actor = req.user!;
  const [targetAgent] = await db
    .select({ id: agentsTable.id, userId: agentsTable.userId, parentAgentId: agentsTable.parentAgentId })
    .from(agentsTable)
    .where(and(eq(agentsTable.id, agentId), isNull(agentsTable.deletedAt)));
  if (!targetAgent) { res.status(404).json({ error: "Agent not found" }); return; }
  if (!targetAgent.userId) { res.status(404).json({ error: "Agent has no user account" }); return; }
  const isStaffActor = (STAFF_ROLES as readonly string[]).includes(actor.role);
  if (!isStaffActor) {
    if (actor.role !== "agent") { res.status(403).json({ error: "Forbidden" }); return; }
    const [actingAgent] = await db.select({ id: agentsTable.id }).from(agentsTable).where(and(eq(agentsTable.userId, actor.id), isNull(agentsTable.deletedAt)));
    if (!actingAgent || targetAgent.parentAgentId !== actingAgent.id) { res.status(403).json({ error: "Not your sub-agent" }); return; }
  } else if (!(await isAgentInScope(actor.id, actor.role, agentId))) {
    res.status(403).json({ error: "Agent not in your branch scope" }); return;
  }
  await db.transaction(async tx => {
    await setUserAcademyAccessOverride(targetAgent.userId!,parsed.data.academyAccess,tx);
    await writeAuditInTransaction(tx,actor.id,"agent.academy_access.update","agent",agentId,{academyAccess:parsed.data.academyAccess},req.ip);
  });
  res.json({ success: true });
});

router.post("/agents", crmAction("agents.create"), requireAuth, requireRole(...MANAGER_ROLES), async (req, res): Promise<void> => {
  const {
    firstName, lastName, status = "active", email, phone,
    companyName, country, commissionRate,
    state, city, address, businessName, category,
    logoUrl, agentIdProofUrl, businessCertUrl, contractUrl, branch,
    parentAgentId, subAgentCommissionRate, hideServiceFees,
    assignedStaffId, branchIds,
    entityType, taxNumber, preferredContractLanguage,
    assignedContractTemplateId,
    contractStartDate, contractEndDate, notes,
    planTier, featureOverrides, primaryBrandColor, secondaryBrandColor,
  } = req.body;

  const parseDate = (v: unknown): Date | null => {
    if (v === null || v === undefined || v === "") return null;
    if (v instanceof Date) return v;
    const d = new Date(String(v));
    return isNaN(d.getTime()) ? null : d;
  };

  if (!firstName || !lastName) {
    res.status(400).json({ error: "firstName and lastName are required" });
    return;
  }

  // A contract template is OPTIONAL. When one is selected, the agent is
  // auto-assigned an admin-driven onboarding signing session and must sign.
  // When omitted, no contract/signing session is created and the agent can use
  // the system without signing.
  const ent = entityType === "individual" ? "individual" : "company";
  const tplId = recordId(assignedContractTemplateId);
  // A provided-but-unparseable id is a malformed request, not a "no contract"
  // choice — reject it rather than silently dropping the contract.
  if (assignedContractTemplateId != null && assignedContractTemplateId !== "" && !tplId) {
    res.status(400).json({ error: "assignedContractTemplateId is invalid" });
    return;
  }
  let template: typeof contractTemplatesTable.$inferSelect | null = null;
  let templateBrandingSnapshot: ContractBrandingConfig | null = null;
  if (tplId && !isNaN(tplId)) {
    const [tpl] = await db.select().from(contractTemplatesTable).where(and(
      eq(contractTemplatesTable.id, tplId),
      isNull(contractTemplatesTable.deletedAt),
      eq(contractTemplatesTable.isActive, true),
      eq(contractTemplatesTable.publicationStatus, "published"),
    ));
    if (!tpl) {
      res.status(404).json({ error: "Selected contract template not found, inactive, or unpublished" });
      return;
    }
    template = tpl;
    // Validate template language/entityType match the agent metadata when provided.
    if (template.entityType !== ent) {
      res.status(400).json({ error: `Template entityType (${template.entityType}) does not match agent entityType (${ent})` });
      return;
    }
    if (preferredContractLanguage && template.language !== preferredContractLanguage) {
      res.status(400).json({ error: `Template language (${template.language}) does not match agent preferredContractLanguage (${preferredContractLanguage})` });
      return;
    }
    templateBrandingSnapshot = await resolveContractTemplateBranding(template, { captureLogo: true });
    if (!hasContractCompanySignature(templateBrandingSnapshot)) {
      res.status(409).json({
        error: "Selected contract template has no official company signature. Configure one in Contract Brand Profiles before creating the agent.",
      });
      return;
    }
  }
  if (!email) {
    res.status(400).json({ error: "Email is required to send onboarding verification" });
    return;
  }
  if (primaryBrandColor !== undefined && !isHexBrandColor(primaryBrandColor)) {
    res.status(400).json({ error: "Invalid primary brand color" }); return;
  }
  if (secondaryBrandColor !== undefined && !isHexBrandColor(secondaryBrandColor)) {
    res.status(400).json({ error: "Invalid secondary brand color" }); return;
  }
  const preparedProfileUploads: PreparedAgentProfileUpload[] = [];
  for (const [field, value] of [
    ["logoUrl", logoUrl],
    ["agentIdProofUrl", agentIdProofUrl],
    ["businessCertUrl", businessCertUrl],
    ["contractUrl", contractUrl],
  ] as const) {
    if (!value) continue;
    if (!isValidStorageUrl(value)) {
      res.status(400).json({ error: `Invalid URL for ${field}` });
      return;
    }
    if (!(await callerOwnsObject(req.user!.id, value))) {
      res.status(403).json({ error: `The uploaded object does not belong to this account (${field})` });
      return;
    }
    try {
      preparedProfileUploads.push(await prepareAgentProfileUpload(field, value));
    } catch (error) {
      const code = error instanceof Error ? error.message : "AGENT_PROFILE_UPLOAD_INVALID";
      res.status(code === "AGENT_PROFILE_UPLOAD_INVALID_SIZE" ? 413 : 400)
        .json({ error: `Uploaded file content is invalid (${field})`, code });
      return;
    }
  }
  const normalizedPlanTier = normalizeAgentPlan(planTier);
  const normalizedFeatureOverrides = normalizeFeatureOverrides(featureOverrides);
  const normalizedAccountEmail = String(email).toLowerCase().trim();
  if (!z.string().email().safeParse(normalizedAccountEmail).success) {
    res.status(400).json({error:"Invalid agency email"});return;
  }
  const setupToken = generateSecureToken();
  const setupDigest = crypto.createHash("sha256").update(setupToken).digest("hex");
  const parentId = recordId(parentAgentId);
  const branches = branchIds === undefined && req.user!.role !== "super_admin" && req.user!.branchId
    ? [req.user!.branchId] : recordIds(branchIds);
  if (!branches?.length) {
    if (branchIds !== undefined && (!Array.isArray(branchIds) || branchIds.length)) {
      res.status(400).json({ error: "Invalid branch selection" }); return;
    }
    res.status(422).json({ error: "Select at least one active branch.", code: "BRANCH_REQUIRED" }); return;
  }
  const assigned = req.body.assignedStaff;
  if ((parentAgentId != null && parentAgentId !== "" && !parentId) ||
      (assignedStaffId != null && assignedStaffId !== "" && !recordId(assignedStaffId)) ||
      (assigned != null && (!Array.isArray(assigned) || assigned.length > 200 ||
        assigned.some((item: any) => !recordId(typeof item === "number" ? item : item?.userId))))) {
    res.status(400).json({error:"Invalid agency assignment"});return;
  }
  const staff = parseStaffInput(assigned,recordId(assignedStaffId));
  if (!staff) { res.status(400).json({ error: "Invalid agency assignment" }); return; }

  // An email address alone is never authority to relink or reset another account.
  const [existingUser] = await db.select({ id: usersTable.id }).from(usersTable)
    .where(sql`lower(btrim(${usersTable.email})) = ${normalizedAccountEmail}`).limit(1);
  if (existingUser) {
    res.status(409).json({ error: "Resolve the existing account link before creating this agent." });
    return;
  }

  let userId: number | null = null;
  let agent: typeof agentsTable.$inferSelect;
  try {
    agent = await db.transaction(async (tx) => {
      await lockWriteActor(tx, req, template ? ["agents.create","contracts.manage"] : ["agents.create"]);
      const admin = req.user!.role === "super_admin";
      const branchId = req.user!.branchId;
      if (!admin && (!branchId || branches.some(id => id !== branchId))) throw new WriteAuthorityChanged();
      const links = branches;
      await requireBranchLinks(tx, links, parentId);
      if (parentId) {
        const [parent] = await tx.select().from(agentsTable).where(and(eq(agentsTable.id,parentId),
          isNull(agentsTable.deletedAt),isNull(agentsTable.parentAgentId),eq(agentsTable.status,"active"))).for("share");
        if (!parent) throw new WriteAuthorityChanged();
      }
      if (staff.length) await lockPlatformStaff(tx, staff.map(s => s.userId), links);
      if (template) {
        const [active] = await tx.select().from(contractTemplatesTable).where(and(eq(contractTemplatesTable.id,template.id),
          eq(contractTemplatesTable.publicationStatus,"published"),eq(contractTemplatesTable.isActive,true),
          isNull(contractTemplatesTable.deletedAt))).for("share");
        if (!active || active.version !== template.version || active.updatedAt.getTime() !== template.updatedAt.getTime())
          throw new WriteAuthorityChanged();
      }
      for (const upload of preparedProfileUploads) {
        if (!await consumeFinalizedUploadGrantInDrizzle(tx, {
          objectPath: upload.objectPath,
          uploadedBy: req.user!.id,
          bytes: upload.bytes,
          contentType: upload.contentType,
        })) throw new Error("AGENT_PROFILE_UPLOAD_GRANT_NOT_FINALIZED");
      }
      {
        const role = parentId ? "sub_agent" : "agent";
        const [newUser] = await tx.insert(usersTable).values({
          email: normalizedAccountEmail, firstName, lastName, role,
          phone: phone || null, phoneE164: toE164(phone || null),
          emailVerified: true, isActive: true, passwordHash: null,
          passwordResetToken: setupDigest, passwordResetExpires: new Date(Date.now()+3600000),
        }).returning();
        userId = newUser.id;
      }
      const [created] = await tx.insert(agentsTable).values({
    userId,
    firstName, lastName, status,
    entityType: ent,
    taxNumber: taxNumber || null,
    preferredContractLanguage: preferredContractLanguage || template?.language || "en",
    assignedContractTemplateId: template?.id ?? null,
    email: normalizedAccountEmail,
    phone: phone || null,
    phoneE164: toE164(phone || null),
    companyName: companyName || null,
    country: country || null,
    commissionRate: commissionRate ? parseFloat(commissionRate) : null,
    agencyCode: sql`('FAS-' || TO_CHAR(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYYMMDD') || '-' || LPAD(nextval('agent_agency_code_seq')::text, 6, '0'))`,
    state: state || null,
    city: city || null,
    address: address || null,
    businessName: businessName || null,
    category: category || null,
    logoUrl: logoUrl || null,
    agentIdProofUrl: agentIdProofUrl || null,
    businessCertUrl: businessCertUrl || null,
    contractUrl: contractUrl || null,
    contractStartDate: parseDate(contractStartDate),
    contractEndDate: parseDate(contractEndDate),
    notes: notes || null,
    branch: branch || null,
    parentAgentId: parentId,
    subAgentCommissionRate: subAgentCommissionRate ? parseFloat(subAgentCommissionRate) : null,
    hideServiceFees: hideServiceFees === true || hideServiceFees === "true" ? true : false,
    planTier: normalizedPlanTier,
    featureOverrides: normalizedFeatureOverrides,
    primaryBrandColor: primaryBrandColor ? String(primaryBrandColor).toUpperCase() : "#1D4ED8",
    secondaryBrandColor: secondaryBrandColor ? String(secondaryBrandColor).toUpperCase() : "#10B981",
        embedToken: crypto.randomUUID(),
      }).returning();
      await tx.insert(auditLogsTable).values({
        userId: req.user!.id,
        action: "agent.create",
        resource: "agent",
        resourceId: created.id,
        changes: JSON.stringify({ branchIds: links, uploadedFields: preparedProfileUploads.map((upload) => upload.field) }),
        ipAddress: req.ip ?? null,
      });
      await tx.insert(agentBranchesTable).values(links.map(branchId => ({agentId:created.id,branchId})));
      if (staff.length) await setAgencyStaff(created.id,staff,tx);
      await tx.update(emailVerificationCodesTable).set({used:true})
        .where(and(eq(emailVerificationCodesTable.email,normalizedAccountEmail),eq(emailVerificationCodesTable.used,false)));
      // The primary contract must be present when the portal account becomes visible.
      if (template) {
        const [s] = await tx.select({ days: settingsTable.defaultSigningDeadlineDays }).from(settingsTable);
        const days = Math.max(1, Math.min(365, s?.days || 14));
        const expiresAt = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
        const { tokenHash } = createSigningToken();
        const signerName = `${firstName} ${lastName}`.trim() || businessName || null;
        // Start at the intake ("Your Details") step when the template defines an
        // intake schema; otherwise jump straight to review.
        const hasIntake = Array.isArray(template.intakeSchema) && (template.intakeSchema as any[]).length > 0;
      const [session] = await tx.insert(signingSessionsTable).values({
          templateId: template.id,
          templateVersionSnapshot: template.version,
          templateNameSnapshot: template.name,
          templateLanguageSnapshot: template.language,
          templateEntityTypeSnapshot: template.entityType,
          templateBodyHtmlSnapshot: template.bodyHtml,
          templateIntakeSchemaSnapshot: template.intakeSchema,
          templateSigningPageConfigSnapshot: templateBrandingSnapshot,
          agentId: created.id,
          tokenHash,
          mode: "admin_driven",
          status: hasIntake ? "intake_pending" : "review_pending",
          intakeData: null,
          signerEmail: normalizedAccountEmail,
          signerName,
          expiresAt,
          isPrimaryOnboarding: true,
          createdByUserId: req.user!.id,
        }).returning();
      await writeAuditObjectInTransaction(tx, {
          userId: req.user!.id,
          action: "agent.contract_auto_assigned",
          resource: "signing_session",
          resourceId: session.id,
          changes: { agentId: created.id, templateId: template.id, expiresAt: expiresAt.toISOString(), days },
          ipAddress: req.ip,
        });
      }
      await syncAgentAcademyPermission(tx,created);
      return created;
    });
  } catch (error) {
    if ((error as {code?:string})?.code === "BRANCH_REQUIRED") throw new WriteAuthorityChanged();
    if (error instanceof Error && error.message === "AGENT_PROFILE_UPLOAD_GRANT_NOT_FINALIZED") {
      res.status(409).json({ error: "Uploaded file is not finalized or has already been used", code: "UPLOAD_GRANT_NOT_FINALIZED" });
      return;
    }
    throw error;
  }

  // Deliver a single-use setup link. No reusable password enters the mail queue.
  let emailSent = false;
  try {
    if (process.env.EMAIL_DELIVERY_DISABLED !== "true") {
      const content = await buildPasswordResetEmail({
        firstName, resetUrl: `${getAppBaseUrl()}/login?token=${setupToken}`,
      });
      emailSent = await sendEmail(normalizedAccountEmail,content);
    }
  } catch {
    console.error("[agents POST] setup email unavailable");
  }
  await writeAudit({
    userId: req.user!.id, action:"agent.credentials_requested", resource:"user", resourceId:userId,
    changes:{agentId:agent.id,initial:true,emailSent},ipAddress:req.ip,
  });

  dispatchNotification({
    actorUserId: req.user!.id,
    event: "agent.new_registration",
    title: "New Agent Registration",
    body: `A new agent ${firstName} ${lastName} (${companyName || "N/A"}) has been registered.`,
    actionUrl: `/staff/agents/${agent.id}`,
    icon: "Building",
    templateVars: { firstName, lastName, companyName: companyName || "", email: email || "" },
  }).catch(() => {});

  res.status(201).json(agent);
});

router.get("/agents/:id", crmAction("agents.view"), requireAuth, requireRole(...STAFF_ROLES), async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  const [agent] = await db.select().from(agentsTable).where(eq(agentsTable.id, id));
  if (!agent) { res.status(404).json({ error: "Agent not found" }); return; }
  if (!(await isAgentInScope(req.user!.id, req.user!.role, id))) {
    res.status(403).json({ error: "Agent not in your branch scope" });
    return;
  }
  const links = await db.select({ branchId: agentBranchesTable.branchId }).from(agentBranchesTable).where(eq(agentBranchesTable.agentId, id));
  const assignedStaffList = await getAgencyStaffWithLegacy(id, agent.assignedStaffId ?? null);
  const primary = assignedStaffList.find(s => s.isPrimary) || assignedStaffList[0] || null;
  // Resolve from the same DB role + per-user override model used by auth.
  const academyAccessByUserId = await resolveAcademyAccessByUserIds(agent.userId ? [agent.userId] : []);
  const academyAccess = agent.userId ? (academyAccessByUserId.get(agent.userId) ?? null) : null;
  res.json({
    ...agent,
    logoUrl: browserStorageUrl(agent.logoUrl),
    agentIdProofUrl: browserStorageUrl(agent.agentIdProofUrl),
    businessCertUrl: browserStorageUrl(agent.businessCertUrl),
    academyAccess,
    branchIds: links.map(l => l.branchId),
    assignedStaffId: primary?.userId ?? null,
    assignedStaffList,
    assignedStaffName: primary ? staffDisplayName(primary) : null,
  });
});

router.patch("/agents/:id", crmAction("agents.edit"), requireAuth, requireRole(...MANAGER_ROLES), async (req, res): Promise<void> => {
  const id = recordId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid agency id" }); return; }
  if (!(await isAgentInScope(req.user!.id, req.user!.role, id))) {
    res.status(403).json({ error: "Agent not in your branch scope" });
    return;
  }
  const updates: Record<string, unknown> = {};
  for (const key of AGENT_PATCH_FIELDS) {
    if (req.body[key] !== undefined) {
      if (key === "commissionRate" || key === "subAgentCommissionRate") {
        updates[key] = req.body[key] !== null && req.body[key] !== "" ? parseFloat(req.body[key]) : null;
      } else if (key === "hideServiceFees" || key === "canManageStaff") {
        updates[key] = req.body[key] === true || req.body[key] === "true";
      } else if (key === "planTier") {
        updates[key] = normalizeAgentPlan(req.body[key]);
      } else if (key === "featureOverrides") {
        updates[key] = normalizeFeatureOverrides(req.body[key]);
      } else if (key === "primaryBrandColor" || key === "secondaryBrandColor") {
        if (!isHexBrandColor(req.body[key])) {
          res.status(400).json({ error: `Invalid brand color (${key})` }); return;
        }
        updates[key] = String(req.body[key]).toUpperCase();
      } else if (key === "parentAgentId") {
        const parent = req.body[key] === "" || req.body[key] === null ? null : recordId(req.body[key]);
        if (parent === id || (parent == null && req.body[key] !== "" && req.body[key] !== null)) {
          res.status(400).json({ error: "Invalid parent agency" }); return;
        }
        updates[key] = parent;
      } else if (key === "assignedStaffId") {
        // setAgencyStaff updates both representations inside the profile transaction.
      } else if (key === "contractStartDate" || key === "contractEndDate") {
        const v = req.body[key];
        if (v === null || v === "" || v === undefined) {
          updates[key] = null;
        } else if (v instanceof Date) {
          updates[key] = v;
        } else {
          const d = new Date(String(v));
          updates[key] = isNaN(d.getTime()) ? null : d;
        }
      } else {
        updates[key] = req.body[key];
      }
    }
  }
  const hasStaffUpdate = req.body.assignedStaff !== undefined || req.body.assignedStaffId !== undefined;
  const primaryId = recordId(req.body.assignedStaffId);
  const staff = parseStaffInput(req.body.assignedStaff, primaryId);
  if (!staff || (req.body.assignedStaffId != null && req.body.assignedStaffId !== "" && !primaryId)) {
    res.status(400).json({ error: "Invalid agency assignment" }); return;
  }
  if (Object.keys(updates).length === 0 && req.body.branchIds === undefined && !hasStaffUpdate) {
    res.status(400).json({ error: "No valid fields to update" });
    return;
  }
  if (Object.prototype.hasOwnProperty.call(updates, "phone")) {
    (updates as any).phoneE164 = toE164((updates as any).phone);
  }
  const [oldAgent] = await db.select().from(agentsTable).where(eq(agentsTable.id, id));
  if (!oldAgent) { res.status(404).json({ error: "Agent not found" }); return; }
  const preparedProfileUploads: PreparedAgentProfileUpload[] = [];
  for (const field of ["logoUrl", "agentIdProofUrl", "businessCertUrl", "contractUrl"] as const) {
    if (updates[field] === undefined || updates[field] === oldAgent[field]) continue;
    const value = updates[field];
    if (value === null || value === "") continue;
    if (typeof value !== "string" || !isValidStorageUrl(value)) {
      res.status(400).json({ error: `Invalid URL for ${field}` });
      return;
    }
    if (!(await callerOwnsObject(req.user!.id, value))) {
      res.status(403).json({ error: `The uploaded object does not belong to this account (${field})` });
      return;
    }
    try {
      preparedProfileUploads.push(await prepareAgentProfileUpload(field, value));
    } catch (error) {
      const code = error instanceof Error ? error.message : "AGENT_PROFILE_UPLOAD_INVALID";
      res.status(code === "AGENT_PROFILE_UPLOAD_INVALID_SIZE" ? 413 : 400)
        .json({ error: `Uploaded file content is invalid (${field})`, code });
      return;
    }
  }

  const requestedBranches = req.body.branchIds === undefined ? undefined : recordIds(req.body.branchIds);
  if (requestedBranches === null) {
    res.status(422).json({ error: "Select at least one active branch.", code: "BRANCH_REQUIRED" }); return;
  }
  let agent = oldAgent;
  {
    const fieldChanges: Record<string, { from: unknown; to: unknown }> = {};
    for (const key of Object.keys(updates)) {
      const oldVal = (oldAgent as Record<string, unknown>)[key];
      const newVal = updates[key];
      if (String(oldVal ?? "") !== String(newVal ?? "")) {
        fieldChanges[key] = { from: oldVal ?? null, to: newVal ?? null };
      }
    }
    try {
      agent = await db.transaction(async (tx) => {
        await lockWriteActor(tx, req, ["agents.edit"]);
        for (const upload of preparedProfileUploads) {
          if (!await consumeFinalizedUploadGrantInDrizzle(tx, {
            objectPath: upload.objectPath,
            uploadedBy: req.user!.id,
            bytes: upload.bytes,
            contentType: upload.contentType,
          })) throw new Error("AGENT_PROFILE_UPLOAD_GRANT_NOT_FINALIZED");
        }
        // Match activation's user-before-agent lock order.
        if(oldAgent.userId) await tx.execute(sql`SELECT id FROM users WHERE id=${oldAgent.userId} FOR UPDATE`);
        const [beforeSave] = await tx.select().from(agentsTable).where(eq(agentsTable.id,id)).for("update");
        if (!beforeSave || beforeSave.deletedAt || beforeSave.userId !== oldAgent.userId) throw new WriteAuthorityChanged();
        const previous = await activeAgencyBranches(tx, id);
        const next = requestedBranches ?? previous;
        if (req.user!.role !== "super_admin" && (!previous.length ||
            [...previous, ...next].some(b => b !== req.user!.branchId))) throw new WriteAuthorityChanged();
        const parentId = updates.parentAgentId === undefined ? beforeSave.parentAgentId : updates.parentAgentId as number | null;
        if (parentId != null) {
          const [parent] = await tx.select({id: agentsTable.id}).from(agentsTable).where(and(
            eq(agentsTable.id,parentId), isNull(agentsTable.deletedAt), eq(agentsTable.status,"active"),
            isNull(agentsTable.parentAgentId))).for("share");
          if (!parent) throw new WriteAuthorityChanged();
        }
        await requireBranchLinks(tx, next, parentId);
        if (requestedBranches) {
          const removed = previous.filter(branch => !next.includes(branch));
          if (removed.length) {
            if (!hasStaffUpdate) {
              const existing = await tx.select().from(agencyAssignedStaffTable)
                .where(eq(agencyAssignedStaffTable.agentId, id)).for("share");
              const staffIds = existing.map(row => row.userId);
              if (beforeSave.assignedStaffId) staffIds.push(beforeSave.assignedStaffId);
              await lockPlatformStaff(tx, staffIds, next);
            }
            const ids = sql.join(removed.map(b => sql`${b}`), sql`, `);
            const dependencies = await tx.execute(sql`
              SELECT 1 FROM (
                SELECT branch_id FROM students WHERE agent_id=${id} AND deleted_at IS NULL
                UNION ALL SELECT branch_id FROM applications WHERE agent_id=${id} AND deleted_at IS NULL
                UNION ALL SELECT branch_id FROM leads WHERE agent_id=${id} AND deleted_at IS NULL
                UNION ALL SELECT b.branch_id FROM agents a JOIN agent_branches b ON b.agent_id=a.id
                  WHERE a.parent_agent_id=${id} AND a.deleted_at IS NULL
              ) bound WHERE branch_id IN (${ids}) LIMIT 1`);
            if (dependencies.rows.length) throw Object.assign(new Error("Move linked records first."),{status:409});
            await tx.delete(agentBranchesTable).where(and(eq(agentBranchesTable.agentId, id),
              inArray(agentBranchesTable.branchId, removed)));
          }
          const added = next.filter(branch => !previous.includes(branch));
          if (added.length) await tx.insert(agentBranchesTable).values(added.map(branchId => ({agentId:id,branchId})));
          if (removed.length || added.length) fieldChanges.branchIds = {from: previous, to: next};
        }
        const [saved] = Object.keys(updates).length
          ? await tx.update(agentsTable).set(updates).where(eq(agentsTable.id, id)).returning()
          : [beforeSave];
        if (!saved) throw new Error("AGENT_NOT_FOUND");
        if (hasStaffUpdate) {
          const primary = await setAgencyStaff(id, staff, tx);
          fieldChanges.assignedStaff = { from: beforeSave.assignedStaffId, to: staff };
          saved.assignedStaffId = primary;
        }
        if (beforeSave.userId && Object.prototype.hasOwnProperty.call(updates, "phone")) {
          const [synced] = await tx.update(usersTable).set({ phone: saved.phone, phoneE164: saved.phoneE164 })
            .where(and(eq(usersTable.id, beforeSave.userId), inArray(usersTable.role, ["agent", "sub_agent"]),
              isNull(usersTable.deletedAt))).returning({ id: usersTable.id });
          if (!synced) throw new WriteAuthorityChanged();
        }
        if (Object.keys(fieldChanges).length > 0) {
          await tx.insert(auditLogsTable).values({
            userId: req.user!.id,
            action: "agent_profile_field_changed",
            resource: "agent_profile",
            resourceId: id,
            changes: JSON.stringify(fieldChanges),
            ipAddress: req.ip ?? null,
          });
        }
        const commissionRateChanged = updates.commissionRate !== undefined && updates.commissionRate !== beforeSave.commissionRate;
        if (commissionRateChanged) {
          const newRate = saved.commissionRate ?? 0;
          const currentSeason = await getCurrentSeason(tx);

          const agentComms = await tx.select().from(commissionsTable)
            .where(and(
              ledgerScope(req.user!, commissionsTable, true), unsettledDraft(),
              eq(commissionsTable.agentId, id),
              eq(commissionsTable.season, currentSeason),
              sql`${commissionsTable.universityCommissionAmount} IS NOT NULL`,
              sql`CAST(${commissionsTable.universityCommissionAmount} AS numeric) > 0`
            )).orderBy(commissionsTable.id).for("update");

          for (const comm of agentComms) {
            const uAmount = parseFloat(String(comm.universityCommissionAmount ?? "0")) || 0;
            const agentAmount = (uAmount * newRate) / 100;
            const commUpdates: Record<string, unknown> = {
              agentCommissionRate: String(newRate),
              agentCommissionAmount: String(Math.round(agentAmount * 100) / 100),
            };

            if (comm.subAgentId) {
              const [subAgent] = await tx.select().from(agentsTable).where(eq(agentsTable.id, comm.subAgentId));
              if (subAgent && subAgent.commissionRate) {
                const subAmount = (agentAmount * subAgent.commissionRate) / 100;
                commUpdates.subAgentCommissionRate = String(subAgent.commissionRate);
                commUpdates.subAgentCommissionAmount = String(Math.round(subAmount * 100) / 100);
              }
            }

            await tx.update(commissionsTable).set(commUpdates).where(and(
              eq(commissionsTable.id, comm.id),eq(commissionsTable.agentId, id),eq(commissionsTable.season, currentSeason),
              eq(commissionsTable.updatedAt, comm.updatedAt), unsettledDraft()));
          }
        }
        await syncAgentAcademyPermission(tx,saved,resolveAgentFeatures(beforeSave.planTier,beforeSave.featureOverrides).academy !== resolveAgentFeatures(saved.planTier,saved.featureOverrides).academy ? "replace" : "initialize");
        return saved;
      });
    } catch (error) {
      if ((error as {code?:string})?.code === "BRANCH_REQUIRED") throw new WriteAuthorityChanged();
      if (error instanceof Error && error.message === "AGENT_PROFILE_UPLOAD_GRANT_NOT_FINALIZED") {
        res.status(409).json({ error: "Uploaded file is not finalized or has already been used", code: "UPLOAD_GRANT_NOT_FINALIZED" });
        return;
      }
      throw error;
    }
  }

  res.json(agent);
});

/**
 * Delete login users together with their agent profiles, clearing the foreign
 * keys that would otherwise block the `users` delete. Most user references use
 * ON DELETE SET NULL / CASCADE, but a handful do not and would throw a 23503
 * FK violation:
 *   - conversations.createdById, messages.senderId, broadcasts.sentById,
 *     messageTemplates.createdById  → nullable, no ON DELETE rule → set NULL
 *   - notes.authorId, applicationStageDocuments.uploadedBy → NOT NULL +
 *     ON DELETE RESTRICT → reassign authorship/upload to the acting admin so
 *     the content (notes, uploaded application documents) is preserved.
 * Runs inside the caller's transaction so agent + user removal is atomic and a
 * mid-way FK error can no longer leave the agent deleted while the user lingers
 * (the partial state behind the "error but it deleted anyway" report).
 */
async function clearUserReferencesAndDelete(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  userIds: number[],
  actingUserId: number,
): Promise<void> {
  if (userIds.length === 0) return;
  await tx.update(conversationsTable).set({ createdById: null }).where(inArray(conversationsTable.createdById, userIds));
  await tx.update(messagesTable).set({ senderId: null }).where(inArray(messagesTable.senderId, userIds));
  await tx.update(broadcastsTable).set({ sentById: null }).where(inArray(broadcastsTable.sentById, userIds));
  await tx.update(messageTemplatesTable).set({ createdById: null }).where(inArray(messageTemplatesTable.createdById, userIds));
  await tx.update(notesTable).set({ authorId: actingUserId }).where(inArray(notesTable.authorId, userIds));
  await tx.update(applicationStageDocumentsTable).set({ uploadedBy: actingUserId }).where(inArray(applicationStageDocumentsTable.uploadedBy, userIds));
  await tx.delete(usersTable).where(inArray(usersTable.id, userIds));
}

router.delete("/agents/:id", crmAction("agents.delete"), requireAuth, requireRole(...MANAGER_ROLES), async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  if (!(await isAgentInScope(req.user!.id, req.user!.role, id))) {
    res.status(403).json({ error: "Agent not in your branch scope" });
    return;
  }
  // Match the parent-deletes-sub-agent path (line ~325): when an agent has a
  // linked login user, remove that user too. Without this the admin "Delete
  // agent" action left an orphan `users` row with role=agent and no profile,
  // diverging from the sub-agent delete behaviour. Wrapped in a transaction so
  // the agent row and its user are removed atomically.
  const deletedAgent = await db.transaction(async (tx) => {
    const [agent] = await tx.delete(agentsTable).where(eq(agentsTable.id, id)).returning();
    if (!agent) return null;
    if (agent.userId) {
      await clearUserReferencesAndDelete(tx, [agent.userId], req.user!.id);
    }
    return agent;
  });
  if (!deletedAgent) { res.status(404).json({ error: "Agent not found" }); return; }
  res.json({ success: true });
});

router.post("/agents/bulk-delete", crmAction("agents.delete"), requireAuth, requireRole(...MANAGER_ROLES), async (req, res): Promise<void> => {
  const { ids } = req.body;
  if (!Array.isArray(ids) || ids.length === 0) {
    res.status(400).json({ error: "ids array is required" });
    return;
  }
  const numIds = ids.map((id: any) => parseInt(id, 10)).filter((id: number) => !isNaN(id));
  if (numIds.length === 0) {
    res.status(400).json({ error: "No valid IDs provided" });
    return;
  }
  // Branch-scope enforcement: silently skip out-of-scope agent IDs (matches bulk-assign behaviour).
  const scoped: number[] = [];
  for (const aid of numIds) {
    if (await isAgentInScope(req.user!.id, req.user!.role, aid)) scoped.push(aid);
  }
  if (scoped.length === 0) {
    res.json({ success: true, count: 0, skipped: numIds.length });
    return;
  }
  const deleted = await db.transaction(async (tx) => {
    const rows = await tx.delete(agentsTable).where(inArray(agentsTable.id, scoped)).returning();
    // Same cascade as the single-delete handler above — keep `users` and
    // `agents` in sync (and clear blocking FKs) so admin bulk-delete doesn't
    // leave orphan login rows or 500 on a dependent record.
    const userIdsToRemove = rows.map(a => a.userId).filter((u): u is number => u !== null && u !== undefined);
    await clearUserReferencesAndDelete(tx, userIdsToRemove, req.user!.id);
    return rows;
  });
  res.json({ success: true, count: deleted.length, skipped: numIds.length - deleted.length });
});

router.post("/agents/bulk-assign", crmAction("agents.edit"), requireAuth, requireRole(...MANAGER_ROLES), async (req, res): Promise<void> => {
  const numIds = recordIds(req.body?.ids);
  const raw = req.body?.assignedStaffId;
  const staffId = recordId(raw);
  if (!numIds || (raw !== null && staffId === null)) {
    res.status(400).json({ error: "Invalid agency or staff selection" });
    return;
  }
  const newStaff = staffId ? [{ userId: staffId, isPrimary: true }] : [];
  const count = await db.transaction(async tx => {
    await lockWriteActor(tx, req, ["agents.edit"]);
    let changed = 0;
    for (const aid of numIds) {
      const branches = await lockAgencyAssignmentTarget(tx, aid, req.user!);
      if (!branches) continue;
      await setAgencyStaff(aid, newStaff, tx);
      await writeAuditInTransaction(tx, req.user!.id, "agent.assignment.update", "agent", aid,
        { assignedStaffId: staffId, branchIds: branches }, req.ip);
      changed++;
    }
    return changed;
  });
  res.json({ success: true, count, skipped: numIds.length - count });
});

router.patch("/agents/:id/status", crmAction("agents.edit"), requireAuth, requireRole(...MANAGER_ROLES), async (req, res): Promise<void> => {
  const id = parseInt(String(req.params.id), 10);
  const { status } = req.body;
  if (!status || !["active", "inactive"].includes(status)) {
    res.status(400).json({ error: "status must be 'active' or 'inactive'" });
    return;
  }
  if (!await isAgentInScope(req.user!.id, req.user!.role, id)) {
    res.status(403).json({ error: "Unauthorised action: Agent is not within your branch scope." });
    return;
  }
  const [agent] = await db.update(agentsTable).set({ status }).where(eq(agentsTable.id, id)).returning();
  if (!agent) { res.status(404).json({ error: "Agent not found" }); return; }
  res.json(agent);
});

router.post("/agents/:id/set-password", crmAction("agents.edit"), requireAuth, async (req, res, next): Promise<void> => {
  // `/agents/me/set-password` belongs to the agent self-service onboarding
  // router (agentOnboarding.ts). Express matches this `:id` route first
  // because agentsRouter is mounted earlier; without skipping "me" here
  // we'd hit requireRole(MANAGER_ROLES) for the agent (403) or, for an
  // admin who somehow lands on this URL, run `parseInt("me") = NaN`
  // through a `agents.id = NaN` query and crash with a 500.
  if (req.params.id === "me") { next(); return; }
  // Inline the manager-role check now that requireRole is no longer in the
  // chain (we needed an async wrapper to call next() above).
  if (!req.user || !MANAGER_ROLES.includes(req.user.role)) {
    res.status(403).json({ error: "Unauthorised action: Only an administrator can perform this action." });
    return;
  }
  const id = recordId(req.params.id);
  if (!id) { res.status(400).json({error:"Invalid id"}); return; }
  const { password } = req.body;
  const pwd = validatePassword(password);
  if (!pwd.ok) { res.status(400).json({ error: pwd.message }); return; }
  const [agent] = await db.select().from(agentsTable).where(eq(agentsTable.id, id));
  if (!agent) { res.status(404).json({ error: "Agent not found" }); return; }
  if (!await isAgentInScope(req.user!.id, req.user!.role, id)) {
    res.status(403).json({ error: "Unauthorised action: Agent is not within your branch scope." });
    return;
  }
  if (!agent.userId) {
    res.status(400).json({ error: "Agent has no linked user account" });
    return;
  }
  const hash = await bcrypt.hash(password, 10);
  await setAgencyPassword(req, agent, hash);
  res.json({ success: true });
});

router.post("/agents/:id/resend-credentials", crmAction("agents.edit"), requireAuth, async (req, res, next): Promise<void> => {
  if (req.params.id === "me") { next(); return; }
  if (!req.user || !MANAGER_ROLES.includes(req.user.role)) {
    res.status(403).json({ error: "Unauthorised action: Only an administrator can perform this action." });
    return;
  }
  const id = recordId(req.params.id);
  if (!id) { res.status(400).json({error:"Invalid id"}); return; }
  const [agent] = await db.select().from(agentsTable).where(eq(agentsTable.id, id));
  if (!agent) { res.status(404).json({ error: "Agent not found" }); return; }
  if (!await isAgentInScope(req.user!.id, req.user!.role, id)) {
    res.status(403).json({ error: "Unauthorised action: Agent is not within your branch scope." });
    return;
  }

  const token = generateSecureToken();
  const digest = crypto.createHash("sha256").update(token).digest("hex");
  const result = await db.transaction(async tx => {
    const linked = await lockAgencyAccount(tx, req, agent);
    if (agent.status !== "active" || (linked && !linked.isActive)) throw new WriteAuthorityChanged();
    const email = (linked ? linked.email : agent.email)?.toLowerCase().trim();
    if (!email || !z.string().email().safeParse(email).success) return null;
    let target = linked;
    if (!target) {
      const [existing] = await tx.select({id:usersTable.id}).from(usersTable)
        .where(sql`lower(btrim(${usersTable.email})) = ${email}`).limit(1);
      if (existing) return null;
      [target] = await tx.insert(usersTable).values({
        email, firstName:agent.firstName, lastName:agent.lastName, role:agent.parentAgentId ? "sub_agent" : "agent",
        emailVerified:true, isActive:true,
      }).returning();
      await tx.update(agentsTable).set({ userId:target.id }).where(eq(agentsTable.id, agent.id));
    }
    // Issuing a link never rotates the current password before delivery.
    await tx.update(usersTable).set({passwordResetToken:digest, passwordResetExpires:new Date(Date.now()+3600000)})
      .where(eq(usersTable.id,target.id));
    await writeAuditInTransaction(tx, req.user!.id, "agent.credentials_requested", "user", target.id,
      {agentId:agent.id, initial:!linked}, req.ip);
    return {id:target.id,email};
  });
  if (!result) { res.status(409).json({error:"A unique linked agent email is required"}); return; }
  const resolvedUserId = result.id;
  const resolvedEmail = result.email;

  let emailSent = false;
  try {
    const emailContent = await buildPasswordResetEmail({
      firstName:agent.firstName, resetUrl:`${getAppBaseUrl()}/login?token=${token}`,
    });
    if (process.env.EMAIL_DELIVERY_DISABLED !== "true") emailSent = await sendEmail(resolvedEmail, emailContent);
  } catch {
    console.error("[agents resend-credentials] delivery unavailable");
  }

  await writeAudit({
    userId: req.user!.id,
    action: "agent.credentials_sent",
    resource: "user",
    resourceId: resolvedUserId,
    changes: { agentId: id, initial: !agent.userId, resent: !!agent.userId, emailSent },
    ipAddress: req.ip,
  });

  res.json({ success: true, emailSent });
});

router.post("/agents/:id/impersonate", crmAction("agents.impersonate"), requireAuth, async (req, res, next): Promise<void> => {
  // Same defence as /agents/:id/set-password above — never let "me" fall
  // through to a `parseInt("me") = NaN` agents lookup. No agentOnboarding
  // counterpart today, so we 404 instead of next()'ing.
  if (req.params.id === "me") { res.status(404).json({ error: "Not found" }); return; }
  if (!req.user || !MANAGER_ROLES.includes(req.user.role)) {
    res.status(403).json({ error: "Unauthorised action: Only an administrator can perform this action." });
    return;
  }
  const id = parseInt(String(req.params.id), 10);
  const [agent] = await db.select().from(agentsTable).where(eq(agentsTable.id, id));
  if (!agent) { res.status(404).json({ error: "Agent not found" }); return; }
  if (!await isAgentInScope(req.user!.id, req.user!.role, id)) {
    res.status(403).json({ error: "Unauthorised action: Agent is not within your branch scope." });
    return;
  }
  if (!agent.userId) {
    res.status(400).json({ error: "Agent has no linked user account" });
    return;
  }
  const [targetUser] = await db.select().from(usersTable).where(eq(usersTable.id, agent.userId));
  if (!targetUser) { res.status(404).json({ error: "User not found" }); return; }
  if (!["agent", "sub_agent"].includes(targetUser.role)) {
    res.status(403).json({ error: "Can only impersonate agent or sub-agent accounts" });
    return;
  }

  const currentSid = req.cookies[SESSION_COOKIE];
  if (!currentSid) { res.status(400).json({ error: "Session cookie required for impersonation" }); return; }
  const currentSession = await getSession(currentSid);
  if (!currentSession || currentSession.originalSid) {
    await logAudit(req.user!.id, "auth.impersonate.denied", "user", targetUser.id, {
      reason: currentSession ? "nested_impersonation" : "invalid_session",
      via: "agents",
    }, req.ip);
    res.status(403).json({ error: "Impersonation cannot be started from this session" });
    return;
  }
  if (!targetUser.isActive || targetUser.deletedAt != null) {
    await logAudit(req.user!.id, "auth.impersonate.denied", "user", targetUser.id, {
      reason: "inactive_target",
      via: "agents",
    }, req.ip);
    res.status(403).json({ error: "Cannot impersonate an inactive account" });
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

  const sid = await createSession(sessionData);
  res.cookie(SESSION_COOKIE, sid, getSessionCookieOptions(req, SESSION_TTL));
  await logAudit(req.user!.id, "auth.impersonate.start", "user", targetUser.id, { targetRole: targetUser.role, via: "agents" }, req.ip);
  res.json({ success: true, redirectTo: "/agent" });
});

router.use(handleWriteAuthorityError);
export default router;
