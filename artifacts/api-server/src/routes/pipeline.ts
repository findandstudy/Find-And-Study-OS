import { lockWriteActor, WriteAuthorityChanged } from "../lib/writeAuthority";
import { crmAction } from "../lib/auth";
import {configurePipelineNotice} from "../lib/notifications/pipelineNoticeConfiguration";
import {NOTICE_VARIABLES} from "../lib/notifications/pipelineNoticeContext";
import { readPipelineNoticeHistory } from "../lib/notifications/pipelineNoticeHistory";
import { projectStudentApplicationStages } from "../lib/studentApplicationStages";
import { Router, type IRouter } from "express";
import {
  channelAccountsTable,
  auditLogsTable,
  db,
  pool,
  emailTemplateVersionsTable,
  messageTemplatesTable,
  pipelineStagesTable,
  portalAutomationSettingsTable,
  programDocumentRequirementsTable,
} from "@workspace/db";
import type { StageAction, StageAutomaticMessage, StageAutomaticEmail } from "@workspace/db";
import { and, asc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { requireAuth, requireRole } from "../lib/auth";
import { ADMIN_ROLES, STAFF_ROLES, AGENT_ROLES } from "../lib/roles";
import {
  normalizeStageAudienceRoles,
  stageAudienceAllows,
} from "../lib/pipelineAudience";
import { buildPortalTriggerStageSnapshot } from "../lib/portalTriggerStagePolicy.js";
import { parseStageAutomaticEmail, stageEmailConfigsEqual } from "../lib/notifications/stageEmailPolicy";
import { emailAutomationHumanAllowed } from "../lib/notifications/emailAutomationPolicy";
import { STAGE_EMAIL_TEMPLATE_VARIABLES } from "../lib/notifications/emailTemplateLibrary";
import { emailPolicyErrorCode } from "../lib/notifications/emailRuleBinding";

const router: IRouter = Router();

// Legacy migration archaeology only. This function is intentionally not
// invoked by API boot. Its DDL and data repairs must be reconciled into the
// reviewed Drizzle migration ledger or a bounded manual operation first.
async function legacyPipelineBootMigration(): Promise<void> {
  try {
    await db.execute(sql`
      DELETE FROM pipeline_stages
      WHERE id NOT IN (
        SELECT MIN(id) FROM pipeline_stages GROUP BY entity_type, key
      )
    `);
    await db.execute(sql`
      CREATE UNIQUE INDEX IF NOT EXISTS pipeline_stages_entity_key_uniq
      ON pipeline_stages(entity_type, key)
    `);
  } catch (e) {
    console.error("[pipeline] startup dedup/index migration failed:", e);
  }

  // Task #167 — admin-defined per-stage action buttons. Idempotent.
  // Kept in its own try-block so a failure here is visible (previously
  // bundled with dedup migration and swallowed silently, leaving the
  // column missing and admin-saved actions silently dropped).
  try {
    await db.execute(sql`
      ALTER TABLE pipeline_stages
      ADD COLUMN IF NOT EXISTS actions jsonb NOT NULL DEFAULT '[]'::jsonb
    `);
  } catch (e) {
    console.error("[pipeline] failed to ensure actions column (Task #167):", e);
  }

  // Task #187 — pipeline + missing-doc-notes schema extensions. Idempotent.
  try {
    await db.execute(sql`
      ALTER TABLE pipeline_stages
      ADD COLUMN IF NOT EXISTS missing_docs_fulfilled_target_stage_id integer
        REFERENCES pipeline_stages(id) ON DELETE SET NULL
    `);
    await db.execute(sql`
      ALTER TABLE application_stage_documents
      ADD COLUMN IF NOT EXISTS note text
    `);
    await db.execute(sql`
      ALTER TABLE application_stage_documents
      ADD COLUMN IF NOT EXISTS is_custom boolean NOT NULL DEFAULT false
    `);
    await db.execute(sql`
      ALTER TABLE application_stage_documents
      ADD COLUMN IF NOT EXISTS fulfilled_at timestamptz
    `);
    // Task #187 round-3 — custom requests "uploaded, awaiting review" state.
    await db.execute(sql`
      ALTER TABLE application_stage_documents
      ADD COLUMN IF NOT EXISTS responded_at timestamptz
    `);
    await db.execute(sql`
      ALTER TABLE application_stage_documents
      ADD COLUMN IF NOT EXISTS responded_document_id integer
    `);
    // Task #187 round-5 — snapshot of the missing-doc action's
    // targetStageKey on each request row, used to gate auto-advance.
    await db.execute(sql`
      ALTER TABLE application_stage_documents
      ADD COLUMN IF NOT EXISTS action_target_stage_key text
    `);
    // Pre-existing missing-doc rows used `fileName` as free-text — treat
    // them as custom (one-shot, gated by pipeline_migrations marker so we
    // don't reclassify newly-created catalog rows on every restart).
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS pipeline_migrations (
        name text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    const marker = await db.execute(sql`
      SELECT 1 FROM pipeline_migrations WHERE name = 'task_187_backfill_is_custom'
    `);
    if ((marker as any).rows?.length === 0) {
      await db.execute(sql`
        UPDATE application_stage_documents
        SET is_custom = true
        WHERE is_missing_doc_note = true AND is_custom = false
      `);
      await db.execute(sql`
        INSERT INTO pipeline_migrations (name) VALUES ('task_187_backfill_is_custom')
        ON CONFLICT (name) DO NOTHING
      `);
    }
  } catch (e) {
    console.error("[pipeline] failed to ensure Task #187 columns:", e);
  }

  try {
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS pipeline_migrations (
        name text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    const claim = await db.execute<{ name: string }>(sql`
      INSERT INTO pipeline_migrations (name) VALUES ('task_134_backfill_v3')
      ON CONFLICT (name) DO NOTHING
      RETURNING name
    `);
    // node-postgres returns { rows: [...] }; some drivers return the array
    // directly. Handle both shapes without an `any` escape hatch.
    const claimed = Array.isArray(claim)
      ? claim.length > 0
      : (claim.rows?.length ?? 0) > 0;
    if (claimed) {
      await db.execute(sql`
        UPDATE pipeline_stages SET upload_permission_level = 'everyone'
        WHERE entity_type = 'application'
          AND upload_permission_level = 'none'
          AND key IN ('app_fee_paid','missing_docs','upload_payment','deposit_paid','visa_approved','student_card','visa_reject')
      `);
      // Offer stages were historically gated by ADMIN_ROLES only — preserve
      // that exact behavior using the dedicated 'admin_only' level.
      await db.execute(sql`
        UPDATE pipeline_stages SET upload_permission_level = 'admin_only', tracks_offer_expiry = true
        WHERE entity_type = 'application'
          AND key IN ('offer_received','acceptance_letter','final_acceptance')
      `);
      // Repair any rows that an earlier (v2) backfill broadened from
      // admin_only to staff_only on the legacy default offer keys.
      await db.execute(sql`
        UPDATE pipeline_stages SET upload_permission_level = 'admin_only'
        WHERE entity_type = 'application'
          AND upload_permission_level = 'staff_only'
          AND key IN ('offer_received','acceptance_letter','final_acceptance')
      `);
      await db.execute(sql`
        UPDATE pipeline_stages SET requires_valid_until = true
        WHERE entity_type = 'application' AND key = 'offer_received'
      `);
      await db.execute(sql`
        UPDATE pipeline_stages SET is_file_upload_mandatory = true, can_attach_file = true
        WHERE entity_type = 'application'
          AND key IN ('app_fee_paid','offer_received','acceptance_letter','final_acceptance','upload_payment','deposit_paid','visa_approved','student_card')
      `);
      await db.execute(sql`
        UPDATE pipeline_stages SET commission_finance_status = 'confirmed', service_fee_finance_status = 'confirmed', auto_cancel_siblings_on_won = true
        WHERE entity_type = 'application' AND key = 'enrolled'
      `);
      await db.execute(sql`
        UPDATE pipeline_stages SET commission_finance_status = 'excluded', service_fee_finance_status = 'confirmed'
        WHERE entity_type = 'application' AND key IN ('100scholar','visa_reject')
      `);
      await db.execute(sql`
        UPDATE pipeline_stages SET commission_finance_status = 'excluded', service_fee_finance_status = 'excluded'
        WHERE entity_type = 'application' AND key IN ('rejected','all_registered','cancelled','refound')
      `);
      // Catch-up: any custom application stage whose variant is 'won' should
      // also auto-cancel siblings by default (matches old hardcoded behavior
      // for any won-variant stage, not just the built-in 'enrolled' key).
      await db.execute(sql`
        UPDATE pipeline_stages SET auto_cancel_siblings_on_won = true
        WHERE entity_type = 'application'
          AND variant = 'won'
          AND auto_cancel_siblings_on_won = false
      `);
      console.log("[PIPELINE] Task #134 backfill v3 applied (one-shot).");
    }
  } catch (err) {
    console.error("[PIPELINE] Backfill failed:", err);
  }
}

const MANAGER_ROLES = ["super_admin", "admin", "manager"] as const;

const ENTITY_TYPES = ["lead", "application", "student"];

type DefaultStage = {
  key: string; label: string; sortOrder: number; variant?: string;
  uploadPermissionLevel?: string;
  tracksOfferExpiry?: boolean;
  requiresValidUntil?: boolean;
  isFileUploadMandatory?: boolean;
  canAttachFile?: boolean;
  commissionFinanceStatus?: string | null;
  serviceFeeFinanceStatus?: string | null;
  autoCancelSiblingsOnWon?: boolean;
};

const DEFAULT_STAGES: Record<string, DefaultStage[]> = {
  lead: [
    { key: "new", label: "New", sortOrder: 0 },
    { key: "contacted", label: "Contacted", sortOrder: 1 },
    { key: "interested", label: "Interested", sortOrder: 2 },
    { key: "qualified", label: "Qualified", sortOrder: 3 },
    { key: "converted", label: "Converted", sortOrder: 4, variant: "won" },
    { key: "lost", label: "LOST", sortOrder: 5, variant: "lost" },
  ],
  application: [
    { key: "inquiry", label: "Inquiry", sortOrder: 0 },
    { key: "documents_collected", label: "Documents", sortOrder: 1 },
    { key: "submitted", label: "Submitted", sortOrder: 2 },
    {
      key: "offer_received", label: "Offer", sortOrder: 3,
      uploadPermissionLevel: "admin_only", tracksOfferExpiry: true,
      requiresValidUntil: true, isFileUploadMandatory: true, canAttachFile: true,
    },
    { key: "visa_applied", label: "Visa Applied", sortOrder: 4 },
    {
      key: "visa_approved", label: "Visa OK", sortOrder: 5,
      uploadPermissionLevel: "everyone", isFileUploadMandatory: true, canAttachFile: true,
    },
    {
      key: "enrolled", label: "Enrolled", sortOrder: 6, variant: "won",
      commissionFinanceStatus: "confirmed", serviceFeeFinanceStatus: "confirmed",
      autoCancelSiblingsOnWon: true,
    },
    {
      key: "rejected", label: "Rejected", sortOrder: 7, variant: "lost",
      commissionFinanceStatus: "excluded", serviceFeeFinanceStatus: "excluded",
    },
  ],
  student: [
    { key: "active", label: "Active", sortOrder: 0 },
    { key: "inactive", label: "Inactive", sortOrder: 1 },
    { key: "graduated", label: "Graduated", sortOrder: 2, variant: "won" },
    { key: "suspended", label: "Suspended", sortOrder: 3, variant: "lost" },
  ],
};

const ALLOWED_PERMISSION_LEVELS = new Set(["none", "admin_only", "staff_only", "staff_and_agent", "everyone"]);
const ALLOWED_FINANCE_STATUS = new Set(["potential", "confirmed", "excluded"]);
const ALLOWED_ACTION_TYPES = new Set(["upload", "download", "missing_docs"]);
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

class ActionValidationError extends Error {}

function normActions(v: unknown, validStageKeys: Set<string>, ownStageKey: string, stageLabel: string): StageAction[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) {
    throw new ActionValidationError(`Stage "${stageLabel}": actions must be an array`);
  }
  const out: StageAction[] = [];
  for (let i = 0; i < v.length; i++) {
    const raw = v[i];
    if (!raw || typeof raw !== "object") continue;
    const a = raw as Record<string, unknown>;
    const rawType = String(a.type || "none");
    // "none" / empty slots are treated as no-op and skipped (Task #167).
    if (rawType === "none" || rawType === "") continue;
    if (out.length >= 2) {
      throw new ActionValidationError(`Stage "${stageLabel}": at most 2 action buttons allowed`);
    }
    if (!ALLOWED_ACTION_TYPES.has(rawType)) {
      throw new ActionValidationError(`Stage "${stageLabel}" action ${i + 1}: invalid type "${rawType}"`);
    }
    // targetStageKey is optional: empty/null = "Don't change" (no stage transition).
    let targetStageKey: string | null = null;
    if (a.targetStageKey !== undefined && a.targetStageKey !== null && a.targetStageKey !== "") {
      const t = String(a.targetStageKey).toLowerCase().replace(/[^a-z0-9_]/g, "_");
      if (!validStageKeys.has(t)) {
        throw new ActionValidationError(`Stage "${stageLabel}" action ${i + 1}: target stage "${t}" does not exist`);
      }
      if (t === ownStageKey) {
        throw new ActionValidationError(`Stage "${stageLabel}" action ${i + 1}: target stage cannot be the same stage`);
      }
      targetStageKey = t;
    }
    let label: string | null = null;
    if (a.label !== undefined && a.label !== null) {
      if (typeof a.label !== "string") {
        throw new ActionValidationError(`Stage "${stageLabel}" action ${i + 1}: label must be a string`);
      }
      const trimmed = a.label.trim();
      if (trimmed.length > 32) {
        throw new ActionValidationError(`Stage "${stageLabel}" action ${i + 1}: label too long (max 32)`);
      }
      label = trimmed || null;
    }
    // Document Name — independent of button label. Used for stored filename
    // (upload) and selecting matching document (download). Max 64 chars.
    let documentName: string | null = null;
    if (a.documentName !== undefined && a.documentName !== null) {
      if (typeof a.documentName !== "string") {
        throw new ActionValidationError(`Stage "${stageLabel}" action ${i + 1}: documentName must be a string`);
      }
      const trimmed = a.documentName.trim();
      if (trimmed.length > 64) {
        throw new ActionValidationError(`Stage "${stageLabel}" action ${i + 1}: documentName too long (max 64)`);
      }
      documentName = trimmed || null;
    }
    let color: string | null = null;
    if (a.color !== undefined && a.color !== null && a.color !== "") {
      if (typeof a.color !== "string" || !HEX_COLOR.test(a.color)) {
        throw new ActionValidationError(`Stage "${stageLabel}" action ${i + 1}: color must be a #RRGGBB hex value`);
      }
      color = a.color;
    }
    let requiredDocTypes: string[] = [];
    if (a.requiredDocTypes !== undefined && a.requiredDocTypes !== null) {
      if (!Array.isArray(a.requiredDocTypes)) {
        throw new ActionValidationError(`Stage "${stageLabel}" action ${i + 1}: requiredDocTypes must be an array`);
      }
      requiredDocTypes = (a.requiredDocTypes as unknown[])
        .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
        .map((s) => s.trim())
        .slice(0, 20);
    }
    out.push({ type: rawType as StageAction["type"], label, documentName, color, targetStageKey, requiredDocTypes });
  }
  return out;
}

// Task #167 — surface the catalog of document types admins can pick from when
// configuring "Missing Documents" / "Upload" actions. Combines the built-in
// catalog (used in StudentDocChecklist) with any custom types referenced in
// program_document_requirements so the picker matches real-world data.
const BUILTIN_DOC_TYPES = [
  "high_school_diploma_translation","class_10th_ssc_marks_sheet","class_12th_hsc_certificate",
  "class_12th_hsc_marks_sheet","diploma_certificate","diploma_transcript",
  "bachelors_certificate","bachelors_transcript","bachelors_provisional_certificate",
  "bachelors_transcript_all_semesters","masters_certificate","masters_transcript",
  "masters_provisional_certificate","masters_transcript_all_semesters",
  "passport","cv","lor","sop","essay","experience_letters",
  "other_certificates_documents","ielts_pte_gre_gmat_toefl_duolingo","photo","diploma_recognition",
];

router.get("/document-types", crmAction("dashboard.view", "documents.view", "applications.view"), requireAuth, requireRole(...STAFF_ROLES, ...AGENT_ROLES), async (_req, res): Promise<void> => {
  let extra: string[] = [];
  try {
    const rows = await db
      .selectDistinct({ documentType: programDocumentRequirementsTable.documentType })
      .from(programDocumentRequirementsTable);
    extra = rows.map(r => r.documentType).filter((s): s is string => !!s);
  } catch {}
  const set = new Set<string>([...BUILTIN_DOC_TYPES, ...extra]);
  res.json([...set].sort());
});

// Read-only student projection: only keys already present on their own cases or
// issued stage documents. Never exposes automation accounts, grants or transitions.
router.get("/students/me/application-stages", crmAction("dashboard.view", "documents.view", "applications.view"), requireAuth, requireRole("student"), async (req, res): Promise<void> => {
  res.set("Cache-Control", "private, no-store");
  const { rows } = await pool.query<{key:string}>(`SELECT DISTINCT stage AS key FROM (
    SELECT a.stage FROM applications a JOIN students s ON s.id=a.student_id
      WHERE s.user_id=$1 AND s.deleted_at IS NULL AND a.deleted_at IS NULL
    UNION SELECT d.stage FROM application_stage_documents d
      JOIN applications a ON a.id=d.application_id JOIN students s ON s.id=a.student_id
      WHERE s.user_id=$1 AND s.deleted_at IS NULL AND a.deleted_at IS NULL
  ) owned_stages`, [req.user!.id]);
  const stages = await db.select().from(pipelineStagesTable)
    .where(eq(pipelineStagesTable.entityType,"application")).orderBy(asc(pipelineStagesTable.sortOrder));
  res.json(projectStudentApplicationStages(stages, rows.map(row=>row.key)));
});

router.get("/pipeline-stages/:entityType", crmAction("dashboard.view", "documents.view", "applications.view"), requireAuth, requireRole(...STAFF_ROLES, ...AGENT_ROLES), async (req, res): Promise<void> => {
  const entityType = String(req.params.entityType);
  if (!ENTITY_TYPES.includes(entityType)) {
    res.status(400).json({ error: "Invalid entity type" });
    return;
  }

  let stages = await db
    .select()
    .from(pipelineStagesTable)
    .where(eq(pipelineStagesTable.entityType, entityType))
    .orderBy(asc(pipelineStagesTable.sortOrder));

  // Read-only previews never seed persistent configuration. Only the guarded PUT saves stages.
  if (!stages.length) {
    const defaults = DEFAULT_STAGES[entityType] ?? [];
    res.json(defaults.map((stage, index) => ({
      ...stage, entityType, id: -(index + 1), completionTargetStageId: null, completionTargetStageKey: null,
    })));
    return;
  }

  const includeHidden = req.query.includeHidden === "1"
    && (MANAGER_ROLES as readonly string[]).includes(req.user!.role);
  if (!includeHidden) {
    stages = stages.filter((stage) => stageAudienceAllows(stage.visibleToRoles, req.user!.role));
  }

  if (entityType === "application") {
    const keyById = new Map(stages.map((stage) => [stage.id, stage.key]));
    res.json(stages.map((stage) => ({
      ...stage,
      completionTargetStageId: stage.missingDocsFulfilledTargetStageId,
      completionTargetStageKey: stage.missingDocsFulfilledTargetStageId
        ? keyById.get(stage.missingDocsFulfilledTargetStageId) ?? null
        : null,
    })));
    return;
  }

  res.json(stages);
});

router.get("/pipeline-stages/:entityType/delivery-history", crmAction("dashboard.view", "documents.view", "applications.view"), requireAuth, requireRole("super_admin"), async (req, res): Promise<void> => {
  const kind = String(req.params.entityType);
  if (kind !== "lead" && kind !== "student" && kind !== "application") {
    res.status(400).json({ error: "Invalid entity type" });
    return;
  }
  res.set("Cache-Control", "private, no-store");
  res.json({ items: await readPipelineNoticeHistory(pool, kind) });
});

router.put("/pipeline-stages/:entityType", crmAction("settings.edit"), requireAuth, requireRole(...MANAGER_ROLES), async (req, res): Promise<void> => {
  const entityType = String(req.params.entityType);
  if (!ENTITY_TYPES.includes(entityType)) {
    res.status(400).json({ error: "Invalid entity type" });
    return;
  }

  const { stages, expectedStageIds } = req.body;
  if (!Array.isArray(stages) || stages.length === 0) {
    res.status(400).json({ error: "stages array is required" });
    return;
  }
  if (stages.length > 100) {
    res.status(400).json({ error: "A pipeline cannot contain more than 100 stages" });
    return;
  }

  for (const s of stages) {
    if (!s || typeof s.key !== "string" || !s.key.trim() || s.key.length > 160 || !s.label) {
      res.status(400).json({ error: "Each stage needs key and label" });
      return;
    }
  }
  if (expectedStageIds !== undefined && (!Array.isArray(expectedStageIds) || expectedStageIds.length > 100 ||
    expectedStageIds.some(id => !Number.isSafeInteger(id) || id < 1))) {
    res.status(400).json({ error: "Invalid pipeline revision" });
    return;
  }

  const normalizedKeys = stages.map((s: any) => String(s.key).toLowerCase().replace(/[^a-z0-9_]/g, "_"));
  const uniqueKeys = new Set(normalizedKeys);
  if (uniqueKeys.size !== normalizedKeys.length) {
    res.status(400).json({ error: "Duplicate keys not allowed" });
    return;
  }

  function normPermission(v: any): string {
    const s = typeof v === "string" ? v : "none";
    return ALLOWED_PERMISSION_LEVELS.has(s) ? s : "none";
  }
  function normFinance(v: any): string | null {
    if (v === null || v === undefined || v === "" || v === "auto") return null;
    const s = String(v);
    return ALLOWED_FINANCE_STATUS.has(s) ? s : null;
  }

  // One completion target belongs to each application stage. Keys survive
  // the delete-and-reinsert cycle whereas ids do not, so resolve them again
  // after insertion. The legacy missing-doc aliases remain accepted to avoid
  // dropping settings saved by older clients.
  // Build an id->key map of CURRENT stages so we can fall back to the id
  // when the key is absent from the payload.
  const existingIdToKey = new Map<number, string>();
  if (entityType === "application") {
    const existing = await db
      .select({ id: pipelineStagesTable.id, key: pipelineStagesTable.key })
      .from(pipelineStagesTable)
      .where(eq(pipelineStagesTable.entityType, "application"));
    for (const r of existing) existingIdToKey.set(r.id, r.key);
  }

  const targetKeyByStageIdx: (string | null)[] = [];
  const existingEmails = await db.select({ id: pipelineStagesTable.id, key: pipelineStagesTable.key, config: pipelineStagesTable.automaticEmail })
    .from(pipelineStagesTable).where(eq(pipelineStagesTable.entityType, entityType));
  const emailByKey = new Map(existingEmails.map(row => [row.key, row.config]));
  let requestedAutomaticEmails: Array<StageAutomaticEmail | null>;
  try {
    requestedAutomaticEmails = stages.map((stage: any, i: number) => {
      const raw = stage.automaticEmail === undefined ? emailByKey.get(normalizedKeys[i]) : stage.automaticEmail;
      const parsed = parseStageAutomaticEmail(raw);

      return parsed;
    });
  } catch (error) {
    res.status(400).json({ error: emailPolicyErrorCode(error) });
    return;
  }
  // Saving another setting must not erase email policies in older clients.
  // Altering/removing an email policy requires a current non-impersonated human admin.
  const emailChanged = existingEmails.some(row => row.config && !normalizedKeys.includes(row.key)) ||
    requestedAutomaticEmails.some((config, i) => !stageEmailConfigsEqual(config, emailByKey.get(normalizedKeys[i])));
  if (emailChanged && !await emailAutomationHumanAllowed(req)) {
    res.status(403).json({ error: "EMAIL_CONFIGURATION_HUMAN_ADMIN_REQUIRED" });
    return;
  }
  try { for(let i=0;i<stages.length;i++) requestedAutomaticEmails[i]=await configurePipelineNotice(req,entityType as "lead"|"student"|"application","email",requestedAutomaticEmails[i],emailByKey.get(normalizedKeys[i])); } catch(error){res.status(400).json({error:emailPolicyErrorCode(error)});return;}
  for (const config of requestedAutomaticEmails) {
    if (!config) continue;
    const [approved] = await db.select({ id: emailTemplateVersionsTable.id, variables: emailTemplateVersionsTable.variables }).from(emailTemplateVersionsTable)
      .innerJoin(messageTemplatesTable, eq(messageTemplatesTable.id, emailTemplateVersionsTable.templateId))
      .where(and(eq(emailTemplateVersionsTable.id, config.templateVersionId!), eq(emailTemplateVersionsTable.status, "approved"),
        eq(messageTemplatesTable.isActive, true), inArray(messageTemplatesTable.channel, ["email", "all"])));
    const [sender] = await db.select({ id: channelAccountsTable.id }).from(channelAccountsTable)
      .where(and(eq(channelAccountsTable.id, config.senderAccountId!), eq(channelAccountsTable.channel, "email"),
        eq(channelAccountsTable.provider, "smtp"), eq(channelAccountsTable.isActive, true),
        sql`${channelAccountsTable.metadata}->'emailSender'->'verified' = 'true'::jsonb`));
    if (!approved || !sender || approved.variables.some(key => !(NOTICE_VARIABLES[entityType as "lead"|"student"|"application"] as readonly string[]).includes(key))) {
      res.status(400).json({ error: "EMAIL_APPROVED_TEMPLATE_AND_VERIFIED_SENDER_REQUIRED" });
      return;
    }
  }
  const targetErrors: string[] = [];
  for (let i = 0; i < stages.length; i++) {
    if (entityType !== "application") { targetKeyByStageIdx.push(null); continue; }
    const s: any = stages[i];
    let raw = s.completionTargetStageKey;
    if (raw === undefined) raw = s.missingDocsFulfilledTargetStageKey;
    // Key omitted but the payload still carries the id from a prior load?
    // Resolve to the existing row's key so saves preserve the setting.
    const legacyOrCompletionId = typeof s.completionTargetStageId === "number"
      ? s.completionTargetStageId
      : s.missingDocsFulfilledTargetStageId;
    if ((raw === undefined) && typeof legacyOrCompletionId === "number") {
      const fallback = existingIdToKey.get(legacyOrCompletionId);
      if (fallback) raw = fallback;
    }
    if (raw === null || raw === undefined || raw === "") { targetKeyByStageIdx.push(null); continue; }
    if (typeof raw !== "string" || !raw.trim()) {
      targetErrors.push(`"${normalizedKeys[i]}": tamamlanma hedef aşaması geçersiz.`);
      targetKeyByStageIdx.push(null);
      continue;
    }
    const k = raw.toLowerCase().replace(/[^a-z0-9_]/g, "_");
    if (k === normalizedKeys[i]) {
      targetErrors.push(`"${normalizedKeys[i]}": tamamlanma hedef aşaması kendisi olamaz.`);
      targetKeyByStageIdx.push(null);
      continue;
    }
    if (!normalizedKeys.includes(k)) {
      targetErrors.push(`"${normalizedKeys[i]}": bilinmeyen hedef aşama "${raw}".`);
      targetKeyByStageIdx.push(null);
      continue;
    }
    targetKeyByStageIdx.push(k);
  }
  if (targetErrors.length > 0) {
    res.status(400).json({ error: targetErrors.join(" ") });
    return;
  }

  let requestedAutomaticMessages = stages.map((stage: any): StageAutomaticMessage | null => {
    const raw = stage?.automaticMessage;
    if (!raw || raw.enabled !== true) return null;
    const templateId = Number(raw.templateId);
    const channelAccountId = Number(raw.channelAccountId);
    return {
      enabled: true,
      templateId: Number.isSafeInteger(templateId) && templateId > 0 ? templateId : null,
      channelAccountId: Number.isSafeInteger(channelAccountId) && channelAccountId > 0
        ? channelAccountId
        : null,
      originTypes: Array.from(new Set(
        (Array.isArray(raw.originTypes) ? raw.originTypes : ["direct"])
          .filter((origin: unknown): origin is "direct" | "agent" | "sub_agent" => (
            origin === "direct" || origin === "agent" || origin === "sub_agent"
          )),
      )),
    };
  });
  try {
    const existing = await db.select({key:pipelineStagesTable.key,config:pipelineStagesTable.automaticMessage}).from(pipelineStagesTable).where(eq(pipelineStagesTable.entityType,entityType));
    for(let i=0;i<stages.length;i++)requestedAutomaticMessages[i]=await configurePipelineNotice(req,entityType as "lead"|"student"|"application","whatsapp",stages[i].automaticMessage===undefined?existing.find(x=>x.key===normalizedKeys[i])?.config:stages[i].automaticMessage,existing.find(x=>x.key===normalizedKeys[i])?.config);
  } catch(error){res.status(400).json({error:emailPolicyErrorCode(error)});return;}
  const invalidAutomaticMessageIndex = requestedAutomaticMessages.findIndex(
    (config) => config !== null
      && (config.templateId == null || config.channelAccountId == null),
  );
  if (invalidAutomaticMessageIndex >= 0) {
    res.status(400).json({
      error: `Stage "${stages[invalidAutomaticMessageIndex]?.label || normalizedKeys[invalidAutomaticMessageIndex]}": an approved WhatsApp template and sender line are required.`,
    });
    return;
  }

  const requestedTemplateIds = Array.from(new Set(
    requestedAutomaticMessages.flatMap((config) => config?.templateId ? [config.templateId] : []),
  ));
  const requestedAccountIds = Array.from(new Set(
    requestedAutomaticMessages.flatMap((config) => config?.channelAccountId ? [config.channelAccountId] : []),
  ));

  if (requestedTemplateIds.length > 0) {
    const approvedTemplates = await db
      .select({ id: messageTemplatesTable.id })
      .from(messageTemplatesTable)
      .where(and(
        inArray(messageTemplatesTable.id, requestedTemplateIds),
        eq(messageTemplatesTable.isActive, true),
        inArray(messageTemplatesTable.channel, ["whatsapp", "all"]),
        isNotNull(messageTemplatesTable.externalTemplateName),
        sql`lower(coalesce(${messageTemplatesTable.approvalStatus}, '')) = 'approved'`,
        sql`btrim(coalesce(${messageTemplatesTable.externalTemplateName}, '')) <> ''`,
      ));
    const approvedIds = new Set(approvedTemplates.map((template) => template.id));
    const invalidId = requestedTemplateIds.find((id) => !approvedIds.has(id));
    if (invalidId !== undefined) {
      res.status(400).json({ error: "The selected WhatsApp template is not active and approved." });
      return;
    }
  }

  if (requestedAccountIds.length > 0) {
    const activeAccounts = await db
      .select({ id: channelAccountsTable.id })
      .from(channelAccountsTable)
      .where(and(
        inArray(channelAccountsTable.id, requestedAccountIds),
        eq(channelAccountsTable.channel, "whatsapp"),
        inArray(channelAccountsTable.provider, ["zernio","direct"]),
        eq(channelAccountsTable.isActive, true),
        isNotNull(channelAccountsTable.externalAccountId),
        sql`btrim(coalesce(${channelAccountsTable.externalAccountId}, '')) <> ''`,
      ));
    const activeIds = new Set(activeAccounts.map((account) => account.id));
    const invalidId = requestedAccountIds.find((id) => !activeIds.has(id));
    if (invalidId !== undefined) {
      res.status(400).json({ error: "The selected WhatsApp sender line is not active." });
      return;
    }
  }

  try {
    const { rows: inserted, triggerStageReconciliation } = await db.transaction(async (tx) => {
      await lockWriteActor(tx, req, ["settings.edit"]);
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('pipeline_stages_write:' || ${entityType}))`);
      if (entityType === "application") {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('portal_automation_trigger_stages_v1'))`);
      }
      const current = await tx.select({ id: pipelineStagesTable.id })
        .from(pipelineStagesTable).where(eq(pipelineStagesTable.entityType, entityType))
        .orderBy(asc(pipelineStagesTable.id));
      const expected = [...(expectedStageIds ?? existingEmails.map(row => row.id))].sort((a, b) => a - b);
      if (current.map(row => row.id).join(",") !== expected.join(",")) {
        throw new Error("PIPELINE_STAGES_CHANGED");
      }

      await tx.delete(pipelineStagesTable).where(eq(pipelineStagesTable.entityType, entityType));

      const rows = await tx.insert(pipelineStagesTable)
        .values(stages.map((s: any, i: number) => ({
          entityType,
          key: normalizedKeys[i],
          label: String(s.label).slice(0, 50),
          sortOrder: i,
          variant: s.variant || null,
          icon: s.icon || null,
          color: s.color || null,
          isNotesMandatory: !!s.isNotesMandatory,
          canAttachFile: !!s.canAttachFile,
          maxFiles: s.canAttachFile ? Math.max(1, parseInt(s.maxFiles) || 1) : 1,
          isFileUploadMandatory: s.canAttachFile ? !!s.isFileUploadMandatory : false,
          canGoBack: s.canGoBack !== false,
          isCaseClose: !!s.isCaseClose,
          countries: s.countries || null,
          mappedStudentStageKey: entityType === "application" && s.mappedStudentStageKey ? String(s.mappedStudentStageKey) : null,
          uploadPermissionLevel: entityType === "application" ? normPermission(s.uploadPermissionLevel) : "none",
          tracksOfferExpiry: entityType === "application" && !!s.tracksOfferExpiry,
          requiresValidUntil: entityType === "application" && !!s.requiresValidUntil,
          commissionFinanceStatus: entityType === "application" ? normFinance(s.commissionFinanceStatus) : null,
          serviceFeeFinanceStatus: entityType === "application" ? normFinance(s.serviceFeeFinanceStatus) : null,
          autoCancelSiblingsOnWon: entityType === "application" && !!s.autoCancelSiblingsOnWon,
          automaticMessage: requestedAutomaticMessages[i],
          automaticEmail: requestedAutomaticEmails[i],
          visibleToRoles: normalizeStageAudienceRoles(s.visibleToRoles),
          transitionAllowedRoles: normalizeStageAudienceRoles(s.transitionAllowedRoles),
          actions: entityType === "application"
            ? normActions(
                s.actions,
                new Set(normalizedKeys),
                String(s.key || "").toLowerCase().replace(/[^a-z0-9_]/g, "_"),
                String(s.label || s.key || ""),
              )
            : [],
        })))
        .returning();

      // Second pass: set completion-target ids now that all new rows exist.
      if (entityType === "application") {
        const idByKey = new Map(rows.map(r => [r.key, r.id]));
        for (let i = 0; i < rows.length; i++) {
          const targetKey = targetKeyByStageIdx[i];
          const targetId = targetKey ? idByKey.get(targetKey) : null;
          if (!targetId || targetId === rows[i].id) continue;
          await tx.update(pipelineStagesTable)
            .set({ missingDocsFulfilledTargetStageId: targetId })
            .where(eq(pipelineStagesTable.id, rows[i].id));
          rows[i].missingDocsFulfilledTargetStageId = targetId;
        }
      }

      let triggerStageReconciliation: {
        removedKeys: string[];
        automationDisabled: boolean;
      } | null = null;
      if (entityType === "application") {
        const [settings] = await tx
          .select()
          .from(portalAutomationSettingsTable)
          .orderBy(asc(portalAutomationSettingsTable.id))
          .limit(1);
        if (settings) {
          const configured = Array.isArray(settings.triggerStages)
            ? settings.triggerStages as string[]
            : [];
          const snapshot = buildPortalTriggerStageSnapshot(rows, configured);
          const removedKeys = [
            ...snapshot.staleConfiguredKeys,
            ...snapshot.ineligibleConfiguredKeys,
          ];
          const hadConfiguredTriggers = snapshot.configuredKeys.length > 0;
          const automationDisabled =
            hadConfiguredTriggers &&
            snapshot.validConfiguredKeys.length === 0 &&
            (settings.isEnabled || settings.autoProcessEnabled);

          if (removedKeys.length > 0 || automationDisabled) {
          if (req.user!.role !== "super_admin") throw new WriteAuthorityChanged();
            await tx
              .update(portalAutomationSettingsTable)
              .set({
                triggerStages: snapshot.validConfiguredKeys,
                ...(automationDisabled
                  ? { isEnabled: false, autoProcessEnabled: false }
                  : {}),
                updatedAt: new Date(),
              })
              .where(eq(portalAutomationSettingsTable.id, settings.id));
          }
          triggerStageReconciliation = { removedKeys, automationDisabled };
        }
      }

      await tx.insert(auditLogsTable).values({
        userId: req.user!.id,
        action: "pipeline_stages.updated",
        resource: "pipeline",
        changes: JSON.stringify({
          entityType,
          stageCount: rows.length,
          stageKeys: rows.map(stage => stage.key),
          automaticMessageStages: rows.filter(stage => stage.automaticMessage?.enabled === true).map(stage => stage.key),
          automaticEmailStages: rows.filter(stage => stage.automaticEmail?.enabled === true).map(stage => stage.key),
        }),
        ipAddress: req.ip || null,
      });
      if (emailChanged) {
        await tx.insert(auditLogsTable).values({
          userId: req.user!.id,
          action: "pipeline_stage_email.configured",
          resource: "pipeline",
          changes: JSON.stringify({
            entityType,
            stages: rows.map(stage => ({ key: stage.key, automaticEmail: stage.automaticEmail })),
          }),
          ipAddress: req.ip || null,
        });
      }

      return { rows, triggerStageReconciliation };
    });


    // Non-blocking warnings — surfaced to admin UI as toasts but do not
    // prevent the save (admins can intentionally run pipelines without
    // these features).
    const warnings: string[] = [];
    if (entityType === "application") {
      const hasOfferTracking = inserted.some(s => s.tracksOfferExpiry);
      if (!hasOfferTracking) {
        warnings.push("No stage tracks offer expiry. Offer-letter deadlines and expiry reminders will not run until at least one stage has 'Track offer expiry' enabled.");
      }
      const hasConfirmedCommission = inserted.some(s => s.commissionFinanceStatus === "confirmed" || (s.commissionFinanceStatus === null && s.variant === "won"));
      if (!hasConfirmedCommission) {
        warnings.push("No stage marks commission as confirmed. Commission finance entries will never move to confirmed without a stage configured for it.");
      }
      if ((triggerStageReconciliation?.removedKeys.length ?? 0) > 0) {
        warnings.push(
          `Portal Automation trigger stages removed because they no longer exist or became terminal: ${triggerStageReconciliation!.removedKeys.join(", ")}.`,
        );
      }
      if (triggerStageReconciliation?.automationDisabled) {
        warnings.push(
          "Portal Automation was disabled because no eligible trigger stage remained after the pipeline change.",
        );
      }
    }

    const responseStages = inserted
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((stage) => ({
        ...stage,
        ...(entityType === "application"
          ? {
              completionTargetStageId: stage.missingDocsFulfilledTargetStageId,
              completionTargetStageKey: stage.missingDocsFulfilledTargetStageId
                ? inserted.find((candidate) => candidate.id === stage.missingDocsFulfilledTargetStageId)?.key ?? null
                : null,
            }
          : {}),
      }));

    res.json({
      stages: responseStages,
      warnings,
    });
  } catch (err: any) {
    if (err instanceof WriteAuthorityChanged) throw err;
    if (err instanceof ActionValidationError) {
      res.status(400).json({ error: err.message, code: "INVALID_ACTION" });
      return;
    }
    if (err instanceof Error && err.message === "PIPELINE_STAGES_CHANGED") {
      res.status(409).json({ error: "PIPELINE_STAGES_CHANGED" });
      return;
    }
    console.error("Failed to save pipeline stages:", err);
    res.status(500).json({ error: "Failed to save pipeline stages" });
  }
});

export default router;
