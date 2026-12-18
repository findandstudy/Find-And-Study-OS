import { crmAction } from "../lib/auth";
import { createHash } from "node:crypto";
import { visibleWorkCampaignIds } from "../lib/workMessageCampaigns";
import { Router, type IRouter, type Request, type Response } from "express";
import {
  db,
  messageCampaignsTable,
  messageCampaignRecipientsTable,
  messageTemplatesTable,
  channelAccountsTable,
  auditLogsTable,
  pool,
} from "@workspace/db";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { requireAuth, requireRole } from "../lib/auth";
import { getSession, getSessionId } from "../lib/replitAuth";
import { ADMIN_ROLES, STAFF_ROLES } from "../lib/roles";
import {
  blockedCampaignPhones, crmCampaignEntityType, CrmCampaignError, loadCrmCampaignAudience, requireCrmCampaignActor,
} from "../lib/inbox/crmCampaignAudience";
import { createCrmEmailCampaign } from "../lib/inbox/crmEmailCampaigns";
import { approvedCampaignEmailOptions } from "../lib/workEmailCampaigns";
import { WorkError } from "../lib/workPipelines";
import { proveDirect } from "../lib/inbox/directLine";
import { resolveApprovedZernioTemplate } from "../lib/inbox/zernioTemplates";
import { listCampaignChannels } from "../lib/inbox/campaignChannels";
import {
  CRM_UAT_WHATSAPP_ACCOUNT, CRM_UAT_WHATSAPP_TEMPLATE, crmCampaignUatEnabled, isCrmCampaignUatRecipient,
} from "../lib/inbox/crmCampaignUat";

const router: IRouter = Router();

type MessageCampaignTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function writeMessageCampaignAudit(
  tx: MessageCampaignTransaction,
  req: any,
  action: string,
  campaignId: number,
  changes: Record<string, unknown>,
): Promise<void> {
  await tx.insert(auditLogsTable).values({
    userId: req.user!.id,
    action,
    resource: "message_campaign",
    resourceId: campaignId,
    changes: JSON.stringify(changes),
    ipAddress: req.ip || null,
  });
}

const createCampaignSchema = z.object({
  name: z.string().trim().min(1).max(180).optional(),
  entityType: crmCampaignEntityType,
  entityIds: z.array(z.coerce.number().int().min(1).max(2_147_483_647)).min(1).max(500),
  requestId: z.string().uuid().transform(value => value.toLowerCase()).optional(),
  templateId: z.coerce.number().int().positive(),
  provider: z.enum(["direct","zernio"]).optional(),
  channelAccountId: z.coerce.number().int().positive(),
  scheduledAt: z.coerce.date().optional(),
});

// These errors are known to occur before any provider send request. Only
// recipients with one of these codes can be bulk-retried safely. Ambiguous
// provider/network results must stay blocked to prevent duplicate WhatsApp
// messages.
const SAFE_BULK_RETRY_ERROR_CODES = [
  "recipient_phone_changed",
  "no_zernio_account",
  "template_not_available",
  "template_not_approved_for_whatsapp_account",
  "template_availability_check_failed",
  "template_variables_missing",
  "template_variables_unmapped",
  "template_variable_count_mismatch",
] as const;

function canViewAllCampaigns(role: string): boolean {
  return (ADMIN_ROLES as readonly string[]).includes(role);
}

type Campaign = typeof messageCampaignsTable.$inferSelect;

function privateCrmCampaign(campaign: Campaign) {
  return campaign.sourceEntityType === "agent" || (campaign.channel === "email" && campaign.sourceEntityType !== "work");
}

function canViewCrmCampaign(req: Request, campaign: Campaign) {
  if (!privateCrmCampaign(campaign)) return true;
  return !req.apiTokenAuth && (req.user?.role === "super_admin" || campaign.createdById === req.user?.id);
}

async function requireCampaignSession(req: Request) {
  const sid = getSessionId(req);
  const session = !req.apiTokenAuth && sid ? await getSession(sid) : null;
  if (!session || session.originalSid || session.user.id !== req.user?.id) {
    throw new CrmCampaignError(403, "campaign_internal_session_required");
  }
}

function campaignRequestError(error: unknown, res: Response) {
  if (error instanceof CrmCampaignError) res.status(error.status).json({ error: error.code });
  else if (error instanceof WorkError) res.status(error.status).json({ error: error.message });
  else if (error instanceof z.ZodError) res.status(400).json({ error: "invalid_campaign" });
  else throw error;
}

router.get("/message-campaigns/channels/:entityType", crmAction("leads.view", "students.view", "applications.view"), requireAuth, requireRole(...STAFF_ROLES), async (req, res) => {
  res.setHeader("Cache-Control", "private, no-store");
  try {
    await requireCampaignSession(req);
    const kind = crmCampaignEntityType.parse(req.params.entityType);
    await requireCrmCampaignActor(req.user!, kind);
    res.json({ channels: await listCampaignChannels() });
  } catch (error) {
    campaignRequestError(error, res);
  }
});

router.get("/message-campaigns/email/options/:entityType", crmAction("leads.view", "students.view", "applications.view"), requireAuth, requireRole(...STAFF_ROLES), async (req, res) => {
  res.setHeader("Cache-Control", "private, no-store");
  try {
    await requireCampaignSession(req);
    const kind = crmCampaignEntityType.parse(req.params.entityType);
    await requireCrmCampaignActor(req.user!, kind);
    res.json(await approvedCampaignEmailOptions(pool, crmCampaignUatEnabled()));
  } catch (error) {
    campaignRequestError(error, res);
  }
});

router.post("/message-campaigns/email", crmAction("leads.view", "students.view", "applications.view"), requireAuth, requireRole(...STAFF_ROLES), async (req, res) => {
  res.setHeader("Cache-Control", "private, no-store");
  try {
    await requireCampaignSession(req);
    res.status(201).json(await createCrmEmailCampaign(req.user!, req.body));
  } catch (error) {
    campaignRequestError(error, res);
  }
});

router.post(
  "/message-campaigns",
  crmAction("leads.view", "students.view", "applications.view"),
  requireAuth,
  requireRole(...STAFF_ROLES, ...ADMIN_ROLES),
  async (req, res): Promise<void> => {
    const parsed = createCampaignSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "invalid_campaign", details: parsed.error.flatten() });
      return;
    }

    const { entityType, templateId, channelAccountId, requestId } = parsed.data;
    const entityIds = [...new Set(parsed.data.entityIds)].sort((a, b) => a - b);
    let audience;
    try {
      if (requestId || entityType === "agent") await requireCampaignSession(req);
      if (entityType === "agent" && !requestId) throw new CrmCampaignError(400, "campaign_request_id_required");
      audience = await loadCrmCampaignAudience(req.user!, entityType, entityIds);
    } catch (error) {
      campaignRequestError(error, res);
      return;
    }
    const automationKey = requestId ? `crm-whatsapp-manual:${req.user!.id}:${requestId}` : undefined;
    const requestHash = automationKey
      ? createHash("sha256").update(JSON.stringify({ ...parsed.data, entityIds })).digest("hex")
      : undefined;
    const withSummary = (campaign: Campaign) => ({
      data: campaign,
      summary: (campaign.metadata as { initialSummary?: { total: number; queued: number; skipped: number } })?.initialSummary
        ?? { total: campaign.totalCount, queued: campaign.queuedCount, skipped: campaign.skippedCount },
    });
    if (automationKey) {
      const [existing] = await db.select().from(messageCampaignsTable)
        .where(eq(messageCampaignsTable.automationKey, automationKey)).limit(1);
      if (existing) {
        if ((existing.metadata as { requestHash?: string }).requestHash !== requestHash) {
          res.status(409).json({ error: "campaign_request_changed" });
          return;
        }
        res.status(201).json(withSummary(existing));
        return;
      }
    }
    const [template] = await db
      .select()
      .from(messageTemplatesTable)
      .where(and(
        eq(messageTemplatesTable.id, templateId),
        eq(messageTemplatesTable.isActive, true),
      ))
      .limit(1);
    if (
      !template?.externalTemplateName
      || !["whatsapp", "all"].includes(template.channel)
      || String(template.approvalStatus || "").toLowerCase() !== "approved"
    ) {
      res.status(400).json({ error: "template_not_available" });
      return;
    }
    const [account] = await db.select({
      id: channelAccountsTable.id,
      displayName: channelAccountsTable.displayName,
      externalAccountId: channelAccountsTable.externalAccountId,
      metadata: channelAccountsTable.metadata,
    }).from(channelAccountsTable).where(and(
      eq(channelAccountsTable.id, channelAccountId),
      eq(channelAccountsTable.channel, "whatsapp"),
      eq(channelAccountsTable.provider, parsed.data.provider??"zernio"),
      eq(channelAccountsTable.isActive, true),
    )).limit(1);
    if (!account?.externalAccountId) {
      res.status(400).json({ error: "whatsapp_account_not_available" });
      return;
    }
    let directBinding:string|undefined;
    if(parsed.data.provider==="direct"){
      if(!requestId || account.externalAccountId===CRM_UAT_WHATSAPP_ACCOUNT || template.externalTemplateName===CRM_UAT_WHATSAPP_TEMPLATE){
        res.status(409).json({error:"invalid_direct_campaign"});return;
      }
      const proof=await proveDirect(account.id,template);
      if(!proof.ok){res.status(409).json({error:"template_not_approved_for_whatsapp_account"});return}
      directBinding=proof.binding;
    } else if (account.externalAccountId === CRM_UAT_WHATSAPP_ACCOUNT || template.externalTemplateName === CRM_UAT_WHATSAPP_TEMPLATE) {
      if (!crmCampaignUatEnabled() || !requestId ||
          account.externalAccountId !== CRM_UAT_WHATSAPP_ACCOUNT ||
          template.externalTemplateName !== CRM_UAT_WHATSAPP_TEMPLATE ||
          !audience.every(isCrmCampaignUatRecipient)) {
        res.status(409).json({ error: "campaign_uat_requires_test_account_template_and_recipients" });
        return;
      }
    } else {
      const availability = await resolveApprovedZernioTemplate({
        externalAccountId: account.externalAccountId,
        templateName: template.externalTemplateName,
        preferredLanguage: template.language,
      });
      if (!availability.ok) {
        res.status(availability.reason === "provider_unavailable" ? 502 : 409).json({
          error: availability.reason === "provider_unavailable"
            ? "template_availability_check_failed"
            : "template_not_approved_for_whatsapp_account",
        });
        return;
      }
    }

    const blocked = await blockedCampaignPhones(audience.flatMap(row => row.phone ? [row.phone] : []));
    const seenPhones = new Set<string>();
    const recipients = audience.map(({ id, studentId, displayName, phone }) => {
      const errorCode = !phone ? "no_phone" : blocked.has(phone) ? "contact_blocked"
        : seenPhones.has(phone) ? "duplicate_recipient" : null;
      if (phone && !errorCode) seenPhones.add(phone);
      return {
        entityType, entityId: id, recipientKey: `${entityType}:${id}`,
        leadId: entityType === "lead" ? id : null,
        studentId, applicationId: entityType === "application" ? id : null,
        displayName, phoneE164: phone, status: errorCode ? "skipped" : "queued", errorCode,
        sourceSnapshot: { schemaVersion: 1, entityType, entityId: id, studentId, ...(directBinding?{provider:"direct",directBinding}:{}) },
      };
    });

    const queuedCount = recipients.filter((row) => row.status === "queued").length;
    const skippedCount = recipients.length - queuedCount;
    const scheduledAt = parsed.data.scheduledAt || new Date();
    const campaign = await db.transaction(async (tx) => {
      if (automationKey) {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${automationKey},0))`);
        const [existing] = await tx.select().from(messageCampaignsTable)
          .where(eq(messageCampaignsTable.automationKey, automationKey)).limit(1);
        if (existing) return (existing.metadata as { requestHash?: string }).requestHash === requestHash ? existing : null;
      }
      const [created] = await tx
        .insert(messageCampaignsTable)
        .values({
          name: parsed.data.name || `${template.name} · ${recipients.length} recipients`,
          channel: "whatsapp",
          sourceEntityType: entityType,
          automationKey,
          templateId,
          status: queuedCount > 0 ? "queued" : "completed",
          createdById: req.user!.id,
          scheduledAt,
          completedAt: queuedCount > 0 ? null : new Date(),
          totalCount: recipients.length,
          queuedCount,
          skippedCount,
          metadata: {
            requestHash,
            ...(directBinding?{provider:"direct",directBinding}:{}),
            initialSummary: { total: recipients.length, queued: queuedCount, skipped: skippedCount },
            templateName: template.externalTemplateName,
            channelAccountId: account.id,
            senderLine: {
              displayName: account.displayName,
              brandLabel: (account.metadata as any)?.brandLabel || account.displayName,
              brandColor: (account.metadata as any)?.brandColor || null,
            },
          },
        })
        .returning();
      if (recipients.length > 0) {
        await tx.insert(messageCampaignRecipientsTable).values(
          recipients.map((recipient) => ({ ...recipient, campaignId: created.id, channelAccountId: account.id })),
        );
      }
      await writeMessageCampaignAudit(tx, req, "message_campaign.create", created.id, {
        entityType,
        templateId,
        totalCount: recipients.length,
        queuedCount,
        skippedCount,
        scheduledAt: scheduledAt.toISOString(),
        channelAccountId: account.id,
      });
      return created;
    });

    if (!campaign) {
      res.status(409).json({ error: "campaign_request_changed" });
      return;
    }
    res.status(201).json(withSummary(campaign));
  },
);

router.get(
  "/message-campaigns",
  crmAction("leads.view", "students.view", "applications.view"),
  requireAuth,
  requireRole(...STAFF_ROLES, ...ADMIN_ROLES),
  async (req, res): Promise<void> => {
    const rows = await db
      .select({
        campaign: messageCampaignsTable,
        templateName: messageTemplatesTable.name,
        externalTemplateName: messageTemplatesTable.externalTemplateName,
      })
      .from(messageCampaignsTable)
      .innerJoin(messageTemplatesTable, eq(messageCampaignsTable.templateId, messageTemplatesTable.id))
      .where(canViewAllCampaigns(req.user!.role)
        ? undefined
        : eq(messageCampaignsTable.createdById, req.user!.id))
      .orderBy(desc(messageCampaignsTable.createdAt))
      .limit(100);
    const visibleWork = req.apiTokenAuth ? new Set<number>() : await visibleWorkCampaignIds(req.user!,rows.map(r=>r.campaign));
    res.setHeader("Cache-Control","private, no-store");
    res.json({ data: rows.filter(({ campaign }) =>
      canViewCrmCampaign(req, campaign) && (campaign.sourceEntityType !== "work" || visibleWork.has(campaign.id)),
    ).map((row) => ({ ...row.campaign, templateName: row.templateName, externalTemplateName: row.externalTemplateName })) });
  },
);

router.get(
  "/message-campaigns/:id",
  crmAction("leads.view", "students.view", "applications.view"),
  requireAuth,
  requireRole(...STAFF_ROLES, ...ADMIN_ROLES),
  async (req, res): Promise<void> => {
    const campaignId = Number(req.params.id);
    if (!Number.isInteger(campaignId) || campaignId <= 0) {
      res.status(400).json({ error: "invalid_campaign_id" });
      return;
    }
    const [campaign] = await db
      .select()
      .from(messageCampaignsTable)
      .where(and(
        eq(messageCampaignsTable.id, campaignId),
        ...(canViewAllCampaigns(req.user!.role) ? [] : [eq(messageCampaignsTable.createdById, req.user!.id)]),
      ))
      .limit(1);
    if (!campaign || !canViewCrmCampaign(req, campaign) || (campaign.sourceEntityType === "work" && (req.apiTokenAuth || !(await visibleWorkCampaignIds(req.user!,[campaign])).has(campaign.id)))) {
      res.status(404).json({ error: "campaign_not_found" });
      return;
    }
    res.setHeader("Cache-Control","private, no-store");
    const recipients = await db
      .select()
      .from(messageCampaignRecipientsTable)
      .where(eq(messageCampaignRecipientsTable.campaignId, campaignId))
      .orderBy(messageCampaignRecipientsTable.id);
    if (privateCrmCampaign(campaign) && req.user?.role !== "super_admin") {
      try {
        await loadCrmCampaignAudience(req.user!, crmCampaignEntityType.parse(campaign.sourceEntityType), recipients.map(row => row.entityId));
      } catch (error) {
        if (!(error instanceof CrmCampaignError)) throw error;
        res.status(404).json({ error: "campaign_not_found" });
        return;
      }
    }
    res.json({ data: { ...campaign, recipients } });
  },
);

router.post(
  "/message-campaigns/:id/retry-failed",
  crmAction("leads.view", "students.view", "applications.view"),
  requireAuth,
  requireRole(...STAFF_ROLES, ...ADMIN_ROLES),
  async (req, res): Promise<void> => {
    const campaignId = Number(req.params.id);
    if (!Number.isInteger(campaignId) || campaignId <= 0) {
      res.status(400).json({ error: "invalid_campaign_id" });
      return;
    }
    const [campaign] = await db
      .select()
      .from(messageCampaignsTable)
      .where(and(
        eq(messageCampaignsTable.id, campaignId),
        ...(canViewAllCampaigns(req.user!.role) ? [] : [eq(messageCampaignsTable.createdById, req.user!.id)]),
      ))
      .limit(1);
    if (!campaign || !canViewCrmCampaign(req, campaign) || (campaign.sourceEntityType === "work" && (req.apiTokenAuth || !(await visibleWorkCampaignIds(req.user!,[campaign])).has(campaign.id)))) {
      res.status(404).json({ error: "campaign_not_found" });
      return;
    }
    if(campaign.channel === "email") {res.status(409).json({error:"email_queue_owns_retries"});return;}
    const retriedCount = await db.transaction(async (tx) => {
      const retried = await tx
        .update(messageCampaignRecipientsTable)
        .set({
          status: "queued",
          attempts: 0,
          nextAttemptAt: new Date(),
          errorCode: null,
          errorDetail: null,
        })
        .where(and(
          eq(messageCampaignRecipientsTable.campaignId, campaignId),
          inArray(messageCampaignRecipientsTable.status, ["failed", "retrying"]),
          inArray(messageCampaignRecipientsTable.errorCode, [...SAFE_BULK_RETRY_ERROR_CODES]),
        ))
        .returning({ id: messageCampaignRecipientsTable.id });
      if (retried.length > 0) {
        await tx
          .update(messageCampaignsTable)
          .set({
            status: "queued",
            completedAt: null,
            queuedCount: sql`${messageCampaignsTable.queuedCount} + ${retried.length}`,
            failedCount: sql`GREATEST(${messageCampaignsTable.failedCount} - ${retried.length}, 0)`,
          })
          .where(eq(messageCampaignsTable.id, campaignId));
      }
      await writeMessageCampaignAudit(tx, req, "message_campaign.retry_safe_failures", campaignId, {
        retriedCount: retried.length,
      });
      return retried.length;
    });
    res.json({ retried: retriedCount });
  },
);

export default router;
